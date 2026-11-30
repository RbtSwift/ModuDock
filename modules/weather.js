/*
 * Pad2PS Dock (Beta) — Módulo 5: clima e previsão.
 *
 * A base não é mais o Weather O'Clock/GWeather do sistema: o libgweather
 * resolve "Itapevi" para o município vizinho (aparecia Barueri) e só conhece
 * as cidades da própria base. A referência agora é o SimpleWeather (Roman
 * Lefler, GPL-3.0-or-later, https://github.com/romanlefler/SimpleWeather):
 * provedores plugáveis e a cidade buscada no Nominatim (OpenStreetMap), então
 * o menu mostra exatamente o lugar digitado. O código aqui é próprio — o
 * Pad2PS é GPL-2.0-or-later e não incorpora fonte GPL-3; o que veio da
 * referência foi a arquitetura, não as linhas.
 *
 * Fontes: Open-Meteo (padrão, sem chave), OpenWeatherMap One Call 3.0 e
 * WeatherAPI.com (as duas com a chave de Preferências → Módulos Extras →
 * Clima). Nada depende do GWeather nem do app Clima do GNOME.
 */

import Clutter from 'gi://Clutter'
import GLib from 'gi://GLib'
import St from 'gi://St'

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { BaseModule, makeTextLabel, layout } from './baseModule.js'
import { formatError, http, queryString } from './httpClient.js'

const MODULE_NAME = 'Clima'
const MENU_WIDTH = 420
const FORECAST_DAYS = 5
const DESCRIPTION_SECONDS = 5
const REQUEST_TTL_SECONDS = 600
const GEOCODE_TTL_SECONDS = 24 * 3600
const GEOCODE_URL = 'https://nominatim.openstreetmap.org/search'

/* ---------------------------------------------------------- condições
 *
 * Os três provedores classificam o tempo de um jeito (código WMO, id do
 * OpenWeatherMap, código do WeatherAPI.com); tudo é traduzido para um punhado
 * de categorias com ícone symbolic do Adwaita e um texto em pt-BR.
 */

const CONDITION_TEXT = {
  clear: 'Céu limpo',
  few: 'Poucas nuvens',
  clouds: 'Nublado',
  overcast: 'Encoberto',
  fog: 'Neblina',
  drizzle: 'Garoa',
  showers: 'Pancadas de chuva',
  rain: 'Chuva',
  snow: 'Neve',
  storm: 'Tempestade',
}

const CONDITION_ICON = {
  clear: 'weather-clear-symbolic',
  few: 'weather-few-clouds-symbolic',
  clouds: 'weather-clouds-symbolic',
  overcast: 'weather-overcast-symbolic',
  fog: 'weather-fog-symbolic',
  drizzle: 'weather-showers-scattered-symbolic',
  showers: 'weather-showers-scattered-symbolic',
  rain: 'weather-showers-symbolic',
  snow: 'weather-snow-symbolic',
  storm: 'weather-storm-symbolic',
}

/* Só estes têm variante noturna na icon theme. */
const NIGHT_ICON = {
  'weather-clear-symbolic': 'weather-clear-night-symbolic',
  'weather-few-clouds-symbolic': 'weather-few-clouds-night-symbolic',
  'weather-clouds-symbolic': 'weather-clouds-night-symbolic',
}

function conditionFor(kind, isDay, text = null) {
  const icon = CONDITION_ICON[kind] ?? CONDITION_ICON.clouds
  return {
    condition: (text ?? '').trim() || CONDITION_TEXT[kind] || '',
    icon: isDay === false ? (NIGHT_ICON[icon] ?? icon) : icon,
  }
}

/** Código WMO do Open-Meteo. */
function wmoKind(code) {
  if (code === 0 || code === 1) return 'clear'
  if (code === 2) return 'few'
  if (code === 3) return 'overcast'
  if (code === 45 || code === 48) return 'fog'
  if (code >= 51 && code <= 55) return 'drizzle'
  if (code === 56 || code === 57) return 'rain'
  if (code === 61) return 'showers'
  if (code >= 62 && code <= 67) return 'rain'
  if (code >= 71 && code <= 77) return 'snow'
  if (code === 80) return 'showers'
  if (code === 81 || code === 82) return 'rain'
  if (code === 85 || code === 86) return 'snow'
  if (code >= 95) return 'storm'
  return 'clouds'
}

/** Id da condição do OpenWeatherMap. */
function owmKind(id) {
  if (id >= 200 && id < 300) return 'storm'
  if (id >= 300 && id < 400) return 'drizzle'
  if (id >= 500 && id < 600) return id === 500 || id === 520 ? 'showers' : 'rain'
  if (id >= 600 && id < 700) return 'snow'
  if (id >= 700 && id < 800) return id === 771 || id === 781 ? 'storm' : 'fog'
  if (id === 800) return 'clear'
  if (id === 801 || id === 802) return 'few'
  if (id === 803) return 'clouds'
  return 'overcast'
}

/** Código da condição do WeatherAPI.com. */
function weatherApiKind(code) {
  if (code === 1000) return 'clear'
  if (code === 1003) return 'few'
  if (code === 1006) return 'clouds'
  if (code === 1009) return 'overcast'
  if (code === 1030 || code === 1135 || code === 1147) return 'fog'
  if (code === 1087 || (code >= 1273 && code <= 1286)) return 'storm'
  if (code === 1114 || code === 1117) return 'snow'
  if (code >= 1066 && code <= 1072) return 'showers'
  if (code >= 1150 && code <= 1171) return code <= 1153 ? 'drizzle' : 'rain'
  if (code >= 1180 && code <= 1201) return code === 1180 || code === 1183 ? 'showers' : 'rain'
  if (code >= 1204 && code <= 1237) return 'snow'
  if (code >= 1240 && code <= 1246) return code === 1240 ? 'showers' : 'rain'
  if (code >= 1249 && code <= 1264) return code >= 1255 ? 'snow' : 'showers'
  if (code === 1063 || code === 1069) return 'showers'
  return 'clouds'
}

/* --------------------------------------------------------------- provedores */

function isImperial(unit) {
  return unit === 'imperial'
}

/* 503 e timeout acontecem no Open-Meteo; uma segunda tentativa resolve. */
function sleep(milliseconds) {
  return new Promise((resolve) => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, milliseconds, () => {
      resolve()
      return GLib.SOURCE_REMOVE
    })
  })
}

async function getJson(url, options) {
  try {
    return await http.fetchJson(url, options)
  } catch (error) {
    const transient = error?.status === 0 || error?.status === 429 || error?.status >= 500
    if (!transient) throw error
    await sleep(1500)
    return http.fetchJson(url, options)
  }
}

async function fetchOpenMeteo({ lat, lon, unit }) {
  const imperial = isImperial(unit)
  const url = `https://api.open-meteo.com/v1/forecast${queryString({
    latitude: lat.toFixed(4),
    longitude: lon.toFixed(4),
    current:
      'temperature_2m,apparent_temperature,relative_humidity_2m,pressure_msl,' +
      'wind_speed_10m,wind_direction_10m,weather_code,is_day',
    daily: 'weather_code,temperature_2m_min,temperature_2m_max',
    forecast_days: FORECAST_DAYS,
    timezone: 'auto',
    temperature_unit: imperial ? 'fahrenheit' : 'celsius',
    wind_speed_unit: 'kmh',
  })}`

  const data = await getJson(url, { ttl: REQUEST_TTL_SECONDS })
  const current = data?.current
  if (!current) throw new Error('O Open-Meteo não devolveu os dados atuais.')

  const daily = data.daily ?? {}
  const forecast = (daily.time ?? []).map((date, index) => ({
    date: new Date(`${date}T12:00:00`),
    ...conditionFor(
      wmoKind(daily.weather_code?.[index]),
      true,
      null,
    ),
    min: daily.temperature_2m_min?.[index],
    max: daily.temperature_2m_max?.[index],
  }))

  return {
    ...conditionFor(wmoKind(current.weather_code), current.is_day !== 0),
    temperature: current.temperature_2m,
    feelsLike: current.apparent_temperature,
    humidity: current.relative_humidity_2m,
    pressure: current.pressure_msl,
    wind: { speed: current.wind_speed_10m, degrees: current.wind_direction_10m },
    updatedAt: null,
    forecast: forecast.slice(0, FORECAST_DAYS),
  }
}

async function fetchOpenWeatherMap({ lat, lon, unit, key }) {
  if (!key) throw new Error('Informe a chave do OpenWeatherMap.')

  const imperial = isImperial(unit)
  const url = `https://api.openweathermap.org/data/3.0/onecall${queryString({
    lat: lat.toFixed(4),
    lon: lon.toFixed(4),
    appid: key,
    units: imperial ? 'imperial' : 'metric',
    lang: 'pt_br',
    exclude: 'minutely,hourly,alerts',
  })}`

  const data = await getJson(url, { ttl: REQUEST_TTL_SECONDS })
  const current = data?.current
  const weather = current?.weather?.[0]
  if (!weather) throw new Error('O OpenWeatherMap não devolveu os dados atuais.')

  const windSpeed = imperial ? current.wind_speed * 1.609344 : current.wind_speed * 3.6

  const forecast = (data.daily ?? []).slice(0, FORECAST_DAYS).map((day) => {
    const daily = day.weather?.[0] ?? {}
    return {
      date: new Date((day.dt ?? 0) * 1000),
      ...conditionFor(owmKind(daily.id), true, daily.description),
      min: day.temp?.min,
      max: day.temp?.max,
    }
  })

  return {
    ...conditionFor(owmKind(weather.id), !String(weather.icon ?? '').endsWith('n'), weather.description),
    temperature: current.temp,
    feelsLike: current.feels_like,
    humidity: current.humidity,
    pressure: current.pressure,
    wind: { speed: windSpeed, degrees: current.wind_deg },
    updatedAt: current.dt ? GLib.DateTime.new_from_unix_local(current.dt) : null,
    forecast,
  }
}

async function fetchWeatherApi({ lat, lon, unit, key }) {
  if (!key) throw new Error('Informe a chave do WeatherAPI.com.')

  const imperial = isImperial(unit)
  const request = (days) =>
    getJson(
      `https://api.weatherapi.com/v1/forecast.json${queryString({
        key,
        q: `${lat.toFixed(4)},${lon.toFixed(4)}`,
        days,
        aqi: 'no',
        alerts: 'no',
        lang: 'pt',
      })}`,
      { ttl: REQUEST_TTL_SECONDS },
    )

  let data
  try {
    data = await request(FORECAST_DAYS)
  } catch (error) {
    // O plano gratuito do WeatherAPI.com só entrega 3 dias; o pago, 5.
    if (error?.status !== 400) throw error
    data = await request(3)
  }

  const current = data?.current
  if (!current?.condition) throw new Error('O WeatherAPI.com não devolveu os dados atuais.')

  const temp = (entry, field) => (imperial ? entry?.[`${field}_f`] : entry?.[`${field}_c`])

  const forecast = (data.forecast?.forecastday ?? []).slice(0, FORECAST_DAYS).map((day) => ({
    date: new Date(`${day.date}T12:00:00`),
    ...conditionFor(weatherApiKind(day.day?.condition?.code), true, day.day?.condition?.text),
    min: temp(day.day, 'mintemp'),
    max: temp(day.day, 'maxtemp'),
  }))

  return {
    ...conditionFor(weatherApiKind(current.condition.code), current.is_day !== 0, current.condition.text),
    temperature: temp(current, 'temp'),
    feelsLike: temp(current, 'feelslike'),
    humidity: current.humidity,
    pressure: current.pressure_mb,
    wind: {
      speed: imperial ? current.wind_mph * 1.609344 : current.wind_kph,
      degrees: current.wind_degree,
    },
    updatedAt: current.last_updated_epoch
      ? GLib.DateTime.new_from_unix_local(current.last_updated_epoch)
      : null,
    forecast,
  }
}

const PROVIDERS = {
  openmeteo: {
    label: 'Open-Meteo',
    attribution: 'Dados: Open-Meteo.com (CC BY 4.0)',
    needsKey: false,
    fetch: fetchOpenMeteo,
  },
  openweathermap: {
    label: 'OpenWeatherMap',
    attribution: 'Dados: OpenWeatherMap One Call 3.0',
    needsKey: true,
    fetch: fetchOpenWeatherMap,
  },
  weatherapi: {
    label: 'WeatherAPI.com',
    attribution: 'Dados: WeatherAPI.com',
    needsKey: true,
    fetch: fetchWeatherApi,
  },
}

/* ------------------------------------------------------------------- local */

const CITY_FIELDS = [
  'city',
  'town',
  'village',
  'hamlet',
  'municipality',
  'city_district',
  'county',
]

/**
 * Nome curto do resultado do Nominatim ("Itapevi · SP").
 *
 * É o ponto central da troca de base: o nome exibido vem do lugar pesquisado,
 * não do município que alguma base de dados acha mais próximo.
 */
function placeLabel(result, fallback) {
  const address = result.address ?? {}
  const city = CITY_FIELDS.map((key) => address[key]).find(Boolean) ?? result.name ?? fallback
  const iso = String(address['ISO3166-2-lvl4'] ?? address['ISO3166-2-lvl6'] ?? '')
  const state = address.state_code || (iso.includes('-') ? iso.split('-').pop() : '') || address.state || ''

  return state && state !== city ? `${city} · ${state}` : city
}

const COMPASS = ['N', 'NE', 'L', 'SE', 'S', 'SO', 'O', 'NO']

function compass(degrees) {
  if (!Number.isFinite(degrees)) return ''
  const index = Math.round((((degrees % 360) + 360) % 360) / 45) % 8
  return ` ${COMPASS[index]}`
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
    this._data = null
    this._place = null
    this._error = ''
    this._requestId = 0
    this._descriptionToken = 0

    this._buildButton()
    this._buildMenu()
    this.attachButton(this._button)

    this._settings.connectObject(
      'changed::weather-provider', () => this._reload(),
      'changed::weather-api-key', () => this._reload(),
      'changed::weather-city', () => this._reload(),
      'changed::weather-use-coords', () => this._reload(),
      'changed::weather-lat', () => this._reload(),
      'changed::weather-lon', () => this._reload(),
      'changed::weather-unit', () => this._reload(),
      'changed::weather-refresh-minutes', () => this._restartTimer(),
      this,
    )

    this._reload()
    this._restartTimer()
  }

  destroy() {
    this._requestId++
    this._settings.disconnectObject(this)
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
    const { menu, manager } = this.makeMenu(this._button, { width: MENU_WIDTH })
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
    refreshItem.connect('activate', () => this._reload())
    menu.addMenuItem(refreshItem)

    this._renderStatus()
  }

  /* -------------------------------------------------------------- local */

  _providerId() {
    const id = this._settings.get_string('weather-provider')
    return PROVIDERS[id] ? id : 'openmeteo'
  }

  /**
   * Cidade → coordenadas + nome de exibição.
   *
   * O Nominatim é consultado com o texto digitado e com Accept-Language pt-BR;
   * um cache de 24 h evita repetir a busca a cada atualização. Coordenadas
   * digitadas ("-23.55, -46.93") passam direto, e a chave `weather-use-coords`
   * ignora a busca e usa latitude/longitude salvas.
   */
  async _resolvePlace() {
    const city = this._settings.get_string('weather-city').trim()

    if (this._settings.get_boolean('weather-use-coords')) {
      const lat = this._settings.get_double('weather-lat')
      const lon = this._settings.get_double('weather-lon')
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
      return { lat, lon, name: city || `${lat.toFixed(2)}, ${lon.toFixed(2)}` }
    }

    if (!city) return null

    const typedCoords = /^(-?\d+(?:[.,]\d+)?)\s*[,;]\s*(-?\d+(?:[.,]\d+)?)$/.exec(city)
    if (typedCoords) {
      const lat = Number(typedCoords[1].replace(',', '.'))
      const lon = Number(typedCoords[2].replace(',', '.'))
      return { lat, lon, name: `${lat.toFixed(2)}, ${lon.toFixed(2)}` }
    }

    const url = `${GEOCODE_URL}${queryString({
      q: city,
      format: 'jsonv2',
      addressdetails: 1,
      limit: 1,
    })}`

    const results = await getJson(url, {
      ttl: GEOCODE_TTL_SECONDS,
      headers: { 'Accept-Language': 'pt-BR, pt;q=0.9' },
    })

    const best = Array.isArray(results) ? results[0] : null
    const lat = Number(best?.lat)
    const lon = Number(best?.lon)
    if (!best || !Number.isFinite(lat) || !Number.isFinite(lon)) return null

    return { lat, lon, name: placeLabel(best, city) }
  }

  /* -------------------------------------------------------------- dados */

  _reload() {
    const token = ++this._requestId
    this._data = null
    this._error = ''
    this._state = 'loading'
    this._renderStatus()
    this._load(token)
  }

  async _load(token) {
    const provider = PROVIDERS[this._providerId()]
    const key = this._settings.get_string('weather-api-key').trim()

    if (provider.needsKey && !key) {
      if (token !== this._requestId) return
      this._state = 'nokey'
      this._renderStatus()
      return
    }

    try {
      const place = await this._resolvePlace()
      if (token !== this._requestId) return

      if (!place) {
        this._state = 'nolocation'
        this._renderStatus()
        return
      }

      const data = await provider.fetch({
        lat: place.lat,
        lon: place.lon,
        unit: this._settings.get_string('weather-unit'),
        key,
      })
      if (token !== this._requestId) return

      this._place = place
      this._data = { ...data, fetchedAt: GLib.DateTime.new_now_local() }
      this._state = 'ready'
      this._render()
    } catch (error) {
      if (token !== this._requestId) return
      this._error = formatError(error)
      this._state = error?.status >= 400 ? 'error' : 'offline'
      this._renderStatus()
    }
  }

  _restartTimer() {
    this.stopTimers()
    const minutes = Math.max(5, this._settings.get_int('weather-refresh-minutes'))
    this.runInterval(minutes * 60, () => this._reload(), { immediate: false })
  }

  /* ------------------------------------------------------------- estados */

  _renderStatus() {
    if (!this._statusBox) return
    this._statusBox.destroy_all_children()

    const messages = {
      loading: 'Carregando…',
      nolocation: 'Cidade não encontrada. Ajuste em Preferências → Módulos Extras → Clima.',
      nokey: 'Informe a chave da API em Preferências → Módulos Extras → Clima.',
      offline: 'Sem conexão com o serviço de clima.',
      error: 'O serviço de clima recusou a consulta.',
    }

    if (this._state !== 'ready') {
      this._statusBox.add_child(
        makeTextLabel({ text: messages[this._state] ?? '', dim: true, wrap: true }),
      )

      if (this._error && (this._state === 'error' || this._state === 'offline')) {
        this._statusBox.add_child(
          makeTextLabel({ text: this._error, dim: true, wrap: true }),
        )
      }

      this._icon.icon_name = 'weather-few-clouds-symbolic'
      this._bigIcon.icon_name = 'weather-few-clouds-symbolic'
      this._temperature.text = '—'
      this._cityLabel.text = MODULE_NAME
      this._conditionLabel.text = ''
      this._detailsLabel.text = ''
      this._forecastBox.destroy_all_children()
      return
    }

    const provider = PROVIDERS[this._providerId()]
    const stamp = this._data?.updatedAt ?? this._data?.fetchedAt
    const time = stamp ? stamp.format('%H:%M') : null

    this._statusBox.add_child(
      makeTextLabel({
        text: [
          time ? `Atualizado às ${time}` : null,
          this._place?.name ?? '',
          provider.label,
        ]
          .filter(Boolean)
          .join(' · '),
        dim: true,
        wrap: true,
      }),
    )
    this._statusBox.add_child(
      makeTextLabel({ text: provider.attribution, dim: true, wrap: true }),
    )
  }

  /* -------------------------------------------------------------- render */

  _render() {
    const data = this._data
    if (!data) {
      this._renderStatus()
      return
    }

    const unit = this._settings.get_string('weather-unit')

    this._icon.icon_name = data.icon
    this._bigIcon.icon_name = data.icon
    this._cityLabel.text = `${MODULE_NAME} · ${this._place?.name ?? ''}`.trim()
    this._conditionLabel.text = data.condition ?? ''
    this._detailsLabel.text = this._details(data, unit)

    this._renderForecast(data.forecast ?? [], unit)
    this._renderStatus()

    this._temperature.text = `${Math.round(data.temperature)}°`
    if (data.condition) this._cycleDescription(data.condition)
  }

  _details(data, unit) {
    const metric = !isImperial(unit)
    const parts = []

    if (Number.isFinite(data.feelsLike)) parts.push(`Sensação ${Math.round(data.feelsLike)}°`)
    if (Number.isFinite(data.humidity)) parts.push(`Umidade ${Math.round(data.humidity)}%`)
    if (Number.isFinite(data.wind?.speed)) {
      const speed = metric ? data.wind.speed : data.wind.speed / 1.609344
      parts.push(`Vento ${Math.round(speed)} ${metric ? 'km/h' : 'mph'}${compass(data.wind.degrees)}`)
    }
    if (Number.isFinite(data.pressure)) parts.push(`${Math.round(data.pressure)} hPa`)

    return parts.join(' · ')
  }

  _renderForecast(forecast, unit) {
    this._forecastBox.destroy_all_children()

    for (const [index, day] of forecast.entries()) {
      if (!(day.date instanceof Date) || Number.isNaN(day.date.getTime())) continue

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
      column.add_child(makeTextLabel({ text: weekdayLabel(day.date, index) }))
      column.add_child(
        makeTextLabel({
          text: `${Math.round(day.max)}° / ${Math.round(day.min)}°`,
          dim: true,
        }),
      )
      this._forecastBox.add_child(column)
    }
  }

  /** Condição no lugar da temperatura por alguns segundos após atualizar. */
  _cycleDescription(text) {
    const token = ++this._descriptionToken
    this._temperature.text = text

    this.runOnce(DESCRIPTION_SECONDS * 1000, () => {
      if (token !== this._descriptionToken) return
      if (this._state === 'ready' && this._data)
        this._temperature.text = `${Math.round(this._data.temperature)}°`
    })
  }

  onMenuOpen() {
    if (this._state !== 'ready') this._reload()
  }
}
