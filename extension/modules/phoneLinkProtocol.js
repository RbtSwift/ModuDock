/*
 * ModuDock — Celular: protocolo da rede local.
 *
 * Regras que valem para todo o núcleo de sincronização com o celular:
 *
 * - nada sai da rede local: a descoberta é UDP (multicast 224.0.0.167 e
 *   broadcast) e a conversa é WebSocket com o celular, sem servidor externo,
 *   sem conta e sem nuvem;
 * - o formato é o mesmo nos dois sentidos: JSON de uma linha, sempre com um
 *   campo `t` (tipo da mensagem). O aparelho que fala primeiro se identifica
 *   com `modudock.hello` e apresenta a chave recebida no pareamento;
 * - a arquitetura segue o LocalSend (multicast + porta única, aparelho se
 *   apresenta na rede) e o Sefirah (pareamento com código, sessão autenticada
 *   por chave depois do pareamento), mas com protocolo próprio: o celular do
 *   ModuDock é quem implementa, e nada aqui depende dos dois projetos.
 *
 * Este arquivo não importa St nem o Shell: dá para testar com `gjs` puro.
 */

import Gio from 'gi://Gio'
import GLib from 'gi://GLib'

export const PROTOCOL_VERSION = 1

/* Portas padrão. Ficam separadas das do LocalSend (53317) para os dois
 * conviverem na mesma rede sem um responder pelo outro. */
export const DEFAULT_UDP_PORT = 53319
export const DEFAULT_SERVER_PORT = 53320

export const MULTICAST_GROUP = '224.0.0.167'
export const BROADCAST_ADDRESS = '255.255.255.255'

/* Ritmo da descoberta: um anúncio a cada 5 s e um par visto nos últimos 20 s
 * conta como "na rede". Celular que entra em suspensão some da lista sozinho. */
export const ANNOUNCE_INTERVAL_SECONDS = 5
export const PEER_TTL_SECONDS = 20

/* Pareamento: PIN de 6 dígitos, válido por 5 minutos, uso único. */
export const PIN_LENGTH = 6
export const PAIRING_TTL_SECONDS = 300

/* Tipos de aparelho (mesma ideia do LocalSend: só muda o ícone). */
export const DEVICE_TYPE_LABELS = {
  mobile: 'Celular',
  tablet: 'Tablet',
  desktop: 'Computador',
  web: 'Navegador',
  server: 'Servidor',
}

/* Tipos de mensagem do protocolo. */
export const MESSAGE = {
  ANNOUNCE: 'modudock.announce',
  DISCOVER: 'modudock.discover',
  HELLO: 'modudock.hello',
  WELCOME: 'modudock.welcome',
  BATTERY: 'modudock.battery',
  PING: 'modudock.ping',
  PONG: 'modudock.pong',
  EVENT: 'modudock.event',
}

/* Eventos do barramento (JSON). O primeiro bloco é do núcleo; o segundo é o
 * que o celular pode publicar pelo WebSocket. */
export const EVENT = {
  READY: 'core.ready',
  STOPPED: 'core.stopped',
  PEER_FOUND: 'peer.found',
  PEER_LOST: 'peer.lost',
  PAIRING_STARTED: 'pairing.started',
  PAIRING_ENDED: 'pairing.ended',
  DEVICE_PAIRED: 'device.paired',
  DEVICE_REMOVED: 'device.removed',
  DEVICE_CONNECTED: 'device.connected',
  DEVICE_DISCONNECTED: 'device.disconnected',
  DEVICE_BATTERY: 'device.battery',
  DEVICE_EVENT: 'device.event',
  ERROR: 'core.error',
}

/** Id de aparelho: UUID v4 estável, guardado no arquivo de dispositivos. */
export function makeDeviceId() {
  return GLib.uuid_string_random()
}

/** Chave compartilhada do pareamento (32 bytes em hexadecimal). */
export function makePairingKey() {
  const parts = []
  for (let index = 0; index < 8; index++)
    parts.push(GLib.random_int_range(0, 0x10000).toString(16).padStart(4, '0'))
  return parts.join('')
}

/** PIN de 6 dígitos, com zero à esquerda quando precisa. */
export function makePin() {
  return String(GLib.random_int_range(0, 10 ** PIN_LENGTH)).padStart(PIN_LENGTH, '0')
}

/** Compara dois PINs sem sair cedo no primeiro dígito diferente. */
export function pinsMatch(expected, received) {
  const left = String(expected ?? '')
  const right = String(received ?? '').trim()
  if (left.length !== right.length) return false

  let diff = 0
  for (let index = 0; index < left.length; index++) {
    if (left[index] !== right[index]) diff |= 1
  }
  return diff === 0
}

/** IPv4 da interface que a rota padrão usa, sem consultar a internet. */
function defaultIPv4() {
  const socket = Gio.Socket.new(
    Gio.SocketFamily.IPV4,
    Gio.SocketType.DATAGRAM,
    Gio.SocketProtocol.UDP,
  )

  try {
    // connect() em UDP só escolhe a rota: nenhum pacote é enviado.
    socket.connect(Gio.InetSocketAddress.new_from_string('8.8.8.8', 53), null)
    const address = socket.get_local_address()
    if (address instanceof Gio.InetSocketAddress)
      return address.get_address().to_string()
  } catch {
    // sem rota (rede desligada): cai no hostname abaixo
  } finally {
    try {
      socket.close()
    } catch {
      // já fechado
    }
  }

  try {
    return Gio.InetAddress.new_from_string(GLib.get_host_name()).to_string()
  } catch {
    return '127.0.0.1'
  }
}

/**
 * Interfaces IPv4 ativas, com o broadcast de cada sub-rede, Wi‑Fi primeiro.
 *
 * O computador pode estar no cabo e no Wi‑Fi ao mesmo tempo (o celular só
 * enxerga um deles quando o roteador isola as redes), então a descoberta e o
 * QR Code precisam dos dois endereços, não apenas do da rota padrão. O `ip`
 * do iproute2 é a única fonte de endereço/máscara que o GJS enxerga sem abrir
 * um socket por interface; sem ele, sobra o endereço da rota padrão.
 */
export function localIPv4Interfaces() {
  const interfaces = []

  for (const command of ['ip -4 -o addr show', '/usr/sbin/ip -4 -o addr show']) {
    let stdout = null
    try {
      const [, output] = GLib.spawn_command_line_sync(command)
      stdout = output
    } catch {
      continue
    }
    if (!stdout?.length) continue

    const text = new TextDecoder().decode(stdout)
    for (const line of text.split('\n')) {
      const match = line.match(
        /^\d+:\s+(\S+)\s+inet\s+([0-9.]+)\/(\d+)(?:\s+brd\s+([0-9.]+))?/,
      )
      if (!match) continue

      const [, name, address, prefix, broadcast] = match
      if (!address || address.startsWith('127.')) continue
      if (/^(lo|docker|veth|br-|virbr|tun|tap|p2p|vmnet|dummy|podman)/.test(name)) continue

      interfaces.push({
        name,
        address,
        prefix: Number(prefix),
        broadcast: broadcast || null,
      })
    }

    if (interfaces.length) break
  }

  if (!interfaces.length) {
    const address = defaultIPv4()
    if (address && !address.startsWith('127.'))
      interfaces.push({ name: '', address, prefix: 24, broadcast: null })
  }

  // Wi‑Fi primeiro: é a rede em que o celular costuma estar.
  const wireless = (name) => /^(wl|ap|wlan)/.test(name ?? '')
  interfaces.sort((left, right) => Number(wireless(right.name)) - Number(wireless(left.name)))

  return interfaces
}

/** IP preferido do computador (Wi‑Fi antes do cabo). */
export function localIPv4() {
  const interfaces = localIPv4Interfaces()
  return interfaces.length ? interfaces[0].address : '127.0.0.1'
}

/**
 * Link que o QR Code carrega. O celular lê host, porta e PIN de uma vez; o
 * esquema `modudock://` também serve para digitar à mão.
 */
export function pairingUri({ host, hosts = [], port, pin, id, name = '' }) {
  const params = [
    `host=${encodeURIComponent(host)}`,
    `port=${encodeURIComponent(port)}`,
    `pin=${encodeURIComponent(pin)}`,
  ]
  if (id) params.push(`id=${encodeURIComponent(id)}`)
  if (name) params.push(`name=${encodeURIComponent(name)}`)

  // Todos os endereços do computador: o celular testa um por um (o primeiro
  // pode ser o do cabo, que o roteador não deixa o Wi‑Fi alcançar).
  const all = [...new Set([host, ...hosts].filter(Boolean))]
  if (all.length > 1) params.push(`hosts=${encodeURIComponent(all.join(','))}`)

  return `modudock://pair?${params.join('&')}`
}

/** Pacote de anúncio/identidade deste aparelho. */
export function announcePacket({ id, name, type = 'desktop', port, battery = null }) {
  return {
    t: MESSAGE.ANNOUNCE,
    v: PROTOCOL_VERSION,
    id,
    name,
    type,
    port,
    battery,
  }
}

/** Normaliza um pacote recebido; devolve null quando não é do protocolo. */
export function parsePacket(text) {
  if (typeof text !== 'string') return null

  const trimmed = text.trim()
  if (!trimmed.startsWith('{')) return null

  try {
    const packet = JSON.parse(trimmed)
    if (!packet || typeof packet !== 'object') return null
    if (typeof packet.t !== 'string' || !packet.t.startsWith('modudock.')) return null
    return packet
  } catch {
    return null
  }
}

/** Nome de exibição de um tipo de aparelho. */
export function deviceTypeLabel(type) {
  return DEVICE_TYPE_LABELS[type] ?? DEVICE_TYPE_LABELS.desktop
}

/** Ícone symbolic do aparelho, no vocabulário do tema do Shell. */
export function deviceTypeIcon(type) {
  if (type === 'mobile' || type === 'tablet') return 'smartphone-symbolic'
  if (type === 'web' || type === 'server') return 'network-server-symbolic'
  return 'computer-symbolic'
}

/**
 * Bateria normalizada.
 * @param {{level?: number|string, charging?: boolean}} battery
 * @returns {{level: number|null, charging: boolean, label: string}}
 */
export function normalizeBattery(battery) {
  if (battery === null || battery === undefined) return { level: null, charging: false, label: '' }

  const value = typeof battery === 'object' ? battery : { level: battery }
  const raw = Number(value.level)
  const level = Number.isFinite(raw) ? Math.max(0, Math.min(100, Math.round(raw))) : null

  return {
    level,
    charging: Boolean(value.charging),
    label: level === null ? '' : `${level}%`,
  }
}

/** Ícone de bateria na escala do tema (0, 10, 20… 100), com raio quando carrega. */
export function batteryIcon(level, charging = false) {
  if (level === null || level === undefined) return 'battery-missing-symbolic'

  const bucket = Math.max(0, Math.min(100, Math.round(level / 10) * 10))
  if (charging) return `battery-level-${bucket}-charging-symbolic`
  return `battery-level-${bucket}-symbolic`
}

/** JSON curto para log/telemetria local (nunca imprime a chave). */
export function describeDevice(device) {
  if (!device) return 'nenhum aparelho'
  return `${device.name ?? 'aparelho'} (${device.id ?? '?'})`
}
