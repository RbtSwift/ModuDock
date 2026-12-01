/*
 * ModuDock — Connect, Módulo 7: armazenamento do celular no Nautilus.
 *
 * O app ModuDock no Android anuncia um servidor local autenticado (SFTP ou
 * WebDAV) na sessão já pareada; o desktop monta esse endereço pelo GVfs, que é
 * o caminho nativo do Nautilus — sem FUSE extra e sem root.
 *
 *   modudock.storage.info    {protocol: 'sftp'|'webdav', host, port, user, password, path, name}
 *   modudock.storage.request {}                       o PC pede o endereço
 *   modudock.storage.state   {mounted, uri, protocol, name}   o PC informa
 *
 * Montar/Desmontar/Abrir Arquivos ficam no popover e nas Preferências; com
 * `connect-storage-auto-mount` ligado, a montagem acontece assim que o celular
 * conecta e manda o endereço.
 *
 * O GVfs é um adaptador injetável (`mount`), então o protocolo e o estado dão
 * para testar com `gjs` puro.
 */

import Gio from 'gi://Gio'
import GLib from 'gi://GLib'

/* Mensagens do protocolo. */
export const STORAGE_MESSAGE = {
  INFO: 'modudock.storage.info',
  REQUEST: 'modudock.storage.request',
  STATE: 'modudock.storage.state',
}

/* Eventos no barramento do celular. */
export const STORAGE_EVENT = {
  INFO: 'connect.storage.info',
  CHANGED: 'connect.storage.changed',
  ERROR: 'connect.storage.error',
}

const DEFAULT_PORTS = { sftp: 2222, webdav: 8080 }
const MAX_TEXT = 200

/**
 * Endereço do anúncio, normalizado.
 *
 * O `path` já vem do app; nada é inventado aqui além da barra final.
 */
export function normalizeInfo(raw) {
  if (!raw || typeof raw !== 'object') return null

  const protocol = String(raw.protocol ?? 'sftp').toLowerCase() === 'webdav' ? 'webdav' : 'sftp'
  const host = String(raw.host ?? raw.address ?? '').trim()
  if (!host) return null

  const port = Number(raw.port) > 0 ? Math.round(Number(raw.port)) : DEFAULT_PORTS[protocol]
  const user = String(raw.user ?? raw.username ?? '').trim()
  const password = String(raw.password ?? raw.pass ?? '')
  const path = String(raw.path ?? '/').trim() || '/'

  return {
    protocol,
    host,
    port,
    user,
    password,
    path,
    name: String(raw.name ?? host).slice(0, MAX_TEXT),
  }
}

/** URI do GVfs para montar (`sftp://` ou `dav://`). */
export function storageUri(info) {
  if (!info) return null

  const scheme = info.protocol === 'webdav' ? 'dav' : 'sftp'
  const auth = info.user ? `${encodeURIComponent(info.user)}@` : ''
  const path = info.path.startsWith('/') ? info.path : `/${info.path}`
  return `${scheme}://${auth}${info.host}:${info.port}${path}`
}

/**
 * GVfs de verdade: mesma montagem que o Nautilus faz em "Conectar ao servidor".
 *
 * A senha entra pela `Gio.MountOperation` (nada vai para a linha de comando) e
 * o Nautilus abre a URI montada com um clique.
 */
export class GvfsMount {
  constructor() {
    this._monitor = Gio.VolumeMonitor.get()
  }

  /** Monta (assíncrono) e chama `callback(uri, error)`. */
  mount(info, callback) {
    const uri = storageUri(info)
    if (!uri) {
      callback?.(null, new Error('endereço inválido'))
      return
    }

    const operation = new Gio.MountOperation()

    if (info.user) operation.set_username(info.user)
    if (info.password) operation.set_password(info.password)
    if (info.name) operation.set_domain('')

    operation.connect('ask-password', () => {
      if (!info.password) {
        operation.reply(Gio.MountOperationResult.ABORTED)
        return
      }
      operation.set_password(info.password)
      operation.reply(Gio.MountOperationResult.HANDLED)
    })

    try {
      const file = Gio.File.new_for_uri(uri)
      file.mount_enclosing_volume(Gio.MountMountFlags.NONE, operation, null, (source, result) => {
        try {
          source.mount_enclosing_volume_finish(result)
          callback?.(uri, null)
        } catch (error) {
          callback?.(uri, error)
        }
      })
    } catch (error) {
      callback?.(uri, error)
    }
  }

  /** O endereço já está montado? */
  isMounted(info) {
    const uri = storageUri(info)
    if (!uri) return false

    const base = uri.replace(/\/+$/, '')
    for (const mount of this._monitor.get_mounts()) {
      const root = mount.get_root?.()?.get_uri?.() ?? ''
      if (root && (root.startsWith(base) || base.startsWith(root.replace(/\/+$/, ''))))
        return true
    }

    return false
  }

  unmount(info, callback) {
    const uri = storageUri(info)
    if (!uri) return false

    const base = uri.replace(/\/+$/, '')
    const mount = this._monitor.get_mounts().find((candidate) => {
      const root = candidate.get_root?.()?.get_uri?.() ?? ''
      return root && (root.startsWith(base) || base.startsWith(root.replace(/\/+$/, '')))
    })

    if (!mount) return false

    mount.unmount_with_operation(Gio.MountUnmountFlags.NONE, new Gio.MountOperation(), null, (_source, result) => {
      try {
        mount.unmount_with_operation_finish(result)
        callback?.(true, null)
      } catch (error) {
        callback?.(false, error)
      }
    })

    return true
  }

  open(info) {
    const uri = storageUri(info)
    if (!uri) return false

    try {
      Gio.AppInfo.launch_default_for_uri(uri, null)
      return true
    } catch (error) {
      console.error(`ModuDock: não foi possível abrir ${uri} — ${error}`)
      return false
    }
  }
}

/* -------------------------------------------------------------- serviço */

/**
 * Armazenamento remoto anunciado pelo celular.
 *
 * `mount` é o GVfs; nos testes entra um adaptador falso e nada sai do processo.
 */
export class PhoneStorageService {
  constructor(core, settings, { mount = null } = {}) {
    this._core = core
    this._settings = settings ?? null
    this._gvfs = mount

    this._hooks = []
    this._enabled = false

    this._info = null
    this._mounted = false
    this._uri = null
    this._status = ''
  }

  /* ------------------------------------------------------------- ciclo */

  enable() {
    if (!this._core || this._enabled) return
    this._enabled = true

    this._hooks.push(this._core.addSessionHandler((record, packet) => this._onPacket(record, packet)))

    this._info = this._loadInfo()
    this._publishMirrors()

    if (this._info) this._refreshMounted()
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
    this._enabled = false
  }

  /* ------------------------------------------------------------ estado */

  get enabled() {
    return Boolean(this._core) && this._enabled
  }

  get isPhoneConnected() {
    return Boolean(this._core?.isDeviceConnected)
  }

  get info() {
    return this._info ? { ...this._info } : null
  }

  get uri() {
    return this._uri ?? (this._info ? storageUri(this._info) : null)
  }

  get mounted() {
    return this._mounted
  }

  get status() {
    return this._status
  }

  get autoMount() {
    return this._read('connect-storage-auto-mount', (s, k) => s.get_boolean(k), false)
  }

  /* ------------------------------------------------------------ ações */

  /** Pede o endereço ao celular (o app responde `storage.info`). */
  requestInfo() {
    return this._send(STORAGE_MESSAGE.REQUEST, {})
  }

  /** Monta o endereço anunciado. */
  mount() {
    if (!this._info) {
      this.requestInfo()
      this._setStatus('Esperando o endereço do celular')
      return false
    }

    if (!this._gvfs?.mount) {
      this._setStatus('GVfs indisponível neste sistema')
      this._click(STORAGE_EVENT.ERROR, { reason: 'no-gvfs' })
      return false
    }

    this._setStatus('Montando…')
    this._gvfs.mount(this._info, (uri, error) => {
      if (error) {
        this._mounted = false
        this._setStatus(`Não foi possível montar: ${error.message ?? error}`)
        this._click(STORAGE_EVENT.ERROR, { reason: 'mount', message: String(error.message ?? error) })
        return
      }

      this._mounted = true
      this._uri = uri
      this._setStatus('Montado — abra pelos Arquivos')
      this._announce()
      this._click(STORAGE_EVENT.CHANGED, { mounted: true, uri })
    })

    return true
  }

  /** Desmonta. */
  unmount() {
    if (!this._gvfs?.unmount || !this._info) return false

    const started = this._gvfs.unmount(this._info, (ok, error) => {
      this._mounted = ok ? false : this._mounted
      this._setStatus(ok ? 'Desmontado' : `Não foi possível desmontar: ${error?.message ?? ''}`)
      this._announce()
      this._click(STORAGE_EVENT.CHANGED, { mounted: this._mounted, uri: this._uri })
    })

    if (!started) {
      this._mounted = false
      this._setStatus('Nada montado')
      this._announce()
    }

    return true
  }

  /** Abre o endereço no gerenciador de arquivos (Nautilus). */
  openFiles() {
    if (!this._info) {
      this.requestInfo()
      this._setStatus('Esperando o endereço do celular')
      return false
    }

    const ok = this._gvfs?.open?.(this._info) ?? false
    this._setStatus(ok ? 'Abrindo no gerenciador de arquivos' : 'Não foi possível abrir')
    return ok
  }

  /** Um clique: monta (se preciso) e abre. */
  mountAndOpen() {
    if (this._mounted) return this.openFiles()

    const started = this.mount()
    if (!started) return false

    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
      if (this._mounted) this.openFiles()
      return GLib.SOURCE_REMOVE
    })

    return true
  }

  syncPhoneState(connected) {
    if (!connected) {
      this._mounted = false
      this._status = ''
      this._publishMirrors()
      return
    }

    if (!this._info) this.requestInfo()
  }

  /* --------------------------------------------------------- protocolo */

  _onPacket(record, packet) {
    if (packet?.t !== STORAGE_MESSAGE.INFO) return

    const info = normalizeInfo(packet)
    if (!info) return

    this._info = info
    this._saveInfo(info)
    this._refreshMounted()
    this._publishMirrors()
    this._click(STORAGE_EVENT.INFO, { ...info, password: undefined })

    if (this.autoMount && !this._mounted && this.isPhoneConnected) this.mount()
  }

  /* ------------------------------------------------------------- GVfs */

  _refreshMounted() {
    try {
      this._mounted = Boolean(this._gvfs?.isMounted?.(this._info))
    } catch {
      this._mounted = false
    }

    if (this._mounted) {
      this._uri = storageUri(this._info)
      this._status = 'Montado — abra pelos Arquivos'
    }

    this._announce()
  }

  /* ------------------------------------------------------- Preferências */

  /** Estado para o celular (ele também quer saber). */
  _announce() {
    this._send(STORAGE_MESSAGE.STATE, {
      mounted: this._mounted,
      uri: this._uri ?? null,
      protocol: this._info?.protocol ?? null,
      name: this._info?.name ?? null,
    })
  }

  _publishMirrors() {
    this._write('connect-storage-mounted', (s, k) => s.set_boolean(k, this._mounted))
    this._write('connect-storage-uri', (s, k) => s.set_string(k, this._uri ?? storageUri(this._info) ?? ''))

    const label = this._status ||
      (this._info
        ? `${this._info.protocol.toUpperCase()} · ${this._info.host}:${this._info.port}`
        : 'Fora do ar')

    this._write('connect-storage-status', (s, k) => s.set_string(k, label))
  }

  _setStatus(text) {
    this._status = String(text ?? '')
    this._publishMirrors()
  }

  /* --------------------------------------------------- endereço salvo */

  get storePath() {
    return GLib.build_filenamev([GLib.get_user_data_dir(), 'modudock', 'phone-storage.json'])
  }

  _saveInfo(info) {
    try {
      GLib.mkdir_with_parents(GLib.path_get_dirname(this.storePath), 0o700)

      const file = Gio.File.new_for_path(this.storePath)
      const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null)
      stream.write_all(new TextEncoder().encode(JSON.stringify(info)), null)
      stream.close(null)

      try {
        file.set_attribute_uint32('unix::mode', 0o600, 0, null)
      } catch {
        // segue sem ajustar a permissão
      }
    } catch (error) {
      console.error(`ModuDock: endereço do armazenamento não salvo — ${error}`)
    }
  }

  _loadInfo() {
    try {
      const [ok, bytes] = GLib.file_get_contents(this.storePath)
      if (!ok || !bytes?.length) return null
      return normalizeInfo(JSON.parse(new TextDecoder().decode(bytes)))
    } catch {
      return null
    }
  }

  /* ------------------------------------------------------------ várias */

  _send(type, data) {
    const ids = this._core?.connectedDeviceIds ?? []
    let sent = false

    for (const id of ids) {
      try {
        if (this._core.sendToDevice(id, { t: type, ...data })) sent = true
      } catch (error) {
        console.error(`ModuDock: ${type} não enviado — ${error}`)
      }
    }

    return sent
  }

  _click(type, data = {}) {
    try {
      this._core?.publish?.(type, data)
    } catch (error) {
      console.error(`ModuDock: evento de armazenamento falhou — ${error}`)
    }
  }

  _read(key, getter, fallback) {
    try {
      if (!this._settings) return fallback
      return getter(this._settings, key)
    } catch {
      return fallback
    }
  }

  _write(key, setter) {
    try {
      if (!this._settings) return false
      setter(this._settings, key)
      return true
    } catch {
      return false
    }
  }
}
