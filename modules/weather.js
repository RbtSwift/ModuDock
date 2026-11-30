/*
 * Pad2PS Dock (Beta) — Módulo 5: clima e previsão.
 *
 * A arquitetura segue o Weather O'Clock (Cleo Menezes Jr., GPL-3.0-or-later,
 * https://github.com/CleoMenezesJr/weather-oclock): a fonte é o GWeather do
 * sistema, sem chave de API, com estados explícitos de carregando / sem local /
 * offline / desatualizado e a barra alternando temperatura e condição. O código
 * aqui é próprio — o Pad2PS é GPL-2.0-or-later e não pode incorporar fonte
 * GPL-3; o que veio da referência foi a ideia, não as linhas.
 *
 * Diferente da referência, que usa o cliente do dateMenu do Shell (e exige o app
 * Clima do GNOME com local configurado), aqui o GWeather.Info é nosso: a cidade
 * vem de Preferências, resolvida percorrendo a árvore de locais do libgweather,
 * e quando o nome não existe nessa base caímos na cidade mais próxima das
 * coordenadas salvas.
 */

import Clutter from 'gi://Clutter'
import GLib from 'gi://GLib'
import GWeather from 'gi://GWeather'
import St from 'gi://St'

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { BaseModule, makeTextLabel, layout } from './baseModule.js'

const MODULE_NAME = 'Clima'

/* O GWeather exige um application-id válido (com pontos) e um contato. */
const APPLICATION_ID = 'io.github.rbtswift.Pad2PSDock'
const CONTACT_INFO = 'https://github.com/RbtSwift/Pad2PS-Dock-Beta'

const FORECAST_DAYS = 5
const MAX_RETRIES = 5
const RETRY_SECONDS = 30
const DESCRIPTION_SECONDS = 5

/** Normaliza para comparar nomes de cidade sem acento e sem caixa. */
function normalize(text) {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .trim()
}

function weekdayLabel(date, index) {
  if (index === 0) return 'Hoje'
  if (index === 1) return 'Amanhã'
  return date.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '')
}

export class WeatherModule extends BaseModule {
  static get moduleId() {
    return 'weather'
  }

  enable() {
    this._state = 'loading'
    this._retries = 0
    this._descriptionToken = 0

    this._buildButton()
    this._buildMenu()
    this.attachButton(this._button)

    this._info = new GWeather.Info({
      application_id: APPLICATION_ID,
      contact_info: CONTACT_INFO,
      enabled_providers:
        GWeather.Provider.METAR |
        GWeather.Provider.MET_NO |
        GWeather.Provider.OWM,
    })
    this._info.connectObject('updated', () => this._onUpdated(), this)

    this._settings.connectObject(
      'changed::weather-city',
      () => this._reload(),
      'changed::weather-lat',
      () => this._reload(),
      'changed::weather-lon',
      () => this._reload(),
      'changed::weather-unit',
      () => this._render(),
      'changed::weather-refresh-minutes',
      () => this._restartTimer(),
      this,
    )

    this._reload()
    this._restartTimer()
  }

  destroy() {
    this._info?.abort()
    this._info?.disconnectObject(this)
    this._settings.disconnectObject(this)
    this._info = null
    super.destroy()
  }

  /* -------------------------------------------------------------- barra */

  _buildButton() {
    const box = this.makePanelBox({ spacing: 4 })
    this._icon = this.makeIcon('weather-few-clouds-symbolic')
    this._temperature = makeTextLabel({ text: '—' })
    box.add_child(this._icon)
    box.add_child(this._temperature)

    this._button = this.makePanelButton(box)
    this._button.connect('clicked', () => this._menu.toggle())
  }

  _buildMenu() {
    const { menu, manager } = this.makeMenu(this._button, { width: 340 })
    this._menu = menu
    this._menuManager = manager

    const headerItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    const header = layout({ spacing: 12, x_expand: true })

    this._bigIcon = new St.Icon({
      icon_name: 'weather-few-clouds-symbolic',
      icon_size: 48,
      style_class: 'system-status-icon',
    })
    header.add_child(this._bigIcon)

    const info = layout({ vertical: true, spacing: 2, x_expand: true })
    this._cityLabel = makeTextLabel({ text: MODULE_NAME, heading: true })
    this._conditionLabel = makeTextLabel({ text: '', dim: true, wrap: true })
    this._detailsLabel = makeTextLabel({ text: '', dim: true, wrap: true })
    info.add_child(this._cityLabel)
    info.add_child(this._conditionLabel)
    info.add_child(this._detailsLabel)
    header.add_child(info)

    headerItem.add_child(header)
    menu.addMenuItem(headerItem)

    menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem())

    this._forecastBox = layout({
      spacing: 4,
      x_expand: true,
      x_align: Clutter.ActorAlign.FILL,
    })
    const forecastItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    forecastItem.add_child(this._forecastBox)
    menu.addMenuItem(forecastItem)

    this._statusBox = layout({ vertical: true, spacing: 2, x_expand: true })
    this._statusItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    this._statusItem.add_child(this._statusBox)
    menu.addMenuItem(this._statusItem)

    const refreshItem = new PopupMenu.PopupImageMenuItem('Atualizar agora', 'view-refresh-symbolic')
    refreshItem.connect('activate', () => this._refresh())
    menu.addMenuItem(refreshItem)

    this._renderStatus('Carregando…')
  }

  /* -------------------------------------------------------------- local */

  /**
   * O libgweather 4 não tem mais busca por nome, então percorremos a árvore de
   * locais (mundo → continente → país → estado → cidade) comparando nomes sem
   * acento. Só aceita nível de cidade para baixo: um país homônimo não serve.
   */
  _findCity(query) {
    const wanted = normalize(query.split(',')[0])
    if (!wanted) return null

    const level = GWeather.LocationLevel
    const walk = (parent) => {
      for (let child = parent.next_child(null); child; child = parent.next_child(child)) {
        const childLevel = child.get_level()
        if (childLevel >= level.CITY && normalize(child.get_name()) === wanted) return child
        if (childLevel < level.CITY) {
          const found = walk(child)
          if (found) return found
        }
      }
      return null
    }

    return walk(GWeather.Location.get_world())
  }

  _resolveLocation() {
    const city = this._settings.get_string('weather-city').trim()
    const world = GWeather.Location.get_world()

    const byName = city ? this._findCity(city) : null
    if (byName) return byName

    const lat = this._settings.get_double('weather-lat')
    const lon = this._settings.get_double('weather-lon')
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null

    const nearest = world.find_nearest_city(lat, lon)
    if (nearest) return nearest

    return GWeather.Location.new_detached(city || MODULE_NAME, null, lat, lon)
  }

  _reload() {
    if (!this._info) return

    const location = this._resolveLocation()
    if (!location) {
      this._setState('nolocation')
      return
    }

    this._info.abort()
    this._info.set_location(location)
    this._retries = 0
    this._setState('loading')
    this._info.update()
  }

  _refresh() {
    if (!this._info || !this._info.location) {
      this._reload()
      return
    }

    this._info.update()
  }

  _restartTimer() {
    this.stopTimers()
    const minutes = Math.max(5, this._settings.get_int('weather-refresh-minutes'))
    this.runInterval(minutes * 60, () => this._refresh())
  }

  /* ------------------------------------------------------------- estados */

  _setState(state) {
    this._state = state
    this._renderStatus()
  }

  _onUpdated() {
    const info = this._info
    if (!info) return

    if (info.is_valid()) {
      this._retries = 0
      this._state = 'ready'
      this._render()
      return
    }

    if (info.network_error()) {
      this._state = 'offline'
      this._renderStatus()
      return
    }

    if (this._retries < MAX_RETRIES) {
      this._retries++
      this._state = 'loading'
      this._renderStatus()
      this.runOnce(RETRY_SECONDS * 1000, () => {
        if (this._info && this._state !== 'ready') this._info.update()
      })
      return
    }

    this._state = 'stale'
    this._renderStatus()
  }

  _renderStatus(message = null) {
    this._statusBox.destroy_all_children()

    const messages = {
      loading: 'Carregando…',
      nolocation: 'Defina a cidade em Preferências → Módulos Extras → Clima.',
      offline: 'Sem conexão com a internet.',
      stale: 'Não foi possível atualizar agora.',
    }

    if (message) {
      this._statusBox.add_child(makeTextLabel({ text: message, dim: true, wrap: true }))
      return
    }

    if (this._state !== 'ready') {
      this._statusBox.add_child(
        makeTextLabel({ text: messages[this._state] ?? '', dim: true, wrap: true }),
      )
      this._icon.icon_name = 'weather-few-clouds-symbolic'
      this._temperature.text = '—'
      return
    }

    const info = this._info
    const [ok, updated] = info.get_value_update()
    const time = ok && updated
      ? GLib.DateTime.new_from_unix_local(updated).format('%H:%M')
      : null
    const city = info.get_location_name() ?? ''

    this._statusBox.add_child(
      makeTextLabel({
        text: time ? `Atualizado às ${time} · ${city}` : city,
        dim: true,
        wrap: true,
      }),
    )

    // get_attribution() do GWeather devolve HTML (`<a href="…">Instituto de
    // Meteorologia Norueguês</a>`); num St.Label ele apareceria com as tags
    // cruas. Aqui fica só o texto da atribuição, sem link.
    const attribution = info
      .get_attribution()
      ?.replace(/<[^>]*>/g, '')
      .replaceAll('&amp;', '&')
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&quot;', '"')
      .replaceAll('&#39;', "'")
      .trim()
    if (attribution)
      this._statusBox.add_child(
        makeTextLabel({ text: attribution, dim: true, wrap: true }),
      )
  }

  /* -------------------------------------------------------------- render */

  _temperatureUnit() {
    return this._settings.get_string('weather-unit') === 'imperial'
      ? GWeather.TemperatureUnit.FAHRENHEIT
      : GWeather.TemperatureUnit.CENTIGRADE
  }

  _render() {
    const info = this._info
    if (!info || this._state !== 'ready') {
      this._renderStatus()
      return
    }

    const unit = this._temperatureUnit()
    const iconName = info.get_symbolic_icon_name() ?? 'weather-few-clouds-symbolic'
    const summary = info.get_temp_summary() ?? ''

    this._icon.icon_name = iconName
    this._bigIcon.icon_name = iconName

    const condition = info.get_sky() !== '-'
      ? info.get_sky()
      : (info.get_conditions() !== '-' ? info.get_conditions() : '')

    this._cityLabel.text = `${MODULE_NAME} · ${info.get_location_name() ?? ''}`.trim()
    this._conditionLabel.text = condition
    this._detailsLabel.text = this._details(unit)

    this._renderForecast(unit)
    this._renderStatus()

    // Temperatura na barra; a condição aparece por alguns segundos a cada
    // atualização, como no Weather O'Clock.
    this._temperature.text = summary || '—'
    if (condition) this._cycleDescription(condition)
  }

  _details(unit) {
    const info = this._info
    const parts = []

    const [apparentOk, apparent] = info.get_value_apparent(unit)
    if (apparentOk) parts.push(`Sensação ${Math.round(apparent)}°`)

    const [humidityOk, humidity] = info.get_humidity()
    if (humidityOk) parts.push(`Umidade ${Math.round(humidity)}%`)

    const wind = info.get_wind()
    if (wind && wind !== '-') parts.push(`Vento ${wind}`)

    const [pressureOk, pressure] = info.get_value_pressure(GWeather.PressureUnit.HPA)
    if (pressureOk) parts.push(`${Math.round(pressure)} hPa`)

    return parts.join(' · ')
  }

  /**
   * A lista do GWeather é horária (mais de 90 entradas). Agrupamos por dia para
   * montar mínima/máxima e o ícone mais frequente de cada dia.
   */
  _dailyForecast(unit) {
    const list = this._info.get_forecast_list() ?? []
    const days = new Map()

    for (const forecast of list) {
      const [hasTime, timestamp] = forecast.get_value_update()
      if (!hasTime || !timestamp) continue

      const [hasTemp, temp] = forecast.get_value_temp(unit)
      if (!hasTemp) continue

      const when = GLib.DateTime.new_from_unix_local(timestamp)
      const key = when.format('%Y-%m-%d')
      const bucket = days.get(key) ?? {
        date: when,
        min: Infinity,
        max: -Infinity,
        icons: new Map(),
      }

      bucket.min = Math.min(bucket.min, temp)
      bucket.max = Math.max(bucket.max, temp)

      const icon = forecast.get_symbolic_icon_name() ?? 'weather-few-clouds-symbolic'
      bucket.icons.set(icon, (bucket.icons.get(icon) ?? 0) + 1)
      days.set(key, bucket)
    }

    return [...days.values()]
      .sort((a, b) => a.date.to_unix() - b.date.to_unix())
      .slice(0, FORECAST_DAYS)
      .map((bucket, index) => ({
        label: weekdayLabel(new Date(bucket.date.to_unix() * 1000), index),
        icon: [...bucket.icons.entries()].sort((a, b) => b[1] - a[1])[0][0],
        min: bucket.min,
        max: bucket.max,
      }))
  }

  _renderForecast(unit) {
    this._forecastBox.destroy_all_children()

    for (const day of this._dailyForecast(unit)) {
      const column = layout({
        vertical: true,
        spacing: 2,
        x_expand: true,
        x_align: Clutter.ActorAlign.CENTER,
      })
      column.add_child(
        new St.Icon({
          icon_name: day.icon,
          icon_size: 24,
          style_class: 'system-status-icon',
        }),
      )
      column.add_child(makeTextLabel({ text: day.label }))
      column.add_child(
        makeTextLabel({
          text: `${Math.round(day.max)}° / ${Math.round(day.min)}°`,
          dim: true,
        }),
      )
      this._forecastBox.add_child(column)
    }
  }

  _cycleDescription(text) {
    const token = ++this._descriptionToken
    this._temperature.text = text

    this.runOnce(DESCRIPTION_SECONDS * 1000, () => {
      if (token !== this._descriptionToken) return
      if (this._state === 'ready' && this._info)
        this._temperature.text = this._info.get_temp_summary() ?? '—'
    })
  }

  onMenuOpen() {
    if (this._state === 'ready' && this._info?.is_valid()) return
    this._refresh()
  }
}
