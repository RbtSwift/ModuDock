/*
 * ModuDock — Connect, Módulo 6: chamadas e Localizar Celular.
 *
 * Os eventos de chamada chegam pela sessão autenticada do pareamento
 * (`phoneLinkCore`) e viram um aviso nativo na dock, com o contato e as ações.
 * As ações voltam para o celular — quem atende, silencia e recusa é o Android.
 *
 *   modudock.call.ringing   {id, name, number, sim, state: 'ringing'}
 *   modudock.call.active    {id, name, number, sim}
 *   modudock.call.ended     {id, reason}
 *   modudock.call.mute      {id}      silenciar o toque no celular
 *   modudock.call.reject    {id}      recusar
 *   modudock.call.answer    {id}      atender
 *
 *   modudock.ring.start     {seconds} tocar no volume máximo (mesmo no silencioso)
 *   modudock.ring.stop      {}        parar o toque
 *   modudock.ring.state     {ringing} estado do toque (o celular confirma)
 *
 * Enquanto a chamada toca ou está ativa, o módulo pode pausar a mídia do PC
 * (`connect-calls-pause-media`) e retomar ao encerrar
 * (`connect-calls-resume-media`), como o Sefirah faz com o player MPRIS.
 *
 * O aviso é injetado (`banner`): aqui não há St nem MessageTray, então tudo dá
 * para testar com `gjs` puro.
 */

import GLib from 'gi://GLib'

/* Mensagens das chamadas. */
export const CALL_MESSAGE = {
  RINGING: 'modudock.call.ringing',
  ACTIVE: 'modudock.call.active',
  ENDED: 'modudock.call.ended',
  MUTE: 'modudock.call.mute',
  REJECT: 'modudock.call.reject',
  ANSWER: 'modudock.call.answer',
}

/* Mensagens do Localizar Celular. */
export const RING_MESSAGE = {
  START: 'modudock.ring.start',
  STOP: 'modudock.ring.stop',
  STATE: 'modudock.ring.state',
}

/* Eventos no barramento do celular. */
export const CALL_EVENT = {
  RINGING: 'connect.call.ringing',
  ACTIVE: 'connect.call.active',
  ENDED: 'connect.call.ended',
  ACTION: 'connect.call.action',
  RING: 'connect.ring.state',
  ERROR: 'connect.call.error',
}

const RING_SECONDS = 30
const MAX_TEXT = 120

/** Nome ou número, nunca vazio. */
export function contactLabel(raw) {
  const name = String(raw?.name ?? '').trim()
  const number = String(raw?.number ?? '').trim()
  if (name && number && name !== number) return `${name} · ${number}`
  return name || number || 'Número desconhecido'
}

/** Chamada normalizada. */
export function normalizeCall(raw, state = 'ringing') {
  if (!raw || typeof raw !== 'object') return null

  const id = String(raw.id ?? '').trim() || `call-${Date.now()}`
  const name = String(raw.name ?? '').slice(0, MAX_TEXT)
  const number = String(raw.number ?? raw.address ?? '').slice(0, MAX_TEXT)

  return {
    id,
    name,
    number,
    label: contactLabel({ name, number }),
    sim: String(raw.sim ?? '').slice(0, 40),
    state,
    since: Date.now(),
  }
}

/**
 * Chamadas do celular e Localizar Celular.
 *
 * `banner` é o adaptador do Shell (`showCall(entry, actions)`, `update(entry)`,
 * `clear()`); sem ele os eventos continuam entrando e o popover mostra tudo.
 */
export class PhoneCallsService {
  constructor(core, settings, { banner = null, media = null } = {}) {
    this._core = core
    this._settings = settings ?? null
    this._banner = banner
    this._media = media

    this._hooks = []
    this._settingsIds = []
    this._enabled = false

    this._call = null
    this._ringing = false
    this._pausedByCall = false
    this._ringTimer = 0
  }

  /* ------------------------------------------------------------- ciclo */

  enable() {
    if (!this._core || this._enabled) return
    this._enabled = true

    this._hooks.push(this._core.addSessionHandler((record, packet) => this._onPacket(record, packet)))

    this._publishMirrors()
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

    for (const id of this._settingsIds) this._settings?.disconnect(id)
    this._settingsIds = []

    if (this._ringTimer) {
      GLib.source_remove(this._ringTimer)
      this._ringTimer = 0
    }

    this._resumeMedia()
    this._banner?.clear?.()
    this._call = null
    this._ringing = false
  }

  /* ------------------------------------------------------------ estado */

  get enabled() {
    return Boolean(this._core) && this._enabled
  }

  get isPhoneConnected() {
    return Boolean(this._core?.isDeviceConnected)
  }

  /** Chamada atual (tocando ou ativa), ou null. */
  get call() {
    return this._call ? { ...this._call } : null
  }

  get hasCall() {
    return Boolean(this._call)
  }

  /** Localizar Celular está tocando o aparelho agora. */
  get ringing() {
    return this._ringing
  }

  get pauseMedia() {
    return this._read('connect-calls-pause-media', (s, k) => s.get_boolean(k), true)
  }

  get resumeMedia() {
    return this._read('connect-calls-resume-media', (s, k) => s.get_boolean(k), true)
  }

  syncPhoneState(connected) {
    if (!connected) {
      this._banner?.clear?.()
      this._call = null
      this._ringing = false
      this._resumeMedia()
      this._publishMirrors()
    }
  }

  /* ------------------------------------------------------------ ações */

  /** Ações do aviso: silenciar, recusar ou atender no celular. */
  muteCall() {
    return this._action(CALL_MESSAGE.MUTE, 'silenced')
  }

  rejectCall() {
    return this._action(CALL_MESSAGE.REJECT, 'rejected')
  }

  answerCall() {
    return this._action(CALL_MESSAGE.ANSWER, 'answered')
  }

  /** Localizar Celular: faz o aparelho tocar no volume máximo. */
  ringPhone(seconds = RING_SECONDS) {
    if (!this.isPhoneConnected) {
      this._click(CALL_EVENT.ERROR, { reason: 'offline' })
      return false
    }

    if (!this._send(RING_MESSAGE.START, { seconds })) return false

    this._ringing = true
    this._publishMirrors()
    this._click(CALL_EVENT.RING, { ringing: true, seconds })

    // O celular confirma com `ring.state`; se ele não responder, o estado cai
    // sozinho no fim do tempo pedido.
    if (this._ringTimer) GLib.source_remove(this._ringTimer)
    this._ringTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, Math.max(5, seconds), () => {
      this._ringTimer = 0
      if (this._ringing) {
        this._ringing = false
        this._publishMirrors()
        this._click(CALL_EVENT.RING, { ringing: false, reason: 'timeout' })
      }
      return GLib.SOURCE_REMOVE
    })

    return true
  }

  /** Para o toque do Localizar Celular. */
  stopRing() {
    if (this._ringTimer) {
      GLib.source_remove(this._ringTimer)
      this._ringTimer = 0
    }

    const sent = this._send(RING_MESSAGE.STOP, {})
    this._ringing = false
    this._publishMirrors()
    this._click(CALL_EVENT.RING, { ringing: false })
    return sent
  }

  /** Um clique no popover: toca se parado, para se tocando. */
  toggleRing() {
    return this._ringing ? this.stopRing() : this.ringPhone()
  }

  /* --------------------------------------------------------- protocolo */

  _onPacket(record, packet) {
    const type = packet?.t
    if (!type) return

    switch (type) {
    case CALL_MESSAGE.RINGING: {
      const call = normalizeCall(packet, 'ringing')
      if (!call) return
      this._call = call
      this._showBanner(call)
      this._pauseMedia()
      this._publishMirrors()
      this._click(CALL_EVENT.RINGING, call)
      return
    }
    case CALL_MESSAGE.ACTIVE: {
      const call = normalizeCall(packet, 'active')
      if (!call) return
      this._call = call
      this._showBanner(call)
      this._pauseMedia()
      this._publishMirrors()
      this._click(CALL_EVENT.ACTIVE, call)
      return
    }
    case CALL_MESSAGE.ENDED: {
      const id = String(packet.id ?? '')
      if (id && this._call && this._call.id !== id) return

      const call = this._call
      this._call = null
      this._banner?.clear?.()
      this._resumeMedia()
      this._publishMirrors()
      this._click(CALL_EVENT.ENDED, { id, call })
      return
    }
    case RING_MESSAGE.STATE: {
      this._ringing = Boolean(packet.ringing)
      this._publishMirrors()
      this._click(CALL_EVENT.RING, { ringing: this._ringing })
      return
    }
    default:
      return
    }
  }

  _action(type, label) {
    if (!this._call) return false

    const call = this._call
    const sent = this._send(type, { id: call.id })
    if (!sent) {
      this._click(CALL_EVENT.ERROR, { reason: 'offline' })
      return false
    }

    this._click(CALL_EVENT.ACTION, { id: call.id, action: label })

    // Recusar e atender encerram o aviso aqui; silenciar só o atualiza.
    if (label !== 'silenced') {
      this._call = null
      this._banner?.clear?.()
      this._resumeMedia()
      this._publishMirrors()
    } else {
      call.muted = true
      this._banner?.update?.(call)
    }

    return true
  }

  _showBanner(call) {
    try {
      this._banner?.showCall?.(call, {
        onMute: () => this.muteCall(),
        onReject: () => this.rejectCall(),
        onAnswer: () => this.answerCall(),
      })
    } catch (error) {
      console.error(`ModuDock: aviso de chamada não exibido — ${error}`)
    }
  }

  /* --------------------------------------------- pausa da mídia do PC */

  _pauseMedia() {
    if (!this.pauseMedia || this._pausedByCall) return
    if (this._media?.enabled === false) return
    if (!this._media?.pc?.playing) return

    if (this._pauseLocal()) this._pausedByCall = true
  }

  /** Pausa o player do PC pelo adaptador de mídia do Módulo 5. */
  _pauseLocal() {
    try {
      const ok = this._media?.pauseLocal?.() ?? false
      return Boolean(ok)
    } catch (error) {
      console.error(`ModuDock: mídia do PC não pausada — ${error}`)
      return false
    }
  }

  _resumeMedia() {
    if (!this._pausedByCall) return
    this._pausedByCall = false
    if (!this.resumeMedia) return

    try {
      this._media?.playLocal?.()
    } catch (error) {
      console.error(`ModuDock: mídia do PC não retomada — ${error}`)
    }
  }

  /* ------------------------------------------------------- Preferências */

  _publishMirrors() {
    const state = this._call
      ? `${this._call.state === 'active' ? 'Em chamada' : 'Tocando'}: ${this._call.label}`
      : ''

    this._write('connect-call-state', (s, k) => s.set_string(k, state))
    this._write('connect-ring-active', (s, k) => s.set_boolean(k, this._ringing))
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
      console.error(`ModuDock: evento de chamada falhou — ${error}`)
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
