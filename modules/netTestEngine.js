/*
 * ModuDock — Rede & Velocidade: motor de medição.
 *
 * O destino padrão é o endpoint público do Cloudflare (speed.cloudflare.com),
 * que não pede chave e é o mesmo servidor de 1.1.1.1. Também aceita um servidor
 * próprio na rede local, que serve /downloading (GET grande) e /upload (POST).
 *
 *   1. /meta            → IP público, provedor, cidade e datacenter (fallback mudo)
 *   2. ping ocioso      → 2 aquecimentos + 11 amostras numa conexão keep-alive
 *   3. download         → N conexões TCP independentes por uma janela fixa
 *   4. upload           → N conexões TCP independentes, corpo pré-alocado
 *
 * Por que não uma conexão só: acima de ~300 Mbps um único fluxo TCP esbarra na
 * janela de congestionamento e no limite da própria conexão. Cada worker tem a
 * própria Soup.Session, ou seja, o próprio pool e o próprio socket; cinco
 * sessões abrem cinco conexões TCP reais e o link inteiro é usado.
 *
 * Cada etapa descarta os primeiros 1,5 s (TCP slow start) e calcula o resultado
 * pela taxa de janelas deslizantes de 1 s no regime estável, com média aparada
 * nos extremos — não por total_bytes / tempo_total, que sempre subestima.
 *
 * O Cloudflare limita resposta grande em paralelo (429): 5 MB × 5 fluxos mede
 * 800 Mbps sem recusa, 25 MB × 5 zera a etapa. O bloco fica em 5 MB e, se vier
 * 429, o motor corta para 1 MB e espera 400 ms em vez de falhar. Num servidor
 * próprio da LAN o bloco não existe: o arquivo é lido inteiro em fluxo.
 *
 * O ping roda numa conexão própria já aquecida (2 requisições descartadas) e
 * cada amostra tem timeout de 5 s: amostra perdida é pulada, não derruba o
 * teste. As sondas de ping sob carga usam outra conexão, separada dos fluxos
 * pesados, para ler o bufferbloat da rede e não a fila do cliente HTTP.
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
 * Alvo do ping e das sondas no Cloudflare.
 *
 * O /cdn-cgi/trace responde em ~9 ms nesta rede (ICMP ao mesmo edge: 3,5 ms),
 * enquanto o /__down?bytes=0 gasta ~22 ms e sofre picos de ~150 ms por rate
 * limit do endpoint de velocidade: era isso que inflava o ping “ocioso”.
 */
export const PING_URL = 'https://speed.cloudflare.com/cdn-cgi/trace'

/** Fluxos simultâneos por sentido no Cloudflare. */
export const DOWNLOAD_STREAMS = 5
export const UPLOAD_STREAMS = 4

/** Limite de conexões num servidor personalizado (LAN). */
export const MAX_STREAMS = 16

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
 * Bloco por requisição de download no Cloudflare.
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

/** Quantas vezes um fluxo tenta de novo antes de considerar a rede caída. */
export const MAX_STREAM_RETRIES = 3
const RETRY_DELAY_MS = 250

/** Ping: cada amostra vale no máximo isto antes de ser descartada. */
export const PING_TIMEOUT_MS = 5000
const PROBE_INTERVAL_MS = 280
const PING_SAMPLES = 11
const PING_WARMUPS = 2
const PING_GAP_MS = 60
const META_TIMEOUT_SECONDS = 6

const READ_CHUNK = 256 * 1024
const MAX_SERIES_POINTS = 200

/** Teste interrompido pelo usuário (não é erro de rede). */
export class CancelledError extends Error {
  constructor(message = 'Teste cancelado.') {
    super(message)
    this.name = 'CancelledError'
  }
}

/** Uma amostra de ping estourou o tempo e foi descartada. */
export class TimeoutError extends Error {
  constructor(message = 'Sem resposta a tempo.') {
    super(message)
    this.name = 'TimeoutError'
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

/**
 * Executa uma tarefa com limite de tempo.
 *
 * O `onTimeout` existe para cancelar a requisição que ficou pendurada: sem ele
 * o socket continuaria aberto esperando um servidor que não responde.
 */
export function withTimeout(task, ms, onTimeout = () => {}) {
  return new Promise((resolve, reject) => {
    let settled = false

    const timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(1, Math.round(ms)), () => {
      if (settled) return GLib.SOURCE_REMOVE
      settled = true
      try {
        onTimeout()
      } catch {
        // o cancelamento é melhor esforço
      }
      reject(new TimeoutError(`Sem resposta em ${Math.round(ms / 1000)} s.`))
      return GLib.SOURCE_REMOVE
    })

    const finish = (callback, value) => {
      if (settled) return
      settled = true
      if (timer) GLib.source_remove(timer)
      callback(value)
    }

    Promise.resolve()
      .then(task)
      .then(
        (value) => finish(resolve, value),
        (error) => finish(reject, error),
      )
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

/**
 * Jitter: média das metades mais baixas das variações entre amostras.
 *
 * Um pico isolado de 300 ms não é o jitter da conexão, é um soluço. Ordenar as
 * diferenças e médiar só as 50% menores ignora o soluço sem esconder o que é
 * constante — o número deixa de estourar por causa de uma amostra.
 */
export function jitterOf(samples = []) {
  const list = samples.filter((value) => Number.isFinite(value))
  if (list.length < 2) return 0

  const deltas = []
  for (let index = 1; index < list.length; index++)
    deltas.push(Math.abs(list[index] - list[index - 1]))

  const sorted = deltas.sort((a, b) => a - b)
  const kept = Math.max(1, Math.ceil(sorted.length * 0.5))
  const total = sorted.slice(0, kept).reduce((sum, value) => sum + value, 0)

  return Math.round((total / kept) * 10) / 10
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
  text = text.replace(/\s*[-–]?\s*TELECOMUNICA(?:[CÇ][OÕ]ES|[CÇ][ÃA]O)$/i, '')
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

/* ---------------------------------------------------------- servidores */

/** O destino padrão: o endpoint público do Cloudflare. */
export function cloudflareServer() {
  return {
    id: 'cloudflare',
    label: 'Cloudflare',
    host: 'speed.cloudflare.com',
    downloadUrl: DOWNLOAD_URL,
    uploadUrl: UPLOAD_URL,
    pingUrl: PING_URL,
    pingMethod: 'GET',
    chunked: true,
    streams: { download: DOWNLOAD_STREAMS, upload: UPLOAD_STREAMS },
  }
}

/**
 * Lê uma URL de servidor personalizado (LAN).
 *
 * Aceita só http/https com host. O resultado é o mesmo formato do Cloudflare,
 * com os caminhos /downloading (GET) e /upload (POST) que qualquer servidor
 * estático configurado para o teste serve.
 */
export function parseServerUrl(input) {
  const raw = String(input ?? '').trim()
  if (!raw) return null

  let uri
  try {
    uri = GLib.Uri.parse(raw, GLib.UriFlags.NONE)
  } catch {
    return null
  }

  const scheme = String(uri.get_scheme() ?? '').toLowerCase()
  const host = uri.get_host()
  if ((scheme !== 'http' && scheme !== 'https') || !host) return null

  const base = raw.replace(/\/+$/, '')
  const port = uri.get_port()
  const hostLabel = port > 0 ? `${host}:${port}` : host

  return {
    id: 'custom',
    label: 'LAN',
    host: hostLabel,
    base,
    downloadUrl: `${base}/downloading`,
    uploadUrl: `${base}/upload`,
    pingUrl: `${base}/downloading`,
    pingMethod: 'HEAD',
    chunked: false,
    streams: { download: DOWNLOAD_STREAMS, upload: UPLOAD_STREAMS },
  }
}

/**
 * Servidor a usar a partir das preferências.
 *
 * Sem modo personalizado (ou com URL inválida) volta o Cloudflare. O motor não
 * escolhe servidor sozinho: quem decide é a preferência do usuário.
 */
export function serverFromSettings({ mode = 'cloudflare', url = '', streams = 0 } = {}) {
  const custom = mode === 'custom' ? parseServerUrl(url) : null
  const server = custom ?? cloudflareServer()

  const wanted = Math.round(Number(streams) || 0)
  if (server.id === 'custom' && wanted > 0) {
    const count = Math.min(MAX_STREAMS, Math.max(1, wanted))
    server.streams = {
      download: count,
      upload: Math.max(1, Math.min(MAX_STREAMS, Math.round(count * 0.8) || 1)),
    }
  }
  return server
}

/** Garante um servidor válido (objeto pronto ou o Cloudflare). */
export function normalizeServer(input) {
  if (input && typeof input === 'object' && input.downloadUrl) return input
  return cloudflareServer()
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
  #metaContext = null
  #sessions = new Set()
  #probeSession = null
  #probeTimer = 0
  #probeTimes = []
  #probeInFlight = false
  #uploadBodies = new Map()
  /**
   * Requisições em voo, cada uma com o próprio Gio.Cancellable.
   *
   * Um Cancellable compartilhado por todas as sessões parecia mais simples,
   * mas dentro da Shell ele pode ser cancelado por fora (abort de sessão) e
   * derrubava o teste inteiro com "Teste cancelado". Com um objeto por
   * requisição, o estrago máximo é aquela requisição, que o worker repete.
   */
  #pending = new Set()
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
    this.#metaContext?.cancel()
    for (const cancellable of this.#pending) cancellable.cancel()
    this.#pending.clear()
    for (const session of this.#sessions) session.abort()
  }

  _isCancelled() {
    return this.#cancelled
  }

  /** Cancellable só desta requisição, já cancelado se o teste foi cancelado. */
  _newRequestCancellable() {
    const cancellable = new Gio.Cancellable()
    if (this.#cancelled) cancellable.cancel()
    else this.#pending.add(cancellable)
    return cancellable
  }

  _releaseCancellable(cancellable) {
    this.#pending.delete(cancellable)
  }

  _checkCancelled() {
    if (this._isCancelled()) throw new CancelledError()
  }

  /**
   * Teste completo.
   *
   * @param {object} options
   * @param {number} options.sizeMB tamanho de cada bloco de download no Cloudflare
   * @param {object} options.server destino (`serverFromSettings`)
   * @param {(phase: string, fraction: number) => void} options.onPhase
   * @param {(phase: string, mbps: number) => void} options.onProgress
   */
  async run({ sizeMB = DEFAULT_DOWNLOAD_CHUNK_MB, server = null, onPhase = () => {}, onProgress = () => {} } = {}) {
    if (this._running) throw new Error('Já existe um teste em andamento.')

    this._running = true
    this.#cancelled = false
    this.#pending.clear()

    const target = normalizeServer(server)

    // O ajuste do usuário é um teto; o teto real é o que o Cloudflare aceita.
    const chunkMB = Math.min(
      SAFE_DOWNLOAD_CHUNK_MB,
      Math.max(1, Math.round(Number(sizeMB) || DEFAULT_DOWNLOAD_CHUNK_MB)),
    )

    try {
      // Metadados só existem no Cloudflare; num servidor da LAN não há o que
      // perguntar e o teste não pode atrasar por causa disso.
      const meta = target.id === 'cloudflare' ? await this._metadata() : {}
      this._checkCancelled()

      onPhase('ping', 0)
      const idle = await this._measureIdle(target, (fraction) => onPhase('ping', fraction))
      onPhase('ping', 1)

      onPhase('download', 0)
      await this._startProbes(target)
      const download = await this._runPhase('download', {
        server: target,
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
      await this._startProbes(target)
      const upload = await this._runPhase('upload', {
        server: target,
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
        streams: target.streams,
        server: { id: target.id, label: target.label, host: target.host },
        series: { download: download.series, upload: upload.series },
        meta,
      }
    } finally {
      this._stopProbes()
      this._closeSessions()
      this.#pending.clear()
      this._running = false
    }
  }

  /**
   * Só latência: 2 aquecimentos + 11 amostras numa conexão já aberta.
   * @returns {Promise<{pingIdleMs: number, jitterMs: number, meta: object}>}
   */
  async pingOnly({ server = null, onPhase = () => {} } = {}) {
    if (this._running) throw new Error('Já existe um teste em andamento.')

    this._running = true
    this.#cancelled = false
    this.#pending.clear()

    const target = normalizeServer(server)

    try {
      const meta = target.id === 'cloudflare' ? await this._metadata() : {}
      this._checkCancelled()
      const idle = await this._measureIdle(target, onPhase)
      return {
        pingIdleMs: idle.median,
        jitterMs: idle.jitter,
        skipped: idle.skipped,
        server: { id: target.id, label: target.label, host: target.host },
        meta,
      }
    } finally {
      this._closeSessions()
      this.#pending.clear()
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

  /**
   * Requisição inteira na sessão dada (corpo lido até o fim).
   *
   * Sem `cancellable` explícito, a requisição ganha o próprio objeto e o
   * devolve ao terminar — é o que impede um abort de sessão de cancelar o
   * teste todo.
   */
  _sendAndRead(session, message, cancellable = null) {
    const own = cancellable ? null : this._newRequestCancellable()
    const used = cancellable ?? own

    return new Promise((resolve, reject) => {
      session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, used, (source, result) => {
        try {
          resolve(source.send_and_read_finish(result))
        } catch (error) {
          reject(this._isCancelled() ? new CancelledError() : error)
        }
      })
    }).finally(() => {
      if (own) this._releaseCancellable(own)
    })
  }

  /** Abre a resposta e devolve o fluxo do corpo (sem ler nada ainda). */
  _openStream(session, message) {
    const cancellable = this._newRequestCancellable()

    return new Promise((resolve, reject) => {
      session.send_async(message, GLib.PRIORITY_DEFAULT, cancellable, (source, result) => {
        try {
          resolve(source.send_finish(result))
        } catch (error) {
          reject(this._isCancelled() ? new CancelledError() : error)
        }
      })
    }).finally(() => this._releaseCancellable(cancellable))
  }

  /** Próximo pedaço do corpo (GBytes de 0 bytes = fim da resposta). */
  _readChunk(stream) {
    const cancellable = this._newRequestCancellable()

    return new Promise((resolve, reject) => {
      stream.read_bytes_async(READ_CHUNK, GLib.PRIORITY_DEFAULT, cancellable, (input, result) => {
        try {
          resolve(input.read_bytes_finish(result))
        } catch (error) {
          reject(this._isCancelled() ? new CancelledError() : error)
        }
      })
    }).finally(() => this._releaseCancellable(cancellable))
  }

  /** Abre a conexão (TCP + TLS) e deixa a sessão quente para as amostras. */
  async _warmConnection(session, server, times = PING_WARMUPS) {
    for (let index = 0; index < times; index++) {
      this._checkCancelled()
      const message = Soup.Message.new(server.pingMethod, pingTarget(server))
      if (!message) return
      message.request_headers.append('Cache-Control', 'no-store')
      try {
        await withTimeout(
          () => this._sendAndRead(session, message),
          PING_TIMEOUT_MS,
          () => {},
        )
      } catch (error) {
        if (this._isCancelled()) throw new CancelledError()
        // aquecimento é melhor esforço
      }
    }
  }

  /* ---------------------------------------------------------------- RTT */

  /**
   * RTT de uma requisição já na conexão aberta, em ms.
   * Estoura TimeoutError quando o servidor não responde em PING_TIMEOUT_MS.
   */
  async _rtt(session, server) {
    const message = Soup.Message.new(server.pingMethod, pingTarget(server))
    if (!message) throw new Error('Endereço de ping inválido.')
    message.request_headers.append('Cache-Control', 'no-store')

    const sample = this._newRequestCancellable()
    const started = GLib.get_monotonic_time()

    try {
      await withTimeout(
        () => this._sendAndRead(session, message, sample),
        PING_TIMEOUT_MS,
        () => sample.cancel(),
      )
    } finally {
      this._releaseCancellable(sample)
    }

    return Math.round((GLib.get_monotonic_time() - started) / 10) / 100
  }

  /**
   * Ping ocioso e jitter na mesma conexão keep-alive.
   *
   * As duas primeiras amostras pagam TCP+TLS e são descartadas. Amostra que
   * estoura o timeout é pulada: uma perda isolada não invalida a medição.
   */
  async _measureIdle(server, onPhase = () => {}) {
    const session = this._newSession()
    const total = PING_WARMUPS + PING_SAMPLES
    const times = []
    let skipped = 0

    try {
      await this._warmConnection(session, server)
      onPhase(PING_WARMUPS / total)

      for (let index = 0; index < PING_SAMPLES; index++) {
        this._checkCancelled()
        try {
          times.push(await this._rtt(session, server))
        } catch (error) {
          if (error instanceof CancelledError) throw error
          if (this._isCancelled()) throw new CancelledError()
          skipped++
        }
        onPhase((PING_WARMUPS + index + 1) / total)
        if (index < PING_SAMPLES - 1) await sleep(PING_GAP_MS)
      }
    } finally {
      session.abort()
      this.#sessions.delete(session)
    }

    const stats = rttStats(times, { warmups: 0 })
    if (stats.samples === 0) {
      throw new Error(
        skipped > 0
          ? `O servidor não respondeu a ${skipped} amostra(s) de ping em ${Math.round(PING_TIMEOUT_MS / 1000)} s.`
          : 'O servidor não respondeu às amostras de ping.',
      )
    }
    return { median: stats.median, jitter: stats.jitter, skipped }
  }

  /* ------------------------------------------------------- ping sob carga */

  /**
   * Sondas leves durante o download/upload, numa conexão própria e aquecida:
   * a fila medida é a da rede (bufferbloat), não a do cliente HTTP.
   */
  async _startProbes(server) {
    this.#probeTimes = []
    this.#probeInFlight = false
    this.#probeSession = this._newSession()

    await this._warmConnection(this.#probeSession, server)
    this._checkCancelled()

    const probe = () => {
      if (this.#probeInFlight || this._isCancelled() || !this.#probeSession) return
      this.#probeInFlight = true

      this._rtt(this.#probeSession, server)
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
   * devolve a vazão do regime estável (após o slow start) e a curva ao vivo.
   */
  async _runPhase(kind, {
    server = cloudflareServer(),
    chunkMB = DEFAULT_DOWNLOAD_CHUNK_MB,
    windowMs = DOWNLOAD_WINDOW_MS,
    onProgress = () => {},
  } = {}) {
    const count = kind === 'upload'
      ? server.streams?.upload ?? UPLOAD_STREAMS
      : server.streams?.download ?? DOWNLOAD_STREAMS
    const totalMs = WARMUP_MS + windowMs
    const counter = { bytes: 0 }
    const samples = [{ at: 0, bytes: 0 }]
    const series = []

    const started = GLib.get_monotonic_time()
    const deadline = started + totalMs * 1000
    const chunkBytes = chunkMB * 1024 * 1024
    // Estado compartilhado do rate limit: um 429 corta o bloco para todos.
    const state = {
      server,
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
      const mbps = liveMbps(samples)
      if (series.length < MAX_SERIES_POINTS) series.push({ at: Math.round(at), mbps })
      onProgress(Math.min(1, at / totalMs), mbps)
      return GLib.SOURCE_CONTINUE
    })

    try {
      const failure = await this._waitPhase(workers, deadline)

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
      series,
    }
  }

  /**
   * Espera todos os workers, mas não fica preso se o cancelamento abortou um
   * socket no meio do caminho. Devolve o primeiro erro, se houver.
   */
  _waitPhase(workers, deadline) {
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
   * Nova tentativa controlada: 3 falhas seguidas significam rede fora, não
   * soluço, e a etapa termina com o erro em vez de medir zero para sempre.
   */
  async _retryOrThrow(attempts, error) {
    if (this._isCancelled()) throw new CancelledError()
    const next = attempts + 1
    if (next > MAX_STREAM_RETRIES) throw error
    await sleep(RETRY_DELAY_MS * next)
    return next
  }

  /** URL do download: o Cloudflare recebe bytes=; a LAN recebe o arquivo. */
  _downloadTarget(server, chunkBytes) {
    return server.chunked
      ? `${server.downloadUrl}${chunkBytes}&r=${nonce()}`
      : `${server.downloadUrl}${server.downloadUrl.includes('?') ? '&' : '?'}r=${nonce()}`
  }

  /**
   * Um fluxo de download: lê o corpo em pedaços e soma no contador na hora.
   *
   * A leitura em fluxo evita esperar o bloco inteiro: a UI atualiza a cada
   * 200 ms e o contador acompanha os bytes que realmente chegaram. O prazo é
   * conferido antes de cada leitura, então uma resposta que trava não segura
   * a etapa (o watchdog de `_waitPhase` fecha o resto).
   */
  async _downloadWorker(session, counter, deadline, state) {
    let attempts = 0

    while (!this._isCancelled() && GLib.get_monotonic_time() < deadline) {
      await this._waitThrottle(state)
      if (this._isCancelled() || GLib.get_monotonic_time() >= deadline) return

      const message = Soup.Message.new('GET', this._downloadTarget(state.server, state.chunkBytes))
      if (!message) return
      message.request_headers.append('Cache-Control', 'no-store')

      let stream
      try {
        stream = await this._openStream(session, message)
      } catch (error) {
        attempts = await this._retryOrThrow(attempts, error)
        continue
      }

      const status = statusOf(message)
      if (status === 429) {
        // Rate limit do Cloudflare: bloco menor e uma pausa curta.
        state.chunkBytes = MIN_CHUNK_BYTES
        state.throttleUntil = GLib.get_monotonic_time() + THROTTLE_BACKOFF_MS * 1000
        closeStream(stream)
        continue
      }
      if (status >= 400) {
        closeStream(stream)
        throw new Error(`O servidor de download respondeu ${status}.`)
      }

      attempts = 0

      try {
        while (true) {
          if (this._isCancelled()) throw new CancelledError()
          if (GLib.get_monotonic_time() >= deadline) return

          let chunk
          try {
            chunk = await this._readChunk(stream)
          } catch (error) {
            attempts = await this._retryOrThrow(attempts, error)
            break
          }

          const size = chunk?.get_size?.() ?? 0
          if (size === 0) break
          counter.bytes += size
        }
      } finally {
        // Fecha o corpo em TODA saída da resposta (fim, prazo, erro ou
        // cancelamento). Este close é o que libera a conexão no libsoup: sem
        // ele a sessão guarda o socket presa e, depois de alguns blocos, toda
        // requisição nova fica pendurada sem receber byte — o download parava
        // em ~100 MB e a UI mostrava só o pico do começo (~390 Mbps).
        closeStream(stream)
      }
    }
  }

  /**
   * Um fluxo de upload: POSTs com corpo pré-alocado em sequência.
   * O contador recebe o bloco quando ele termina de sair.
   */
  async _uploadWorker(session, counter, deadline, state) {
    let attempts = 0

    while (!this._isCancelled() && GLib.get_monotonic_time() < deadline) {
      await this._waitThrottle(state)
      if (this._isCancelled() || GLib.get_monotonic_time() >= deadline) return

      const body = this._uploadBody(state.chunkBytes)
      const base = state.server.uploadUrl
      const message = Soup.Message.new(
        'POST',
        `${base}${base.includes('?') ? '&' : '?'}r=${nonce()}`,
      )
      if (!message) return
      message.request_headers.append('Cache-Control', 'no-store')
      message.set_request_body_from_bytes('application/octet-stream', body)

      try {
        await this._sendAndRead(session, message)
      } catch (error) {
        attempts = await this._retryOrThrow(attempts, error)
        continue
      }

      const status = statusOf(message)
      if (status === 429) {
        state.chunkBytes = MIN_CHUNK_BYTES
        state.throttleUntil = GLib.get_monotonic_time() + THROTTLE_BACKOFF_MS * 1000
        continue
      }
      if (status >= 400) {
        throw new Error(
          status === 405
            ? 'O servidor recusou o POST em /upload (405). Configure o servidor para aceitar POST.'
            : `O servidor de upload respondeu ${status}.`,
        )
      }

      attempts = 0
      counter.bytes += body.get_size()
    }
  }

  destroy() {
    this.cancel()
    this._closeSessions()
    this.#uploadBodies.clear()
  }
}

/** URL do ping/sonda, com nonce para não bater em cache. */
function pingTarget(server) {
  const base = server.pingUrl
  return `${base}${base.includes('?') ? '&' : '?'}r=${nonce()}`
}

/** Fecha um corpo de resposta que não vai ser lido até o fim. */
function closeStream(stream) {
  try {
    stream.close(null)
  } catch {
    // já fechado ou já abortado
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

/** Espera curta que não bloqueia a thread da Shell. */
function sleep(ms) {
  return new Promise((resolve) => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      resolve()
      return GLib.SOURCE_REMOVE
    })
  })
}
