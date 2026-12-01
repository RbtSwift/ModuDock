/*
 * ModuDock — Connect, Módulo 3: área de transferência e texto rápido.
 *
 * O texto anda na mesma sessão WebSocket autenticada do pareamento
 * (`phoneLinkCore`), como os arquivos da Fase 1: nada de nuvem, nada de porta
 * extra e nada entra sem a chave do aparelho pareado.
 *
 *   modudock.clipboard.sync   {text, origin}   espelho automático (nos dois sentidos)
 *   modudock.clipboard.set    {text, origin}   envio explícito (campo rápido)
 *   modudock.clipboard.open   {url}            pedido para abrir um link
 *
 * A sincronização automática é opcional (`connect-clipboard-sync`) e
 * bidirecional: o PC observa a própria área de transferência e manda o texto
 * quando ela muda; o que chega do celular é aplicado aqui. Para não entrar em
 * eco, o texto recebido é guardado como "visto" e nunca volta.
 *
 * Link recebido com `connect-clipboard-open-links` ligado abre no navegador
 * padrão; desligado, é copiado em silêncio (o padrão).
 *
 * Nada de St aqui: a área de transferência de verdade é um adaptador
 * (`getText`, `setText`, `openUrl`) injetado pelo gerenciador — assim o
 * protocolo dá para testar com `gjs` puro.
 */

import Gio from 'gi://Gio'
import GLib from 'gi://GLib'

/* Mensagens do protocolo de texto. */
export const CLIPBOARD_MESSAGE = {
  SYNC: 'modudock.clipboard.sync',
  SET: 'modudock.clipboard.set',
  OPEN: 'modudock.clipboard.open',
}

/* Eventos publicados no barramento do celular (o popover escuta todos). */
export const CLIPBOARD_EVENT = {
  RECEIVED: 'connect.clipboard.received',
  SENT: 'connect.clipboard.sent',
  SYNCED: 'connect.clipboard.synced',
  ERROR: 'connect.clipboard.error',
}

const MAX_TEXT = 16 * 1024
const HISTORY_LIMIT = 6
const POLL_INTERVAL_US = 1200 * 1000
const STATUS_MS = 4000
const HISTORY_FILE = 'phone-clipboard.json'

/** Texto curto para a interface (uma linha, com reticências). */
export function shortText(value, max = 72) {
  const one = String(value ?? '')
    .replaceAll(/\s+/g, ' ')
    .trim()
  if (one.length <= max) return one
  return `${one.slice(0, max - 1)}…`
}

/**
 * Só http(s): `file://` e `javascript:` ficam de fora.
 *
 * Sem `URL` de propósito: o `gjs` nem sempre tem o global, e aqui basta a
 * forma do endereço.
 */
export function isWebLink(value) {
  const text = String(value ?? '').trim()
  if (!text || /\s/.test(text)) return false
  return /^https?:\/\/[^\s<>"'`]+$/i.test(text)
}

/** Primeiro http(s) dentro de um texto maior (o celular manda o texto cru). */
export function findWebLink(value) {
  const match = String(value ?? '').match(/https?:\/\/[^\s<>"']+/i)
  if (!match) return null
  return isWebLink(match[0]) ? match[0] : null
}

/**
 * Espelho da área de transferência entre PC e celular.
 *
 * O adaptador de área de transferência é opcional: sem ele o serviço ainda
 * guarda o último texto e mantém o histórico (é o modo dos testes em `gjs`).
 */
export class PhoneClipboardService {
  /**
   * @param {object} core núcleo do celular (phoneLinkCore)
   * @param {Gio.Settings} settings schema dos módulos
   * @param {{clipboard?: object}} options adaptador `{getText, setText, openUrl}`
   */
  constructor(core, settings, { clipboard = null } = {}) {
    this._core = core
    this._settings = settings ?? null
    this._clipboard = clipboard

    this._hooks = []
    this._settingsIds = []
    this._pollId = 0
    this._statusId = 0
    this._enabled = false

    this._lastSeen = ''
    this._lastSent = ''
    this._lastReceived = ''
    this._status = ''
    this._history = []
  }

  /* ------------------------------------------------------------- ciclo */

  enable() {
    if (!this._core || this._enabled) return
    this._enabled = true

    this._hooks.push(this._core.addSessionHandler((record, packet) => this._onPacket(record, packet)))

    if (this._settings) {
      this._settingsIds.push(this._settings.connect(
        'changed::connect-clipboard-sync',
        () => this._syncPolling(),
      ))
      this._settingsIds.push(this._settings.connect(
        'changed::connect-clipboard-outbox',
        () => this._flushOutbox(),
      ))
    }

    this._loadHistory()
    this._publishHistory()
    this._syncPolling()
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
    this._enabled = false

    for (const id of this._settingsIds) this._settings?.disconnect(id)
    this._settingsIds = []

    this._stopPolling()
    if (this._statusId) {
      GLib.source_remove(this._statusId)
      this._statusId = 0
    }
    this._status = ''
  }

  /* ------------------------------------------------------------ estado */

  get enabled() {
    return Boolean(this._core) && this._enabled
  }

  get isPhoneConnected() {
    return Boolean(this._core?.isDeviceConnected)
  }

  get syncEnabled() {
    return this._read('connect-clipboard-sync', (s, k) => s.get_boolean(k), false)
  }

  get openLinks() {
    return this._read('connect-clipboard-open-links', (s, k) => s.get_boolean(k), false)
  }

  get lastReceived() {
    return this._lastReceived
  }

  get lastSent() {
    return this._lastSent
  }

  get status() {
    return this._status
  }

  /** Histórico recente, mais novo primeiro. */
  get history() {
    return this._history.map((entry) => ({ ...entry }))
  }

  /** O celular caiu: para de observar a área de transferência até voltar. */
  syncPhoneState(connected) {
    if (!connected) this._stopPolling()
    else this._syncPolling()
  }

  /* ------------------------------------------------------------ ações */

  /**
   * Envio explícito (campo rápido do popover e das Preferências).
   * @returns {boolean} falso se não há texto ou nenhum celular conectado
   */
  quickSend(text) {
    const value = String(text ?? '').trim()
    if (!value || value.length > MAX_TEXT) return false
    if (!this.isPhoneConnected) return false
    if (!this._send(CLIPBOARD_MESSAGE.SET, { text: value, origin: 'pc' })) return false

    this._lastSent = value
    this._lastSeen = value
    this._record('out', value)
    this._setStatus('Texto enviado para o celular')
    this._click('sent')
    return true
  }

  /** Copia para a área de transferência do PC (usado nos atalhos da interface). */
  copyHere(text) {
    const value = String(text ?? '')
    if (!value) return false
    const ok = this._writeClipboard(value)
    if (ok) {
      this._lastReceived = value
      this._lastSeen = value
      this._setStatus('Texto copiado aqui')
    }
    return ok
  }

  /** Abre um link no navegador padrão do PC. */
  openLink(url) {
    const link = isWebLink(url) ? url : findWebLink(url)
    if (!link) return false
    try {
      this._clipboard?.openUrl?.(link)
      this._setStatus(`Abrindo ${shortText(link, 40)}`)
      return true
    } catch (error) {
      console.error(`ModuDock: não foi possível abrir o link — ${error}`)
      return false
    }
  }

  /** Reenvia o último texto recebido (some do campo rápido depois de um erro). */
  resendLast() {
    if (!this._lastReceived) return false
    return this.quickSend(this._lastReceived)
  }

  /* ---------------------------------------------------------- protocolo */

  _onPacket(record, packet) {
    const type = packet?.t
    if (!type) return

    if (type === CLIPBOARD_MESSAGE.SYNC) {
      this._applyRemote(packet.text, { automatic: true })
      return
    }

    if (type === CLIPBOARD_MESSAGE.SET) {
      this._applyRemote(packet.text, { automatic: false })
      return
    }

    if (type === CLIPBOARD_MESSAGE.OPEN) {
      const link = isWebLink(packet.url) ? packet.url : findWebLink(packet.text)
      if (!link) return
      this.openLink(link)
      this._record('in', link, { link: true })
      this._click('received', { text: link, link: true })
      return
    }
  }

  /**
   * Texto vindo do celular.
   *
   * `automatic` é o espelho (`sync`): só entra com a sincronização ligada, e
   * sem barulho. `set` é envio explícito: entra sempre, com aviso.
   */
  _applyRemote(raw, { automatic }) {
    const value = String(raw ?? '').slice(0, MAX_TEXT)
    if (!value.trim()) return

    if (automatic && !this.syncEnabled) {
      // Sincronização desligada: não mexe no que está aqui, mas o texto não se
      // perde — fica no histórico e o popover avisa.
      this._lastReceived = value
      this._record('in', value, { automatic: true })
      this._click('received', { text: value, automatic: true, applied: false })
      return
    }

    const link = findWebLink(value)
    const openNow = Boolean(link && this.openLinks)

    this._lastReceived = value
    this._lastSeen = value

    let applied = false
    if (openNow) {
      applied = this.openLink(link)
      if (!applied) applied = this._writeClipboard(value)
    } else {
      applied = this._writeClipboard(value)
    }

    this._record('in', value, { link: Boolean(link), automatic })
    if (applied) {
      this._setStatus(automatic
        ? 'Área de transferência sincronizada'
        : link
          ? 'Link copiado do celular'
          : 'Texto copiado do celular')
    }
    this._click('received', { text: value, link: Boolean(link), automatic, applied })
  }

  /** Manda o pacote para todos os celulares conectados. */
  _send(type, data) {
    const ids = this._core?.connectedDeviceIds ?? []
    let sent = false
    for (const id of ids) {
      try {
        if (this._core.sendToDevice(id, { t: type, ...data })) sent = true
      } catch (error) {
        console.error(`ModuDock: texto não enviado — ${error}`)
      }
    }
    return sent
  }

  /* ------------------------------------------------- área de transferência */

  _syncPolling() {
    const shouldWatch = Boolean(this._clipboard?.getText) && this.syncEnabled && this.isPhoneConnected

    if (!shouldWatch) {
      this._stopPolling()
      return
    }
    if (this._pollId) return

    this._pollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_INTERVAL_US / 1000, () => {
      this._poll()
      return GLib.SOURCE_CONTINUE
    })
    this._poll()
  }

  _stopPolling() {
    if (!this._pollId) return
    GLib.source_remove(this._pollId)
    this._pollId = 0
  }

  _poll() {
    if (!this._clipboard?.getText) return

    try {
      this._clipboard.getText((text) => this._onLocalClipboard(text))
    } catch (error) {
      console.error(`ModuDock: leitura da área de transferência falhou — ${error}`)
    }
  }

  _onLocalClipboard(raw) {
    const value = String(raw ?? '')
    if (!value.trim() || value.length > MAX_TEXT) return
    if (value === this._lastSeen) return

    this._lastSeen = value
    // Eco: é exatamente o que acabou de chegar do celular.
    if (value === this._lastReceived) return
    if (!this.syncEnabled || !this.isPhoneConnected) return

    if (!this._send(CLIPBOARD_MESSAGE.SYNC, { text: value, origin: 'pc' })) return

    this._lastSent = value
    this._record('out', value, { automatic: true })
    this._click('synced', { text: value })
  }

  _writeClipboard(text) {
    if (!this._clipboard?.setText) return false
    try {
      return this._clipboard.setText(text) !== false
    } catch (error) {
      console.error(`ModuDock: não foi possível copiar — ${error}`)
      return false
    }
  }

  /* ------------------------------------------------------- Preferências */

  /** Texto escrito na Preferência: envia agora e esvazia a chave. */
  _flushOutbox() {
    if (!this._settings) return

    const value = this._read('connect-clipboard-outbox', (s, k) => s.get_string(k), '')
    if (!value.trim()) return

    this._write('connect-clipboard-outbox', (s, k) => s.set_string(k, ''))
    if (this.quickSend(value)) return

    this._setStatus('Nenhum celular conectado para o envio')
    this._click('error', { reason: 'offline' })
  }

  _publishHistory() {
    const lines = this._history.map((entry) =>
      `${entry.dir === 'in' ? '←' : '→'} ${shortText(entry.text, 60)}`)
    this._write('connect-clipboard-history', (s, k) => s.set_strv(k, lines))
  }

  _setStatus(text) {
    this._status = String(text ?? '')
    this._write('connect-clipboard-status', (s, k) => s.set_string(k, this._status))

    if (this._statusId) GLib.source_remove(this._statusId)
    this._statusId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, STATUS_MS, () => {
      this._statusId = 0
      this._status = ''
      this._write('connect-clipboard-status', (s, k) => s.set_string(k, ''))
      return GLib.SOURCE_REMOVE
    })
  }

  _click(type, data = {}) {
    try {
      this._core?.publish?.(CLIPBOARD_EVENT[type.toUpperCase()] ?? CLIPBOARD_EVENT.RECEIVED, data)
    } catch (error) {
      console.error(`ModuDock: evento do texto rápido falhou — ${error}`)
    }
  }

  /* ----------------------------------------------------------- histórico */

  get historyPath() {
    return GLib.build_filenamev([GLib.get_user_data_dir(), 'modudock', HISTORY_FILE])
  }

  _loadHistory() {
    this._history = []
    try {
      const [ok, bytes] = GLib.file_get_contents(this.historyPath)
      if (!ok || !bytes?.length) return

      const parsed = JSON.parse(new TextDecoder().decode(bytes))
      if (!Array.isArray(parsed)) return

      this._history = parsed
        .filter((entry) => entry && typeof entry.text === 'string')
        .slice(0, HISTORY_LIMIT)
        .map((entry) => ({
          text: entry.text,
          dir: entry.dir === 'out' ? 'out' : 'in',
          at: String(entry.at ?? ''),
          link: Boolean(entry.link),
          automatic: Boolean(entry.automatic),
        }))
    } catch {
      // sem histórico ainda: começa vazio
    }
  }

  _record(dir, text, { link = false, automatic = false } = {}) {
    const value = String(text ?? '').trim()
    if (!value) return

    this._history = [
      { text: value, dir, at: new Date().toISOString(), link, automatic },
      ...this._history.filter((entry) => entry.text !== value),
    ].slice(0, HISTORY_LIMIT)

    this._saveHistory()
    this._publishHistory()
  }

  _saveHistory() {
    try {
      const folder = GLib.path_get_dirname(this.historyPath)
      GLib.mkdir_with_parents(folder, 0o700)

      const file = Gio.File.new_for_path(this.historyPath)
      const stream = file.replace(null, false, 0 /* Gio.FileCreateFlags.NONE */, null)
      stream.write_all(new TextEncoder().encode(JSON.stringify(this._history)), null)
      stream.close(null)

      try {
        file.set_attribute_uint32('unix::mode', 0o600, 0, null)
      } catch {
        // melhor sem permissão ajustada do que sem histórico
      }
    } catch (error) {
      console.error(`ModuDock: histórico de textos não salvo — ${error}`)
    }
  }

  /* -------------------------------------------------------------- várias */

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
