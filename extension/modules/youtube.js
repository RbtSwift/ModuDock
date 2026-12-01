/*
 * ModuDock — YouTube Data API v3 para o player.
 *
 * A chave é do usuário e opcional: vazia, nada aqui é chamado e o player segue
 * exatamente como antes. Com chave e um vídeo do YouTube tocando, o popover
 * mostra o canal, o ano e o pôster do vídeo.
 *
 * Sem widgets de propósito: as Preferências importam este arquivo para o botão
 * "Verificar" da chave, e o Shell para o popover do player.
 */

import { http, queryString } from './httpClient.js'

const API = 'https://www.googleapis.com/youtube/v3'
/* Vídeo público fixo, só para o botão "Verificar" gastar 1 unidade de cota. */
const TEST_VIDEO_ID = 'dQw4w9WgXcQ'
const REQUEST_TTL_SECONDS = 6 * 3600

/* Marcas de que o que está tocando veio do YouTube, não de um player local. */
const YOUTUBE_HINTS = ['youtube', 'youtu.be', 'piped', 'freetube', 'invidious']

export class YoutubeError extends Error {
  constructor(message) {
    super(message)
    this.name = 'YoutubeError'
  }
}

/** Detecta YouTube pelo título, álbum, nome do player ou URL do MPRIS. */
export function isYoutubeContext({ title = '', album = '', identity = '', url = '', artUrl = '' } = {}) {
  const context = [title, album, identity, url, artUrl]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()

  return YOUTUBE_HINTS.some((hint) => context.includes(hint))
}

/** ID de vídeo numa URL do YouTube, do youtu.be, de shorts ou de thumbnail. */
function videoIdFrom(...values) {
  for (const value of values) {
    const match = /(?:[?&]v=|youtu\.be\/|\/shorts\/|\/embed\/|\/live\/|\/vi\/)([\w-]{11})/.exec(
      String(value ?? ''),
    )
    if (match) return match[1]
  }

  return ''
}

/** Tira o " - YouTube" que navegadores põem no título da aba. */
export function cleanVideoTitle(title) {
  return String(title ?? '')
    .replace(/\s*[-–—|•·]\s*YouTube(?:\s+Music)?\s*$/i, '')
    .replace(/^YouTube(?:\s+Music)?\s*[-–—|•·]\s*/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

function normalize(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/** 1 = igual; 0,9 = um contém o outro; senão, palavras em comum. */
function similarity(query, candidate) {
  const left = normalize(query)
  const right = normalize(candidate)
  if (!left || !right) return 0
  if (left === right) return 1
  if (right.includes(left) || left.includes(right)) return 0.9

  const words = new Set(left.split(' ').filter((word) => word.length > 2))
  const other = new Set(right.split(' ').filter((word) => word.length > 2))
  if (!words.size || !other.size) return 0

  let common = 0
  for (const word of words) if (other.has(word)) common++
  return common / Math.max(words.size, other.size)
}

function yearOf(date) {
  const year = Number(String(date ?? '').slice(0, 4))
  return Number.isFinite(year) && year > 1900 ? year : 0
}

function detailOf(error) {
  const match = /respondeu \d{3}:\s*(.*)$/s.exec(String(error?.message ?? ''))
  if (!match) return ''

  const raw = match[1].replace(/\s+/g, ' ').trim()
  if (!raw) return ''

  try {
    const body = JSON.parse(raw)
    const message =
      body?.error?.message ??
      body?.error?.errors?.[0]?.reason ??
      ''
    if (message) return String(message).slice(0, 160)
  } catch {
    /* corpo cortado pelo cliente HTTP: tenta o campo direto */
  }

  const quoted = /"message"\s*:\s*"([^"]+)"/.exec(raw)
  return (quoted?.[1] ?? raw).slice(0, 160)
}

/** Mensagem em pt-BR para o erro do YouTube (usada pelo "Verificar"). */
export function describeYoutubeError(error) {
  if (error instanceof YoutubeError) return error.message

  const status = Number(error?.status ?? 0)
  const detail = detailOf(error)
  const tail = detail ? ` Detalhe: ${detail}` : ''

  if (status === 400 || status === 401 || status === 403) {
    if (/quota/i.test(detail))
      return `A cota diária do YouTube Data API acabou (HTTP ${status}). Ela renova à meia-noite do horário do Pacífico.${tail}`

    if (/api.?key.?not.?valid|API_KEY_INVALID/i.test(detail))
      return `O YouTube recusou a chave (HTTP ${status}). Confira se ela é do YouTube Data API v3.${tail}`

    return `O YouTube recusou a consulta (HTTP ${status}). Confira a chave e se o YouTube Data API v3 está ativado no projeto.${tail}`
  }

  if (status === 404)
    return `O YouTube não encontrou o vídeo ou o canal (HTTP 404).${tail}`

  if (status === 429)
    return `O YouTube limitou as consultas agora (HTTP 429). Tente de novo em alguns minutos.${tail}`

  if (status >= 500)
    return `O YouTube está fora do ar agora (HTTP ${status}). Tente de novo mais tarde.${tail}`

  return error?.message ?? 'Não foi possível falar com o YouTube.'
}

/* -------------------------------------------------------------- cliente */

export class YoutubeClient {
  constructor(apiKey = '') {
    this._key = String(apiKey ?? '').trim()
  }

  get configured() {
    return Boolean(this._key)
  }

  _url(path, params = {}) {
    if (!this._key) throw new YoutubeError('Informe a chave do YouTube Data API v3.')

    return `${API}${path}${queryString({
      key: this._key,
      hl: 'pt-BR',
      ...params,
    })}`
  }

  async _get(path, params = {}) {
    try {
      return await http.fetchJson(this._url(path, params), {
        ttl: REQUEST_TTL_SECONDS,
      })
    } catch (error) {
      throw new YoutubeError(describeYoutubeError(error))
    }
  }

  /** Consulta mínima que só uma chave válida responde (1 unidade de cota). */
  async validate() {
    const data = await this._get('/videos', {
      part: 'snippet',
      id: TEST_VIDEO_ID,
      fields: 'items(snippet/title)',
    })

    if (!data?.items?.length)
      throw new YoutubeError(
        'O YouTube respondeu, mas sem o vídeo de teste — confira se a chave é do YouTube Data API v3.',
      )

    return {
      message: `Chave válida — o YouTube respondeu (${data.items[0].snippet?.title ?? 'vídeo de teste'}).`,
    }
  }

  /**
   * Procura o vídeo que está tocando. Devolve `null` sem chave, sem contexto
   * de YouTube ou quando nenhum resultado parece ser o vídeo certo.
   */
  async lookup({ title = '', artist = '', album = '', identity = '', url = '', artUrl = '' } = {}) {
    if (!this._key) return null
    if (!isYoutubeContext({ title, album, identity, url, artUrl })) return null

    const query = cleanVideoTitle(title)
    const knownId = videoIdFrom(url, artUrl)

    // 1 unidade quando a URL (xesam:url) ou a arte já trazem o id do vídeo.
    if (knownId) {
      const data = await this._get('/videos', {
        part: 'snippet',
        id: knownId,
        fields:
          'items(id,snippet(title,channelTitle,publishedAt,thumbnails/high/url))',
      })

      const snippet = data?.items?.[0]?.snippet
      if (!snippet) return null

      return {
        kind: 'youtube',
        videoId: knownId,
        workName: snippet.title || query,
        channel: snippet.channelTitle || artist || '',
        year: yearOf(snippet.publishedAt),
        publishedAt: snippet.publishedAt || '',
        posterUrl:
          snippet.thumbnails?.high?.url ??
          `https://i.ytimg.com/vi/${knownId}/hqdefault.jpg`,
        url: `https://www.youtube.com/watch?v=${knownId}`,
      }
    }

    if (!query) return null

    // Sem URL, o único caminho é a busca, que custa 100 unidades por vídeo.
    const data = await this._get('/search', {
      part: 'snippet',
      type: 'video',
      maxResults: '5',
      q: query,
      safeSearch: 'none',
      fields:
        'items(id/videoId,snippet(title,channelTitle,publishedAt,thumbnails/high/url))',
    })

    const items = Array.isArray(data?.items) ? data.items : []
    const best = items
      .filter((item) => item?.id?.videoId)
      .map((item) => ({
        item,
        score: similarity(query, item.snippet?.title ?? ''),
      }))
      .sort((a, b) => b.score - a.score)[0]

    // Semelhança baixa é busca que trouxe outra coisa: melhor não inventar.
    if (!best || best.score < 0.55) return null

    const snippet = best.item.snippet ?? {}
    const videoId = best.item.id.videoId

    return {
      kind: 'youtube',
      videoId,
      workName: snippet.title || query,
      channel: snippet.channelTitle || artist || '',
      year: yearOf(snippet.publishedAt),
      publishedAt: snippet.publishedAt || '',
      posterUrl:
        snippet.thumbnails?.high?.url ??
        `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      url: `https://www.youtube.com/watch?v=${videoId}`,
    }
  }
}
