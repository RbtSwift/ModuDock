/*
 * ModuDock — Connect (Módulo 4): Notificações e SMS.
 *
 * Botão e popover próprios: últimas notificações do Android, conversas com
 * resposta rápida e um campo para mandar SMS. O banner nativo continua sendo
 * criado pelo serviço (phoneNotifySource), fora deste módulo.
 */

import { ConnectModule } from './connectModule.js'
import { shortText } from './phoneClipboard.js'
import { makeTextLabel, layout } from './baseModule.js'

export class ConnectNotifyModule extends ConnectModule {
  static get moduleId() {
    return 'connect-notify'
  }

  static get requiresPhone() {
    return true
  }

  static get iconName() {
    return 'preferences-system-notifications-symbolic'
  }

  static get label() {
    return 'Notificações e SMS'
  }

  static get menuWidth() {
    return 380
  }

  get phoneNotify() {
    return this._manager?.notify ?? null
  }

  _ready() {
    return Boolean(this.phoneNotify)
  }

  _isActive() {
    return Boolean(this.connected && this.phoneNotify)
  }

  _statusText() {
    const notify = this.phoneNotify
    if (!notify) return 'desligado'
    const unread = notify.recent?.length ?? 0
    return unread ? `${unread} notificação(ões)` : ''
  }

  _renderBody() {
    const notify = this.phoneNotify

    if (!notify) {
      this._addNote('Notificações do Android desligadas. Ligue em Preferências → Connect.')
      return
    }

    if (!this.connected) {
      this._addBlocked('Conecte um celular para receber notificações e mandar SMS.')
      return
    }

    this._switchItem('Sem banner, só na lista', notify.quiet, (state) => {
      this._settings.set_boolean('connect-notify-quiet', state)
    })

    const recent = notify.recent.slice(0, 3)

    if (recent.length) {
      const lines = layout({ vertical: true, spacing: 2, x_expand: true })
      lines.add_child(makeTextLabel({ text: 'Últimas notificações', dim: true }))

      for (const item of recent) {
        const head = item.title ? `${item.app} · ${item.title}` : item.app
        lines.add_child(makeTextLabel({
          text: `${head}: ${shortText(item.text, 40)}`,
          dim: true,
          ellipsize: true,
        }))
      }

      this._addBox(lines)
    }

    const threads = notify.threads.slice(0, 3)

    if (!threads.length) {
      const refresh = layout({ x_expand: true, spacing: 8 })
      refresh.add_child(makeTextLabel({
        text: 'Nenhuma conversa carregada ainda.',
        dim: true,
        x_expand: true,
        wrap: true,
      }))
      refresh.add_child(this._chip('Atualizar', () => {
        notify.requestThreads()
        this.notify('ModuDock', 'Pedido das conversas enviado ao celular.')
      }))
      this._addBox(refresh)
    } else {
      for (const thread of threads) this._smsRow(thread)
    }

    const compose = layout({ vertical: true, x_expand: true, spacing: 6 })

    const to = this._entry('smsTo', 'Número', { width: 120 })
    const text = this._entry('smsText', 'Mensagem (SMS)')

    const sendSms = () => {
      const address = to.get_text().trim()
      const body = text.get_text().trim()
      if (!address || !body) return

      if (!notify.sendSms(address, body)) {
        this.notify('ModuDock', 'Nenhum celular conectado para enviar o SMS.')
        return
      }

      this._drafts.smsText = ''
      text.set_text('')
      this._render()
    }

    text.clutter_text.connect('activate', sendSms)

    const line = layout({ x_expand: true, spacing: 8 })
    line.add_child(to)
    line.add_child(text)
    line.add_child(this._chip('Enviar', sendSms))
    compose.add_child(line)
    this._addBox(compose)
  }

  /** Uma conversa: nome, quantas não lidas e o atalho para responder. */
  _smsRow(thread) {
    const box = layout({ x_expand: true, spacing: 8 })
    box.add_child(this.makeIcon('mail-unread-symbolic', { size: 16 }))
    box.add_child(makeTextLabel({
      text: thread.unread ? `${thread.name} (${thread.unread})` : thread.name,
      x_expand: true,
      ellipsize: true,
    }))

    const fill = () => {
      const entry = this._entries.find((row) => row.name === 'smsTo')?.entry
      const text = this._entries.find((row) => row.name === 'smsText')?.entry
      entry?.set_text(thread.address || thread.name)
      text?.grab_key_focus()
    }

    box.add_child(this._chip('Responder', fill))

    const item = this._addBox(box, { reactive: true })
    item.connect('activate', fill)
    return item
  }
}
