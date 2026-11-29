/*
 * Pad2PS Dock (Beta Zorin) — Player de música: letra sincronizada.
 *
 * Consulta o lrclib.net (API pública, sem chave) e devolve as linhas já com o
 * tempo em milissegundos. O fluxo é o mesmo do Dhruva GNOME Extension,
 * src/ui/modules/music/LyricsClient.js, de NarkAgni (GPL-3.0-or-later):
 * primeiro /api/get com artista, título e duração; se não achar, /api/search
 * com a mesma duração como filtro. Aqui o cache é só em memória e usa o
 * cliente HTTP compartilhado dos módulos.
 */

import Gio from 'gi://Gio'

import { http, queryString } from './httpClient.js'

const API_URL = 'https://lrclib.net/api'
const DURATION_TOLERANCE_S = 3
const CACHE_LIMIT = 60
const CACHE_TTL_SECONDS = 6 * 60 * 60

const PARENS_RE = /\s*\(.*?\)\s*/g
const BRACKETS_RE = /\s*\[.*?\]\s*/g
const TITLE_SUFFIX_RE = /\s+-\s+.*$/
const LRC_LINE_RE = /\[(\d{2}):(\d{2})(?:[.:](\d{2,3}))?\]\s*(.*)/

/** "Título (Remastered) - Ao vivo" → "Título". */
function cleanTitle(title) {
  return String(title ?? '')
    .replace(PARENS_RE, ' ')
    .replace(BRACKETS_RE, ' ')
    .replace(TITLE_SUFFIX_RE, '')
    .trim()
}

/** Listas de artistas ("A, B feat. C") ficam só com o primeiro nome. */
function cleanArtist(artist) {
  return String(artist ?? '')
    .split(',')[0]
    .replace(PARENS_RE, ' ')
    .trim()
}

function cacheKey(title, artist) {
  return `${cleanTitle(title).toLowerCase()}::${cleanArtist(artist).toLowerCase()}`
}

function parseSynced(lrcText) {
  const lines = []

  for (const raw of lrcText.split('\n')) {
    const match = raw.match(LRC_LINE_RE)
    if (!match) continue

    const text = match[4].trim()
    if (!text) continue

    let fractionMs = 0
    if (match[3])
      fractionMs =
        match[3].length === 2
          ? Number.parseInt(match[3], 10) * 10
          : Number.parseInt(match[3].slice(0, 3), 10)

    const minutes = Number.parseInt(match[1], 10)
    const seconds = Number.parseInt(match[2], 10)
    lines.push({ time: (minutes * 60 + seconds) * 1000 + fractionMs, text })
  }

  return lines.sort((a, b) => a.time - b.time)
}

function parsePlain(plainText) {
  return plainText
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^\[[a-z]+:/i.test(line))
    .map((text) => ({ text }))
}

function entryFrom(data) {
  if (!data) return null

  if (data.syncedLyrics) {
    const lines = parseSynced(data.syncedLyrics)
    if (lines.length > 0) return { lines, synced: true }
  }
  if (data.plainLyrics) {
    const lines = parsePlain(data.plainLyrics)
    if (lines.length > 0) return { lines, synced: false }
  }
  return null
}

export class LyricsClient {
  constructor() {
    this._cancellable = new Gio.Cancellable()
    this._cache = new Map()
  }

  _remember(key, entry) {
    this._cache.delete(key)
    this._cache.set(key, entry)

    for (const oldKey of this._cache.keys()) {
      if (this._cache.size <= CACHE_LIMIT) break
      this._cache.delete(oldKey)
    }
  }

  async _fetchJson(url) {
    return http.fetchJson(url, {
      ttl: CACHE_TTL_SECONDS,
      cancellable: this._cancellable,
    })
  }

  /**
   * @param {string} title
   * @param {string} artist
   * @param {number} durationSec
   * @param {string} album
   * @returns {Promise<null | {lines: {time?: number, text: string}[],
   *   synced: boolean}>}
   */
  async getLyrics(title, artist, durationSec = 0, album = '') {
    if (!title || !this._cancellable || this._cancellable.is_cancelled())
      return null

    const key = cacheKey(title, artist)
    const cached = this._cache.get(key)
    if (cached) return cached

    const trackTitle = cleanTitle(title)
    const trackArtist = cleanArtist(artist)
    if (!trackTitle) return null

    const query = queryString({
      track_name: trackTitle,
      artist_name: trackArtist,
      album_name: album,
      duration: durationSec > 0 ? Math.round(durationSec) : '',
    })

    let entry = null
    try {
      entry = entryFrom(await this._fetchJson(`${API_URL}/get${query}`))
    } catch {
      entry = null
    }

    if (!entry && !this._cancellable.is_cancelled()) {
      try {
        const list = await this._fetchJson(
          `${API_URL}/search${queryString({ q: `${trackArtist} ${trackTitle}`.trim() })}`,
        )

        if (Array.isArray(list)) {
          const sameLength = (item) =>
            durationSec <= 0 ||
            Math.abs((item.duration ?? 0) - durationSec) < DURATION_TOLERANCE_S

          const match =
            list.find((item) => item.syncedLyrics && sameLength(item)) ||
            list.find((item) => item.syncedLyrics) ||
            list.find((item) => item.plainLyrics && sameLength(item)) ||
            list.find((item) => item.plainLyrics)

          entry = entryFrom(match)
        }
      } catch {
        entry = null
      }
    }

    if (!entry || !this._cancellable || this._cancellable.is_cancelled())
      return null

    this._remember(key, entry)
    return entry
  }

  destroy() {
    if (!this._cancellable) return
    this._cancellable.cancel()
    this._cancellable = null
    this._cache.clear()
  }
}
