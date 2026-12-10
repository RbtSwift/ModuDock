/*
 * ModuDock — Rede & Velocidade: motor de medição.
 *
 * Tudo contra o endpoint público do Cloudflare (speed.cloudflare.com), que não
 * pede chave, não instala nada e é o mesmo servidor de 1.1.1.1:
 *
 *   1. /meta            → IP público, provedor, cidade e datacenter (fallback mudo)
 *   2. ping ocioso      → 2 aquecimentos + 11 amostras numa conexão keep-alive
 *   3. download         → 5 conexões TCP independentes por uma janela fixa
 *   4. upload           → 4 conexões TCP independentes, corpo pré-alocado
 *
 * Por que não uma conexão só: acima de ~300 Mbps um único fluxo TCP esbarra na
 * janela de congestionamento e no limite da própria conexão. Cinco sessões
 * Soup separadas abrem cinco conexões TCP reais (pool por sessão), o que
 * satura link de fibra e evita head-of-line blocking de HTTP/2.
 *
 * Cada etapa descarta os primeiros 1,5 s (TCP slow start) e calcula o resultado
 * pela taxa de janelas deslizantes de 1 s no regime estável, com média aparada
 * nos extremos — não por total_bytes / tempo_total, que sempre subestima.
 *
 * O Cloudflare limita resposta grande em paralelo (429): 5 MB × 5 fluxos mede
 * 800 Mbps sem recusa, 25 MB × 5 zera a etapa. O bloco fica em 5 MB e, se
 * vier 429, o motor corta para 1 MB e espera 400 ms em vez de falhar.
 *
 * O ping roda numa conexão própria já aquecida (2 requisições descartadas),
 * então o número mede só o RTT: sem DNS, TCP ou TLS no cronômetro. As sondas
 * de ping sob carga usam outra conexão, separada dos fluxos pesados, para ler
 * o bufferbloat da rede e não a fila interna do cliente HTTP.
 *
 * Nada aqui bloqueia a Shell: toda espera é assíncrona e o cancelamento aborta
 * todas as sessões, sem socket pendurado.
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
/**
 * Alvo do ping e das sondas.
 *
 * O /cdn-cgi/trace responde em ~9 ms nesta rede (ICMP ao mesmo edge: 3,5 ms),
 * enquanto o /__down?bytes=0 gasta ~22 ms e sofre picos de ~150 ms por rate
 * limit do endpoint de velocidade: era isso que inflava o ping “ocioso”.
 */
export const PING_URL = 'https://speed.cloudflare.com/cdn-cgi/trace'

/** Fluxos simultâneos por sentido. 5 satura 500 Mbps–1 Gbps sem afogar a CPU. */
export const DOWNLOAD_STREAMS = 5
export const UPLOAD_STREAMS = 4

/** Primeiros 1,5 s de cada etapa: TCP slow start, descartados. */
export const WARMUP_MS = 1500
/** Janela medida depois do aquecimento. */
export const DOWNLOAD_WINDOW_MS = 7000
export const UPLOAD_WINDOW_MS = 7000
/** Amostra do contador compartilhado (UI fluida e janelas de vazão). */
export const SAMPLE_INTERVAL_MS = 200
/** Largura da janela deslizante usada no regime estável. */
export const STABLE_WINDOW_MS = 1000

/** Corpo do upload gerado uma única vez: zeros, sem custo de CPU no laço. */
const UPLOAD_CHUNK = 8 * 1024 * 1024
/**
 * Bloco por requisição de download.
 *
 * Medido nesta rede: 5 MB × 5 fluxos sustentam 800 Mbps sem nenhum 429;
 * 10 MB × 5 derruba para ~440 Mbps com metade das requisições recusadas e
 * 25 MB × 5 zera a etapa. O limite é o tamanho da resposta em paralelo, então
 * 5 MB é o teto seguro — acima disso o próprio Cloudflare corta a banda.
 */
const SAFE_DOWNLOAD_CHUNK_MB = 5
const DEFAULT_DOWNLOAD_CHUNK_MB = 5

/**
 * O /__down é limitado por IP: depois de alguns MB ele passa a responder 429
 * para blocos grandes. Blocos de 1 MB continuam fluindo na mesma banda, então
 * o motor corta o bloco e segue medindo em vez de falhar.
 */
const MIN_CHUNK_BYTES = 1024 * 1024
const THROTTLE_BACKOFF_MS = 400

const PROBE_INTERVAL_MS = 280
const PING_SAMPLES = 11
const PING_WARMUPS = 2
const PING_GAP_MS = 60
const META_TIMEOUT_SECONDS = 6

/** Teste interrompido pelo usuário (não é erro de rede). */
export class CancelledError extends Error {
  constructor(message = 'Teste cancelado.') {
    super(message)
    this.name = 'CancelledError'
  }
}

function nonce() {
  return Math.random().toString(36).slice(2)
}

/**
 * Status HTTP de uma mensagem.
 *
 * `get_status()` estoura em código fora da enum do libsoup (429 não existe
 * nesta versão), então o 429 de rate limit derrubava a medição inteira.
 */
function statusOf(message) {
  try {
    return message.get_status()
  } catch {
    return Number(message.status_code) || 0
  }
}

/** Espera curta que não bloqueia a thread da Shell. */
function sleep(ms) {
  return new Promise((resolve) => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      resolve()
      return GLib.SOURCE_REMOVE
    })
  })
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
 * Média aparada: joga fora a fração mais baixa e a mais alta da lista.
 *
 * Numa janela de vazão os valores baixos são engasgos passageiros e os altos
 * são rajadas de buffer; o meio é a capacidade sustentada do link.
 */
export function trimmedMean(values = [], { low = 0.25, high = 0.1 } = {}) {
  const list = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b)
  if (list.length === 0) return 0
  if (list.length < 5) return list.reduce((sum, value) => sum + value, 0) / list.length

  const start = Math.floor(list.length * low)
  const end = Math.max(start + 1, Math.ceil(list.length * (1 - high)))
  const kept = list.slice(start, end)
  return kept.reduce((sum, value) => sum + value, 0) / kept.length
}

/**
 * Vazão do regime estável a partir das amostras do contador.
 *
 * @param {{at: number, bytes: number}[]} samples tempo (ms) e bytes acumulados
 * @param {{warmupMs?: number, windowMs?: number}} options
 * @returns {number} Mbps (0 quando não há dado suficiente)
 */
export function steadyMbps(samples = [], { warmupMs = WARMUP_MS, windowMs = STABLE_WINDOW_MS } = {}) {
  const points = samples
    .filter((sample) => Number.isFinite(sample?.at) && Number.isFinite(sample?.bytes))
    .sort((a, b) => a.at - b.at)

  if (points.length < 2) return 0

  const rates = []
  for (let index = 0; index < points.length; index++) {
    const end = points[index]
    if (end.at < warmupMs) continue

    // Ponto mais antigo que ainda cabe na janela deslizante.
    let startIndex = index
    while (startIndex > 0 && points[startIndex - 1].at >= end.at - windowMs)
      startIndex--

    const start = points[startIndex]
    const span = end.at - start.at
    if (span < windowMs * 0.5) continue

    const delta = end.bytes - start.bytes
    if (delta <= 0) continue

    rates.push((delta * 8) / (span / 1000) / 1000000)
  }

  if (rates.length === 0) {
    // Janela curta demais ou etapa travada: usa o trecho medido inteiro,
    // sem inventar valor (zero só quando nenhum byte passou).
    const first = points[0]
    const last = points[points.length - 1]
    const span = last.at - first.at
    if (span <= 0 || last.bytes <= first.bytes) return 0
    return Math.round((((last.bytes - first.bytes) * 8) / (span / 1000) / 1000000) * 10) / 10
  }

  return Math.round(trimmedMean(rates) * 10) / 10
}

/**
 * Ping e jitter descartando as primeiras amostras de aquecimento.
 *
 * @param {number[]} times RTT em ms na ordem em que foram medidos
 * @param {{warmups?: number}} options quantas amostras iniciais ignorar
 */
export function rttStats(times = [], { warmups = PING_WARMUPS } = {}) {
  const list = times.filter((value) => Number.isFinite(value))
  const steady = list.slice(Math.max(0, Math.round(warmups))).filter((value) => value > 0)

  return {
    median: median(steady),
    jitter: jitterOf(steady),
    samples: steady.length,
  }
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
 * O /meta oficial do speed.cloudflare.com responde 403 para muitas redes
 * (inclusive a desta máquina), mas o trace continua aberto e entrega IP,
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

/**
 * Nome curto do provedor para o cabeçalho.
 *
 * `asOrganization` vem como razão social ("N-MULTIMIDIA TELECOMUNICACOES LTDA
 * - ME"), que não cabe sob o ícone. Aqui saem os sufixos societários, a palavra
 * genérica de telecom e a caixa alta.
 */
export function shortProvider(name) {
  let text = String(name ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return ''

  text = text.replace(
    /\s*[-–/]?\s*(LTDA\.?|LIMITADA|EIRELI|EPP|S\.?\s?A\.?|S\/A)\b.*$/i,
    '',
  )
  text = text.replace(/\s*[-–]?\s*TELECOMUNICA[CÇ][OÕ]ES$/i, '')
  text = text.replace(/\s*[-–]?\s*TELECOM$/i, '')
  text = text.replace(/[\s\-–/]+$/, '').trim()

  if (text && text === text.toUpperCase())
    text = text
      .toLowerCase()
      .replace(/(^|[\s\-/(])([a-z])/g, (all, prefix, letter) => prefix + letter.toUpperCase())

  return text
}

/**
 * Título do cabeçalho: tipo da conexão + provedor (Cabo) ou SSID (Wi-Fi).
 *
 * O nome do perfil do NetworkManager ("Conexão cabeada 1") é o último recurso:
 * só aparece quando o /meta ainda não respondeu ou a rede está offline.
 */
export function connectionTitle(connection = {}, meta = null) {
  const kind = connection?.type === 'Wi-Fi' ? 'Wi-Fi' : 'Cabo'
  const profile = String(connection?.networkName ?? '').trim()
  const provider = shortProvider(meta?.isp)
  const name = kind === 'Wi-Fi' ? profile || provider : provider || profile
  return name ? `${kind} · ${name}` : kind
}

/**
 * Metadados da conexão: IP público, provedor, cidade e datacenter.
 *
 * O /meta do Cloudflare responde 403 nesta rede, então o caminho normal é
 * /cdn-cgi/trace (IP e colo) + ipwho.is (provedor e cidade). O popover usa a
 * mesma função para mostrar o provedor no cabeçalho antes de qualquer teste.
 */
export async function fetchMetadata(cancellable = null) {
  const fetchJson = (url) =>
    http.fetchJson(url, { ttl: 0, cancellable }).catch(() => null)

  const official = parseMeta(await fetchJson(META_URL))
  if (official.ip) return official

  const trace = parseTrace(
    await http.fetchText(TRACE_URL, { ttl: 0, cancellable }).catch(() => ''),
  )

  const lookup = trace.ip
    ? parseIpWho(await fetchJson(`${IP_LOOKUP_URL}${trace.ip}`))
    : {}

  return {
    ...trace,
    ...Object.fromEntries(
      Object.entries(lookup).filter(([, value]) => Boolean(value)),
    ),
    serverLocation: lookup.serverLocation || trace.serverLocation || '',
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
  #sessions = new Set()
  #probeSession = null
  #probeTimer = 0
  #probeTimes = []
  #probeInFlight = false
  #uploadBodies = new Map()
  #cancelled = false

  constructor() {
    this._running = false
  }

  get running() {
    return this._running
  }

  /**
   * Cancela tudo o que estiver em voo: workers, sondas, ping e metadados.
   * As sessões são abortadas na hora para o socket não ficar pendurado.
   */
  cancel() {
    this.#cancelled = true
    this._stopProbes()
    this.#cancellable?.cancel()
    this.#metaContext?.cancel()
    for (const session of this.#sessions) session.abort()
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
   * @param {number} options.sizeMB tamanho de cada bloco de download (5–50 MB)
   * @param {(phase: string, fraction: number) => void} options.onPhase
   * @param {(phase: string, mbps: number) => void} options.onProgress
   */
  async run({ sizeMB = DEFAULT_DOWNLOAD_CHUNK_MB, onPhase = () => {}, onProgress = () => {} } = {}) {
    if (this._running) throw new Error('Já existe um teste em andamento.')

    this._running = true
    this.#cancelled = false
    this.#cancellable = new Gio.Cancellable()

    // O ajuste do usuário é um teto; o teto real é o que o Cloudflare aceita.
    const chunkMB = Math.min(
      SAFE_DOWNLOAD_CHUNK_MB,
      Math.max(1, Math.round(Number(sizeMB) || DEFAULT_DOWNLOAD_CHUNK_MB)),
    )

    try {
      const meta = await this._metadata()
      this._checkCancelled()

      onPhase('ping', 0)
      const idle = await this._measureIdle((fraction) => onPhase('ping', fraction))
      onPhase('ping', 1)

      onPhase('download', 0)
      await this._startProbes()
      const download = await this._runPhase('download', {
        chunkMB,
        windowMs: DOWNLOAD_WINDOW_MS,
        onProgress: (fraction, mbps) => {
          onPhase('download', fraction)
          onProgress('download', mbps)
        },
      })
      this._stopProbes()
      const pingDownload = median(this.#probeTimes)

      onPhase('upload', 0)
      await this._startProbes()
      const upload = await this._runPhase('upload', {
        chunkMB,
        windowMs: UPLOAD_WINDOW_MS,
        onProgress: (fraction, mbps) => {
          onPhase('upload', fraction)
          onProgress('upload', mbps)
        },
      })
      this._stopProbes()
      const pingUpload = median(this.#probeTimes)

      this._checkCancelled()

      // Sem sonda sob carga (teste muito curto), o ping ocioso é a melhor
      // aproximação — melhor que mostrar 0 ms, que parece conexão perfeita.
      return {
        downloadMbps: download.mbps,
        uploadMbps: upload.mbps,
        pingIdleMs: idle.median,
        pingDownloadMs: pingDownload || idle.median,
        pingUploadMs: pingUpload || idle.median,
        jitterMs: idle.jitter,
        downloadBytes: download.bytes,
        uploadBytes: upload.bytes,
        streams: { download: DOWNLOAD_STREAMS, upload: UPLOAD_STREAMS },
        meta,
      }
    } finally {
      this._stopProbes()
      this._closeSessions()
      this.#cancellable = null
      this._running = false
    }
  }

  /**
   * Só latência: 2 aquecimentos + 11 amostras numa conexão já aberta.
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
      this._closeSessions()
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

    try {
      const meta = await fetchMetadata(context)
      if (this._isCancelled()) throw new CancelledError()
      return meta
    } finally {
      if (timer) GLib.source_remove(timer)
      this.#metaContext = null
      if (this._isCancelled()) throw new CancelledError()
    }
  }

  /* ------------------------------------------------------------ sessões */

  /**
   * Uma sessão nova = um pool novo = uma conexão TCP própria.
   * Compartilhar a sessão entre os workers espremeria tudo num único socket.
   */
  _newSession() {
    const session = new Soup.Session({
      user_agent: 'ModuDock/5.10',
      timeout: 20,
      idle_timeout: 45,
    })
    this.#sessions.add(session)
    return session
  }

  _closeSessions() {
    for (const session of this.#sessions) session.abort()
    this.#sessions.clear()
    this.#probeSession = null
  }

  /** GET pequeno na sessão dada, com o corpo lido até o fim. */
  _sendAndRead(session, message, cancellable = this.#cancellable) {
    return new Promise((resolve, reject) => {
      session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable, (source, result) => {
        try {
          resolve(source.send_and_read_finish(result))
        } catch (error) {
          reject(this._isCancelled() ? new CancelledError() : error)
        }
      })
    })
  }

  /** Abre a conexão (TCP + TLS) e deixa a sessão quente para as amostras. */
  async _warmConnection(session, times = PING_WARMUPS) {
    for (let index = 0; index < times; index++) {
      this._checkCancelled()
      const message = Soup.Message.new('GET', `${PING_URL}?r=warm`)
      if (!message) return
      message.request_headers.append('Cache-Control', 'no-store')
      try {
        await this._sendAndRead(session, message)
      } catch (error) {
        if (this._isCancelled()) throw new CancelledError()
        // aquecimento é melhor esforço
      }
    }
  }

  /* ---------------------------------------------------------------- RTT */

  /** RTT de uma requisição já na conexão aberta, em ms (3 casas). */
  async _rtt(session) {
    const message = Soup.Message.new('GET', `${PING_URL}?r=${nonce()}`)
    if (!message) throw new Error('Endereço de ping inválido.')
    message.request_headers.append('Cache-Control', 'no-store')

    const started = GLib.get_monotonic_time()
    await this._sendAndRead(session, message)
    return Math.round((GLib.get_monotonic_time() - started) / 10) / 100
  }

  /**
   * Ping ocioso e jitter na mesma conexão keep-alive.
   * As duas primeiras amostras pagam TCP+TLS e são descartadas no cálculo.
   */
  async _measureIdle(onPhase = () => {}) {
    const session = this._newSession()
    const total = PING_WARMUPS + PING_SAMPLES
    const times = []

    try {
      await this._warmConnection(session)
      onPhase(PING_WARMUPS / total)

      for (let index = 0; index < PING_SAMPLES; index++) {
        this._checkCancelled()
        times.push(await this._rtt(session))
        onPhase((PING_WARMUPS + index + 1) / total)
        if (index < PING_SAMPLES - 1) await sleep(PING_GAP_MS)
      }
    } finally {
      session.abort()
      this.#sessions.delete(session)
    }

    const stats = rttStats(times, { warmups: 0 })
    if (stats.samples === 0) throw new Error('O servidor não respondeu às amostras de ping.')
    return { median: stats.median, jitter: stats.jitter }
  }

  /* ------------------------------------------------------- ping sob carga */

  /**
   * Sondas leves durante o download/upload, numa conexão própria e aquecida:
   * a fila medida é a da rede (bufferbloat), não a do cliente HTTP.
   */
  async _startProbes() {
    this.#probeTimes = []
    this.#probeInFlight = false
    this.#probeSession = this._newSession()

    await this._warmConnection(this.#probeSession)
    this._checkCancelled()

    const probe = () => {
      if (this.#probeInFlight || this._isCancelled() || !this.#probeSession) return
      this.#probeInFlight = true

      this._rtt(this.#probeSession)
        .then((time) => {
          this.#probeTimes.push(time)
        })
        .catch(() => {
          // sonda é melhor esforço: erro de rede não invalida a vazão
        })
        .finally(() => {
          this.#probeInFlight = false
        })
    }

    probe()
    this.#probeTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, PROBE_INTERVAL_MS, () => {
      probe()
      return GLib.SOURCE_CONTINUE
    })
  }

  _stopProbes() {
    if (this.#probeTimer) {
      GLib.source_remove(this.#probeTimer)
      this.#probeTimer = 0
    }
    if (this.#probeSession) {
      this.#probeSession.abort()
      this.#sessions.delete(this.#probeSession)
      this.#probeSession = null
    }
    this.#probeInFlight = false
  }

  /* ------------------------------------------------------------- vazão */

  /**
   * Roda uma etapa por uma janela de tempo fixa em N conexões independentes e
   * devolve a vazão do regime estável (após o slow start).
   */
  async _runPhase(kind, { chunkMB = DEFAULT_DOWNLOAD_CHUNK_MB, windowMs = DOWNLOAD_WINDOW_MS, onProgress = () => {} } = {}) {
    const count = kind === 'upload' ? UPLOAD_STREAMS : DOWNLOAD_STREAMS
    const totalMs = WARMUP_MS + windowMs
    const counter = { bytes: 0 }
    const samples = [{ at: 0, bytes: 0 }]

    const started = GLib.get_monotonic_time()
    const deadline = started + totalMs * 1000
    const chunkBytes = chunkMB * 1024 * 1024
    // Estado compartilhado do rate limit: um 429 corta o bloco para todos.
    const state = {
      chunkBytes: kind === 'upload' ? UPLOAD_CHUNK : chunkBytes,
      throttleUntil: 0,
    }

    const sessions = []
    for (let index = 0; index < count; index++) sessions.push(this._newSession())

    const workers = sessions.map((session) =>
      kind === 'upload'
        ? this._uploadWorker(session, counter, deadline, state)
        : this._downloadWorker(session, counter, deadline, state),
    )

    const timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SAMPLE_INTERVAL_MS, () => {
      const at = (GLib.get_monotonic_time() - started) / 1000
      samples.push({ at, bytes: counter.bytes })
      onProgress(Math.min(1, at / totalMs), liveMbps(samples))
      return GLib.SOURCE_CONTINUE
    })

    try {
      const failure = await this._waitOrCancel(workers, deadline)

      if (this._isCancelled()) throw new CancelledError()
      if (counter.bytes === 0) {
        throw failure instanceof Error
          ? failure
          : new Error('Nenhum byte trafegou durante o teste.')
      }
    } finally {
      if (timer) GLib.source_remove(timer)
      for (const session of sessions) {
        session.abort()
        this.#sessions.delete(session)
      }
    }

    samples.push({
      at: (GLib.get_monotonic_time() - started) / 1000,
      bytes: counter.bytes,
    })

    return {
      mbps: steadyMbps(samples, { warmupMs: WARMUP_MS, windowMs: STABLE_WINDOW_MS }),
      bytes: counter.bytes,
    }
  }

  /**
   * Espera todos os workers, mas não fica preso se o cancelamento abortou um
   * socket no meio do caminho. Devolve o primeiro erro, se houver.
   */
  _waitOrCancel(workers, deadline) {
    return new Promise((resolve) => {
      let settled = false
      const finish = (failure) => {
        if (settled) return
        settled = true
        resolve(failure ?? null)
      }

      Promise.allSettled(workers).then((results) => {
        const failed = results.find((result) => result.status === 'rejected')
        finish(failed?.reason)
      })

      // Cancela na hora e não deixa um servidor travado segurar a etapa:
      // 1,5 s depois da janela a medição fecha com o que já passou.
      GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
        if (settled) return GLib.SOURCE_REMOVE
        if (this._isCancelled()) {
          finish(null)
          return GLib.SOURCE_REMOVE
        }
        if (GLib.get_monotonic_time() > deadline + 1500 * 1000) {
          finish(null)
          return GLib.SOURCE_REMOVE
        }
        return GLib.SOURCE_CONTINUE
      })
    })
  }

  /** Corpo do upload: zeros alocados uma vez por tamanho (8 MB e 1 MB). */
  _uploadBody(size = UPLOAD_CHUNK) {
    const key = Math.max(MIN_CHUNK_BYTES, Math.round(size))
    if (!this.#uploadBodies.has(key))
      this.#uploadBodies.set(key, new GLib.Bytes(new Uint8Array(key)))
    return this.#uploadBodies.get(key)
  }

  /** Espera curta para o rate limit passar, sem travar a Shell. */
  async _waitThrottle(state) {
    const waitUs = state.throttleUntil - GLib.get_monotonic_time()
    if (waitUs > 0) await sleep(Math.min(800, Math.ceil(waitUs / 1000)))
  }

  /**
   * Um fluxo de download: GETs grandes em sequência na mesma conexão.
   * Cada bloco lido soma no contador compartilhado (nada de esperar o MB).
   */
  async _downloadWorker(session, counter, deadline, state) {
    while (!this._isCancelled() && GLib.get_monotonic_time() < deadline) {
      await this._waitThrottle(state)
      if (this._isCancelled() || GLib.get_monotonic_time() >= deadline) return

      const message = Soup.Message.new('GET', `${DOWNLOAD_URL}${state.chunkBytes}&r=${nonce()}`)
      if (!message) return
      message.request_headers.append('Cache-Control', 'no-store')

      let body
      try {
        body = await this._sendAndRead(session, message)
      } catch (error) {
        if (this._isCancelled()) throw new CancelledError()
        throw error
      }

      const status = statusOf(message)
      if (status === 429) {
        // Rate limit do Cloudflare: bloco menor e uma pausa curta.
        state.chunkBytes = MIN_CHUNK_BYTES
        state.throttleUntil = GLib.get_monotonic_time() + THROTTLE_BACKOFF_MS * 1000
        continue
      }
      if (status >= 400) throw new Error(`O servidor de download respondeu ${status}.`)

      // Blocos de 5 MB chegam em ~50 ms a 800 Mbps: o contador acompanha o
      // tráfego quase em tempo real e as janelas de 1 s saem estáveis.
      counter.bytes += body?.get_size?.() ?? state.chunkBytes
    }
  }

  /**
   * Um fluxo de upload: POSTs de 8 MB com corpo pré-alocado em sequência.
   * O contador recebe o bloco quando ele termina de sair.
   */
  async _uploadWorker(session, counter, deadline, state) {
    while (!this._isCancelled() && GLib.get_monotonic_time() < deadline) {
      await this._waitThrottle(state)
      if (this._isCancelled() || GLib.get_monotonic_time() >= deadline) return

      const body = this._uploadBody(state.chunkBytes)
      const message = Soup.Message.new('POST', `${UPLOAD_URL}?r=${nonce()}`)
      if (!message) return
      message.request_headers.append('Cache-Control', 'no-store')
      message.set_request_body_from_bytes('application/octet-stream', body)

      try {
        await this._sendAndRead(session, message)
      } catch (error) {
        if (this._isCancelled()) throw new CancelledError()
        throw error
      }

      const status = statusOf(message)
      if (status === 429) {
        state.chunkBytes = MIN_CHUNK_BYTES
        state.throttleUntil = GLib.get_monotonic_time() + THROTTLE_BACKOFF_MS * 1000
        continue
      }
      if (status >= 400) throw new Error(`O servidor de upload respondeu ${status}.`)

      counter.bytes += body.get_size()
    }
  }

  destroy() {
    this.cancel()
    this._closeSessions()
    this.#uploadBodies.clear()
  }
}

/** Vazão aproximada dos últimos 1 s de amostras (só para a UI). */
function liveMbps(samples, windowMs = 1000) {
  const points = samples.filter((sample) => Number.isFinite(sample?.at))
  if (points.length < 2) return 0

  const end = points[points.length - 1]
  let start = points[0]
  for (let index = points.length - 2; index >= 0; index--) {
    if (end.at - points[index].at > windowMs) break
    start = points[index]
  }

  const span = end.at - start.at
  const delta = end.bytes - start.bytes
  if (span < 300 || delta <= 0) return 0

  return Math.round(((delta * 8) / (span / 1000) / 1000000) * 10) / 10
}
