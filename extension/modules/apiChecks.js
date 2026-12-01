/*
 * ModuDock — "Verificar" das chaves de API nas Preferências.
 *
 * Cada módulo que aceita chave tem um botão que faz uma consulta mínima no
 * serviço e responde em pt-BR: deu certo (o serviço aceitou) ou o motivo da
 * recusa — status HTTP e a mensagem que a própria API devolveu, quando há.
 *
 * As chaves vêm do Gio.Settings, então este arquivo roda só nas Preferências
 * (processo GTK), igual ao aiProviders.testConnection.
 */

import { formatError, http, queryString } from './httpClient.js'
import { describeTmdbError, TmdbClient } from './tmdb.js'
import { describeYoutubeError, YoutubeClient } from './youtube.js'

const TWITCH_TOKEN_URL = 'https://id.twitch.tv/oauth2/token'
const TWITCH_API = 'https://api.twitch.tv/helix'
const YOUTUBE_API = 'https://www.googleapis.com/youtube/v3'

/** A mensagem que a API devolveu depois do status, quando existe. */
function detailOf(error) {
  const match = /respondeu \d{3}:\s*(.*)$/s.exec(String(error?.message ?? ''))
  if (!match) return ''

  const raw = match[1].replace(/\s+/g, ' ').trim()
  if (!raw) return ''

  try {
    const body = JSON.parse(raw)
    const message =
      body?.error?.message ??
      body?.message ??
      body?.status_message ??
      body?.errors?.[0]?.message ??
      body?.errors?.[0]?.reason ??
      ''
    if (message) return String(message).slice(0, 160)
  } catch {
    /* corpo cortado pelo limite do cliente HTTP: tenta o campo direto */
  }

  const quoted = /"(?:message|reason)"\s*:\s*"([^"]+)"/.exec(raw)
  if (quoted) return quoted[1].slice(0, 160)

  return raw.slice(0, 160)
}

/** Frase de erro com o serviço, a chave e o motivo que deu para ler. */
function explain(
  error,
  {
    service,
    invalid = [401, 403],
    what = 'a chave',
    hint = 'Confira se copiou a chave completa e correta.',
  },
) {
  const status = Number(error?.status ?? 0)
  const detail = detailOf(error)
  const tail = detail ? ` Detalhe: ${detail}` : ''

  if (invalid.includes(status))
    return `O ${service} recusou ${what} (HTTP ${status}). ${hint}${tail}`

  if (status === 429)
    return `O ${service} limitou as consultas agora (HTTP 429). Tente de novo em alguns minutos.${tail}`

  if (status === 404)
    return `O ${service} respondeu que o endereço não existe (HTTP 404).${tail}`

  if (status >= 500)
    return `O ${service} está fora do ar agora (HTTP ${status}). Tente de novo mais tarde.${tail}`

  return formatError(error)
}

function requireKey(key, service) {
  if (!key) throw new Error(`Informe a chave do ${service} no campo acima.`)
  return key
}

/* --------------------------------------------------------------- TMDB */

async function checkTmdb(settings) {
  const key = settings.get_string('music-tmdb-key').trim()
  if (!key) throw new Error('Informe a chave da API do TMDB (v3) no campo acima.')

  try {
    return await new TmdbClient(key).validate()
  } catch (error) {
    throw new Error(describeTmdbError(error))
  }
}

/* -------------------------------------------------------------- clima */

async function checkWeather(settings) {
  const provider = settings.get_string('weather-provider')
  const key = settings.get_string('weather-api-key').trim()
  const lat = settings.get_double('weather-lat').toFixed(4)
  const lon = settings.get_double('weather-lon').toFixed(4)

  if (provider === 'openweathermap') {
    requireKey(key, 'OpenWeatherMap')

    try {
      const data = await http.fetchJson(
        `https://api.openweathermap.org/data/2.5/weather${queryString({
          lat,
          lon,
          appid: key,
          units: 'metric',
          lang: 'pt_br',
        })}`,
        { ttl: 0 },
      )

      if (!data?.main)
        throw new Error('O OpenWeatherMap respondeu, mas sem os dados do clima.')

      return {
        message: `Chave válida — OpenWeatherMap respondeu ${Math.round(data.main.temp)} °C para ${data.name ?? 'as coordenadas salvas'}.`,
      }
    } catch (error) {
      throw new Error(explain(error, { service: 'OpenWeatherMap' }))
    }
  }

  if (provider === 'weatherapi') {
    requireKey(key, 'WeatherAPI.com')

    try {
      const data = await http.fetchJson(
        `https://api.weatherapi.com/v1/current.json${queryString({
          key,
          q: `${lat},${lon}`,
          aqi: 'no',
          lang: 'pt',
        })}`,
        { ttl: 0 },
      )

      if (!data?.current)
        throw new Error('O WeatherAPI.com respondeu, mas sem os dados atuais.')

      return {
        message: `Chave válida — WeatherAPI.com respondeu ${Math.round(data.current.temp_c)} °C para ${data.location?.name ?? 'as coordenadas salvas'}.`,
      }
    } catch (error) {
      throw new Error(explain(error, { service: 'WeatherAPI.com' }))
    }
  }

  try {
    await http.fetchJson(
      `https://api.open-meteo.com/v1/forecast${queryString({
        latitude: lat,
        longitude: lon,
        current: 'temperature_2m',
      })}`,
      { ttl: 0 },
    )

    return {
      message: 'O provedor escolhido é o Open-Meteo: ele não usa chave e respondeu normalmente.',
    }
  } catch (error) {
    throw new Error(`Sem resposta do Open-Meteo. ${formatError(error)}`)
  }
}

/* ------------------------------------------------------------- cotações */

async function checkCoingecko(settings) {
  const key = settings.get_string('finance-coingecko-key').trim()
  if (!key)
    throw new Error(
      'Informe a Demo API Key do CoinGecko no campo acima (as cotações em si não precisam dela).',
    )

  try {
    const data = await http.fetchJson(
      `https://api.coingecko.com/api/v3/simple/price${queryString({
        ids: 'bitcoin',
        vs_currencies: 'usd',
      })}`,
      { headers: { 'x-cg-demo-api-key': key }, ttl: 0 },
    )

    if (!data?.bitcoin?.usd)
      throw new Error('O CoinGecko respondeu, mas sem o preço de teste.')

    return {
      message: `Chave válida — o CoinGecko respondeu (BTC a US$ ${data.bitcoin.usd}).`,
    }
  } catch (error) {
    throw new Error(explain(error, { service: 'CoinGecko' }))
  }
}

async function checkAlphaVantage(settings) {
  const key = settings.get_string('finance-alphavantage-key').trim()
  requireKey(key, 'Alpha Vantage')

  try {
    const data = await http.fetchJson(
      `https://www.alphavantage.co/query${queryString({
        function: 'GLOBAL_QUOTE',
        symbol: 'IBM',
        apikey: key,
      })}`,
      { ttl: 0 },
    )

    // A Alpha Vantage devolve HTTP 200 até para chave inválida; o motivo vem
    // em "Error Message" ou em "Information" (limite diário do plano grátis).
    const error = data?.['Error Message']
    if (error) throw new Error(`A Alpha Vantage recusou a chave: ${error}`)

    const info = data?.['Information']
    if (info) throw new Error(`A Alpha Vantage respondeu: ${info}`)

    const quote = data?.['Global Quote']
    if (!quote || Object.keys(quote).length === 0)
      throw new Error(
        'A Alpha Vantage respondeu, mas sem a cotação de teste (IBM) — a chave pode estar no limite diário.',
      )

    return {
      message: `Chave válida — a Alpha Vantage devolveu a cotação de teste (IBM a US$ ${quote['05. price'] ?? '?'}).`,
    }
  } catch (error) {
    throw new Error(explain(error, { service: 'Alpha Vantage' }))
  }
}

/* ---------------------------------------------------------------- lives */

async function checkTwitch(settings) {
  const clientId = settings.get_string('live-twitch-client-id').trim()
  if (!clientId)
    throw new Error('Informe o Client ID da Twitch no campo acima.')

  const secret = settings.get_string('live-twitch-client-secret').trim()

  if (!secret) {
    const token = settings.get_string('live-twitch-token').trim()
    if (!token)
      throw new Error(
        'Informe o Client Secret da Twitch (o módulo gera o token com ele) ou um Access Token já válido.',
      )

    try {
      const data = await http.fetchJson(`${TWITCH_API}/users`, {
        headers: { 'Client-Id': clientId, Authorization: `Bearer ${token}` },
        ttl: 0,
      })

      return {
        message: `Access Token válido — a Helix respondeu${data?.data?.[0]?.display_name ? ` (${data.data[0].display_name})` : ''}.`,
      }
    } catch (error) {
      throw new Error(
        explain(error, {
          service: 'Twitch',
          what: 'o Access Token',
          hint: 'Confira se o token é da Helix e ainda está válido.',
        }),
      )
    }
  }

  try {
    const body = [
      `client_id=${encodeURIComponent(clientId)}`,
      `client_secret=${encodeURIComponent(secret)}`,
      'grant_type=client_credentials',
    ].join('&')

    const data = await http.fetchJson(TWITCH_TOKEN_URL, {
      method: 'POST',
      body,
      contentType: 'application/x-www-form-urlencoded',
      ttl: 0,
    })

    if (!data?.access_token)
      throw new Error('A Twitch não devolveu um token — confira o Client ID e o Client Secret.')

    return {
      message: 'Credenciais válidas — a Twitch emitiu um token de aplicativo.',
    }
  } catch (error) {
    throw new Error(
      explain(error, {
        service: 'Twitch',
        invalid: [400, 401, 403],
        what: 'as credenciais',
        hint: 'Confira o Client ID e o Client Secret.',
      }),
    )
  }
}

async function checkYouTube(settings) {
  const key = settings.get_string('live-youtube-key').trim()
  requireKey(key, 'YouTube')

  try {
    const data = await http.fetchJson(
      `${YOUTUBE_API}/videos${queryString({
        part: 'id',
        chart: 'mostPopular',
        maxResults: 1,
        key,
      })}`,
      { ttl: 0 },
    )

    if (!Array.isArray(data?.items))
      throw new Error('O YouTube respondeu, mas sem a lista de teste.')

    return {
      message: 'Chave válida — o YouTube Data API respondeu à consulta de teste.',
    }
  } catch (error) {
    throw new Error(
      explain(error, { service: 'YouTube', invalid: [400, 401, 403] }),
    )
  }
}

async function checkYoutubePlayer(settings) {
  const key = settings.get_string('music-youtube-key').trim()
  if (!key) throw new Error('Informe a chave do YouTube Data API v3 no campo acima.')

  try {
    return await new YoutubeClient(key).validate()
  } catch (error) {
    throw new Error(describeYoutubeError(error))
  }
}

/* ------------------------------------------------------------------ QR */

async function checkQr(settings) {
  const service = settings.get_string('qr-service')
  const key = settings.get_string('qr-api-key').trim()

  if (service === 'bitly') {
    requireKey(key, 'Bitly')

    try {
      const data = await http.fetchJson('https://api-ssl.bitly.com/v4/user', {
        headers: { Authorization: `Bearer ${key}` },
        ttl: 0,
      })

      return {
        message: `Token válido — o Bitly reconheceu ${data?.name || data?.login || 'a conta'}.`,
      }
    } catch (error) {
      throw new Error(explain(error, { service: 'Bitly' }))
    }
  }

  if (service === 'dub') {
    requireKey(key, 'Dub.co')

    try {
      await http.fetchJson('https://api.dub.co/links?limit=1', {
        headers: { Authorization: `Bearer ${key}` },
        ttl: 0,
      })

      return { message: 'Chave válida — o Dub.co respondeu à consulta de teste.' }
    } catch (error) {
      throw new Error(explain(error, { service: 'Dub.co' }))
    }
  }

  if (service === 'tinyurl') {
    try {
      await http.fetchText('https://tinyurl.com/api-create.php?url=https://example.com', {
        ttl: 0,
      })
      return { message: 'O serviço escolhido é o TinyURL: ele não usa chave e respondeu normalmente.' }
    } catch (error) {
      throw new Error(`Sem resposta do TinyURL. ${formatError(error)}`)
    }
  }

  try {
    await http.fetchText(
      'https://is.gd/create.php?format=simple&url=https://example.com',
      { ttl: 0 },
    )
    return { message: 'O serviço escolhido é o is.gd: ele não usa chave e respondeu normalmente.' }
  } catch (error) {
    throw new Error(`Sem resposta do is.gd. ${formatError(error)}`)
  }
}

/* ------------------------------------------------------------- despacho */

const CHECKS = {
  tmdb: checkTmdb,
  weather: checkWeather,
  coingecko: checkCoingecko,
  alphavantage: checkAlphaVantage,
  twitch: checkTwitch,
  youtube: checkYouTube,
  youtubePlayer: checkYoutubePlayer,
  qr: checkQr,
}

/**
 * Roda a verificação do tipo pedido (a mesma etiqueta `check` das linhas das
 * Preferências) e devolve `{ message }` ou lança um Error já em pt-BR.
 */
export async function runApiCheck(kind, settings) {
  const check = CHECKS[kind]
  if (!check) throw new Error('Verificação de API desconhecida.')
  return check(settings)
}
