/*
 * ModuDock — Connect, Módulo 5: mídia e volume.
 *
 * O controle é bidirecional na mesma sessão autenticada do pareamento
 * (`phoneLinkCore`): o Android comanda o player do PC (MPRIS) e o volume do
 * sistema (PipeWire/PulseAudio via `pactl`/`wpctl`), e o popover comanda o
 * player do celular.
 *
 *   modudock.media.command    {action: 'play-pause'|'play'|'pause'|'next'|'previous'|'stop'}
 *   modudock.media.request    {}                  pede o estado atual
 *   modudock.media.state      {playing, title, artist, album, app, position, canControl}
 *   modudock.volume.set       {percent: 0..100}
 *   modudock.volume.mute      {muted: bool}
 *   modudock.volume.request   {}
 *   modudock.volume.state     {percent, muted, backend: 'pactl'|'wpctl'}
 *
 * Regra do "espelho": quem recebe `command` executa no próprio player; quem
 * recebe `state` só mostra. Assim a mesma mensagem serve nos dois sentidos,
 * como o Sefirah faz com o media control dele.
 *
 * Este arquivo roda com `gjs` puro: o MPRIS e o volume são adaptadores
 * injetáveis (`mpris`, `volume`) e as classes de verdade usam D-Bus e
 * `Gio.Subprocess`, sem St nem o Shell.
 */

import Gio from 'gi://Gio'
import GLib from 'gi://GLib'

/* Mensagens do protocolo. */
export const MEDIA_MESSAGE = {
  COMMAND: 'modudock.media.command',
  REQUEST: 'modudock.media.request',
  STATE: 'modudock.media.state',
  VOLUME_SET: 'modudock.volume.set',
  VOLUME_MUTE: 'modudock.volume.mute',
  VOLUME_REQUEST: 'modudock.volume.request',
  VOLUME_STATE: 'modudock.volume.state',
}

/* Eventos no barramento do celular. */
export const MEDIA_EVENT = {
  STATE: 'connect.media.state',
  VOLUME: 'connect.media.volume',
  ERROR: 'connect.media.error',
}

export const MEDIA_ACTIONS = ['play-pause', 'play', 'pause', 'next', 'previous', 'stop']

const POLL_INTERVAL_US = 2 * 1000 * 1000
const MAX_TEXT = 200

/** Milissegundos para "1:23" (posição do player). */
export function formatPosition(microseconds) {
  const total = Math.max(0, Math.floor(Number(microseconds) || 0) / 1e6)
  const minutes = Math.floor(total / 60)
  const seconds = Math.floor(total % 60)
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

/** Estado de player normalizado (o mesmo formato nos dois sentidos). */
export function normalizeMediaState(raw) {
  if (!raw || typeof raw !== 'object') return null

  const playing = raw.playing === true ||
    String(raw.status ?? '').toLowerCase() === 'playing'

  return {
    playing,
    status: String(raw.status ?? (playing ? 'Playing' : 'Paused')),
    title: String(raw.title ?? 'Sem faixa').slice(0, MAX_TEXT) || 'Sem faixa',
    artist: String(raw.artist ?? '').slice(0, MAX_TEXT),
    album: String(raw.album ?? '').slice(0, MAX_TEXT),
    app: String(raw.app ?? raw.identity ?? '').slice(0, MAX_TEXT),
    position: Math.max(0, Number(raw.position) || 0),
    canControl: raw.canControl !== false,
  }
}

/* ---------------------------------------------------------------- MPRIS */

/**
 * Player MPRIS do PC (o mesmo que o painel do GNOME usa).
 *
 * Escolhe o primeiro player da sessão que não esteja parado; os comandos vão
 * por `org.mpris.MediaPlayer2.Player`, que é o contrato padrão do freedesktop.
 */
export class MprisAdapter {
  constructor({ bus = null } = {}) {
    this._bus = bus ?? Gio.DBus.session
    this._proxy = null
    this._owner = null
  }

  get available() {
    return Boolean(this._bus)
  }

  /** Nomes `org.mpris.MediaPlayer2.*` na sessão, em ordem estável. */
  players() {
    try {
      const reply = this._bus.call_sync(
        'org.freedesktop.DBus',
        '/org/freedesktop/DBus',
        'org.freedesktop.DBus',
        'ListNames',
        null,
        null,
        Gio.DBusCallFlags.NONE,
        800,
        null,
      )
      const [names] = reply.deep_unpack()
      return names
        .filter((name) => name.startsWith('org.mpris.MediaPlayer2.'))
        .sort((a, b) => Number(b.endsWith('playerctld')) - Number(a.endsWith('playerctld')))
    } catch {
      return []
    }
  }

  /** Proxy do player escolhido (null se não houver nenhum). */
  _player() {
    const names = this.players()
    if (!names.length) {
      this._proxy = null
      this._owner = null
      return null
    }

    const owner = names[0]
    if (this._proxy && this._owner === owner) return this._proxy

    try {
      this._proxy = Gio.DBusProxy.new_sync(
        this._bus,
        Gio.DBusProxyFlags.NONE,
        null,
        owner,
        '/org/mpris/MediaPlayer2',
        'org.mpris.MediaPlayer2.Player',
        null,
      )
      this._owner = owner
      return this._proxy
    } catch {
      this._proxy = null
      this._owner = null
      return null
    }
  }

  /** Lê uma propriedade direto do player (sem cache velho). */
  _read(name, fallback = null) {
    const player = this._player()
    if (!player) return fallback

    try {
      const value = player.call_sync(
        'org.freedesktop.DBus.Properties',
        'Get',
        new GLib.Variant('(ss)', ['org.mpris.MediaPlayer2.Player', name]),
        null,
        Gio.DBusCallFlags.NONE,
        800,
        null,
      )
      const [packed] = value.deep_unpack()
      return packed?.deep_unpack?.() ?? packed ?? fallback
    } catch {
      return fallback
    }
  }

  /** Metadados + estado agora. */
  state() {
    const player = this._player()
    if (!player) return null

    const status = this._read('PlaybackStatus', 'Stopped')
    if (status === 'Stopped' && this.players().length === 0) return null

    const metadata = this._read('Metadata', {}) ?? {}
    const artist = metadata['xesam:artist']
    const position = this._read('Position', 0)

    return normalizeMediaState({
      status,
      playing: status === 'Playing',
      title: String(metadata['xesam:title'] ?? 'Sem faixa'),
      artist: Array.isArray(artist) ? artist.join(', ') : String(artist ?? ''),
      album: String(metadata['xesam:album'] ?? ''),
      app: String(this._read('Identity', '') || ''),
      position,
    })
  }

  /** Executa a ação no player do PC. */
  command(action) {
    const player = this._player()
    if (!player) return false

    const method = {
      'play-pause': 'PlayPause',
      play: 'Play',
      pause: 'Pause',
      next: 'Next',
      previous: 'Previous',
      stop: 'Stop',
    }[action]

    if (!method) return false

    try {
      player.call_sync(method, null, null, Gio.DBusCallFlags.NONE, 800, null)
      return true
    } catch {
      return false
    }
  }
}

/* --------------------------------------------------------------- volume */

/** Volume do sistema pelo `pactl` (PipeWire/PulseAudio) ou `wpctl`. */
export class SystemVolume {
  constructor({ find = null } = {}) {
    const findProgram = find ?? ((name) => GLib.find_program_in_path(name))
    this._pactl = findProgram('pactl')
    this._wpctl = findProgram('wpctl')
    this._lastPercent = 50
    this._lastMuted = false
  }

  get backend() {
    if (this._pactl) return 'pactl'
    if (this._wpctl) return 'wpctl'
    return null
  }

  get available() {
    return Boolean(this.backend)
  }

  _run(argv) {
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

  state() {
    if (!this.available) return null

    const percent = this.percent()
    const muted = this.muted()

    return {
      percent: percent ?? this._lastPercent,
      muted: muted ?? this._lastMuted,
      backend: this.backend,
    }
  }

  percent() {
    if (this._pactl) {
      const out = this._run([this._pactl, 'get-sink-volume', '@DEFAULT_SINK@'])
      const match = out?.match(/(\d{1,3})%/)
      if (match) this._lastPercent = Math.min(150, Number(match[1]))
    } else if (this._wpctl) {
      const out = this._run([this._wpctl, 'get-volume', '@DEFAULT_AUDIO_SINK@'])
      const match = out?.match(/Volume:\s*([\d.]+)/)
      if (match) this._lastPercent = Math.round(Number(match[1]) * 100)
    }

    return this._lastPercent
  }

  muted() {
    if (this._pactl) {
      const out = this._run([this._pactl, 'get-sink-mute', '@DEFAULT_SINK@'])
      if (out) this._lastMuted = /yes|sim/i.test(out)
    } else if (this._wpctl) {
      const out = this._run([this._wpctl, 'get-volume', '@DEFAULT_AUDIO_SINK@'])
      if (out) this._lastMuted = /\[MUTED\]|muted/i.test(out)
    }

    return this._lastMuted
  }

  setPercent(value) {
    const percent = Math.max(0, Math.min(150, Math.round(Number(value) || 0)))
    if (!this.available) return false

    const argv = this._pactl
      ? [this._pactl, 'set-sink-volume', '@DEFAULT_SINK@', `${percent}%`]
      : [this._wpctl, 'set-volume', '@DEFAULT_AUDIO_SINK@', (percent / 100).toFixed(2)]

    const out = this._run(argv)
    if (out === null) return false

    this._lastPercent = percent
    return true
  }

  setMuted(muted) {
    if (!this.available) return false

    const argv = this._pactl
      ? [this._pactl, 'set-sink-mute', '@DEFAULT_SINK@', muted ? '1' : '0']
      : [this._wpctl, 'set-mute', '@DEFAULT_AUDIO_SINK@', muted ? '1' : '0']

    const out = this._run(argv)
    if (out === null) return false

    this._lastMuted = Boolean(muted)
    return true
  }
}

/* -------------------------------------------------------------- serviço */

/**
 * Mídia e volume nos dois sentidos.
 *
 * Sem adaptadores (testes) o serviço continua válido: só não há player nem
 * volume do sistema, e os estados ficam com o que o celular mandar.
 */
export class PhoneMediaControlService {
  constructor(core, settings, { mpris = null, volume = null } = {}) {
    this._core = core
    this._settings = settings ?? null
    this._mpris = mpris
    this._volume = volume

    this._hooks = []
    this._enabled = false
    this._pollId = 0

    this._pcState = null
    this._phoneState = null
    this._volumeState = null
    this._lastPublished = ''
  }

  /* ------------------------------------------------------------- ciclo */

  enable() {
    if (!this._core || this._enabled) return
    this._enabled = true

    this._hooks.push(this._core.addSessionHandler((record, packet) => this._onPacket(record, packet)))

    if (this._settings) {
      this._settingsIds = this._settingsIds ?? []
      this._settingsIds.push(this._settings.connect(
        'changed::connect-media-control-volume',
        () => this._publishVolume(true),
      ))
    }

    this.refreshLocal()
    this._startPolling()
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

    for (const id of this._settingsIds ?? []) this._settings?.disconnect(id)
    this._settingsIds = []

    if (this._pollId) {
      GLib.source_remove(this._pollId)
      this._pollId = 0
    }
  }

  /* ------------------------------------------------------------ estado */

  get enabled() {
    return Boolean(this._core) && this._enabled
  }

  get isPhoneConnected() {
    return Boolean(this._core?.isDeviceConnected)
  }

  get canControlVolume() {
    return this._read('connect-media-control-volume', (s, k) => s.get_boolean(k), true)
  }

  get volumeAvailable() {
    return Boolean(this._volume?.available)
  }

  /** Player do PC agora. */
  get pc() {
    return this._pcState
  }

  /** O que o celular está tocando (vem no `media.state`). */
  get phone() {
    return this._phoneState
  }

  get volume() {
    return this._volumeState
  }

  /* ------------------------------------------------------------ ações */

  /** Comando para o player do celular (botões do popover). */
  sendCommand(action) {
    if (!MEDIA_ACTIONS.includes(action)) return false
    return this._send(MEDIA_MESSAGE.COMMAND, { action, target: 'phone' })
  }

  /** Pede o estado do celular de novo. */
  requestPhoneState() {
    return this._send(MEDIA_MESSAGE.REQUEST, { target: 'phone' })
  }

  /** Pausa o player do PC (usado pelo Módulo 6 nas chamadas). */
  pauseLocal() {
    const ok = Boolean(this._mpris?.command?.('pause'))
    if (ok) this.refreshLocal()
    return ok
  }

  /** Retoma o player do PC depois da chamada. */
  playLocal() {
    const ok = Boolean(this._mpris?.command?.('play'))
    if (ok) this.refreshLocal()
    return ok
  }

  /** Volume do PC (0–150), pedido pelo celular ou pela interface. */
  setVolumePercent(percent) {
    if (!this.canControlVolume) return false

    const ok = Boolean(this._volume?.setPercent?.(percent))
    if (ok) this._publishVolume(true)
    return ok
  }

  /** Liga/desliga o mudo do PC. */
  toggleMute() {
    const current = this._volumeState?.muted ?? this._volume?.muted?.() ?? false
    const ok = Boolean(this._volume?.setMuted?.(!current))
    if (ok) this._publishVolume(true)
    return ok
  }

  /** Reenvia os estados do PC (chamado quando o celular conecta). */
  syncPhoneState(connected) {
    if (!connected) {
      this._stopPolling()
      this._phoneState = null
      return
    }

    this.refreshLocal()
    this._publishVolume(true)
    this._startPolling()
    this.requestPhoneState()
  }

  /** Lê o PC agora e publica se mudou. */
  refreshLocal() {
    const state = this._readPlayer()
    this._pcState = state
    this._publish(MEDIA_EVENT.STATE, { pc: state, phone: this._phoneState })
    this._publishVolume(false)
    return state
  }

  /* --------------------------------------------------------- protocolo */

  _onPacket(record, packet) {
    const type = packet?.t
    if (!type) return

    switch (type) {
    case MEDIA_MESSAGE.COMMAND: {
      const action = String(packet.action ?? '')
      if (!MEDIA_ACTIONS.includes(action)) return
      if (this._mpris?.command?.(action)) {
        this.refreshLocal()
        this._publish(MEDIA_EVENT.STATE, { pc: this._pcState, phone: this._phoneState, action })
      } else {
        this._click(MEDIA_EVENT.ERROR, { reason: 'no-player', action })
      }
      return
    }
    case MEDIA_MESSAGE.REQUEST: {
      this._send(MEDIA_MESSAGE.STATE, { ...(this._readPlayer() ?? {}) })
      this._publishVolume(true)
      return
    }
    case MEDIA_MESSAGE.STATE: {
      this._phoneState = normalizeMediaState(packet)
      this._publish(MEDIA_EVENT.STATE, { pc: this._pcState, phone: this._phoneState })
      return
    }
    case MEDIA_MESSAGE.VOLUME_SET: {
      if (!this.canControlVolume) return
      if (!this._volume?.setPercent?.(packet.percent)) {
        this._click(MEDIA_EVENT.ERROR, { reason: 'no-volume' })
        return
      }
      this._publishVolume(true)
      return
    }
    case MEDIA_MESSAGE.VOLUME_MUTE: {
      if (!this.canControlVolume) return
      if (!this._volume?.setMuted?.(Boolean(packet.muted))) {
        this._click(MEDIA_EVENT.ERROR, { reason: 'no-volume' })
        return
      }
      this._publishVolume(true)
      return
    }
    case MEDIA_MESSAGE.VOLUME_REQUEST: {
      this._publishVolume(true)
      return
    }
    default:
      return
    }
  }

  _readPlayer() {
    try {
      return this._mpris?.state?.() ?? null
    } catch (error) {
      console.error(`ModuDock: estado do player não lido — ${error}`)
      return null
    }
  }

  _publishVolume(force) {
    const state = this._volume?.state?.() ?? null
    this._volumeState = state

    const key = state ? `${state.percent}:${state.muted}` : 'off'
    if (!force && key === this._lastVolumeKey) return
    this._lastVolumeKey = key

    if (!state) return
    this._send(MEDIA_MESSAGE.VOLUME_STATE, { ...state })
    this._publish(MEDIA_EVENT.VOLUME, state)
  }

  /** Publica o estado do PC quando ele muda (2 s de intervalo). */
  _startPolling() {
    if (this._pollId || !this.isPhoneConnected) return

    this._pollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_INTERVAL_US / 1000, () => {
      this._tick()
      return GLib.SOURCE_CONTINUE
    })
  }

  _stopPolling() {
    if (!this._pollId) return
    GLib.source_remove(this._pollId)
    this._pollId = 0
  }

  _tick() {
    if (!this.isPhoneConnected) return

    const state = this._readPlayer()
    const key = state
      ? `${state.playing}:${state.title}:${state.artist}:${Math.round(state.position / 1e6)}`
      : 'none'

    if (key !== this._lastPublished) {
      this._lastPublished = key
      this._pcState = state
      this._send(MEDIA_MESSAGE.STATE, { ...(state ?? {}) })
      this._publish(MEDIA_EVENT.STATE, { pc: state, phone: this._phoneState })
    }

    this._publishVolume(false)
  }

  /* ----------------------------------------------------------- envio */

  _send(type, data) {
    const ids = this._core?.connectedDeviceIds ?? []
    let sent = false

    for (const id of ids) {
      try {
        if (this._core.sendToDevice(id, { t: type, ...data })) sent = true
      } catch (error) {
        console.error(`ModuDock: mídia não enviada — ${error}`)
      }
    }

    return sent
  }

  _publish(type, data = {}) {
    try {
      this._core?.publish?.(type, data)
    } catch (error) {
      console.error(`ModuDock: evento de mídia falhou — ${error}`)
    }
  }

  _click(type, data) {
    this._publish(type, data)
  }

  _read(key, getter, fallback) {
    try {
      if (!this._settings) return fallback
      return getter(this._settings, key)
    } catch {
      return fallback
    }
  }
}
