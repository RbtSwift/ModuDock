/*
 * ModuDock — Módulos Extras: cliente HTTP compartilhado.
 *
 * Uma única Soup.Session para todos os módulos: conexões reaproveitadas, um
 * timeout curto e um cache em memória com validade por TTL. Nada aqui bloqueia
 * a thread do GNOME Shell — todo pedido é assíncrono e devolve uma Promise.
 */

import GLib from 'gi://GLib'
import Soup from 'gi://Soup?version=3.0'

const TIMEOUT_SECONDS = 15
const DEFAULT_TTL_SECONDS = 300
const USER_AGENT = 'ModuDock/5.7.0'

/** Host da URL para a mensagem de erro (GLib, não `URL`, que não existe em todo gjs). */
function hostOf(url) {
  try {
    return GLib.Uri.parse(url, GLib.UriFlags.NONE).get_host() ?? url
  } catch {
    return url
  }
}

export class HttpError extends Error {
  constructor(message, status = 0) {
    super(message)
    this.name = 'HttpError'
    this.status = status
  }
}

/* Um pedido por URL em andamento é compartilhado: dois módulos que pedem a
 * mesma coisa ao mesmo tempo recebem a mesma Promise. */
class HttpClient {
  constructor() {
    this._session = null
    this._cache = new Map()
    this._inflight = new Map()
  }

  _getSession() {
    if (!this._session) {
      this._session = new Soup.Session({
        user_agent: USER_AGENT,
        timeout: TIMEOUT_SECONDS,
        idle_timeout: 30,
      })
    }
    return this._session
  }

  clearCache() {
    this._cache.clear()
  }

  _cacheKey(url, options) {
    return `${options.method ?? 'GET'} ${url} ${options.body ?? ''}`
  }

  _readCache(key) {
    const hit = this._cache.get(key)
    if (!hit) return null
    if (hit.expires < GLib.get_monotonic_time()) {
      this._cache.delete(key)
      return null
    }
    return hit
  }

  /**
   * Executa um pedido e devolve o corpo como Uint8Array.
   * @param {string} url
   * @param {{method?: string, headers?: object, body?: string, ttl?: number,
   *          contentType?: string, cancellable?: object}} options
   */
  async fetchBytes(url, options = {}) {
    const ttl = options.ttl ?? DEFAULT_TTL_SECONDS
    const key = this._cacheKey(url, options)

    const cached = this._readCache(key)
    if (cached) return cached.bytes

    if (this._inflight.has(key)) return this._inflight.get(key)

    const promise = this._perform(url, options)
      .then((bytes) => {
        if (ttl > 0) {
          this._cache.set(key, {
            bytes,
            expires: GLib.get_monotonic_time() + ttl * GLib.TIME_SPAN_SECOND,
          })
        }
        this._inflight.delete(key)
        return bytes
      })
      .catch((error) => {
        this._inflight.delete(key)
        throw error
      })

    this._inflight.set(key, promise)
    return promise
  }

  async _send(url, options = {}) {
    const session = this._getSession()
    const message = Soup.Message.new(options.method ?? 'GET', url)

    if (!message)
      throw new HttpError(`Endereço inválido: ${url}`)

    for (const [name, value] of Object.entries(options.headers ?? {}))
      message.request_headers.append(name, String(value))

    if (options.body !== undefined) {
      const bytes = new TextEncoder().encode(options.body)
      message.set_request_body_from_bytes(
        options.contentType ?? 'application/json',
        new GLib.Bytes(bytes),
      )
    }

    let bytes
    try {
      // A forma com callback funciona igual no Shell e num gjs puro: a
      // "promise implícita" da chamada sem callback não existe em todo gjs.
      bytes = await new Promise((resolve, reject) => {
        session.send_and_read_async(
          message,
          GLib.PRIORITY_DEFAULT,
          options.cancellable ?? null,
          (self, result) => {
            try {
              resolve(self.send_and_read_finish(result))
            } catch (error) {
              reject(error)
            }
          },
        )
      })
    } catch (error) {
      if (error instanceof HttpError) throw error
      const detail = error?.message ?? String(error)

      // A mensagem do Gio vem traduzida ("A operação foi cancelada"), então a
      // detecção usa o código do erro, não o texto.
      const cancelled =
        (typeof error?.matches === 'function' &&
          error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) ||
        detail.includes('Cancelled') ||
        detail.toLowerCase().includes('cancelad')

      if (cancelled) throw new HttpError('Consulta cancelada.')
      throw new HttpError(`Sem conexão com ${hostOf(url)}. Detalhe: ${detail}`)
    }

    return { message, status: message.get_status(), bytes }
  }

  async _perform(url, options) {
    const { status, bytes } = await this._send(url, options)

    if (status >= 400) {
      const text = bytes ? new TextDecoder().decode(bytes.get_data()) : ''
      throw new HttpError(
        `O servidor respondeu ${status}${text ? `: ${text.slice(0, 160)}` : ''}`,
        status,
      )
    }

    if (!bytes) throw new HttpError('Resposta vazia do servidor.')
    return bytes.get_data()
  }

  /**
   * Pedido sem cache que devolve o status e os cabeçalhos junto do corpo.
   *
   * O leitor de RSS precisa dos dois: 304 é uma resposta válida (o feed não
   * mudou) e o charset do corpo vem no `content-type`. Erros HTTP aqui voltam
   * como `status`, não como exceção — quem chama decide o que fazer com 404.
   */
  async fetchDocument(url, options = {}) {
    const { message, status, bytes } = await this._send(url, options)

    return {
      status,
      bytes: bytes?.get_data() ?? null,
      header: (name) => message.get_response_headers().get_one(name),
    }
  }

  async fetchText(url, options = {}) {
    const bytes = await this.fetchBytes(url, options)
    return new TextDecoder().decode(bytes)
  }

  async fetchJson(url, options = {}) {
    const text = await this.fetchText(url, options)
    try {
      return JSON.parse(text)
    } catch {
      throw new HttpError('Resposta não é um JSON válido.')
    }
  }

  /** Baixa uma imagem e devolve os bytes, com cache próprio por URL. */
  async fetchImage(url, ttl = 3600) {
    return this.fetchBytes(url, { ttl })
  }

  destroy() {
    this._inflight.clear()
    this._cache.clear()
    this._session?.abort()
    this._session = null
  }
}

export const http = new HttpClient()

/** Formata um object como query string, ignorando valores vazios. */
export function queryString(params) {
  const parts = Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
  return parts.length ? `?${parts.join('&')}` : ''
}

export function formatError(error) {
  if (error instanceof HttpError) return error.message
  return error?.message ?? 'Erro inesperado.'
}
