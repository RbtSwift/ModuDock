/*
 * ModuDock — Celular: núcleo da sincronização na rede local.
 *
 * Este arquivo é o "servidor" do celular no desktop e não conhece St nem o
 * Shell: só Gio/GLib/Soup. A UI (phoneLink.js) é uma casca em cima dele, e o
 * gerenciador de módulos usa o mesmo objeto para bloquear os módulos que
 * dependem do aparelho.
 *
 * Descoberta — UDP
 *   socket datagrama ligado em 0.0.0.0:53319, entrando no grupo multicast
 *   224.0.0.167 e mandando o mesmo anúncio em broadcast (255.255.255.255).
 *   Cada aparelho anuncia a cada 5 s; o que não fala há 20 s sai da lista.
 *   O receptor usa receive_bytes_from(), que devolve o pacote e o endereço de
 *   origem — por isso o IP do celular vem do próprio socket, não do JSON.
 *
 * Servidor — WebSocket em TCP
 *   Soup.Server em todas as interfaces, porta 53320:
 *     GET  /api/info   identidade deste computador (diagnóstico e descoberta)
 *     POST /api/pair   pareamento com o PIN de 6 dígitos; devolve a chave
 *     GET  /ws         sessão autenticada pela chave (hello -> welcome)
 *   O celular e o desktop falam o mesmo protocolo, então o botão "Conectar"
 *   da lista abre um WebSocket para o celular (é o desktop como cliente).
 *
 * Pareamento
 *   O PIN nasce no popover (startPairing), vale 5 minutos e serve uma vez. O
 *   celular manda {pin, name, type, battery} em /api/pair e recebe a chave;
 *   a partir daí, só quem apresenta a chave no hello entra na sessão.
 *
 * Barramento de eventos
 *   O bus entrega objetos {type, at, data} (JSON puro) para os módulos e
 *   repassa os mesmos eventos para os celulares conectados como
 *   {t:'modudock.event', event:{…}}, que é como a UI reage sem polling.
 */

import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import Soup from 'gi://Soup?version=3.0'

import {
  ANNOUNCE_INTERVAL_SECONDS,
  BROADCAST_ADDRESS,
  DEFAULT_SERVER_PORT,
  DEFAULT_UDP_PORT,
  EVENT,
  MESSAGE,
  MULTICAST_GROUP,
  PAIRING_TTL_SECONDS,
  PEER_TTL_SECONDS,
  PROTOCOL_VERSION,
  announcePacket,
  localIPv4Interfaces,
  makeDeviceId,
  makePairingKey,
  makePin,
  normalizeBattery,
  pairingUri,
  parsePacket,
  pinsMatch,
} from './phoneLinkProtocol.js'
import { PhoneLinkStore } from './phoneLinkStore.js'

const HELLO_TIMEOUT_SECONDS = 12
const MAX_PEERS = 64
const MAX_MESSAGE_BYTES = 64 * 1024

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function text(value, fallback = '') {
  const result = String(value ?? '').replace(/\s+/g, ' ').trim()
  return result.slice(0, 64) || fallback
}

function jsonOf(value) {
  try {
    return JSON.stringify(value)
  } catch {
    return '{}'
  }
}

/** Barramento de eventos JSON do núcleo. */
export class PhoneLinkBus {
  constructor() {
    this._listeners = new Map()
    this._sequence = 0
  }

  /**
   * Escuta um tipo de evento (ou '*' para todos).
   * @param {string} type
   * @param {(event: {type: string, at: string, data: object}) => void} callback
   * @returns {number} id para cancelar com off()
   */
  on(type, callback) {
    const id = ++this._sequence
    this._listeners.set(id, { type, callback })
    return id
  }

  off(id) {
    this._listeners.delete(id)
  }

  /** Publica e devolve o evento (sempre um objeto pronto para JSON). */
  emit(type, data = {}) {
    const event = { type, at: new Date().toISOString(), data }

    for (const [id, listener] of [...this._listeners]) {
      if (!this._listeners.has(id)) continue
      if (listener.type !== '*' && listener.type !== type) continue

      try {
        listener.callback(event)
      } catch (error) {
        console.error(`ModuDock: ouvinte de ${type} falhou — ${error}`)
      }
    }

    return event
  }
}

export class PhoneLinkCore {
  /**
   * @param {Gio.Settings} settings schema org.gnome.shell.extensions.zorin-modules
   * @param {{store?: PhoneLinkStore, udpPort?: number, serverPort?: number}} [options]
   */
  constructor(settings, options = {}) {
    this._settings = settings
    this._store = options.store ?? new PhoneLinkStore()
    this._bus = new PhoneLinkBus()

    this._options = options
    this._udpPort = options.udpPort ?? DEFAULT_UDP_PORT
    this._serverPort = options.serverPort ?? DEFAULT_SERVER_PORT

    // Um socket por interface (endereço:porta, com reuse): o anúncio e a
    // resposta saem pela interface certa mesmo com cabo e Wi‑Fi na mesma
    // sub-rede, onde a rota padrão escolheria o cabo.
    this._udpSockets = new Map()
    this._receiver = null
    this._interfaces = []
    this._interfacesKey = ''
    this._announceId = 0
    this._pruneId = 0

    this._server = null
    this._session = null
    this._cancellable = null

    this._peers = new Map()
    this._sessions = new Set()
    this._deviceSessions = new Map()

    // Módulos do Connect (arquivos, navegador) escutam a sessão por aqui, sem
    // que o núcleo precise conhecer o protocolo deles.
    this._sessionHandlers = new Set()
    this._binaryHandlers = new Set()

    this._pairing = null
    this._pairingTimer = 0

    this._enabled = false
    this._settingsIds = []
    this._host = '127.0.0.1'
    this._hosts = []
  }

  /* ------------------------------------------------------------- ciclo */

  get enabled() {
    return this._enabled
  }

  get bus() {
    return this._bus
  }

  get host() {
    return this._host
  }

  /** Todos os IPv4 deste computador (Wi‑Fi primeiro). */
  get hosts() {
    return [...this._hosts]
  }

  get serverPort() {
    return this._serverPort
  }

  get udpPort() {
    return this._udpPort
  }

  get self() {
    return {
      id: this._store.self.id,
      name: this._store.self.name,
      type: 'desktop',
      port: this._serverPort,
      host: this._host,
      protocol: PROTOCOL_VERSION,
    }
  }

  enable() {
    if (this._enabled) return
    this._enabled = true

    const deviceName = text(this._settings?.get_string?.('phone-device-name'), '')
    this._store.load(deviceName || GLib.get_host_name())
    if (deviceName) this._store.setSelfName(deviceName)

    // Portas explícitas nas opções (testes/registro alternativo) vencem as
    // do GSettings; o padrão e o resto da extensão continuam lendo a chave.
    if (this._settings) {
      if (this._options.udpPort === undefined)
        this._udpPort = this._settings.get_int('phone-udp-port')
      if (this._options.serverPort === undefined)
        this._serverPort = this._settings.get_int('phone-server-port')
    }

    this._cancellable = new Gio.Cancellable()
    // Sessão de cliente das conexões para o celular. O timeout curto vale para
    // o handshake; o WebSocket precisa ficar aberto sem tráfego por horas,
    // então o idle_timeout fica desligado.
    this._session = new Soup.Session({ timeout: 15, idle_timeout: 0 })
    this._refreshHosts()

    this._startServer()
    this._startDiscovery()

    this._settingsIds = [
      this._settings?.connect('changed::phone-device-name', () => {
        const name = text(this._settings.get_string('phone-device-name'), '')
        if (name) this._store.setSelfName(name)
        this._announce()
      }),
      this._settings?.connect('changed::phone-udp-port', () => this._restartDiscovery()),
      this._settings?.connect('changed::phone-server-port', () => this._restartServer()),
    ].filter(Boolean)

    // Estado global da sessão: os módulos ligados ao celular leem daqui (e do
    // bus) sem conhecer o módulo que desenha o popover.
    if (typeof global !== 'undefined') {
      global.modudockPhone = this
      global.modudockPhoneBus = this._bus
    }

    this._publish(EVENT.READY, {
      device: this.self,
      udpPort: this._udpPort,
      serverPort: this._serverPort,
    })
  }

  disable() {
    if (!this._enabled) return
    this._enabled = false

    for (const id of this._settingsIds) this._settings?.disconnect(id)
    this._settingsIds = []

    for (const session of [...this._sessions]) this._closeSession(session, 'core-stopped')

    this._stopDiscovery()
    this._stopServer()
    this._stopPairing('core-stopped')

    this._cancellable?.cancel()
    this._cancellable = null

    try {
      this._session?.abort()
    } catch {
      // sessão já encerrada
    }
    this._session = null

    this._peers.clear()
    this._deviceSessions.clear()
    this._sessionHandlers.clear()
    this._binaryHandlers.clear()

    if (typeof global !== 'undefined' && global.modudockPhone === this) {
      delete global.modudockPhone
      delete global.modudockPhoneBus
    }

    this._publish(EVENT.STOPPED, {})
  }

  /* --------------------------------------------------------- estado */

  /** Estado global pedido pelos módulos: existe celular conectado agora? */
  get isDeviceConnected() {
    for (const session of this._sessions) {
      if (session.connected) return true
    }
    return false
  }

  /** Aparelho conectado (o primeiro, se houver mais de um). */
  get connectedDevice() {
    for (const session of this._sessions) {
      if (!session.connected) continue
      return this._publicDevice(session.deviceId, { connected: true })
    }
    return null
  }

  /** Ids dos celulares com sessão aberta agora. */
  get connectedDeviceIds() {
    return [...this._sessions]
      .filter((session) => session.connected && session.deviceId)
      .map((session) => session.deviceId)
  }

  /**
   * Escuta pacotes JSON de qualquer sessão já autenticada.
   * @param {(record: object, packet: object) => void} callback
   * @returns {() => void} cancela a inscrição
   */
  addSessionHandler(callback) {
    this._sessionHandlers.add(callback)
    return () => this._sessionHandlers.delete(callback)
  }

  /**
   * Escuta os quadros binários (os pedaços dos arquivos).
   * @param {(record: object, bytes: Uint8Array) => void} callback
   * @returns {() => void} cancela a inscrição
   */
  addBinaryHandler(callback) {
    this._binaryHandlers.add(callback)
    return () => this._binaryHandlers.delete(callback)
  }

  /** Manda um pacote JSON para o celular; falso se a sessão não existe. */
  sendToDevice(deviceId, packet) {
    const record = this._deviceSessions.get(deviceId)
    if (!record) return false
    return this._send(record, packet)
  }

  /** Manda bytes crus (pedaço de arquivo) para o celular. */
  sendBytesToDevice(deviceId, bytes) {
    const record = this._deviceSessions.get(deviceId)
    if (!record || !bytes?.length) return false

    try {
      const connection = record.connection
      if (connection.get_state() !== Soup.WebsocketState.OPEN) return false
      connection.send_message(
        Soup.WebsocketDataType.BINARY,
        new GLib.Bytes(bytes),
      )
      return true
    } catch {
      return false
    }
  }

  /** Publica no barramento e repassa o evento aos celulares conectados. */
  publish(type, data = {}) {
    return this._publish(type, data)
  }

  /** Celulares que já falaram na rede agora (sem pareamento). */
  get peers() {
    return [...this._peers.values()].map((peer) => ({ ...peer }))
  }

  /**
   * Lista para o popover: pareados primeiro (com ou sem rede), depois os que
   * estão na rede e ainda não foram pareados.
   */
  get devices() {
    const list = []
    const seen = new Set()

    for (const device of this._store.devices) {
      seen.add(device.id)
      const peer = this._peers.get(device.id)
      const session = this._deviceSessions.get(device.id)
      const battery = session?.battery?.level !== null && session?.battery?.level !== undefined
        ? session.battery
        : peer?.battery?.level !== null && peer?.battery?.level !== undefined
          ? peer.battery
          : device.battery

      list.push({
        ...this._publicDevice(device.id),
        trusted: true,
        online: Boolean(peer) || Boolean(session),
        connected: Boolean(session),
        address: session?.address || peer?.address || device.lastAddress,
        port: session?.port || peer?.port || device.lastPort || DEFAULT_SERVER_PORT,
        battery: normalizeBattery(battery),
      })
    }

    for (const peer of this._peers.values()) {
      if (seen.has(peer.id)) continue
      list.push({
        id: peer.id,
        name: peer.name,
        type: peer.type,
        trusted: false,
        online: true,
        connected: false,
        address: peer.address,
        port: peer.port,
        battery: peer.battery,
        lastSeen: peer.lastSeen,
      })
    }

    return list.sort((left, right) => {
      if (left.connected !== right.connected) return left.connected ? -1 : 1
      if (left.trusted !== right.trusted) return left.trusted ? -1 : 1
      if (left.online !== right.online) return left.online ? -1 : 1
      return left.name.localeCompare(right.name, 'pt-BR')
    })
  }

  /** PIN ativo (ou null) — o popover desenha o QR a partir daqui. */
  get pairing() {
    if (!this._pairing) return null
    return {
      pin: this._pairing.pin,
      expiresAt: this._pairing.expiresAt,
      uri: this._pairing.uri,
      host: this._host,
      hosts: [...this._hosts],
      port: this._serverPort,
    }
  }

  /**
   * Abre uma sessão de pareamento e devolve o PIN, o link do QR e a validade.
   * Chamar de novo com um PIN ativo devolve o mesmo (não invalida o QR aberto).
   */
  startPairing() {
    if (this._pairing && this._pairing.expiresAt > Date.now()) return this.pairing

    this._stopPairing('replaced')

    const pin = makePin()
    const expiresAt = Date.now() + PAIRING_TTL_SECONDS * 1000
    const hosts = this._hosts.length ? this._hosts : [this._host]
    // O QR carrega só o que o celular precisa para parear (host(s), porta e
    // PIN): o codificador local para em 134 caracteres e um UUID/name aqui
    // estourava o limite, deixando o QR em branco. Nome e id vêm do
    // /api/info e da resposta do pareamento.
    const uri = pairingUri({ host: hosts[0], hosts, port: this._serverPort, pin })

    this._pairing = { pin, expiresAt, uri }

    this._pairingTimer = GLib.timeout_add_seconds(
      GLib.PRIORITY_DEFAULT,
      PAIRING_TTL_SECONDS,
      () => {
        this._pairingTimer = 0
        this._stopPairing('expired')
        return GLib.SOURCE_REMOVE
      },
    )

    const state = this.pairing
    this._publish(EVENT.PAIRING_STARTED, state)
    return state
  }

  cancelPairing() {
    if (!this._pairing) return
    this._stopPairing('cancelled')
  }

  /* -------------------------------------------------------- pareamento */

  /**
   * Pareia um celular com o PIN em vigor.
   * @param {{pin: string, name?: string, type?: string, battery?: object}} request
   * @returns {{ok: boolean, status: number, error?: string, key?: string, device?: object}}
   */
  pairWithPin(request = {}) {
    if (!this._pairing || this._pairing.expiresAt <= Date.now()) {
      this._stopPairing('expired')
      return { ok: false, status: 401, error: 'Nenhum código de pareamento ativo.' }
    }

    if (!pinsMatch(this._pairing.pin, request.pin)) {
      return { ok: false, status: 401, error: 'Código incorreto.' }
    }

    const key = makePairingKey()
    const device = this._store.upsert({
      id: typeof request.id === 'string' && request.id ? request.id : makeDeviceId(),
      name: text(request.name, 'Celular'),
      type: text(request.type, 'mobile'),
      key,
      pairedAt: new Date().toISOString(),
      lastSeen: new Date().toISOString(),
      lastAddress: request.address ?? '',
      lastPort: request.port ?? DEFAULT_SERVER_PORT,
      battery: request.battery ?? null,
    })

    // PIN de uso único: o QR que estava na tela deixa de valer.
    this._stopPairing('paired')

    const publicDevice = this._publicDevice(device.id, { trusted: true, online: true })
    this._publish(EVENT.DEVICE_PAIRED, publicDevice)

    return {
      ok: true,
      status: 200,
      key,
      device: publicDevice,
      host: this._host,
      port: this._serverPort,
    }
  }

  /* -------------------------------------------------------- conexão */

  /**
   * Conecta em um celular pareado (1 clique na lista). O desktop vira cliente
   * WebSocket; o celular confirma a chave no welcome.
   */
  connect(deviceId) {
    const device = this._store.trusted(deviceId)
    if (!device) return { ok: false, error: 'Aparelho não pareado.' }

    if (this._deviceSessions.has(deviceId)) return { ok: true, already: true }

    const peer = this._peers.get(deviceId)
    const address = peer?.address || device.lastAddress
    const port = peer?.port || device.lastPort || DEFAULT_SERVER_PORT

    if (!address) return { ok: false, error: 'O celular não está na rede local.' }
    if (!this._session) return { ok: false, error: 'Núcleo desligado.' }

    const message = Soup.Message.new('GET', `ws://${address}:${port}/ws`)

    this._session.websocket_connect_async(
      message,
      null,
      null,
      GLib.PRIORITY_DEFAULT,
      this._cancellable,
      (session, result) => {
        if (!this._enabled) return

        let connection = null
        try {
          connection = session.websocket_connect_finish(result)
        } catch (error) {
          this._publish(EVENT.ERROR, {
            message: `Não foi possível conectar em ${device.name}.`,
            detail: String(error.message ?? error),
            deviceId,
          })
          return
        }

        const record = this._adoptConnection(connection, {
          direction: 'out',
          address,
          port,
        })

        this._send(record, {
          t: MESSAGE.HELLO,
          v: PROTOCOL_VERSION,
          id: this._store.self.id,
          name: this._store.self.name,
          type: 'desktop',
          port: this._serverPort,
          key: device.key,
          battery: null,
        })
      },
    )

    return { ok: true, pending: true }
  }

  /** Desconecta (mas mantém o pareamento). */
  disconnect(deviceId) {
    let closed = 0

    for (const session of [...this._sessions]) {
      if (deviceId && session.deviceId !== deviceId) continue
      this._closeSession(session, 'user')
      closed++
    }

    return closed > 0
  }

  /** Esquece o aparelho: desconecta e apaga a chave compartilhada. */
  unpair(deviceId) {
    this.disconnect(deviceId)
    if (!this._store.remove(deviceId)) return false

    this._publish(EVENT.DEVICE_REMOVED, { id: deviceId })
    return true
  }

  /** Pede a todos os aparelhos da rede que se anunciem. */
  refresh() {
    if (!this._udpSockets.size && !this._receiver) return
    this._announce()
    this._sendToNetwork({
      t: MESSAGE.DISCOVER,
      v: PROTOCOL_VERSION,
      id: this._store.self.id,
      port: this._udpPort,
    })
  }

  /* ------------------------------------------------------------- UDP */

  /** Recalcula IPs do computador; o Wi‑Fi vem primeiro. */
  _refreshHosts() {
    this._interfaces = localIPv4Interfaces()
    this._hosts = this._interfaces.map((iface) => iface.address)
    if (this._hosts.length) this._host = this._hosts[0]
  }

  /** Assinatura das interfaces, para saber quando a rede mudou. */
  _interfacesSignature() {
    return localIPv4Interfaces()
      .map((iface) => `${iface.name}:${iface.address}`)
      .join('|')
  }

  _startDiscovery() {
    if (this._udpSockets.size) return

    this._refreshHosts()
    const interfaces = this._interfaces.length
      ? this._interfaces
      : [{ name: '', address: '0.0.0.0', broadcast: BROADCAST_ADDRESS }]

    for (const iface of interfaces) {
      const socket = Gio.Socket.new(
        Gio.SocketFamily.IPV4,
        Gio.SocketType.DATAGRAM,
        Gio.SocketProtocol.UDP,
      )
      socket.set_blocking(false)
      socket.set_broadcast(true)

      try {
        socket.bind(
          Gio.InetSocketAddress.new_from_string(iface.address, this._udpPort),
          true,
        )
      } catch (error) {
        this._publish(EVENT.ERROR, {
          message: `A porta UDP ${this._udpPort} está ocupada em ${iface.address}.`,
          detail: String(error.message ?? error),
        })
        socket.close()
        continue
      }

      try {
        // Assinatura do GJS: (grupo, source_specific, nome_da_interface).
        const group = Gio.InetAddress.new_from_string(MULTICAST_GROUP)
        socket.join_multicast_group(group, false, iface.name || null)
      } catch (error) {
        // Sem multicast ainda vale o broadcast; só registra.
        console.log(
          `ModuDock: multicast indisponível em ${iface.address} ` +
          `(${error.message}); usando broadcast`,
        )
      }

      const source = socket.create_source(GLib.IOCondition.IN, null)
      source.set_callback(() => {
        this._drainUdp(socket)
        return GLib.SOURCE_CONTINUE
      })
      source.attach(null)

      this._udpSockets.set(iface.address, { socket, source, iface })
    }

    this._interfacesKey = this._interfacesSignature()
    this._startReceiver()

    this._announce()
    this._announceId = GLib.timeout_add_seconds(
      GLib.PRIORITY_DEFAULT,
      ANNOUNCE_INTERVAL_SECONDS,
      () => {
        this._announce()
        return GLib.SOURCE_CONTINUE
      },
    )
    this._pruneId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 5, () => {
      // Cabo entrou/saiu ou o Wi‑Fi mudou de rede: refaz os sockets.
      this._syncInterfaces()
      this._prunePeers()
      return GLib.SOURCE_CONTINUE
    })
  }

  /**
   * Socket de recepção ligado em 0.0.0.0.
   *
   * No Linux, um socket preso a um IP específico só recebe o que vem
   * endereçado àquele IP: multicast e broadcast ficam de fora. Os sockets por
   * interface (necessários para o anúncio sair pela interface certa) não
   * escutam o `modudock.discover` nem o anúncio do celular — sem este socket
   * o PC simplesmente não vê o celular na rede.
   */
  _startReceiver() {
    if (this._receiver) return

    const socket = Gio.Socket.new(
      Gio.SocketFamily.IPV4,
      Gio.SocketType.DATAGRAM,
      Gio.SocketProtocol.UDP,
    )
    socket.set_blocking(false)
    socket.set_broadcast(true)

    try {
      socket.bind(Gio.InetSocketAddress.new_from_string('0.0.0.0', this._udpPort), true)
    } catch (error) {
      console.log(
        `ModuDock: não foi possível escutar multicast/broadcast na porta ` +
        `${this._udpPort} (${error.message}); o celular pode não aparecer.`,
      )
      socket.close()
      return
    }

    for (const iface of this._interfaces) {
      try {
        socket.join_multicast_group(
          Gio.InetAddress.new_from_string(MULTICAST_GROUP),
          false,
          iface.name || null,
        )
      } catch {
        // broadcast continua funcionando nesta interface
      }
    }

    const source = socket.create_source(GLib.IOCondition.IN, null)
    source.set_callback(() => {
      this._drainUdp(socket)
      return GLib.SOURCE_CONTINUE
    })
    source.attach(null)

    this._receiver = { socket, source }
  }

  _stopReceiver() {
    if (!this._receiver) return
    const { socket, source } = this._receiver
    this._receiver = null

    try {
      source.destroy()
    } catch {
      // já removido
    }
    try {
      socket.close()
    } catch {
      // já fechado
    }
  }

  _stopDiscovery() {
    this._stopReceiver()

    if (this._announceId) {
      GLib.source_remove(this._announceId)
      this._announceId = 0
    }
    if (this._pruneId) {
      GLib.source_remove(this._pruneId)
      this._pruneId = 0
    }

    for (const { socket, source } of this._udpSockets.values()) {
      try {
        source.destroy()
      } catch {
        // já removido
      }
      try {
        socket.close()
      } catch {
        // já fechado
      }
    }

    this._udpSockets.clear()
    this._interfacesKey = ''
  }

  /** Refaz os sockets quando entra/sai interface ou o IP muda. */
  _syncInterfaces() {
    const signature = this._interfacesSignature()
    if (signature === this._interfacesKey) return

    this._stopDiscovery()
    this._startDiscovery()
    this._announce()
  }

  _restartDiscovery() {
    this._udpPort = this._settings.get_int('phone-udp-port')
    this._stopDiscovery()
    this._startDiscovery()
  }

  _sendToNetwork(packet) {
    const bytes = encoder.encode(jsonOf(packet))

    // Sem socket por interface (rede recém-mudou), o de recepção serve: a
    // rota padrão escolhe a saída e o anúncio continua saindo.
    if (!this._udpSockets.size) {
      const receiver = this._receiver?.socket
      if (!receiver) return

      for (const target of [MULTICAST_GROUP, BROADCAST_ADDRESS]) {
        try {
          receiver.send_to(
            Gio.InetSocketAddress.new_from_string(target, this._udpPort),
            bytes,
            null,
          )
        } catch {
          // próximo anúncio tenta de novo
        }
      }
      return
    }

    for (const { socket, iface } of this._udpSockets.values()) {
      const targets = new Set([MULTICAST_GROUP, BROADCAST_ADDRESS])
      if (iface.broadcast) targets.add(iface.broadcast)

      for (const target of targets) {
        try {
          // O socket está preso ao endereço da interface, então o pacote sai
          // por ela (multicast e broadcast incluídos), não pela rota padrão.
          socket.send_to(
            Gio.InetSocketAddress.new_from_string(target, this._udpPort),
            bytes,
            null,
          )
        } catch {
          // rede caindo/interfaces mudando: o próximo anúncio tenta de novo
        }
      }
    }
  }

  _announce() {
    if (!this._udpSockets.size && !this._receiver) return
    this._sendToNetwork(
      announcePacket({
        id: this._store.self.id,
        name: this._store.self.name,
        type: 'desktop',
        port: this._serverPort,
      }),
    )
  }

  _drainUdp(socket) {
    for (let guard = 0; guard < 32; guard++) {
      let result = null

      try {
        result = socket.receive_bytes_from(MAX_MESSAGE_BYTES, 0, null)
      } catch {
        return
      }

      if (!Array.isArray(result) || result.length < 1) return

      const [bytes, address] = result
      const payload = bytes?.get_data?.() ?? null
      if (!payload) return

      const sender = address instanceof Gio.InetSocketAddress
        ? address.get_address().to_string()
        : ''

      this._handleUdp(decoder.decode(payload), sender, socket)
    }
  }

  _handleUdp(raw, sender, socket) {
    const packet = parsePacket(raw)
    if (!packet) return
    if (packet.id && packet.id === this._store.self.id) return

    if (packet.t === MESSAGE.DISCOVER) {
      if (!sender) return
      const reply = announcePacket({
        id: this._store.self.id,
        name: this._store.self.name,
        type: 'desktop',
        port: this._serverPort,
      })

      try {
        // Responde pelo mesmo socket que recebeu: com cabo e Wi‑Fi na mesma
        // sub-rede, a rota padrão poderia devolver pelo cabo e o celular
        // nunca veria a resposta.
        socket.send_to(
          Gio.InetSocketAddress.new_from_string(sender, this._udpPort),
          encoder.encode(jsonOf(reply)),
          null,
        )
      } catch {
        // quem perguntou já saiu
      }
      return
    }

    if (packet.t !== MESSAGE.ANNOUNCE) return
    if (typeof packet.id !== 'string' || !packet.id) return

    const known = this._peers.get(packet.id)
    const port = Math.trunc(Number(packet.port)) || DEFAULT_SERVER_PORT
    const battery = normalizeBattery(packet.battery)

    const peer = {
      id: packet.id,
      name: text(packet.name, 'Celular'),
      type: text(packet.type, 'mobile'),
      port,
      address: sender || known?.address || '',
      battery,
      lastSeen: new Date().toISOString(),
    }

    if (this._peers.size >= MAX_PEERS && !known) return
    this._peers.set(peer.id, peer)

    // Pareado: guarda o último endereço para o botão "Conectar" funcionar
    // mesmo depois que o anúncio expirar.
    if (this._store.trusted(peer.id)) {
      this._store.touch(peer.id, {
        name: peer.name,
        type: peer.type,
        address: peer.address,
        port: peer.port,
        battery: peer.battery,
        seenAt: peer.lastSeen,
      })
    }

    const changed = !known ||
      known.name !== peer.name ||
      known.address !== peer.address ||
      known.port !== peer.port

    if (changed) {
      this._publish(EVENT.PEER_FOUND, {
        id: peer.id,
        name: peer.name,
        type: peer.type,
        address: peer.address,
        port: peer.port,
        battery: peer.battery,
        trusted: Boolean(this._store.trusted(peer.id)),
      })
    }
  }

  _prunePeers() {
    const limit = Date.now() - PEER_TTL_SECONDS * 1000

    for (const [id, peer] of [...this._peers]) {
      const seen = Date.parse(peer.lastSeen)
      if (Number.isFinite(seen) && seen >= limit) continue

      this._peers.delete(id)
      this._publish(EVENT.PEER_LOST, { id, name: peer.name })
    }
  }

  /* -------------------------------------------------------- servidor */

  _startServer() {
    if (this._server) return

    const server = new Soup.Server()

    server.add_handler('/api/info', (_server, message) => {
      this._respondJson(message, 200, {
        t: 'modudock.info',
        v: PROTOCOL_VERSION,
        id: this._store.self.id,
        name: this._store.self.name,
        type: 'desktop',
        host: this._host,
        hosts: this._hosts,
        port: this._serverPort,
        paired: this._store.devices.length > 0,
      })
    })

    server.add_handler('/api/pair', (_server, message) => {
      if (message.get_method() !== 'POST') {
        this._respondJson(message, 405, { ok: false, error: 'Use POST.' })
        return
      }

      const body = this._readJson(message)
      if (!body || typeof body.pin !== 'string') {
        this._respondJson(message, 400, { ok: false, error: 'Corpo inválido.' })
        return
      }

      const result = this.pairWithPin({
        pin: body.pin,
        name: body.name,
        type: body.type,
        battery: body.battery,
        id: typeof body.id === 'string' ? body.id : undefined,
        address: message.get_remote_host() ?? this._remoteAddress(message),
        port: Math.trunc(Number(body.port)) || DEFAULT_SERVER_PORT,
      })

      if (!result.ok) {
        this._respondJson(message, result.status ?? 401, { ok: false, error: result.error })
        return
      }

      this._respondJson(message, 200, {
        ok: true,
        key: result.key,
        deviceId: result.device?.id ?? null,
        deviceName: result.device?.name ?? null,
        host: result.host,
        hosts: this._hosts,
        port: result.port,
        path: '/ws',
      })
    })

    server.add_websocket_handler('/ws', null, null, (_server, message, _path, connection) => {
      const address = message.get_remote_host() ?? ''
      this._adoptConnection(connection, { direction: 'in', address, port: 0 })
    })

    try {
      server.listen_all(this._serverPort, Soup.ServerListenOptions.IPV4_ONLY)
    } catch (error) {
      this._publish(EVENT.ERROR, {
        message: `A porta ${this._serverPort} está ocupada; o celular não vai conectar.`,
        detail: String(error.message ?? error),
      })
      server.disconnect()
      return
    }

    this._server = server
  }

  _stopServer() {
    if (!this._server) return
    try {
      this._server.disconnect()
    } catch {
      // já parado
    }
    this._server = null
  }

  _restartServer() {
    this._serverPort = this._settings.get_int('phone-server-port')
    for (const session of [...this._sessions]) this._closeSession(session, 'server-restarted')
    this._stopServer()
    this._startServer()
    this._announce()
  }

  _readJson(message) {
    try {
      const data = message.get_request_body?.()?.data
      if (!data || !data.length) return null
      if (data.length > MAX_MESSAGE_BYTES) return null
      return JSON.parse(decoder.decode(data))
    } catch {
      return null
    }
  }

  _respondJson(message, status, payload) {
    try {
      message.set_status(status, null)
      message.set_response('application/json', Soup.MemoryUse.COPY, jsonOf(payload))
    } catch (error) {
      console.error(`ModuDock: resposta HTTP falhou — ${error}`)
    }
  }

  _remoteAddress(message) {
    try {
      return message.get_remote_host() ?? ''
    } catch {
      return ''
    }
  }

  /* -------------------------------------------------------- sessões */

  _adoptConnection(connection, { direction, address, port }) {
    const record = {
      connection,
      direction,
      address,
      port,
      deviceId: null,
      connected: false,
      peerClosed: false,
      battery: normalizeBattery(null),
      helloTimer: 0,
    }

    connection.connect('message', (_conn, type, data) => {
      const payload = data?.get_data?.() ?? null
      if (!payload || !payload.length) return

      // Quadro binário = pedaço de arquivo do módulo de transferência; o
      // limite de 64 KiB vale para o JSON, não para o conteúdo.
      if (type === Soup.WebsocketDataType.BINARY) {
        this._handleBinary(record, payload)
        return
      }

      if (payload.length > MAX_MESSAGE_BYTES) return
      this._handleSessionMessage(record, decoder.decode(payload))
    })

    connection.connect('closed', () => {
      record.peerClosed = true
      this._closeSession(record, 'closed')
    })

    record.helloTimer = GLib.timeout_add_seconds(
      GLib.PRIORITY_DEFAULT,
      HELLO_TIMEOUT_SECONDS,
      () => {
        record.helloTimer = 0
        if (!record.connected) this._closeSession(record, 'no-hello')
        return GLib.SOURCE_REMOVE
      },
    )

    this._sessions.add(record)
    return record
  }

  _handleSessionMessage(record, raw) {
    const packet = parsePacket(raw)
    if (!packet) return

    if (packet.t === MESSAGE.HELLO) {
      this._acceptHello(record, packet)
      return
    }

    if (!record.connected) return

    if (packet.t === MESSAGE.PING) {
      this._send(record, { t: MESSAGE.PONG, at: new Date().toISOString() })
      return
    }

    if (packet.t === MESSAGE.BATTERY) {
      const battery = normalizeBattery(packet)
      record.battery = battery
      if (record.deviceId) {
        this._store.touch(record.deviceId, {
          battery,
          seenAt: new Date().toISOString(),
        })
      }
      this._publish(EVENT.DEVICE_BATTERY, {
        device: this._publicDevice(record.deviceId),
        battery,
      })
      return
    }

    if (packet.t === MESSAGE.EVENT) {
      this._publish(EVENT.DEVICE_EVENT, {
        device: this._publicDevice(record.deviceId),
        name: text(packet.name, 'event'),
        data: packet.data ?? {},
      })
      return
    }

    // Protocolos dos módulos do Connect (arquivos): o núcleo só entrega a
    // sessão autenticada, quem entende as mensagens é o serviço do módulo.
    for (const handler of this._sessionHandlers) {
      try {
        handler(record, packet)
      } catch (error) {
        console.error(`ModuDock: pacote ${packet.t} falhou — ${error}`)
      }
    }
  }

  _handleBinary(record, payload) {
    if (!record.connected) return

    for (const handler of this._binaryHandlers) {
      try {
        handler(record, payload)
      } catch (error) {
        console.error(`ModuDock: quadro binário falhou — ${error}`)
      }
    }
  }

  _acceptHello(record, packet) {
    const device = this._store.trusted(packet.id)
    const key = String(packet.key ?? '')

    if (!device || !device.key || key !== device.key) {
      this._publish(EVENT.ERROR, {
        message: 'Um aparelho tentou entrar sem a chave do pareamento.',
        deviceId: typeof packet.id === 'string' ? packet.id : null,
      })
      this._closeSession(record, 'unauthorized', Soup.WebsocketCloseCode.POLICY_VIOLATION)
      return
    }

    // Um celular, uma sessão: a antiga sai para a nova assumir.
    const previous = this._deviceSessions.get(device.id)
    if (previous && previous !== record) this._closeSession(previous, 'replaced')

    record.deviceId = device.id
    record.connected = true
    record.address = record.address || device.lastAddress
    record.port = Math.trunc(Number(packet.port)) || record.port || device.lastPort
    record.battery = normalizeBattery(packet.battery)

    if (record.helloTimer) {
      GLib.source_remove(record.helloTimer)
      record.helloTimer = 0
    }

    this._deviceSessions.set(device.id, record)

    this._store.touch(device.id, {
      name: packet.name,
      type: packet.type,
      address: record.address,
      port: record.port,
      battery: record.battery,
      seenAt: new Date().toISOString(),
    })

    this._send(record, {
      t: MESSAGE.WELCOME,
      v: PROTOCOL_VERSION,
      id: this._store.self.id,
      name: this._store.self.name,
      type: 'desktop',
      port: this._serverPort,
      host: this._host,
      hosts: this._hosts,
    })

    this._publish(EVENT.DEVICE_CONNECTED, {
      device: this._publicDevice(device.id, { connected: true }),
      direction: record.direction,
    })
  }

  _closeSession(record, reason, closeCode = Soup.WebsocketCloseCode.NORMAL) {
    if (!this._sessions.has(record)) return

    if (record.helloTimer) {
      GLib.source_remove(record.helloTimer)
      record.helloTimer = 0
    }

    this._sessions.delete(record)

    if (record.deviceId && this._deviceSessions.get(record.deviceId) === record)
      this._deviceSessions.delete(record.deviceId)

    // Se a outra ponta já fechou, fechar de novo dispara um crítico do
    // libsoup (close_sent) e não muda nada para o usuário.
    if (!record.peerClosed) {
      try {
        if (record.connection.get_state() !== Soup.WebsocketState.CLOSED)
          record.connection.close(closeCode, reason)
      } catch {
        // a outra ponta já saiu
      }
    }

    if (record.connected && record.deviceId) {
      this._publish(EVENT.DEVICE_DISCONNECTED, {
        device: this._publicDevice(record.deviceId),
        reason,
      })
    }
  }

  _send(record, packet) {
    const connection = record?.connection
    if (!connection) return false

    try {
      if (connection.get_state() !== Soup.WebsocketState.OPEN) return false
      connection.send_message(
        Soup.WebsocketDataType.TEXT,
        new GLib.Bytes(encoder.encode(jsonOf(packet))),
      )
      return true
    } catch {
      return false
    }
  }

  /* ------------------------------------------------------- eventos */

  _publicDevice(id, extra = {}) {
    const device = this._store.trusted(id)
    if (!device) return { id, ...extra }

    const session = this._deviceSessions.get(id)
    const peer = this._peers.get(id)
    const battery = session?.battery?.level !== null && session?.battery?.level !== undefined
      ? session.battery
      : peer?.battery?.level !== null && peer?.battery?.level !== undefined
        ? peer.battery
        : device.battery

    return {
      id: device.id,
      name: device.name,
      type: device.type,
      address: session?.address || peer?.address || device.lastAddress,
      port: session?.port || peer?.port || device.lastPort,
      battery: normalizeBattery(battery),
      pairedAt: device.pairedAt,
      ...extra,
    }
  }

  /** Publica no bus e repassa o mesmo JSON para os celulares conectados. */
  _publish(type, data = {}) {
    const event = this._bus.emit(type, data)

    for (const session of this._sessions) {
      if (!session.connected) continue
      this._send(session, { t: MESSAGE.EVENT, event })
    }

    return event
  }

  _stopPairing(reason) {
    if (this._pairingTimer) {
      GLib.source_remove(this._pairingTimer)
      this._pairingTimer = 0
    }
    if (!this._pairing) return

    this._pairing = null
    this._publish(EVENT.PAIRING_ENDED, { reason })
  }
}

/* Um núcleo por sessão: o gerenciador e o módulo usam o mesmo objeto, então
 * o estado de conexão é compartilhado e o bus só tem um dono. */
let shared = null

export function getPhoneLinkCore(settings) {
  if (shared) return shared
  shared = new PhoneLinkCore(settings)
  return shared
}

export function resetPhoneLinkCore() {
  shared?.disable()
  shared = null
}
