/*
 * ModuDock — Rede & Velocidade: motor de medição.
 *
 * Tudo contra o endpoint público do Cloudflare (speed.cloudflare.com), que não
 * pede chave, não instala nada e é o mesmo servidor de 1.1.1.1:
 *
 *   1. /meta            → IP público, provedor, cidade e datacenter (fallback mudo)
 *   2. ping ocioso      → 9 amostras curtas, descarta a 1ª, mediana e jitter
 *   3. download         → vazão em tempo real + sondas de RTT a cada 280 ms
 *   4. upload           → idem no sentido de envio
 *
 * O download é lido em pedaços (nada de esperar os MB inteiros para atualizar
 * o número) e cada etapa pode ser cancelada: o Cancellable interrompe todas as
 * requisições em voo, sem socket pendurado. Nenhum await bloqueia o Shell.
 */

import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import Soup from 'gi://Soup?version=3.0'

import { http } from './httpClient.js'

export const META_URL = 'https://speed.cloudflare.com/meta'
export const TRACE_URL = 'https://speed.cloudflare.com/cdn-cgi/trace'
export const IP_LOOKUP_URL = 'https://ipwho.is/'
export const DOWNLOAD_URL = 'https://speed.cloudflare.com/__down?bytes='
export const UPLOAD_URL = 'https://speed.cloudflare.com/__up'

const PING_SAMPLES = 9
const PROBE_INTERVAL_MS = 280
const META_TIMEOUT_SECONDS = 6
const READ_CHUNK = 128 * 1024
const UPLOAD_CHUNK = 1024 * 1024
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024
// O __down recusa 100 MB com 403; 50 MB responde 200 em qualquer rede testada.
const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024

/** Teste interrompido pelo usuário (não é erro de rede). */
export class CancelledError extends Error {
  constructor(message = 'Teste cancelado.') {
    super(message)
    this.name = 'CancelledError'
  }
}

/** Número finito ou o padrão. */
function num(value, fallback = 0) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

/** Mediana de uma lista (0 quando vazia). */
export function median(values = []) {
  const list = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b)
  if (list.length === 0) return 0
  const middle = Math.floor(list.length / 2)
  return list.length % 2
    ? Math.round(list[middle] * 10) / 10
    : Math.round(((list[middle - 1] + list[middle]) / 2) * 10) / 10
}

/** Jitter: média das variações absolutas entre amostras consecutivas. */
export function jitterOf(samples = []) {
  const list = samples.filter((value) => Number.isFinite(value))
  if (list.length < 2) return 0

  let total = 0
  for (let index = 1; index < list.length; index++)
    total += Math.abs(list[index] - list[index - 1])

  return Math.round((total / (list.length - 1)) * 10) / 10
}

/**
 * Lê o /meta do Cloudflare sem quebrar com campos ausentes.
 *
 * A resposta real traz `ip`, `asOrganization`, `city`, `colo` e `country`.
 * Qualquer formato inesperado devolve objeto vazio: o teste continua mesmo sem
 * os metadados.
 */
export function parseMeta(payload) {
  if (!payload || typeof payload !== 'object') return {}

  const text = (value) => (value === null || value === undefined ? '' : String(value).trim())
  const meta = {
    ip: text(payload.ip ?? payload.clientIp),
    isp: text(payload.asOrganization ?? payload.as_organization ?? payload.organization),
    city: text(payload.city),
    country: text(payload.country),
    colo: text(payload.colo),
    asn: text(payload.asn),
  }

  const place = [meta.city, meta.country].filter(Boolean).join(', ')
  return {
    ...meta,
    serverLocation: meta.colo ? `Cloudflare ${meta.colo}${place ? ` · ${place}` : ''}` : place,
  }
}

/**
 * Lê o /cdn-cgi/trace do Cloudflare (chave=valor por linha).
 *
 * O /meta oficial do speed.cloudflare.com está respondendo 403 para muitas
 * redes (inclusive a desta máquina), mas o trace continua aberto e entrega IP,
 * datacenter (colo) e país. O provedor vem do ipwho.is quando o /meta falha.
 */
export function parseTrace(text) {
  const values = {}
  for (const line of String(text ?? '').split('\n')) {
    const index = line.indexOf('=')
    if (index <= 0) continue
    values[line.slice(0, index).trim()] = line.slice(index + 1).trim()
  }

  const country = values.loc ? String(values.loc).toUpperCase() : ''
  const colo = values.colo ?? ''
  return {
    ip: values.ip ?? '',
    city: '',
    country,
    colo,
    isp: '',
    asn: '',
    serverLocation: colo ? `Cloudflare ${colo}${country ? ` · ${country}` : ''}` : country,
  }
}

/** Lê a resposta do ipwho.is (provedor e cidade, sem chave). */
export function parseIpWho(payload) {
  if (!payload || typeof payload !== 'object' || payload.success === false) return {}

  const text = (value) => (value === null || value === undefined ? '' : String(value).trim())
  const city = text(payload.city)
  const country = text(payload.country_code ?? payload.country)
  const isp = text(payload.connection?.isp ?? payload.connection?.org ?? payload.org)

  return {
    ip: text(payload.ip),
    isp,
    city,
    country,
    asn: text(payload.connection?.asn),
    serverLocation: [city, country].filter(Boolean).join(', '),
  }
}

/** "2026-12-10T14:20:31-03:00" a partir de agora. */
export function isoNow(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0')
  const offset = -date.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const absolute = Math.abs(offset)
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`
  )
}

/** Id curto e único para uma entrada do histórico. */
export function makeTestId(date = new Date()) {
  const stamp = date.getTime().toString(36)
  const random = Math.floor(Math.random() * 0x10000).toString(36)
  return `sp-${stamp}-${random}`
}

export class SpeedTestEngine {
  #cancellable = null
  #metaContext = null
  #probeSession = null
  #probeTimer = 0
  #probeTimes = []
  #cancelled = false

  constructor() {
    this._running = false
  }

  get running() {
    return this._running
  }

  /** Cancela tudo o que estiver em voo. */
  cancel() {
    this.#cancelled = true
    this._stopProbes()
    this.#cancellable?.cancel()
    this.#metaContext?.cancel()
  }

  _isCancelled() {
    return this.#cancelled || Boolean(this.#cancellable?.is_cancelled())
  }

  _checkCancelled() {
    if (this._isCancelled()) throw new CancelledError()
  }

  /**
   * Teste completo.
   *
   * @param {object} options
   * @param {number} options.sizeMB download do teste (5–100 MB)
   * @param {(phase: string, fraction: number) => void} options.onPhase
   * @param {(phase: string, mbps: number) => void} options.onProgress
   */
  async run({ sizeMB = 25, onPhase = () => {}, onProgress = () => {} } = {}) {
    if (this._running) throw new Error('Já existe um teste em andamento.')

    this._running = true
    this.#cancelled = false
    this.#cancellable = new Gio.Cancellable()

    const downloadBytes = Math.min(
      MAX_DOWNLOAD_BYTES,
      Math.max(5, Math.round(sizeMB)) * 1024 * 1024,
    )
    const uploadBytes = Math.min(downloadBytes, MAX_UPLOAD_BYTES)

    try {
      const meta = await this._metadata()
      this._checkCancelled()

      onPhase('ping', 0)
      const idle = await this._measureIdle()
      onPhase('ping', 1)

      onPhase('download', 0)
      const download = await this._measureDownload(downloadBytes, (fraction, mbps) => {
        onPhase('download', fraction)
        onProgress('download', mbps)
      })

      onPhase('upload', 0)
      const upload = await this._measureUpload(uploadBytes, (fraction, mbps) => {
        onPhase('upload', fraction)
        onProgress('upload', mbps)
      })

      this._checkCancelled()

      // Sem sonda sob carga (teste muito rápido), o ping ocioso é a melhor
      // aproximação — melhor que mostrar 0 ms, que parece conexão perfeita.
      return {
        downloadMbps: download.mbps,
        uploadMbps: upload.mbps,
        pingIdleMs: idle.median,
        pingDownloadMs: download.ping || idle.median,
        pingUploadMs: upload.ping || idle.median,
        jitterMs: idle.jitter,
        meta,
      }
    } finally {
      this._stopProbes()
      this.#cancellable = null
      this._running = false
    }
  }

  /**
   * Só latência: 9 amostras + jitter, em 1–2 s e sem gastar MB de download.
   * @returns {Promise<{pingIdleMs: number, jitterMs: number, meta: object}>}
   */
  async pingOnly({ onPhase = () => {} } = {}) {
    if (this._running) throw new Error('Já existe um teste em andamento.')

    this._running = true
    this.#cancelled = false
    this.#cancellable = new Gio.Cancellable()

    try {
      const meta = await this._metadata()
      this._checkCancelled()
      const idle = await this._measureIdle(onPhase)
      return { pingIdleMs: idle.median, jitterMs: idle.jitter, meta }
    } finally {
      this.#cancellable = null
      this._running = false
    }
  }

  /* ----------------------------------------------------------- metadados */

  async _metadata() {
    // Timeout curto próprio: metadado não pode atrasar o teste.
    const context = new Gio.Cancellable()
    this.#metaContext = context
    const timer = GLib.timeout_add_seconds(
      GLib.PRIORITY_DEFAULT,
      META_TIMEOUT_SECONDS,
      () => {
        context.cancel()
        return GLib.SOURCE_REMOVE
      },
    )

    const fetchJson = (url) =>
      http.fetchJson(url, { ttl: 0, cancellable: context })
        .catch(() => null)

    try {
      const official = parseMeta(await fetchJson(META_URL))
      if (official.ip) return official

      const trace = parseTrace(
        await http.fetchText(TRACE_URL, { ttl: 0, cancellable: context })
          .catch(() => ''),
      )

      if (this._isCancelled()) throw new CancelledError()

      const lookup = trace.ip
        ? parseIpWho(await fetchJson(`${IP_LOOKUP_URL}${trace.ip}`))
        : {}

      if (this._isCancelled()) throw new CancelledError()

      return {
        ...trace,
        ...Object.fromEntries(
          Object.entries(lookup).filter(([, value]) => Boolean(value)),
        ),
        serverLocation:
          lookup.serverLocation || trace.serverLocation || '',
      }
    } finally {
      if (timer) GLib.source_remove(timer)
      this.#metaContext = null
      if (this._isCancelled()) throw new CancelledError()
    }
  }

  /* ---------------------------------------------------------------- RTT */

  async _rttSample(bytes = 0) {
    const url = `${DOWNLOAD_URL}${bytes}&r=${Math.random().toString(36).slice(2)}`
    const started = GLib.get_monotonic_time()
    await http.fetchBytes(url, { ttl: 0, cancellable: this.#cancellable })
    return (GLib.get_monotonic_time() - started) / 1000
  }

  async _measureIdle(onPhase = () => {}) {
    const samples = []
    for (let index = 0; index < PING_SAMPLES; index++) {
      this._checkCancelled()

      let time
      try {
        time = await this._rttSample(0)
      } catch (error) {
        if (this._isCancelled()) throw new CancelledError()
        throw error
      }

      // A primeira amostra paga o handshake de conexão: descartada.
      if (index > 0) samples.push(time)
      onPhase('ping', (index + 1) / PING_SAMPLES)
    }

    if (samples.length === 0) throw new Error('O servidor não respondeu às amostras de ping.')
    return { median: median(samples), jitter: jitterOf(samples) }
  }

  /* --------------------------------------------------------- download */

  _session() {
    if (!this.#probeSession) {
      this.#probeSession = new Soup.Session({
        user_agent: 'ModuDock/5.10',
        timeout: 15,
        idle_timeout: 20,
      })
    }
    return this.#probeSession
  }

  _startProbes() {
    this.#probeTimes = []
    if (this.#probeTimer) return

    const probe = () => {
      if (!this._running || this._isCancelled()) return

      const url = `${DOWNLOAD_URL}0&r=${Math.random().toString(36).slice(2)}`
      const started = GLib.get_monotonic_time()
      const message = Soup.Message.new('GET', url)
      if (!message) return

      this._session().send_and_read_async(
        message,
        GLib.PRIORITY_DEFAULT,
        this.#cancellable,
        (session, result) => {
          try {
            session.send_and_read_finish(result)
            this.#probeTimes.push((GLib.get_monotonic_time() - started) / 1000)
          } catch {
            // sonda é melhor esforço: erro de rede não invalida a vazão
          }
        },
      )
    }

    probe()
    this.#probeTimer = GLib.timeout_add(
      GLib.PRIORITY_DEFAULT,
      PROBE_INTERVAL_MS,
      () => {
        probe()
        return GLib.SOURCE_CONTINUE
      },
    )
  }

  _stopProbes() {
    if (this.#probeTimer) {
      GLib.source_remove(this.#probeTimer)
      this.#probeTimer = 0
    }
  }

  /** Um GET lido em pedaços, informando bytes e Mbps a cada bloco. */
  _downloadStream(url, onProgress) {
    const message = Soup.Message.new('GET', url)
    if (!message) return Promise.reject(new Error('Endereço de download inválido.'))
    message.request_headers.append('Cache-Control', 'no-store')

    const session = this._session()
    const cancellable = this.#cancellable

    return new Promise((resolve, reject) => {
      const started = GLib.get_monotonic_time()

      session.send_async(message, GLib.PRIORITY_DEFAULT, cancellable, (source, result) => {
        let stream
        try {
          stream = source.send_finish(result)
        } catch (error) {
          reject(this._isCancelled() ? new CancelledError() : error)
          return
        }

        const status = message.get_status()
        if (status >= 400) {
          reject(new Error(`O servidor de download respondeu ${status}.`))
          return
        }

        const total =
          Number(message.get_response_headers().get_one('content-length')) || 0
        let received = 0

        const readMore = () => {
          stream.read_bytes_async(
            READ_CHUNK,
            GLib.PRIORITY_DEFAULT,
            cancellable,
            (input, chunkResult) => {
              let chunk
              try {
                chunk = input.read_bytes_finish(chunkResult)
              } catch (error) {
                if (this._isCancelled()) reject(new CancelledError())
                else reject(error)
                return
              }

              const size = chunk?.get_size?.() ?? 0
              const seconds = Math.max(
                0.001,
                (GLib.get_monotonic_time() - started) / 1000000,
              )

              if (size === 0) {
                resolve({ bytes: received, seconds, total })
                return
              }

              received += size
              onProgress?.(
                total > 0 ? Math.min(1, received / total) : 0,
                (received * 8) / seconds / 1000000,
              )
              readMore()
            },
          )
        }

        readMore()
      })
    })
  }

  async _measureDownload(bytes, onProgress = () => {}) {
    // Aquecimento curto: TLS e controle de congestionamento prontos.
    try {
      await http.fetchBytes(`${DOWNLOAD_URL}${1024 * 1024}&r=warmup`, {
        ttl: 0,
        cancellable: this.#cancellable,
      })
    } catch (error) {
      if (this._isCancelled()) throw new CancelledError()
    }

    this._checkCancelled()
    this._startProbes()

    let result
    try {
      result = await this._downloadStream(
        `${DOWNLOAD_URL}${bytes}&r=${Math.random().toString(36).slice(2)}`,
        onProgress,
      )
    } finally {
      this._stopProbes()
    }

    this._checkCancelled()

    const seconds = Math.max(0.001, result.seconds)
    const mbps = Math.round(((result.bytes * 8) / seconds / 1000000) * 10) / 10
    const ping = this.#probeTimes.length ? median(this.#probeTimes) : 0

    return { mbps, ping }
  }

  /* ----------------------------------------------------------- upload */

  async _measureUpload(bytes, onProgress = () => {}) {
    this._startProbes()

    const chunks = Math.max(1, Math.round(bytes / UPLOAD_CHUNK))
    const payload = 'x'.repeat(UPLOAD_CHUNK)
    let sent = 0
    const started = GLib.get_monotonic_time()

    try {
      for (let index = 0; index < chunks; index++) {
        this._checkCancelled()
        try {
          await http.fetchBytes(`${UPLOAD_URL}?r=${Math.random().toString(36).slice(2)}`, {
            method: 'POST',
            body: payload,
            contentType: 'application/octet-stream',
            ttl: 0,
            cancellable: this.#cancellable,
          })
        } catch (error) {
          if (this._isCancelled()) throw new CancelledError()
          throw error
        }

        sent += UPLOAD_CHUNK
        const seconds = Math.max(0.001, (GLib.get_monotonic_time() - started) / 1000000)
        onProgress((index + 1) / chunks, (sent * 8) / seconds / 1000000)
      }
    } finally {
      this._stopProbes()
    }

    this._checkCancelled()

    const seconds = Math.max(0.001, (GLib.get_monotonic_time() - started) / 1000000)
    const mbps = Math.round(((sent * 8) / seconds / 1000000) * 10) / 10
    const ping = this.#probeTimes.length ? median(this.#probeTimes) : 0

    return { mbps, ping }
  }

  destroy() {
    this.cancel()
    this.#probeSession?.abort()
    this.#probeSession = null
  }
}
