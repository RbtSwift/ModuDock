/*
 * ModuDock — Connect, Módulo 1: transferência de arquivos P2P.
 *
 * A ideia é a do LocalSend (quem recebe aceita uma oferta com os metadados e o
 * conteúdo vai cru, sem compressão) e a do Sefirah (nada entra sem a chave do
 * pareamento), mas o protocolo é o nosso: as mensagens viajam na sessão
 * WebSocket que o celular já abriu no pareamento (`phoneLinkCore`), então o
 * desktop e o app ModuDock não precisam de porta extra, servidor HTTP nem
 * nuvem.
 *
 * Fluxo (JSON de uma linha + quadros binários):
 *
 *   modudock.file.offer    {id, files:[{name, rel, size}], total, device}
 *   modudock.file.accept   {id}         receptor aceitou (tudo ou nada)
 *   modudock.file.reject   {id, reason}
 *   modudock.file.begin    {id, index}  começa o arquivo `index`
 *   (binário)                            pedaços de 32 KiB, sem compressão
 *   modudock.file.end      {id, index}  fim do arquivo `index`
 *   modudock.file.done     {id}         fim da transferência
 *   modudock.file.cancel   {id, reason}
 *   modudock.file.progress {id, received, total}
 *
 * Os arquivos chegam em `~/Downloads/ModuDock` (configurável), com a estrutura
 * de pastas preservada: enviar uma pasta inteira vira `pasta/sub/arquivo`. O
 * APK é só mais um arquivo — nada é renomeado nem recomprimido. O histórico
 * fica em `~/.local/share/modudock/phone-transfers.json` (0600) e é espelhado
 * em `connect-files-history` para as Preferências.
 *
 * Este arquivo não importa St nem o Shell: dá para testar com `gjs` puro.
 */

import Gio from 'gi://Gio'
import GLib from 'gi://GLib'

/* Mensagens do protocolo de arquivos. */
export const FILE_MESSAGE = {
  OFFER: 'modudock.file.offer',
  ACCEPT: 'modudock.file.accept',
  REJECT: 'modudock.file.reject',
  BEGIN: 'modudock.file.begin',
  END: 'modudock.file.end',
  DONE: 'modudock.file.done',
  CANCEL: 'modudock.file.cancel',
  PROGRESS: 'modudock.file.progress',
}

/* Eventos publicados no barramento do celular (o popover escuta todos). */
export const FILE_EVENT = {
  OFFER: 'connect.files.offer',
  UPDATE: 'connect.files.update',
  DONE: 'connect.files.done',
  ERROR: 'connect.files.error',
  HISTORY: 'connect.files.history',
}

const CHUNK_SIZE = 32 * 1024
const MAX_FILES = 500
const MAX_BYTES = 8 * 1024 * 1024 * 1024
const MAX_RELATIVE_DEPTH = 16
const HISTORY_LIMIT = 50
const PROGRESS_INTERVAL_US = 250 * 1000

const HISTORY_FILE = 'phone-transfers.json'

/* Pasta padrão: ~/Downloads/ModuDock (o campo vazio significa isso). */
export function defaultDownloadFolder() {
  return GLib.build_filenamev([GLib.get_home_dir(), 'Downloads', 'ModuDock'])
}

/** Expande `~` e resolve a pasta escolhida nas Preferências. */
export function resolveDownloadFolder(settings) {
  const raw = String(settings?.get_string?.('connect-files-folder') ?? '').trim()
  if (!raw) return Gio.File.new_for_path(defaultDownloadFolder())
  if (raw === '~') return Gio.File.new_for_path(GLib.get_home_dir())
  if (raw.startsWith('~/'))
    return Gio.File.new_for_path(GLib.build_filenamev([GLib.get_home_dir(), raw.slice(2)]))

  return Gio.File.new_for_path(raw)
}

/** Caminho curto para a interface (`~` no lugar da home). */
export function shortPath(path) {
  const home = GLib.get_home_dir()
  const text = String(path ?? '')
  return text.startsWith(`${home}/`) ? `~/${text.slice(home.length + 1)}` : text
}

export function formatBytes(bytes) {
  const value = Math.max(0, Number(bytes) || 0)
  if (value < 1024) return `${value} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let size = value / 1024
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit++
  }
  const decimals = size >= 100 ? 0 : 1
  return `${size.toFixed(decimals).replace('.', ',')} ${units[unit]}`
}

/* Caminho relativo seguro: sem `..`, sem absoluto, sem barra no começo. */
function sanitizeRelative(value, fallback = 'arquivo') {
  const parts = String(value ?? '')
    .replaceAll('\\', '/')
    .split('/')
    .map((part) => part.trim())
    .filter((part) => part && part !== '.' && part !== '..')

  if (!parts.length) return fallback
  return parts.slice(-MAX_RELATIVE_DEPTH).join('/')
}

/* Nome livre na pasta: `foto.png` → `foto (1).png`. */
function uniqueSibling(file) {
  if (!file.query_exists(null)) return file

  const name = file.get_basename()
  const parent = file.get_parent()
  const dot = name.lastIndexOf('.')
  const base = dot > 0 ? name.slice(0, dot) : name
  const extension = dot > 0 ? name.slice(dot) : ''

  for (let index = 1; index < 1000; index++) {
    const candidate = parent.get_child(`${base} (${index})${extension}`)
    if (!candidate.query_exists(null)) return candidate
  }

  return parent.get_child(`${base}-${Date.now()}${extension}`)
}

/* Leitura assíncrona: um pedaço por vez, sem travar a thread do Shell. */
function readChunk(stream, size) {
  return new Promise((resolve, reject) => {
    stream.read_bytes_async(size, GLib.PRIORITY_DEFAULT, null, (self, result) => {
      try {
        resolve(self.read_bytes_finish(result))
      } catch (error) {
        reject(error)
      }
    })
  })
}

/* Devolve o controle ao laço principal entre blocos (interface responsiva). */
function breathe() {
  return new Promise((resolve) => {
    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
      resolve()
      return GLib.SOURCE_REMOVE
    })
  })
}

export class PhoneFilesService {
  /**
   * @param {object} core núcleo do celular (phoneLinkCore)
   * @param {Gio.Settings} settings schema dos módulos
   */
  constructor(core, settings) {
    this._core = core
    this._settings = settings ?? null

    this._hooks = []
    this._settingsIds = []
    this._timeouts = new Set()

    this._pending = new Map()
    this._active = new Map()
    this._history = []
    this._historyId = GLib.build_filenamev([GLib.get_user_data_dir(), 'modudock', HISTORY_FILE])
    this._lastPublish = 0
  }

  /* ------------------------------------------------------------- ciclo */

  enable() {
    if (!this._core) return

    this._hooks.push(this._core.addSessionHandler((record, packet) => this._onPacket(record, packet)))
    this._hooks.push(this._core.addBinaryHandler((record, bytes) => this._onBinary(record, bytes)))

    if (this._settings) {
      this._settingsIds.push(this._settings.connect(
        'changed::connect-files-outbox',
        () => this._flushOutbox(),
      ))
    }

    this._loadHistory()
    this._publishHistory()
    this._flushOutbox()
  }

  disable() {
    for (const off of this._hooks) {
      try {
        off()
      } catch {
        // o núcleo já pode ter sido desligado
      }
    }
    this._hooks = []

    for (const id of this._settingsIds) this._settings?.disconnect(id)
    this._settingsIds = []

    for (const id of this._timeouts) GLib.source_remove(id)
    this._timeouts.clear()

    for (const transfer of this._active.values()) this._abort(transfer, 'cancelled')
    for (const transfer of this._pending.values()) this._closeStream(transfer)

    this._pending.clear()
    this._active.clear()
  }

  /* ------------------------------------------------------------ estado */

  get enabled() {
    return Boolean(this._core)
  }

  get folder() {
    return resolveDownloadFolder(this._settings)
  }

  get folderLabel() {
    return shortPath(this.folder.get_path())
  }

  get quickReceive() {
    return this._settings?.get_boolean('connect-files-quick-receive') ?? true
  }

  /** Ofertas aguardando decisão (chegam sem Recebimento Rápido). */
  get offers() {
    return [...this._pending.values()].map((transfer) => this._public(transfer))
  }

  /** Transferências em andamento, nas duas direções. */
  get transfers() {
    return [...this._active.values()].map((transfer) => this._public(transfer))
  }

  get busy() {
    return this._active.size > 0
  }

  get history() {
    return this._history.map((entry) => ({ ...entry }))
  }

  get isPhoneConnected() {
    return Boolean(this._core?.isDeviceConnected)
  }

  /**
   * O celular caiu: o que estava no ar não tem como continuar (a sessão
   * WebSocket era o único caminho dos arquivos).
   */
  syncPhoneState(connected) {
    if (connected) {
      // Arquivos escolhidos nas Preferências enquanto o celular estava fora
      // do ar saem agora, sem precisar mexer na chave de novo.
      this._flushOutbox()
      return
    }

    for (const transfer of [...this._active.values()])
      this._finish(transfer, 'failed', 'o celular desconectou')
    for (const transfer of [...this._pending.values()]) {
      this._pending.delete(transfer.id)
      this._publish(FILE_EVENT.UPDATE, this._public(transfer))
    }
  }

  _public(transfer) {
    const files = transfer.files
    const done = transfer.direction === 'in' ? transfer.received : transfer.sent

    return {
      id: transfer.id,
      direction: transfer.direction,
      status: transfer.status,
      device: transfer.deviceName,
      files: files.length,
      names: files.slice(0, 3).map((file) => file.name),
      name: files.length === 1 ? files[0].name : `${files.length} arquivos`,
      bytes: done,
      total: transfer.total,
      percent: transfer.total > 0 ? Math.min(100, Math.round((done / transfer.total) * 100)) : 0,
    }
  }

  /* --------------------------------------------------------- receber */

  _onPacket(record, packet) {
    if (!record?.connected || !record.deviceId) return
    if (!packet || typeof packet.t !== 'string') return
    if (typeof packet.id !== 'string' || !packet.id) return

    if (packet.t === FILE_MESSAGE.OFFER) {
      this._onOffer(record, packet)
      return
    }

    if (packet.t === FILE_MESSAGE.ACCEPT) {
      this._onAccept(record, packet)
      return
    }

    if (packet.t === FILE_MESSAGE.REJECT) {
      const transfer = this._active.get(packet.id)
      if (!transfer || transfer.direction !== 'out') return
      this._finish(transfer, 'declined', packet.reason ?? 'recusado pelo celular')
      return
    }

    if (packet.t === FILE_MESSAGE.BEGIN) {
      this._onBegin(record, packet)
      return
    }

    if (packet.t === FILE_MESSAGE.END) {
      this._onEnd(record, packet)
      return
    }

    if (packet.t === FILE_MESSAGE.DONE) {
      const transfer = this._active.get(packet.id)
      if (!transfer || transfer.direction !== 'in') return
      this._finish(transfer, 'received')
      return
    }

    if (packet.t === FILE_MESSAGE.CANCEL) {
      const transfer = this._active.get(packet.id) ?? this._pending.get(packet.id)
      if (!transfer) return
      this._pending.delete(packet.id)
      this._finish(transfer, 'cancelled', packet.reason ?? 'cancelado pelo celular')
      return
    }

    if (packet.t === FILE_MESSAGE.PROGRESS) {
      const transfer = this._active.get(packet.id)
      if (!transfer || transfer.direction !== 'out') return
      const received = Math.max(0, Math.trunc(Number(packet.received)) || 0)
      transfer.confirmed = received
      return
    }
  }

  _onOffer(record, packet) {
    if (this._pending.has(packet.id) || this._active.has(packet.id)) {
      this._core.sendToDevice(record.deviceId, {
        t: FILE_MESSAGE.REJECT,
        id: packet.id,
        reason: 'transferência repetida',
      })
      return
    }

    const files = this._normalizeFiles(packet.files)
    if (!files.length) {
      this._core.sendToDevice(record.deviceId, {
        t: FILE_MESSAGE.REJECT,
        id: packet.id,
        reason: 'nenhum arquivo válido',
      })
      return
    }

    const total = files.reduce((sum, file) => sum + file.size, 0)
    const device = this._core.devices?.find((candidate) => candidate.id === record.deviceId)

    const transfer = {
      id: packet.id,
      direction: 'in',
      deviceId: record.deviceId,
      deviceName: device?.name ?? packet.device ?? 'Celular',
      files,
      total,
      received: 0,
      status: 'offer',
      index: -1,
      stream: null,
      current: null,
      startedAt: Date.now(),
    }

    const trusted = Boolean(device?.trusted)
    if (this.quickReceive && trusted) {
      this._accept(transfer)
      return
    }

    this._pending.set(transfer.id, transfer)
    this._publish(FILE_EVENT.OFFER, this._public(transfer))
  }

  /** Aceita uma oferta (Recebimento Rápido ou botão do popover). */
  accept(id) {
    const transfer = this._pending.get(id)
    if (!transfer) return false

    this._pending.delete(id)
    return this._accept(transfer)
  }

  reject(id) {
    const transfer = this._pending.get(id)
    if (!transfer) return false

    this._pending.delete(id)
    this._core.sendToDevice(transfer.deviceId, {
      t: FILE_MESSAGE.REJECT,
      id,
      reason: 'recusado pelo usuário',
    })
    this._recordHistory(transfer, 'declined')
    this._publish(FILE_EVENT.UPDATE, this._public(transfer))
    return true
  }

  _accept(transfer) {
    const sent = this._core.sendToDevice(transfer.deviceId, {
      t: FILE_MESSAGE.ACCEPT,
      id: transfer.id,
    })

    if (!sent) {
      this._finish(transfer, 'failed', 'o celular desconectou')
      return false
    }

    transfer.status = 'receiving'
    this._active.set(transfer.id, transfer)
    this._publish(FILE_EVENT.UPDATE, this._public(transfer))
    return true
  }

  _onBegin(record, packet) {
    const transfer = this._active.get(packet.id)
    if (!transfer || transfer.direction !== 'in') return

    this._closeStream(transfer)

    const index = Math.trunc(Number(packet.index))
    const entry = transfer.files[index]
    if (!entry) return

    try {
      const base = this.folder
      GLib.mkdir_with_parents(base.get_path(), 0o755)

      const destination = uniqueSibling(base.resolve_relative_path(entry.rel))
      GLib.mkdir_with_parents(destination.get_parent().get_path(), 0o755)

      transfer.index = index
      transfer.current = entry
      transfer.current.path = destination.get_path()
      transfer.stream = destination.create(Gio.FileCreateFlags.NONE, null)
      transfer.fileWritten = 0
    } catch (error) {
      this._core.sendToDevice(record.deviceId, {
        t: FILE_MESSAGE.CANCEL,
        id: transfer.id,
        reason: 'não foi possível gravar',
      })
      this._finish(transfer, 'failed', String(error?.message ?? error))
    }
  }

  _onEnd(record, packet) {
    const transfer = this._active.get(packet.id)
    if (!transfer || transfer.direction !== 'in') return

    this._closeStream(transfer)
    this._publish(FILE_EVENT.UPDATE, this._public(transfer))
  }

  _onBinary(record, bytes) {
    const transfer = this._incomingFor(record)
    if (!transfer || !transfer.stream) return

    try {
      transfer.stream.write_all(bytes, null)
      transfer.received += bytes.length
      const entry = transfer.files[transfer.index]
      if (entry) entry.written = (entry.written ?? 0) + bytes.length
      this._publishProgress(transfer)
    } catch (error) {
      this._core.sendToDevice(transfer.deviceId, {
        t: FILE_MESSAGE.CANCEL,
        id: transfer.id,
        reason: 'falha ao gravar',
      })
      this._finish(transfer, 'failed', String(error?.message ?? error))
    }
  }

  _incomingFor(record) {
    for (const transfer of this._active.values()) {
      if (transfer.direction !== 'in') continue
      if (record.deviceId && transfer.deviceId !== record.deviceId) continue
      if (transfer.stream) return transfer
    }
    return null
  }

  /* ------------------------------------------------------------ enviar */

  /** Oferece caminhos (arquivos ou pastas inteiras) ao celular conectado. */
  sendPaths(paths) {
    if (!this._core?.isDeviceConnected) {
      return { ok: false, error: 'Conecte um celular para enviar arquivos.' }
    }

    const deviceId = this._core.connectedDevice?.id
    if (!deviceId) return { ok: false, error: 'Nenhum celular conectado.' }
    if (this.busy) return { ok: false, error: 'Já existe uma transferência em andamento.' }

    const files = []
    let total = 0

    for (const path of paths ?? []) {
      let entries = []
      try {
        entries = this._collect(path)
      } catch {
        continue
      }

      for (const entry of entries) {
        if (files.length >= MAX_FILES) break
        total += entry.size
        if (total > MAX_BYTES) return { ok: false, error: 'São mais de 8 GB no total.' }
        files.push(entry)
      }
      if (files.length >= MAX_FILES) break
    }

    if (!files.length) return { ok: false, error: 'Nenhum arquivo para enviar.' }

    const transfer = {
      id: GLib.uuid_string_random(),
      direction: 'out',
      deviceId,
      deviceName: this._core.connectedDevice?.name ?? 'Celular',
      files,
      total,
      sent: 0,
      confirmed: 0,
      status: 'offer',
      cancelled: false,
      startedAt: Date.now(),
    }

    this._active.set(transfer.id, transfer)
    this._publish(FILE_EVENT.UPDATE, this._public(transfer))

    const sent = this._core.sendToDevice(deviceId, {
      t: FILE_MESSAGE.OFFER,
      id: transfer.id,
      device: this._core.self?.name ?? '',
      files: files.map((file) => ({ name: file.name, rel: file.rel, size: file.size })),
      total,
    })

    if (!sent) {
      this._finish(transfer, 'failed', 'o celular desconectou')
      return { ok: false, error: 'O celular desconectou antes do envio.' }
    }

    return { ok: true, transfer: this._public(transfer) }
  }

  _onAccept(record, packet) {
    const transfer = this._active.get(packet.id)
    if (!transfer || transfer.direction !== 'out' || transfer.status !== 'offer') return

    transfer.status = 'sending'
    this._publish(FILE_EVENT.UPDATE, this._public(transfer))
    this._pump(transfer)
  }

  _collect(path) {
    const file = Gio.File.new_for_path(String(path))
    const info = file.query_info(
      'standard::type,standard::size,standard::name,standard::display-name',
      Gio.FileQueryInfoFlags.NONE,
      null,
    )

    if (info.get_file_type() === Gio.FileType.DIRECTORY) {
      return this._walk(file, info.get_display_name() ?? info.get_name())
    }

    return [{
      path: file.get_path(),
      name: info.get_display_name() ?? info.get_name(),
      rel: sanitizeRelative(info.get_display_name() ?? info.get_name()),
      size: Number(info.get_size()) || 0,
    }]
  }

  _walk(directory, prefix, found = []) {
    let children
    try {
      children = directory.enumerate_children(
        'standard::type,standard::size,standard::name,standard::display-name',
        Gio.FileQueryInfoFlags.NONE,
        null,
      )
    } catch {
      return found
    }

    for (let info = children.next_file(null); info; info = children.next_file(null)) {
      if (found.length >= MAX_FILES) break
      const child = children.get_child(info)
      const name = info.get_display_name() ?? info.get_name()
      const rel = sanitizeRelative(`${prefix}/${name}`)

      if (info.get_file_type() === Gio.FileType.DIRECTORY) {
        this._walk(child, `${prefix}/${name}`, found)
        continue
      }

      // Só arquivos comuns: sockets, pipes e links quebrados ficam de fora.
      if (info.get_file_type() !== Gio.FileType.REGULAR) continue
      found.push({ path: child.get_path(), name, rel, size: Number(info.get_size()) || 0 })
    }

    children.close(null)
    return found
  }

  async _pump(transfer) {
    try {
      for (let index = 0; index < transfer.files.length; index++) {
        if (transfer.cancelled) return

        const entry = transfer.files[index]
        const started = this._core.sendToDevice(transfer.deviceId, {
          t: FILE_MESSAGE.BEGIN,
          id: transfer.id,
          index,
        })
        if (!started) {
          this._finish(transfer, 'failed', 'o celular desconectou')
          return
        }

        const stream = Gio.File.new_for_path(entry.path).read(null)
        try {
          let count = 0
          for (;;) {
            const bytes = await readChunk(stream, CHUNK_SIZE)
            if (!bytes || bytes.get_size() === 0) break
            if (transfer.cancelled) return

            if (!this._core.sendBytesToDevice(transfer.deviceId, bytes.get_data())) {
              this._finish(transfer, 'failed', 'o celular desconectou')
              return
            }

            transfer.sent += bytes.get_size()
            this._publishProgress(transfer)
            if (++count % 8 === 0) await breathe()
          }
        } finally {
          try {
            stream.close(null)
          } catch {
            // já fechado
          }
        }

        this._core.sendToDevice(transfer.deviceId, {
          t: FILE_MESSAGE.END,
          id: transfer.id,
          index,
        })
      }

      this._core.sendToDevice(transfer.deviceId, { t: FILE_MESSAGE.DONE, id: transfer.id })
      this._finish(transfer, 'sent')
    } catch (error) {
      this._core.sendToDevice(transfer.deviceId, {
        t: FILE_MESSAGE.CANCEL,
        id: transfer.id,
        reason: 'falha na leitura',
      })
      this._finish(transfer, 'failed', String(error?.message ?? error))
    }
  }

  /** Cancela uma transferência (ou uma oferta pendente). */
  cancel(id) {
    const pending = this._pending.get(id)
    if (pending) {
      this._pending.delete(id)
      this._finish(pending, 'cancelled')
      return true
    }

    const transfer = this._active.get(id)
    if (!transfer) return false

    transfer.cancelled = true
    this._core.sendToDevice(transfer.deviceId, {
      t: FILE_MESSAGE.CANCEL,
      id,
      reason: 'cancelado pelo computador',
    })
    this._finish(transfer, 'cancelled')
    return true
  }

  /* ---------------------------------------------------------- finalizar */

  _finish(transfer, status, detail = '') {
    this._closeStream(transfer)
    this._active.delete(transfer.id)
    this._pending.delete(transfer.id)

    const failed = status === 'failed'
    this._recordHistory(transfer, status)

    if (failed) {
      this._publish(FILE_EVENT.ERROR, {
        ...this._public(transfer),
        message: detail || 'A transferência falhou.',
      })
      return
    }

    this._publish(FILE_EVENT.DONE, { ...this._public(transfer), status })
  }

  _abort(transfer, status) {
    transfer.cancelled = true
    this._finish(transfer, status)
  }

  _closeStream(transfer) {
    if (!transfer?.stream) return
    try {
      transfer.stream.close(null)
    } catch {
      // já fechado
    }
    transfer.stream = null
  }

  _publishProgress(transfer) {
    const now = GLib.get_monotonic_time()
    if (now - this._lastPublish < PROGRESS_INTERVAL_US) return
    this._lastPublish = now

    // Quem recebe avisa o celular quanto já entrou (o app mostra a barra do
    // outro lado também); quem envia já sabe, conta os próprios bytes.
    if (transfer.direction === 'in') {
      this._core.sendToDevice(transfer.deviceId, {
        t: FILE_MESSAGE.PROGRESS,
        id: transfer.id,
        received: transfer.received,
        total: transfer.total,
      })
    }

    this._publish(FILE_EVENT.UPDATE, this._public(transfer))
  }

  _publish(type, data) {
    try {
      this._core.publish(type, { ...data, folder: this.folderLabel })
    } catch (error) {
      console.error(`ModuDock: evento ${type} do Connect falhou — ${error}`)
    }
  }

  _normalizeFiles(list) {
    if (!Array.isArray(list)) return []

    const files = []
    let total = 0

    for (const item of list.slice(0, MAX_FILES)) {
      if (!item || typeof item !== 'object') continue
      const name = String(item.name ?? '').trim()
      if (!name) continue

      const size = Math.max(0, Math.trunc(Number(item.size)) || 0)
      total += size
      if (total > MAX_BYTES) return []

      const rel = sanitizeRelative(item.rel ?? name, name)
      files.push({ name: name.slice(0, 180), rel, size, written: 0 })
    }

    return files
  }

  /* ------------------------------------------------------------ outbox */

  /* As Preferências (GTK) escolhem os arquivos e gravam a lista; o Shell lê,
   * envia e esvazia a chave — assim não é preciso seletor de arquivos dentro
   * do popover, que o Shell não tem. */
  _flushOutbox() {
    if (!this._settings) return

    let paths = []
    try {
      paths = this._settings.get_strv('connect-files-outbox')
    } catch {
      return
    }
    if (!paths.length) return

    if (!this.isPhoneConnected) return

    const result = this.sendPaths(paths)

    // A fila é de uma vez só: mesmo quando falha, sai da chave (senão ela
    // reenviaria o mesmo lote na próxima conexão).
    this._settings.set_strv('connect-files-outbox', [])

    if (!result.ok) this._publish(FILE_EVENT.ERROR, { message: result.error })
  }

  /* ----------------------------------------------------------- histórico */

  loadHistory() {
    this._loadHistory()
    return this.history
  }

  _loadHistory() {
    this._history = []

    try {
      const [ok, contents] = GLib.file_get_contents(this._historyId)
      if (!ok || !contents?.length) return

      const parsed = JSON.parse(new TextDecoder().decode(contents))
      if (!Array.isArray(parsed)) return

      this._history = parsed
        .filter((entry) => entry && typeof entry === 'object')
        .slice(0, HISTORY_LIMIT)
        .map((entry) => ({
          id: String(entry.id ?? ''),
          direction: entry.direction === 'out' ? 'out' : 'in',
          status: String(entry.status ?? 'received'),
          files: Math.max(0, Math.trunc(Number(entry.files)) || 0),
          bytes: Math.max(0, Math.trunc(Number(entry.bytes)) || 0),
          names: Array.isArray(entry.names) ? entry.names.map(String).slice(0, 3) : [],
          device: String(entry.device ?? ''),
          at: String(entry.at ?? ''),
          path: String(entry.path ?? ''),
        }))
    } catch {
      // primeiro uso ou arquivo corrompido: começa vazio
    }
  }

  _recordHistory(transfer, status) {
    const done = transfer.direction === 'in' ? transfer.received : transfer.sent
    const entry = {
      id: transfer.id,
      direction: transfer.direction,
      status,
      files: transfer.files.length,
      bytes: Math.max(0, Math.trunc(done) || 0),
      names: transfer.files.slice(0, 3).map((file) => file.name),
      device: transfer.deviceName ?? '',
      at: new Date().toISOString(),
      path: transfer.direction === 'in' ? this.folderLabel : '',
    }

    this._history.unshift(entry)
    this._history = this._history.slice(0, HISTORY_LIMIT)
    this._saveHistory()
    this._publishHistory()
  }

  /** Um upload feito pelo navegador também entra no histórico. */
  recordBrowserUpload(name, bytes, path) {
    this._history.unshift({
      id: GLib.uuid_string_random(),
      direction: 'in',
      status: 'received',
      files: 1,
      bytes: Math.max(0, Math.trunc(Number(bytes)) || 0),
      names: [String(name ?? 'arquivo')],
      device: 'Navegador',
      at: new Date().toISOString(),
      path: shortPath(path ?? ''),
    })
    this._history = this._history.slice(0, HISTORY_LIMIT)
    this._saveHistory()
    this._publishHistory()
  }

  _saveHistory() {
    try {
      GLib.mkdir_with_parents(GLib.path_get_dirname(this._historyId), 0o700)
      GLib.file_set_contents(this._historyId, JSON.stringify(this._history, null, 2))
      GLib.chmod(this._historyId, 0o600)
    } catch (error) {
      console.error(`ModuDock: não foi possível salvar o histórico de arquivos — ${error}`)
    }
  }

  /* As Preferências não conversam com o Shell: a extensão espelha o resumo
   * numa chave `as` para a página Connect mostrar as últimas transferências. */
  _publishHistory() {
    if (!this._settings) return

    const lines = this._history.slice(0, 6).map((entry) => {
      const arrow = entry.direction === 'out' ? '↑' : '↓'
      const status = entry.status === 'declined'
        ? 'recusado'
        : entry.status === 'cancelled'
          ? 'cancelado'
          : entry.status === 'failed'
            ? 'falhou'
            : entry.direction === 'out' ? 'enviado' : 'recebido'
      const when = this._clock(entry.at)
      return `${arrow} ${entry.files} · ${formatBytes(entry.bytes)} · ${status}${when ? ` · ${when}` : ''}`
    })

    try {
      this._settings.set_strv('connect-files-history', lines)
    } catch {
      // schema antigo sem a chave
    }

    this._publish(FILE_EVENT.HISTORY, { lines })
  }

  _clock(iso) {
    const date = new Date(iso)
    if (Number.isNaN(date.getTime())) return ''
    const pad = (value) => String(value).padStart(2, '0')
    return `${pad(date.getDate())}/${pad(date.getMonth() + 1)} ${pad(date.getHours())}:${pad(date.getMinutes())}`
  }
}
