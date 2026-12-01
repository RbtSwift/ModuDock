/*
 * ModuDock — Connect, Módulo 8: espelhamento e controle da tela do Android.
 *
 * O caminho mais compatível com Wayland é o `scrcpy`, que desenha uma janela
 * normal do jeito que o GNOME entende e não precisa de X11. O Android negocia
 * o ADB por Wi‑Fi na sessão já pareada; o desktop só abre a janela.
 *
 *   modudock.screen.offer  {serial, host, port, name, width, height}
 *   modudock.screen.start  {}      o PC pede para começar (o celular manda o offer)
 *   modudock.screen.state  {mirroring, serial, name}
 *
 * Se o `scrcpy` (ou o `adb`) não estiver instalado, o módulo não finge que
 * funcionou: o estado diz o que falta, com o comando de instalação do Fedora.
 * A checagem é feita na hora, sem depender de variável de ambiente.
 *
 * O lançador é injetável (`runner`), então a lógica e o protocolo dão para
 * testar com `gjs` puro.
 */

import Gio from 'gi://Gio'
import GLib from 'gi://GLib'

/* Mensagens do protocolo. */
export const SCREEN_MESSAGE = {
  OFFER: 'modudock.screen.offer',
  START: 'modudock.screen.start',
  STOP: 'modudock.screen.stop',
  STATE: 'modudock.screen.state',
}

/* Eventos no barramento do celular. */
export const SCREEN_EVENT = {
  OFFER: 'connect.screen.offer',
  CHANGED: 'connect.screen.changed',
  ERROR: 'connect.screen.error',
}

const DEFAULT_ADB_PORT = 5555
const INSTALL_HINT = 'sudo dnf install scrcpy android-tools'

/**
 * Oferta de espelhamento normalizada.
 *
 * `serial` é o endereço que o `scrcpy` entende (`ip:porta`) e é o campo que o
 * app Android deve mandar; host/porta são aceitos para quem ainda não tem.
 */
export function normalizeOffer(raw) {
  if (!raw || typeof raw !== 'object') return null

  const host = String(raw.host ?? raw.address ?? '').trim()
  const port = Number(raw.port) > 0 ? Math.round(Number(raw.port)) : DEFAULT_ADB_PORT
  const serial = String(raw.serial ?? (host ? `${host}:${port}` : '')).trim()
  if (!serial) return null

  return {
    serial,
    host: host || serial.split(':')[0],
    port,
    name: String(raw.name ?? serial).slice(0, 120),
    width: Math.max(0, Number(raw.width) || 0),
    height: Math.max(0, Number(raw.height) || 0),
  }
}

/** Argumentos do scrcpy a partir das preferências. */
export function scrcpyArgs(offer, { maxSize = 1280, bitrate = 4, title = null } = {}) {
  const args = ['scrcpy', '--serial', offer.serial]

  if (maxSize > 0) args.push('--max-size', String(Math.round(maxSize)))
  if (bitrate > 0) args.push('--video-bitrate', `${Math.round(bitrate)}M`)
  if (title) args.push('--window-title', title)

  return args
}

/** Laçador de verdade: `scrcpy`/`adb` do sistema, sem shell no meio. */
export class ScrcpyRunner {
  constructor() {
    this.scrcpy = GLib.find_program_in_path('scrcpy')
    this.adb = GLib.find_program_in_path('adb')
    this._process = null
  }

  get missing() {
    const missing = []
    if (!this.scrcpy) missing.push('scrcpy')
    if (!this.adb) missing.push('adb')
    return missing
  }

  get available() {
    return Boolean(this.scrcpy)
  }

  /** Roda um comando curto e devolve a saída (usado no `adb connect`). */
  run(argv) {
    try {
      const process = Gio.Subprocess.new(
        argv,
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE,
      )
      const [ok, stdout] = process.communicate_utf8(null, null)
      return ok ? String(stdout ?? '') : null
    } catch (error) {
      console.error(`ModuDock: falha ao rodar ${argv[0]} — ${error}`)
      return null
    }
  }

  /** Abre a janela do scrcpy; devolve true quando o processo nasceu. */
  spawn(argv, onExit = null) {
    try {
      const process = Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE)
      this._process = process

      process.wait_async(null, (source, result) => {
        try {
          source.wait_finish(result)
        } catch {
          // fim normal do scrcpy
        }
        if (this._process === process) this._process = null
        onExit?.()
      })

      return true
    } catch (error) {
      console.error(`ModuDock: scrcpy não abriu — ${error}`)
      return false
    }
  }

  get running() {
    return Boolean(this._process)
  }

  stop() {
    if (!this._process) return false

    try {
      this._process.force_exit()
    } catch {
      return false
    } finally {
      this._process = null
    }

    return true
  }
}

/* -------------------------------------------------------------- serviço */

/**
 * Espelhamento da tela pelo scrcpy.
 *
 * `runner` é o lançador; nos testes entra um falso e nada é executado.
 */
export class PhoneScreenMirrorService {
  constructor(core, settings, { runner = null } = {}) {
    this._core = core
    this._settings = settings ?? null
    this._runner = runner

    this._hooks = []
    this._enabled = false

    this._offer = null
    this._mirroring = false
    this._status = ''
    this._missing = []
  }

  /* ------------------------------------------------------------- ciclo */

  enable() {
    if (!this._core || this._enabled) return
    this._enabled = true

    this._hooks.push(this._core.addSessionHandler((record, packet) => this._onPacket(record, packet)))

    this._missing = this._runner?.missing ?? []
    this._publishMirrors()

    if (this._offer) this._status = this._describeOffer()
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

    try {
      this._runner?.stop?.()
    } catch {
      // a janela já pode ter fechado
    }
    this._mirroring = false
  }

  /* ------------------------------------------------------------ estado */

  get enabled() {
    return Boolean(this._core) && this._enabled
  }

  get isPhoneConnected() {
    return Boolean(this._core?.isDeviceConnected)
  }

  get offer() {
    return this._offer ? { ...this._offer } : null
  }

  get mirroring() {
    return this._mirroring
  }

  get status() {
    return this._status
  }

  get available() {
    return Boolean(this._runner?.available)
  }

  /** O que falta no sistema (scrcpy/adb), para mostrar na interface. */
  get missing() {
    return [...(this._missing ?? [])]
  }

  get installHint() {
    return INSTALL_HINT
  }

  get maxSize() {
    return this._read('connect-screen-max-size', (s, k) => s.get_int(k), 1280)
  }

  get bitrate() {
    return this._read('connect-screen-bitrate', (s, k) => s.get_int(k), 4)
  }

  /* ------------------------------------------------------------ ações */

  /** Pede o endereço de espelhamento ao celular. */
  requestOffer() {
    return this._send(SCREEN_MESSAGE.START, {})
  }

  /** Abre a janela do scrcpy. */
  start() {
    if (!this.available) {
      this._missing = this._runner?.missing ?? ['scrcpy']
      this._status = `Falta instalar: ${this._missing.join(', ')} — ${INSTALL_HINT}`
      this._publishMirrors()
      this._click(SCREEN_EVENT.ERROR, { reason: 'missing', missing: this._missing })
      return false
    }

    if (!this._offer) {
      this.requestOffer()
      this._status = 'Esperando o celular liberar o ADB por Wi‑Fi'
      this._publishMirrors()
      return false
    }

    // `adb connect` primeiro: o scrcpy precisa do aparelho já na lista.
    if (this._runner?.adb && this._offer.host) {
      try {
        this._runner.run([this._runner.adb, 'connect', `${this._offer.host}:${this._offer.port}`])
      } catch {
        // o scrcpy ainda pode achar o aparelho sozinho
      }
    }

    const argv = scrcpyArgs(this._offer, {
      maxSize: this.maxSize,
      bitrate: this.bitrate,
      title: `ModuDock — ${this._offer.name}`,
    })

    const started = this._runner?.spawn?.(argv, () => this._onExit()) ?? false

    if (!started) {
      this._status = 'Não foi possível abrir o scrcpy'
      this._publishMirrors()
      this._click(SCREEN_EVENT.ERROR, { reason: 'spawn' })
      return false
    }

    this._mirroring = true
    this._status = `Espelhando ${this._offer.name}`
    this._publishMirrors()
    this._announce()
    this._click(SCREEN_EVENT.CHANGED, { mirroring: true, serial: this._offer.serial })
    return true
  }

  stop() {
    const stopped = this._runner?.stop?.() ?? false
    this._mirroring = false
    this._status = stopped ? 'Espelhamento encerrado' : 'Nada espelhando'
    this._publishMirrors()
    this._announce()
    this._click(SCREEN_EVENT.CHANGED, { mirroring: false })
    return stopped
  }

  toggle() {
    return this._mirroring ? this.stop() : this.start()
  }

  syncPhoneState(connected) {
    if (!connected) {
      if (this._mirroring) this.stop()
      this._offer = null
      this._status = ''
      this._publishMirrors()
    }
  }

  /* --------------------------------------------------------- protocolo */

  _onPacket(record, packet) {
    if (packet?.t === SCREEN_MESSAGE.OFFER) {
      const offer = normalizeOffer(packet)
      if (!offer) return

      this._offer = offer
      this._status = this._describeOffer()
      this._publishMirrors()
      this._click(SCREEN_EVENT.OFFER, offer)
      return
    }

    if (packet?.t === SCREEN_MESSAGE.STOP) {
      this.stop()
    }
  }

  _onExit() {
    if (!this._mirroring) return

    this._mirroring = false
    this._status = 'Espelhamento encerrado'
    this._publishMirrors()
    this._announce()
    this._click(SCREEN_EVENT.CHANGED, { mirroring: false })
  }

  /* ------------------------------------------------------------- várias */

  _describeOffer() {
    if (!this._offer) return ''
    const size = this._offer.width && this._offer.height
      ? `${this._offer.width}×${this._offer.height}`
      : 'tamanho do celular'
    return `ADB em ${this._offer.serial} · ${size}`
  }

  _announce() {
    this._send(SCREEN_MESSAGE.STATE, {
      mirroring: this._mirroring,
      serial: this._offer?.serial ?? null,
      name: this._offer?.name ?? null,
    })
  }

  _publishMirrors() {
    this._write('connect-screen-active', (s, k) => s.set_boolean(k, this._mirroring))

    const status = this._status || (this.available
      ? (this._offer ? this._describeOffer() : 'Esperando o celular')
      : `Falta instalar: ${(this._missing?.length ? this._missing : ['scrcpy']).join(', ')}`)

    this._write('connect-screen-status', (s, k) => s.set_string(k, status))
  }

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
      console.error(`ModuDock: evento de tela falhou — ${error}`)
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
