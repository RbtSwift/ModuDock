/*
 * Pad2PS Dock (Beta Zorin) — Módulo 12: cache das manchetes e estado de leitura.
 *
 * Segue a divisão de responsabilidades do gnome-shell-extension-rss-feed
 * (GPL-3.0-or-later, https://github.com/todevelopers/gnome-shell-extension-rss-feed):
 * um repositório é a única camada que conhece o disco, e a mesclagem entre o
 * que voltou do feed e o que está guardado preserva o estado do artigo (lido,
 * favorito) em vez de recomeçar a lista a cada consulta.
 *
 * O arquivo fica em ~/.cache/pad2ps-dock-beta-zorin@rbtswift/rss/state.json. Guardar
 * as manchetes ali é o que faz o popover abrir preenchido antes de a rede
 * responder — e continuar útil quando ela não responde.
 */

import Gio from 'gi://Gio'
import GLib from 'gi://GLib'

const FLUSH_DELAY_MS = 1500
const STATE_VERSION = 1

/**
 * Mescla o resultado de uma consulta com o que já estava guardado.
 *
 * - o artigo conhecido mantém `read` e `starred`;
 * - o artigo novo entra como não lido;
 * - o feed manda na ordem, mas favoritos que saíram do feed continuam salvos;
 * - nada passa de `maxItems` (fora os favoritos).
 */
export function mergeArticles(existing = [], incoming = [], maxItems = 40) {
  const known = new Map(existing.map((item) => [item.id, item]))
  const seen = new Set()
  const merged = []

  for (const article of incoming) {
    if (!article?.id || seen.has(article.id)) continue
    seen.add(article.id)

    const previous = known.get(article.id)
    merged.push({
      ...article,
      read: previous ? previous.read === true : false,
      starred: previous ? previous.starred === true : false,
    })
  }

  const kept = []
  let counted = 0
  for (const item of merged) {
    if (item.starred || counted < maxItems) {
      kept.push(item)
      if (!item.starred) counted++
    }
  }

  const keptStarred = existing.filter((item) => item.starred && !seen.has(item.id))

  return [...kept, ...keptStarred].sort((a, b) => (b.ts || 0) - (a.ts || 0))
}

function sanitizeItem(raw) {
  if (typeof raw?.id !== 'string' || !raw.id) return null

  return {
    id: raw.id,
    title: String(raw.title ?? ''),
    link: String(raw.link ?? ''),
    summary: String(raw.summary ?? ''),
    date: String(raw.date ?? ''),
    ts: Number(raw.ts) || 0,
    read: raw.read === true,
    starred: raw.starred === true,
  }
}

export class RssStore {
  #pending = null
  #writing = false
  #timer = 0

  constructor() {
    this._dir = GLib.build_filenamev([
      GLib.get_user_cache_dir(),
      'pad2ps-dock-beta-zorin@rbtswift',
      'rss',
    ])
    this._path = GLib.build_filenamev([this._dir, 'state.json'])
  }

  get path() {
    return this._path
  }

  /** Lê o cache; qualquer problema vira estado vazio, nunca um erro na barra. */
  read() {
    return new Promise((resolve) => {
      const empty = { feeds: {}, items: {} }

      if (!GLib.file_test(this._path, GLib.FileTest.EXISTS)) {
        resolve(empty)
        return
      }

      Gio.File.new_for_path(this._path).load_contents_async(null, (file, result) => {
        let contents = null
        try {
          [, contents] = file.load_contents_finish(result)
        } catch (error) {
          console.error(`Pad2PS Dock (Beta Zorin): não foi possível ler o cache do RSS — ${error}`)
          resolve(empty)
          return
        }

        let parsed = null
        try {
          parsed = JSON.parse(new TextDecoder().decode(contents))
        } catch (error) {
          console.error(`Pad2PS Dock (Beta Zorin): cache do RSS ilegível, recomeçando — ${error}`)
          resolve(empty)
          return
        }

        const state = { feeds: {}, items: {} }

        for (const [url, record] of Object.entries(parsed?.feeds ?? {})) {
          if (!url || !record || typeof record !== 'object') continue
          state.feeds[url] = {
            title: String(record.title ?? ''),
            etag: String(record.etag ?? ''),
            lastModified: String(record.lastModified ?? ''),
            lastFetch: Number(record.lastFetch) || 0,
            error: null,
          }
        }

        for (const [url, items] of Object.entries(parsed?.items ?? {})) {
          if (!url || !Array.isArray(items)) continue
          state.items[url] = items.map(sanitizeItem).filter((item) => item !== null)
        }

        resolve(state)
      })
    })
  }

  /** Grava com atraso: navegar pela lista mexe em muitos itens de uma vez. */
  write(state) {
    this.#pending = this._serialize(state)

    if (this.#timer) return

    this.#timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FLUSH_DELAY_MS, () => {
      this.#timer = 0
      this._flush()
      return GLib.SOURCE_REMOVE
    })
  }

  /** Gravação final, síncrona: depois de destroy não há laço para concluir a promessa. */
  flush(state) {
    this.cancel()
    this.#pending = null

    if (!state) return

    GLib.mkdir_with_parents(this._dir, 0o700)

    try {
      GLib.file_set_contents(this._path, this._serialize(state))
    } catch (error) {
      console.error(`Pad2PS Dock (Beta Zorin): falha ao gravar o cache do RSS — ${error}`)
    }
  }

  cancel() {
    if (this.#timer) {
      GLib.source_remove(this.#timer)
      this.#timer = 0
    }
  }

  _serialize(state) {
    const feeds = {}
    for (const [url, record] of Object.entries(state?.feeds ?? {}))
      feeds[url] = { ...record, error: undefined }

    const items = {}
    for (const [url, list] of Object.entries(state?.items ?? {})) {
      items[url] = (list ?? []).map((item) => ({
        id: item.id,
        title: item.title,
        link: item.link,
        summary: item.summary,
        date: item.date,
        ts: item.ts,
        read: item.read || undefined,
        starred: item.starred || undefined,
      }))
    }

    return JSON.stringify({ version: STATE_VERSION, feeds, items })
  }

  _flush() {
    if (this.#pending === null || this.#writing) return

    const payload = this.#pending
    this.#pending = null
    this.#writing = true

    GLib.mkdir_with_parents(this._dir, 0o700)

    // REPLACE_DESTINATION grava um temporário e renomeia: um desligamento no
    // meio da gravação não deixa o arquivo pela metade.
    Gio.File.new_for_path(this._path).replace_contents_bytes_async(
      new GLib.Bytes(new TextEncoder().encode(payload)),
      null,
      false,
      Gio.FileCreateFlags.REPLACE_DESTINATION,
      null,
      (file, result) => {
        try {
          file.replace_contents_finish(result)
        } catch (error) {
          console.error(`Pad2PS Dock (Beta Zorin): falha ao gravar o cache do RSS — ${error}`)
        }

        this.#writing = false
        if (this.#pending !== null) this._flush()
      },
    )
  }
}
