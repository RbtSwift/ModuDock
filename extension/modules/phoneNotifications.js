/*
 * ModuDock — Connect, Módulo 4: notificações do Android e SMS.
 *
 * Duas coisas na mesma sessão autenticada do pareamento (`phoneLinkCore`):
 * as notificações que o app ModuDock manda e as conversas de SMS que ele
 * pede ao Android.
 *
 *   modudock.notification.post        {id, app, title, text, time, package, ongoing}
 *   modudock.notification.list        {items:[...]}      lista ao conectar
 *   modudock.notification.dismiss     {id}               o celular dispensou
 *   modudock.notification.dismissed   {id}               o PC dispensou
 *   modudock.notification.reply       {id, text}         resposta rápida
 *
 *   modudock.sms.request                                 pede as conversas
 *   modudock.sms.threads              {items:[...]}      conversas + mensagens
 *   modudock.sms.send                 {to, text}
 *   modudock.sms.sent                 {id, to, text, time}
 *   modudock.sms.received             {id, from, text, time}
 *
 * O desenho da notificação nativa fica em `phoneNotifySource.js`: aqui está
 * só o protocolo, o histórico e o estado das conversas, sem importar St nem o
 * Shell — dá para testar os eventos com `gjs` puro injetando um notificador
 * falso.
 */

import Gio from 'gi://Gio'
import GLib from 'gi://GLib'

import { shortText } from './phoneClipboard.js'

/* Mensagens do protocolo de notificações. */
export const NOTIFY_MESSAGE = {
  POST: 'modudock.notification.post',
  LIST: 'modudock.notification.list',
  DISMISS: 'modudock.notification.dismiss',
  DISMISSED: 'modudock.notification.dismissed',
  REPLY: 'modudock.notification.reply',
}

/* Mensagens do protocolo de SMS. */
export const SMS_MESSAGE = {
  REQUEST: 'modudock.sms.request',
  THREADS: 'modudock.sms.threads',
  SEND: 'modudock.sms.send',
  SENT: 'modudock.sms.sent',
  RECEIVED: 'modudock.sms.received',
}

/* Eventos publicados no barramento do celular (o popover escuta todos). */
export const NOTIFY_EVENT = {
  POSTED: 'connect.notify.posted',
  DISMISSED: 'connect.notify.dismissed',
  REPLIED: 'connect.notify.replied',
  SMS: 'connect.sms.update',
  ERROR: 'connect.notify.error',
}

const MAX_RECENT = 12
const MAX_THREADS = 20
const MAX_MESSAGES = 40
const MAX_TEXT = 4096
const HISTORY_FILE = 'phone-notifications.json'

/** Número só com dígitos, para casar conversa e remetente. */
export function addressKey(value) {
  return String(value ?? '').replaceAll(/[^\d+]/g, '')
}

/** "5511987654321" fica legível sem inventar formatação por país. */
export function prettyAddress(value) {
  const raw = String(value ?? '').trim()
  if (!raw) return 'SMS'
  const digits = raw.replaceAll(/\D/g, '')
  if (digits.length <= 6) return raw
  return `+${digits}`
}

/** Converte o que o app manda em uma entrada nossa, sem confiar no formato. */
export function normalizeNotification(raw, fallbackAt = null) {
  if (!raw || typeof raw !== 'object') return null

  const id = String(raw.id ?? '').trim()
  const title = String(raw.title ?? '').slice(0, 200)
  const text = String(raw.text ?? raw.body ?? '').slice(0, MAX_TEXT)
  if (!id && !title && !text) return null

  return {
    id: id || `n-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    app: String(raw.app ?? raw.appName ?? 'Celular').slice(0, 60) || 'Celular',
    title,
    text,
    package: String(raw.package ?? '').slice(0, 120),
    ongoing: Boolean(raw.ongoing),
    canReply: raw.reply !== false,
    at: String(raw.time ?? raw.at ?? fallbackAt ?? new Date().toISOString()),
  }
}

/** Mensagem de SMS normalizada (entrada ou saída). */
export function normalizeMessage(raw, direction = 'in') {
  if (!raw || typeof raw !== 'object') return null
  const text = String(raw.text ?? raw.body ?? '').slice(0, MAX_TEXT)
  if (!text.trim()) return null

  return {
    id: String(raw.id ?? ''),
    dir: direction === 'out' ? 'out' : 'in',
    text,
    at: String(raw.time ?? raw.at ?? new Date().toISOString()),
  }
}

/** Conversa normalizada, com as mensagens mais novas no fim. */
export function normalizeThread(raw) {
  if (!raw || typeof raw !== 'object') return null

  const address = String(raw.address ?? raw.number ?? raw.from ?? '').trim()
  const name = String(raw.name ?? raw.contact ?? '').trim()
  const id = String(raw.id ?? '').trim() || addressKey(address) || `t-${Date.now()}`

  const messages = Array.isArray(raw.messages)
    ? raw.messages.map((item) => normalizeMessage(item, item?.dir === 'out' ? 'out' : 'in')).filter(Boolean)
    : []

  if (!address && !name && !messages.length) return null

  const last = messages[messages.length - 1]

  return {
    id,
    name: name || prettyAddress(address),
    address,
    unread: Math.max(0, Number(raw.unread) || 0),
    messages: messages.slice(-MAX_MESSAGES),
    lastAt: String(raw.lastAt ?? last?.at ?? new Date().toISOString()),
    lastText: String(raw.last ?? raw.snippet ?? last?.text ?? ''),
  }
}

/**
 * Notificações espelhadas e conversas de SMS.
 *
 * `notifier` é o adaptador do Shell (`post`, `dismiss`); sem ele — nos testes
 * em `gjs` — tudo continua funcionando e só não há desenho nativo.
 */
export class PhoneNotificationsService {
  /**
   * @param {object} core núcleo do celular (phoneLinkCore)
   * @param {Gio.Settings} settings schema dos módulos
   * @param {{notifier?: object}} options adaptador `{post(entry), dismiss(id, {silent})}`
   */
  constructor(core, settings, { notifier = null } = {}) {
    this._core = core
    this._settings = settings ?? null
    this._notifier = notifier

    this._hooks = []
    this._settingsIds = []
    this._enabled = false

    this._recent = []
    this._threads = []
    this._status = ''

    this._path = GLib.build_filenamev([GLib.get_user_data_dir(), 'modudock', HISTORY_FILE])
  }

  /* ------------------------------------------------------------- ciclo */

  enable() {
    if (!this._core || this._enabled) return
    this._enabled = true

    this._hooks.push(this._core.addSessionHandler((record, packet) => this._onPacket(record, packet)))

    if (this._settings) {
      this._settingsIds.push(this._settings.connect(
        'changed::connect-sms-outbox',
        () => this._flushOutbox(),
      ))
    }

    this._load()
    this._publishMirrors()
    this._flushOutbox()

    if (this.isPhoneConnected) this.requestThreads()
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

    try {
      this._notifier?.destroy?.()
    } catch {
      // sem notificador não há o que destruir
    }
  }

  /* ------------------------------------------------------------ estado */

  get enabled() {
    return Boolean(this._core) && this._enabled
  }

  get isPhoneConnected() {
    return Boolean(this._core?.isDeviceConnected)
  }

  /** Sem banner, só na lista (notificações contínuas, por exemplo). */
  get quiet() {
    return this._read('connect-notify-quiet', (s, k) => s.get_boolean(k), false)
  }

  get recent() {
    return this._recent.map((entry) => ({ ...entry }))
  }

  get threads() {
    return this._threads.map((thread) => ({
      ...thread,
      messages: thread.messages.map((message) => ({ ...message })),
    }))
  }

  get unread() {
    return this._threads.reduce((total, thread) => total + thread.unread, 0)
  }

  get status() {
    return this._status
  }

  get lastThread() {
    return this.threads[0] ?? null
  }

  /** O celular caiu: conversas e notificações ficam, mas nada de novo chega. */
  syncPhoneState(connected) {
    if (!connected) return
    this.requestThreads()
  }

  /* ------------------------------------------------------------ ações */

  /** Dispensar aqui também dispensa no celular. */
  dismiss(id) {
    const key = String(id ?? '')
    if (!key) return false

    this._recent = this._recent.filter((entry) => entry.id !== key)
    try {
      this._notifier?.dismiss?.(key, { silent: true })
    } catch {
      // a notificação já pode ter sumido
    }
    this._publishMirrors()
    this._send(NOTIFY_MESSAGE.DISMISSED, { id: key })
    this._click(NOTIFY_EVENT.DISMISSED, { id: key })
    return true
  }

  /** Resposta rápida de uma notificação espelhada. */
  reply(id, text) {
    const key = String(id ?? '')
    const value = String(text ?? '').trim().slice(0, MAX_TEXT)
    if (!key || !value) return false

    if (!this._send(NOTIFY_MESSAGE.REPLY, { id: key, text: value })) {
      this._setStatus('Nenhum celular conectado para responder')
      this._click(NOTIFY_EVENT.ERROR, { reason: 'offline' })
      return false
    }

    this._recent = this._recent.map((entry) =>
      entry.id === key ? { ...entry, replied: value } : entry)
    this._publishMirrors()
    this._setStatus('Resposta enviada pelo celular')
    this._click(NOTIFY_EVENT.REPLIED, { id: key, text: value })
    return true
  }

  /** Chamado pelo adaptador do Shell quando o diálogo de resposta fecha. */
  replyFromUi(id, text) {
    return this.reply(id, text)
  }

  /** Pede ao celular as conversas e as últimas mensagens. */
  requestThreads() {
    return this._send(SMS_MESSAGE.REQUEST, {})
  }

  /** Envia um SMS pelo chip do celular. */
  sendSms(to, text) {
    const address = String(to ?? '').trim()
    const value = String(text ?? '').trim().slice(0, MAX_TEXT)
    if (!address || !value) return false

    if (!this._send(SMS_MESSAGE.SEND, { to: address, text: value })) {
      this._setStatus('Nenhum celular conectado para enviar SMS')
      this._click(NOTIFY_EVENT.ERROR, { reason: 'offline' })
      return false
    }

    this._appendMessage({ address, text: value, dir: 'out', at: new Date().toISOString() })
    this._setStatus('SMS enviado')
    this._click(NOTIFY_EVENT.SMS, { to: address, text: value, dir: 'out' })
    return true
  }

  /* ---------------------------------------------------------- protocolo */

  _onPacket(record, packet) {
    const type = packet?.t
    if (!type) return

    switch (type) {
    case NOTIFY_MESSAGE.POST: {
      const entry = normalizeNotification(packet)
      if (entry) this._post(entry)
      return
    }
    case NOTIFY_MESSAGE.LIST: {
      const items = Array.isArray(packet.items) ? packet.items : []
      for (const raw of items) {
        const entry = normalizeNotification(raw)
        if (entry) this._post(entry, { quietUpdate: true })
      }
      return
    }
    case NOTIFY_MESSAGE.DISMISS: {
      const key = String(packet.id ?? '')
      if (!key) return
      this._recent = this._recent.filter((entry) => entry.id !== key)
      try {
        this._notifier?.dismiss?.(key, { silent: true })
      } catch {
        // já saiu da lista
      }
      this._publishMirrors()
      this._click(NOTIFY_EVENT.DISMISSED, { id: key, from: 'phone' })
      return
    }
    case SMS_MESSAGE.THREADS: {
      const items = Array.isArray(packet.items) ? packet.items : []
      this._threads = items.map((item) => normalizeThread(item)).filter(Boolean)
        .slice(0, MAX_THREADS)
      this._publishMirrors()
      this._click(NOTIFY_EVENT.SMS, { threads: this._threads.length })
      return
    }
    case SMS_MESSAGE.SENT:
    case SMS_MESSAGE.RECEIVED: {
      const incoming = type === SMS_MESSAGE.RECEIVED
      const address = String(packet.from ?? packet.to ?? packet.address ?? '')
      const message = normalizeMessage(packet, incoming ? 'in' : 'out')
      if (!address || !message) return
      this._appendMessage({ address, ...message })
      this._publishMirrors()
      if (incoming) this._setStatus(`SMS de ${shortText(prettyAddress(address), 24)}`)
      this._click(NOTIFY_EVENT.SMS, { to: address, text: message.text, dir: message.dir })
      return
    }
    default:
      return
    }
  }

  /** Publica a notificação nativa (ou atualiza a que já está no ar). */
  _post(entry, { quietUpdate = false } = {}) {
    const existing = this._recent.findIndex((item) => item.id === entry.id)
    if (existing >= 0) this._recent.splice(existing, 1)
    this._recent = [entry, ...this._recent].slice(0, MAX_RECENT)

    try {
      this._notifier?.post?.(entry, { quiet: this.quiet || quietUpdate })
    } catch (error) {
      console.error(`ModuDock: notificação do celular não desenhada — ${error}`)
    }

    this._publishMirrors()
    this._click(NOTIFY_EVENT.POSTED, entry)
  }

  /** Adiciona (ou atualiza) a mensagem em uma conversa. */
  _appendMessage({ address, text, dir, at, id = '' }) {
    const key = addressKey(address)
    if (!key) return

    const messages = [{ id, dir, text, at }]
    const index = this._threads.findIndex((thread) =>
      thread.id === key || addressKey(thread.address) === key)

    if (index < 0) {
      this._threads.unshift({
        id: key,
        name: prettyAddress(address),
        address,
        unread: dir === 'in' ? 1 : 0,
        messages: messages.slice(-MAX_MESSAGES),
        lastAt: at,
        lastText: text,
      })
    } else {
      const thread = this._threads[index]
      const merged = [...thread.messages, ...messages].slice(-MAX_MESSAGES)
      this._threads[index] = {
        ...thread,
        messages: merged,
        lastAt: at,
        lastText: text,
        unread: dir === 'in' ? thread.unread + 1 : thread.unread,
      }
      this._threads.sort((a, b) => String(b.lastAt).localeCompare(String(a.lastAt)))
    }

    this._threads = this._threads.slice(0, MAX_THREADS)
  }

  /** Marca uma conversa como lida (abrir no popover conta como ler). */
  markRead(threadId) {
    const key = String(threadId ?? '')
    if (!key) return false
    const thread = this._threads.find((item) => item.id === key)
    if (!thread || !thread.unread) return false
    thread.unread = 0
    this._publishMirrors()
    return true
  }

  /* ------------------------------------------------------------- Prefs */

  _flushOutbox() {
    if (!this._settings) return

    const raw = this._read('connect-sms-outbox', (s, k) => s.get_string(k), '')
    if (!raw.trim()) return

    this._write('connect-sms-outbox', (s, k) => s.set_string(k, ''))

    let payload = null
    try {
      payload = JSON.parse(raw)
    } catch {
      const [to, ...rest] = raw.split('|')
      payload = { to, text: rest.join('|') }
    }

    if (!payload?.to || !payload?.text) return
    if (this.sendSms(payload.to, payload.text)) return

    this._click(NOTIFY_EVENT.ERROR, { reason: 'offline' })
  }

  _publishMirrors() {
    const lines = this._recent.map((entry) => {
      const head = entry.title ? `${entry.app} · ${entry.title}` : entry.app
      return `${head} — ${shortText(entry.text, 60)}`
    })
    this._write('connect-notify-history', (s, k) => s.set_strv(k, lines))

    const sms = this._threads.slice(0, 8).map((thread) => {
      const mark = thread.unread ? `(${thread.unread}) ` : ''
      return `${mark}${thread.name}: ${shortText(thread.lastText, 60)}`
    })
    this._write('connect-sms-history', (s, k) => s.set_strv(k, sms))

    this._save()
  }

  _setStatus(text) {
    this._status = String(text ?? '')
  }

  /* ------------------------------------------------------------ várias */

  _send(type, data) {
    const ids = this._core?.connectedDeviceIds ?? []
    let sent = false
    for (const id of ids) {
      try {
        if (this._core.sendToDevice(id, { t: type, ...data })) sent = true
      } catch (error) {
        console.error(`ModuDock: pacote ${type} não enviado — ${error}`)
      }
    }
    return sent
  }

  _click(type, data = {}) {
    try {
      this._core?.publish?.(type, data)
    } catch (error) {
      console.error(`ModuDock: evento ${type} falhou — ${error}`)
    }
  }

  /* ------------------------------------------------------- persistência */

  get storePath() {
    return this._path
  }

  _load() {
    try {
      const [ok, bytes] = GLib.file_get_contents(this._path)
      if (!ok || !bytes?.length) return

      const parsed = JSON.parse(new TextDecoder().decode(bytes))
      if (!parsed || typeof parsed !== 'object') return

      if (Array.isArray(parsed.recent))
        this._recent = parsed.recent.map((item) => normalizeNotification(item)).filter(Boolean).slice(0, MAX_RECENT)

      if (Array.isArray(parsed.threads))
        this._threads = parsed.threads.map((item) => normalizeThread(item)).filter(Boolean).slice(0, MAX_THREADS)
    } catch {
      // primeira execução: nada para carregar
    }
  }

  _save() {
    try {
      GLib.mkdir_with_parents(GLib.path_get_dirname(this._path), 0o700)

      const file = Gio.File.new_for_path(this._path)
      const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null)
      stream.write_all(
        new TextEncoder().encode(JSON.stringify({ recent: this._recent, threads: this._threads })),
        null,
      )
      stream.close(null)

      try {
        file.set_attribute_uint32('unix::mode', 0o600, 0, null)
      } catch {
        // segue sem ajustar a permissão
      }
    } catch (error) {
      console.error(`ModuDock: estado das notificações não salvo — ${error}`)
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
