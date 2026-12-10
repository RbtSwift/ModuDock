/*
 * ModuDock — Rede & Velocidade: histórico em disco.
 *
 * Cada teste concluído vira uma entrada em
 * ~/.local/share/modudock/speedtest-history.json (padrão XDG). A gravação é
 * atômica (arquivo temporário + rename pelo próprio Gio) para um desligamento
 * no meio da escrita não deixar o JSON pela metade, e o arquivo ilegível vira
 * uma lista vazia em vez de travar o popover.
 *
 * O arquivo guarda no máximo MAX_ENTRIES testes, do mais novo para o mais
 * antigo. Este módulo só conhece disco e dados: nada de St/Clutter, então roda
 * num `gjs` puro nos testes.
 */

import Gio from 'gi://Gio'
import GLib from 'gi://GLib'

export const MAX_ENTRIES = 500
const FILE_VERSION = 1

/** Caminho padrão do histórico (respeita XDG_DATA_HOME). */
export function defaultHistoryPath() {
  return GLib.build_filenamev([
    GLib.get_user_data_dir(),
    'modudock',
    'speedtest-history.json',
  ])
}

function text(value, fallback = '') {
  if (value === null || value === undefined) return fallback
  return String(value)
}

function bounded(value) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return 0
  return Math.max(0, Math.round(parsed * 10) / 10)
}

/**
 * Contador de bytes de uma entrada.
 *
 * Registros antigos não têm o campo: viram 0 (desconhecido) em vez de NaN,
 * e o histórico continua legível sem migração.
 */
function bytes(value) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) return 0
  return Math.round(parsed)
}

function score(value) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return 0
  return Math.min(100, Math.max(0, Math.round(parsed)))
}

/** Uma entrada válida, com os campos que o popover e os relatórios leem. */
export function sanitizeEntry(raw) {
  if (!raw || typeof raw !== 'object') return null

  const id = text(raw.id)
  const timestamp = text(raw.timestamp)
  if (!id || !timestamp) return null

  const scores = raw.scores && typeof raw.scores === 'object' ? raw.scores : {}

  return {
    id,
    timestamp,
    connectionType: text(raw.connectionType, 'Cabo'),
    interfaceName: text(raw.interfaceName),
    networkName: text(raw.networkName),
    isp: text(raw.isp),
    publicIp: text(raw.publicIp),
    serverLocation: text(raw.serverLocation),
    downloadMbps: bounded(raw.downloadMbps),
    uploadMbps: bounded(raw.uploadMbps),
    pingIdleMs: bounded(raw.pingIdleMs),
    pingDownloadMs: bounded(raw.pingDownloadMs),
    pingUploadMs: bounded(raw.pingUploadMs),
    jitterMs: bounded(raw.jitterMs),
    downloadBytes: bytes(raw.downloadBytes),
    uploadBytes: bytes(raw.uploadBytes),
    scores: {
      browse: score(scores.browse),
      gaming: score(scores.gaming),
      streaming: score(scores.streaming),
      videoCall: score(scores.videoCall),
    },
  }
}

/** Nome de arquivo sugerido para os exportadores. */
export function suggestedFileName(extension, date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0')
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  return `ModuDock_Velocidade_${day}.${extension}`
}

/**
 * Histórico de testes.
 *
 * `path` é injetável para os testes gravarem em /tmp sem tocar no histórico
 * real do usuário.
 */
export class SpeedHistory {
  constructor(path = defaultHistoryPath()) {
    this._path = path
  }

  get path() {
    return this._path
  }

  /** Lista do mais novo para o mais antigo; arquivo ausente ou quebrado = []. */
  readSync() {
    if (!GLib.file_test(this._path, GLib.FileTest.EXISTS)) return []

    let contents
    try {
      const [ok, data] = GLib.file_get_contents(this._path)
      if (!ok || !data) return []
      contents = new TextDecoder().decode(data)
    } catch (error) {
      console.error(`ModuDock: histórico de velocidade ilegível — ${error}`)
      return []
    }

    let parsed
    try {
      parsed = JSON.parse(contents)
    } catch (error) {
      console.error(`ModuDock: JSON do histórico de velocidade quebrado — ${error}`)
      return []
    }

    const list = Array.isArray(parsed) ? parsed : parsed?.entries
    if (!Array.isArray(list)) return []

    return list
      .map(sanitizeEntry)
      .filter((entry) => entry !== null)
      .sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)))
      .slice(0, MAX_ENTRIES)
  }

  /** Grava a lista inteira de forma atômica (temp + replace no destino). */
  writeSync(entries) {
    const list = (Array.isArray(entries) ? entries : [])
      .map(sanitizeEntry)
      .filter((entry) => entry !== null)
      .slice(0, MAX_ENTRIES)

    const folder = GLib.path_get_dirname(this._path)
    GLib.mkdir_with_parents(folder, 0o700)

    const payload = new TextEncoder().encode(
      JSON.stringify({ version: FILE_VERSION, entries: list }, null, 2),
    )

    try {
      Gio.File.new_for_path(this._path).replace_contents(
        payload,
        null,
        false,
        Gio.FileCreateFlags.REPLACE_DESTINATION,
        null,
      )
      return true
    } catch (error) {
      console.error(`ModuDock: falha ao gravar o histórico de velocidade — ${error}`)
      return false
    }
  }

  /** Acrescenta um teste no topo e devolve a lista resultante. */
  addSync(entry) {
    const clean = sanitizeEntry(entry)
    if (!clean) return this.readSync()

    const list = [clean, ...this.readSync().filter((item) => item.id !== clean.id)]
      .slice(0, MAX_ENTRIES)

    this.writeSync(list)
    return list
  }

  removeSync(id) {
    const list = this.readSync().filter((entry) => entry.id !== id)
    this.writeSync(list)
    return list
  }

  clearSync() {
    this.writeSync([])
    return []
  }

  /** Resumo dos testes salvos: médias, picos, mínimos e contagem. */
  static summarize(entries = []) {
    const list = (entries ?? []).filter(Boolean)
    if (list.length === 0) {
      return { count: 0, download: null, upload: null, ping: null }
    }

    const stats = (key) => {
      const values = list
        .map((entry) => Number(entry[key]))
        .filter((value) => Number.isFinite(value) && value > 0)
      if (values.length === 0) return { average: 0, max: 0, min: 0 }
      const sum = values.reduce((total, value) => total + value, 0)
      return {
        average: Math.round((sum / values.length) * 10) / 10,
        max: Math.round(Math.max(...values) * 10) / 10,
        min: Math.round(Math.min(...values) * 10) / 10,
      }
    }

    return {
      count: list.length,
      download: stats('downloadMbps'),
      upload: stats('uploadMbps'),
      ping: stats('pingIdleMs'),
    }
  }
}
