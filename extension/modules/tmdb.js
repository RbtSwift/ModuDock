/*
 * ModuDock — cliente da API do TMDB (v3) para o player.
 *
 * A chave é do usuário e opcional: vazia, nada aqui é chamado e o player segue
 * exatamente como antes. Com chave, o player procura a obra que está tocando e
 * mostra pôster, nome da obra e temporada/episódio quando o título traz marcas
 * como "S02E05", "2x05" ou "Temporada 2, Episódio 5".
 *
 * Sem widgets de propósito: as Preferências importam este arquivo para o
 * botão "Verificar" da chave, e o Shell para o popover do player.
 */

import { http, queryString } from './httpClient.js'

const API = 'https://api.themoviedb.org/3'
const IMAGE_BASE = 'https://image.tmdb.org/t/p/w342'
const REQUEST_TTL_SECONDS = 6 * 3600

export class TmdbError extends Error {
  constructor(message) {
    super(message)
    this.name = 'TmdbError'
  }
}

/* ------------------------------------------------------------ temporada */

/*
 * Marcas de episódio, da mais explícita para a mais solta. O grupo `marker`
 * guarda o trecho exato que sai do título; `season`/`episode` são os números.
 */
const EPISODE_PATTERNS = [
  /(?:^|[^0-9a-z])(?<marker>s(?:eason)?\s*(?<season>\d{1,2})\s*[._· -]*e(?:p|pisode)?\s*(?<episode>\d{1,3}))(?![0-9])/i,
  /(?:^|[^0-9a-z])(?<marker>(?<season>\d{1,2})\s*[x×]\s*(?<episode>\d{1,3}))(?![0-9])/i,
  /(?:^|[^0-9a-z])(?<marker>(?:(?:temporada|season)\s*|t)(?<season>\d{1,2})\s*[,.:· -]*(?:epis[oó]dio|episode|ep|e)\s*(?<episode>\d{1,3}))(?![0-9])/i,
]

/** Tira sobras de separador que a marca de episódio deixa no título. */
function cleanTitle(text) {
  return String(text ?? '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s\-–—:·|]+/, '')
    .replace(/[\s\-–—:·|]+$/, '')
    .trim()
}

/**
 * Lê temporada e episódio de qualquer um dos textos (título, álbum…).
 * Devolve `{ season, episode, title, showHint }`: `title` já sem a marca,
 * `showHint` é o nome da série que vinha antes dela (pode ser vazio) e os
 * números são zero quando não há nada parecido com um episódio.
 */
export function parseEpisodeInfo(...values) {
  const texts = values
    .map((value) => String(value ?? '').trim())
    .filter((text) => text.length > 0)

  for (const pattern of EPISODE_PATTERNS) {
    for (const text of texts) {
      const match = pattern.exec(text)
      if (!match?.groups) continue

      const season = Number(match.groups.season)
      const episode = Number(match.groups.episode)
      if (!(season > 0) || !(episode > 0)) continue

      // O nome da série costuma vir antes da marca; "Ep - S02E05" (episódio
      // primeiro) cai no trecho depois dela.
      const marker = match.groups.marker
      const before = cleanTitle(text.slice(0, match.index))
      const after = cleanTitle(text.slice(match.index + marker.length))

      return { season, episode, title: before || after, showHint: before }
    }
  }

  return {
    season: 0,
    episode: 0,
    title: cleanTitle(texts[0] ?? ''),
    showHint: '',
  }
}

/* --------------------------------------------------------------- busca */

function normalize(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function yearOf(date) {
  const match = /^(\d{4})/.exec(String(date ?? ''))
  return match ? Number(match[1]) : 0
}

/** Separa um ano final do título, como "A Odisseia (2026)". */
function parseTitleYear(text) {
  const value = cleanTitle(text)
  const match = /^(.*?)\s*[([（]?((?:19|20)\d{2})[)\]）]?\s*$/.exec(value)
  if (!match?.[1]?.trim()) return { title: value, year: 0 }

  return { title: cleanTitle(match[1]), year: Number(match[2]) }
}

function posterUrl(path) {
  return path ? `${IMAGE_BASE}${path}` : ''
}

/** Título igual ao procurado; sem isso, um filme homônimo de outra coisa. */
function exactMatch(results, query, fields) {
  const wanted = normalize(query)
  if (!wanted) return null

  for (const result of results) {
    for (const field of fields) {
      if (normalize(result?.[field]) === wanted) return result
    }
  }
  return null
}

/** Detalhe do corpo do erro HTTP, quando o libsoup trouxe o JSON do TMDB. */
function detailOf(error) {
  const match = /respondeu \d{3}:\s*(.*)$/s.exec(String(error?.message ?? ''))
  if (!match) return ''

  try {
    const body = JSON.parse(match[1])
    const message = body?.status_message ?? body?.errors?.[0] ?? ''
    return String(message).replace(/\s+/g, ' ').slice(0, 140)
  } catch {
    return match[1].replace(/\s+/g, ' ').slice(0, 140)
  }
}

/** Mensagem em pt-BR para o erro do TMDB (usada pelo botão "Verificar"). */
export function describeTmdbError(error) {
  if (error instanceof TmdbError) return error.message

  const status = Number(error?.status ?? 0)
  const detail = detailOf(error)
  const tail = detail ? ` Detalhe: ${detail}` : ''

  if (status === 401)
    return `O TMDB recusou a chave (HTTP 401). Confira se copiou a chave da API (v3) inteira.${
      tail || ' Chaves v3 novas saem em themoviedb.org/settings/api.'
    }`

  if (status === 404)
    return `O TMDB não encontrou o que foi pedido (HTTP 404). Confira se a chave é da API v3.${tail}`

  if (status === 429)
    return `O TMDB limitou as consultas agora (HTTP 429). Tente de novo em alguns minutos.${tail}`

  if (status >= 500)
    return `O TMDB está fora do ar agora (HTTP ${status}). Tente de novo mais tarde.${tail}`

  return error?.message ?? 'Não foi possível falar com o TMDB.'
}

/* -------------------------------------------------------------- cliente */

export class TmdbClient {
  constructor(apiKey = '') {
    this._key = String(apiKey ?? '').trim()
  }

  get configured() {
    return Boolean(this._key)
  }

  _url(path, params = {}) {
    if (!this._key) throw new TmdbError('Informe a chave da API do TMDB (v3).')

    return `${API}${path}${queryString({
      api_key: this._key,
      language: 'pt-BR',
      ...params,
    })}`
  }

  async _get(path, params = {}) {
    try {
      return await http.fetchJson(this._url(path, params), {
        ttl: REQUEST_TTL_SECONDS,
      })
    } catch (error) {
      throw new TmdbError(describeTmdbError(error))
    }
  }

  /** Consulta mínima que só uma chave válida responde. */
  async validate() {
    const data = await this._get('/configuration')

    if (!data?.images?.base_url)
      throw new TmdbError(
        'O TMDB respondeu, mas sem a configuração esperada — confira se a chave é da API v3.',
      )

    return {
      message: `Chave válida — o TMDB respondeu (imagens em ${data.images.base_url}).`,
    }
  }

  /**
   * Procura o que está tocando. Devolve `null` quando não há uma obra clara:
   * uma música que só coincide de nome com um filme não vira pôster.
   */
  async lookup({ title, artist = '', album = '' }) {
    if (!this._key) return null

    const episode = parseEpisodeInfo(title, album)

    if (episode.season > 0 && episode.episode > 0) {
      // Sem o nome da série antes da marca, o artista do MPRIS costuma ser a
      // série; nesse caso só vale uma série de nome exatamente igual, para
      // uma música com "2x05" no título não virar pôster de série aleatória.
      const hint = episode.showHint || cleanTitle(artist)
      if (!hint) return null

      return this._lookupEpisode(hint, episode, Boolean(episode.showHint))
    }

    const parsed = parseTitleYear(episode.title || cleanTitle(title))
    const query = parsed.title
    if (!query) return null

    return this._lookupWork(query, parsed.year)
  }

  async _lookupEpisode(query, { season, episode }, allowFirst) {
    const data = await this._get('/search/tv', {
      query,
      include_adult: 'false',
    })

    const results = Array.isArray(data?.results) ? data.results : []
    // O título do player pode ser só o nome do episódio; aí a busca foi feita
    // com o nome do programa e o primeiro resultado é aceitável.
    const show =
      exactMatch(results, query, ['name', 'original_name']) ??
      (allowFirst ? results[0] : null)
    if (!show?.id) return null

    const info = {
      kind: 'tv',
      workName: show.name || query,
      year: yearOf(show.first_air_date),
      posterUrl: posterUrl(show.poster_path),
      season,
      episode,
      episodeName: '',
    }

    // Episódio fora do catálogo (série em exibição, temporada futura) não é
    // erro: fica só o pôster e os números.
    const result = await this._attemptEpisode(show.id, season, episode)
    if (result) {
      info.episodeName = result.name ?? ''
      info.overview = result.overview ?? ''
    }

    return info
  }

  async _attemptEpisode(id, season, episode) {
    try {
      return await this._get(`/tv/${id}/season/${season}/episode/${episode}`)
    } catch {
      return null
    }
  }

  async _lookupWork(query, expectedYear = 0) {
    const data = await this._get('/search/multi', {
      query,
      include_adult: 'false',
    })

    let results = (data?.results ?? []).filter(
      (result) => result?.media_type === 'movie' || result?.media_type === 'tv',
    )

    // Títulos homônimos (por exemplo, filmes com o mesmo nome em anos
    // diferentes) precisam respeitar o ano informado pelo player/arquivo.
    if (expectedYear > 0) {
      results = results.filter((result) => {
        const date = result.media_type === 'tv'
          ? result.first_air_date
          : result.release_date
        return yearOf(date) === expectedYear
      })
    }

    const best =
      exactMatch(results.filter((result) => result.media_type === 'tv'), query, [
        'name',
        'original_name',
      ]) ??
      exactMatch(results.filter((result) => result.media_type === 'movie'), query, [
        'title',
        'original_title',
      ])

    if (!best) return null

    if (best.media_type === 'tv') {
      return {
        kind: 'tv',
        workName: best.name || query,
        year: yearOf(best.first_air_date),
        posterUrl: posterUrl(best.poster_path),
        season: 0,
        episode: 0,
        episodeName: '',
      }
    }

    return {
      kind: 'movie',
      workName: best.title || query,
      year: yearOf(best.release_date),
      posterUrl: posterUrl(best.poster_path),
      season: 0,
      episode: 0,
      episodeName: '',
    }
  }
}
