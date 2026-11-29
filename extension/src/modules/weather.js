/*
 * Pad2PS Dock (Beta) — Módulo 5: clima e previsão.
 *
 * Ícone symbolic + temperatura na barra; no popover, condição atual, sensação,
 * umidade, vento e os próximos 5 dias. Suporta OpenWeatherMap e WeatherAPI.
 */

import Clutter from 'gi://Clutter'
import St from 'gi://St'

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { BaseModule, makeTextLabel,
  layout,
} from './baseModule.js'
import { formatError, http, queryString } from './httpClient.js'

/* Mapeia o código de condição para um ícone symbolic do tema. */
function weatherIcon(code, isNight = false) {
  const value = String(code ?? '')
  const numeric = Number.parseInt(value, 10)

  if (Number.isFinite(numeric) || /^\d+$/.test(value)) {
    if (numeric >= 200 && numeric < 300) return 'weather-storm-symbolic'
    if (numeric >= 300 && numeric < 500) return 'weather-showers-symbolic'
    if (numeric >= 500 && numeric < 600) return 'weather-showers-symbolic'
    if (numeric >= 600 && numeric < 700) return 'weather-snow-symbolic'
    if (numeric >= 700 && numeric < 800) return 'weather-fog-symbolic'
    if (numeric === 800) return isNight ? 'weather-clear-night-symbolic' : 'weather-clear-symbolic'
    if (numeric > 800) return 'weather-overcast-symbolic'
  }

  const text = value.toLowerCase()
  if (text.includes('thunder') || text.includes('storm')) return 'weather-storm-symbolic'
  if (text.includes('rain') || text.includes('drizzle')) return 'weather-showers-symbolic'
  if (text.includes('snow') || text.includes('sleet') || text.includes('blizzard'))
    return 'weather-snow-symbolic'
  if (text.includes('fog') || text.includes('mist')) return 'weather-fog-symbolic'
  if (text.includes('cloud') || text.includes('overcast')) return 'weather-overcast-symbolic'
  if (text.includes('clear') || text.includes('sun')) return 'weather-clear-symbolic'
  return 'weather-few-clouds-symbolic'
}

export class WeatherModule extends BaseModule {
  static get moduleId() {
    return 'weather'
  }

  enable() {
    this._data = null
    this._error = ''

    this._buildButton()
    this._buildMenu()
    this.attachButton(this._button)

    this._restartTimer()
    this._settings.connectObject(
      'changed::weather-refresh-minutes',
      () => this._restartTimer(),
      'changed::weather-provider',
      () => this._refresh(),
      'changed::weather-city',
      () => this._refresh(),
      'changed::weather-unit',
      () => this._refresh(),
      'changed::weather-use-coords',
      () => this._refresh(),
      this,
    )
  }

  _restartTimer() {
    this.stopTimers()
    const minutes = this._settings.get_int('weather-refresh-minutes')
    this.runInterval(minutes * 60, () => this._refresh())
  }

  /* --------------------------------------------------------------- barra */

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

    this._headerItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    const header = layout({ spacing: 12, x_expand: true })

    this._bigIcon = new St.Icon({
      icon_name: 'weather-few-clouds-symbolic',
      icon_size: 48,
      style_class: 'system-status-icon',
    })
    header.add_child(this._bigIcon)

    const info = layout({ vertical: true, spacing: 2, x_expand: true })
    this._cityLabel = makeTextLabel({ text: '—', heading: true })
    this._conditionLabel = makeTextLabel({ text: '', dim: true, wrap: true })
    this._detailsLabel = makeTextLabel({ text: '', dim: true, wrap: true })
    info.add_child(this._cityLabel)
    info.add_child(this._conditionLabel)
    info.add_child(this._detailsLabel)
    header.add_child(info)

    this._headerItem.add_child(header)
    menu.addMenuItem(this._headerItem)

    menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem())

    this._forecastBox = layout({
      spacing: 4,
      x_expand: true,
      x_align: Clutter.ActorAlign.FILL,
    })
    const forecastItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    forecastItem.add_child(this._forecastBox)
    menu.addMenuItem(forecastItem)

    this._statusBox = layout({ x_expand: true })
    this._statusItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    this._statusItem.add_child(this._statusBox)
    menu.addMenuItem(this._statusItem)

    const refreshItem = new PopupMenu.PopupImageMenuItem('Atualizar agora', 'view-refresh-symbolic')
    refreshItem.connect('activate', () => this._refresh())
    menu.addMenuItem(refreshItem)

    this._renderStatus('Carregando…')
  }

  _renderStatus(message, iconName = null) {
    this._statusBox.destroy_all_children()
    if (iconName) this._statusBox.add_child(this.makeIcon(iconName, { size: 16 }))
    this._statusBox.add_child(
      makeTextLabel({ text: message, dim: true, wrap: true }),
    )
  }

  /* -------------------------------------------------------------- dados */

  async _refresh() {
    const apiKey = this._settings.get_string('weather-api-key')
    if (!apiKey) {
      this._renderStatus('Falta a chave da API. Preferências → Módulos Extras → Clima.', 'dialog-warning-symbolic')
      this._temperature.text = '—'
      return
    }

    this._renderStatus('Atualizando…')
    const result = await this.attempt(() => this._fetch(apiKey))

    if (!result.ok) {
      this._error = formatError(result.error)
      this._renderStatus(`Erro: ${this._error}`, 'dialog-error-symbolic')
      return
    }

    this._data = result.value
    this._render()
  }

  _unitParam() {
    return this._settings.get_string('weather-unit') === 'imperial' ? 'imperial' : 'metric'
  }

  _unitSuffix() {
    return this._unitParam() === 'imperial' ? '°F' : '°C'
  }

  async _fetch(apiKey) {
    const provider = this._settings.get_string('weather-provider')
    const useCoords = this._settings.get_boolean('weather-use-coords')
    const city = this._settings.get_string('weather-city')

    if (provider === 'weatherapi') {
      const query = useCoords
        ? `${this._settings.get_double('weather-lat')},${this._settings.get_double('weather-lon')}`
        : city
      const url =
        'https://api.weatherapi.com/v1/forecast.json' +
        queryString({ key: apiKey, q: query, days: 5, aqi: 'no', lang: 'pt' })
      const data = await http.fetchJson(url, { ttl: 600 })

      return {
        city: data.location?.name ?? city,
        condition: data.current?.condition?.text ?? '',
        code: data.current?.condition?.code,
        temperature: data.current?.temp_c ?? data.current?.temp_f,
        feelsLike: data.current?.feelslike_c ?? data.current?.feelslike_f,
        humidity: data.current?.humidity,
        wind: data.current?.wind_kph ?? data.current?.wind_mph,
        unit: this._unitSuffix(),
        windUnit: this._unitParam() === 'imperial' ? 'mph' : 'km/h',
        forecast: (data.forecast?.forecastday ?? []).map((day) => ({
          label: this._weekday(day.date),
          min: day.day?.mintemp_c ?? day.day?.mintemp_f,
          max: day.day?.maxtemp_c ?? day.day?.maxtemp_f,
          code: day.day?.condition?.code,
        })),
      }
    }

    const location = useCoords
      ? {
          lat: this._settings.get_double('weather-lat'),
          lon: this._settings.get_double('weather-lon'),
        }
      : { q: city }

    const current = await http.fetchJson(
      'https://api.openweathermap.org/data/2.5/weather' +
        queryString({ ...location, appid: apiKey, units: this._unitParam(), lang: 'pt_br' }),
      { ttl: 600 },
    )

    const forecast = await http.fetchJson(
      'https://api.openweathermap.org/data/2.5/forecast' +
        queryString({ ...location, appid: apiKey, units: this._unitParam(), lang: 'pt_br' }),
      { ttl: 900 },
    )

    const byDay = new Map()
    for (const entry of forecast.list ?? []) {
      const date = entry.dt_txt?.slice(0, 10)
      if (!date) continue
      const bucket = byDay.get(date) ?? { min: Infinity, max: -Infinity, code: entry.weather?.[0]?.id }
      bucket.min = Math.min(bucket.min, entry.main?.temp_min ?? bucket.min)
      bucket.max = Math.max(bucket.max, entry.main?.temp_max ?? bucket.max)
      byDay.set(date, bucket)
    }

    return {
      city: current.name ?? city,
      condition: current.weather?.[0]?.description ?? '',
      code: current.weather?.[0]?.id,
      temperature: current.main?.temp,
      feelsLike: current.main?.feels_like,
      humidity: current.main?.humidity,
      wind: Math.round((current.wind?.speed ?? 0) * 3.6),
      unit: this._unitSuffix(),
      windUnit: 'km/h',
      forecast: [...byDay.entries()].slice(0, 5).map(([date, bucket]) => ({
        label: this._weekday(date),
        min: bucket.min,
        max: bucket.max,
        code: bucket.code,
      })),
    }
  }

  _weekday(dateString) {
    const date = new Date(`${dateString}T12:00:00`)
    return date.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '')
  }

  _render() {
    const data = this._data
    if (!data) return

    const temperature = Math.round(data.temperature ?? 0)
    const iconName = weatherIcon(data.code)

    this._icon.icon_name = iconName
    this._bigIcon.icon_name = iconName
    this._temperature.text = `${temperature}${data.unit}`

    this._cityLabel.text = data.city
    this._conditionLabel.text = data.condition
    this._detailsLabel.text =
      `Sensação ${Math.round(data.feelsLike ?? temperature)}${data.unit} · ` +
      `Umidade ${Math.round(data.humidity ?? 0)}% · ` +
      `Vento ${Math.round(data.wind ?? 0)} ${data.windUnit}`

    this._forecastBox.destroy_all_children()
    for (const day of data.forecast ?? []) {
      const column = layout({
        vertical: true,
        spacing: 2,
        x_expand: true,
        x_align: Clutter.ActorAlign.CENTER,
      })
      column.add_child(
        new St.Icon({
          icon_name: weatherIcon(day.code),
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

    this._renderStatus(`Atualizado · ${data.city}`)
  }

  onMenuOpen() {
    if (!this._data) this._refresh()
  }
}
