/*
 * ModuDock — Celular: dispositivos confiáveis.
 *
 * Um único JSON em $XDG_DATA_HOME/modudock/phone-devices.json guarda:
 *
 * - `self`: id (UUID) e nome deste computador na rede local, para o celular
 *   reconhecer o mesmo desktop entre reinicializações;
 * - `devices`: os celulares pareados, com a chave compartilhada do pareamento,
 *   a última rede em que foram vistos e a bateria mais recente.
 *
 * A chave só existe aqui e no celular: quem não a apresenta no WebSocket é
 * recusado, então a lista de pareados é a lista de confiança do núcleo.
 * Nada é enviado para fora da máquina.
 */

import GLib from 'gi://GLib'

import { makeDeviceId, normalizeBattery } from './phoneLinkProtocol.js'

const FILE_NAME = 'phone-devices.json'
const STORE_VERSION = 1

function safeName(value, fallback = '') {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.slice(0, 64) || fallback
}

export function defaultStorePath() {
  return GLib.build_filenamev([GLib.get_user_data_dir(), 'modudock', FILE_NAME])
}

export class PhoneLinkStore {
  /** @param {string} [path] caminho alternativo (testes com gjs) */
  constructor(path = null) {
    this._path = path ?? defaultStorePath()
    this._data = null
  }

  get path() {
    return this._path
  }

  /** Lê o arquivo (ou cria a identidade na primeira vez). */
  load(fallbackName = 'Computador') {
    const data = {
      version: STORE_VERSION,
      self: { id: makeDeviceId(), name: safeName(fallbackName, 'Computador') },
      devices: [],
    }

    try {
      const [ok, contents] = GLib.file_get_contents(this._path)
      if (ok && contents?.length) {
        const parsed = JSON.parse(new TextDecoder().decode(contents))
        data.self.id = safeName(parsed?.self?.id) || data.self.id
        data.self.name = safeName(parsed?.self?.name) || data.self.name
        if (Array.isArray(parsed?.devices)) {
          data.devices = parsed.devices
            .filter((device) => device && typeof device.id === 'string' && device.id)
            .map((device) => this._normalize(device))
        }
      }
    } catch {
      // arquivo ainda não existe ou foi corrompido: começa limpo e regrava
      this._data = data
      this.save()
      return this._data
    }

    this._data = data
    return this._data
  }

  /** Garante que load() já rodou. */
  _ensure() {
    if (!this._data) this.load()
    return this._data
  }

  get self() {
    return this._ensure().self
  }

  setSelfName(name) {
    const value = safeName(name)
    if (!value || value === this.self.name) return
    this.self.name = value
    this.save()
  }

  get devices() {
    return this._ensure().devices.map((device) => ({ ...device }))
  }

  trusted(id) {
    if (!id) return null
    const device = this._ensure().devices.find((candidate) => candidate.id === id)
    return device ? { ...device } : null
  }

  /** Cria/atualiza um aparelho pareado; devolve a versão guardada. */
  upsert(device) {
    const data = this._ensure()
    const normalized = this._normalize(device)
    const index = data.devices.findIndex((candidate) => candidate.id === normalized.id)

    if (index >= 0) data.devices[index] = { ...data.devices[index], ...normalized }
    else data.devices.push(normalized)

    this.save()
    return { ...(data.devices.find((candidate) => candidate.id === normalized.id) ?? normalized) }
  }

  /** Atualiza só o que foi visto agora (nome, endereço, bateria…). */
  touch(id, patch = {}) {
    const data = this._ensure()
    const device = data.devices.find((candidate) => candidate.id === id)
    if (!device) return null

    if (patch.name !== undefined) device.name = safeName(patch.name, device.name)
    if (patch.type !== undefined) device.type = String(patch.type)
    if (patch.address !== undefined) device.lastAddress = String(patch.address)
    if (patch.port !== undefined) device.lastPort = Math.trunc(Number(patch.port)) || device.lastPort
    if (patch.battery !== undefined) device.battery = normalizeBattery(patch.battery)
    if (patch.seenAt !== undefined) device.lastSeen = String(patch.seenAt)

    this.save()
    return { ...device }
  }

  remove(id) {
    const data = this._ensure()
    const before = data.devices.length
    data.devices = data.devices.filter((device) => device.id !== id)
    if (data.devices.length === before) return false
    this.save()
    return true
  }

  save() {
    const data = this._ensure()
    const text = JSON.stringify(data, null, 2)

    try {
      GLib.mkdir_with_parents(GLib.path_get_dirname(this._path), 0o700)
      GLib.file_set_contents(this._path, text)
      // A chave do pareamento mora aqui: só o dono lê.
      GLib.chmod(this._path, 0o600)
    } catch (error) {
      console.error(`ModuDock: não foi possível salvar os celulares pareados — ${error}`)
    }
  }

  _normalize(device) {
    const port = Math.trunc(Number(device.lastPort ?? device.port)) || 0
    return {
      id: String(device.id),
      name: safeName(device.name, 'Celular'),
      type: String(device.type ?? 'mobile'),
      key: String(device.key ?? ''),
      pairedAt: String(device.pairedAt ?? new Date().toISOString()),
      lastSeen: String(device.lastSeen ?? ''),
      lastAddress: String(device.lastAddress ?? ''),
      lastPort: port,
      battery: normalizeBattery(device.battery),
    }
  }
}
