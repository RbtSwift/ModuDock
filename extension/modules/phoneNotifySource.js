/*
 * ModuDock — Connect: notificações do celular como notificações do Shell.
 *
 * O serviço (`phoneNotifications.js`) só entende o protocolo; aqui ele é
 * desenhado no MessageTray do GNOME, que é o mesmo caminho de qualquer aviso
 * do sistema: banner no topo, item na lista de notificações e o ícone do app.
 *
 * Cada notificação espelhada ganha duas ações:
 *   • Responder  — abre um diálogo do próprio Shell (ModalDialog) com um campo
 *                  de texto; o texto volta para o celular em
 *                  `modudock.notification.reply` (Resposta Rápida).
 *   • Dispensar  — dispensa aqui e avisa o celular.
 * Dispensar no celular também some daqui, e vice-versa: o `destroy` faz o
 * caminho de volta sem entrar em eco (as remoções feitas por nós são mudas).
 *
 * Nada de cor ou fonte fixa: só classes de estilo e os ícones do tema.
 */

import Gio from 'gi://Gio'
import St from 'gi://St'

import * as Main from 'resource:///org/gnome/shell/ui/main.js'
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js'
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js'

/* Ícones que existem no tema; o resto cai no telefone. */
const PACKAGE_ICONS = [
  [/whatsapp|telegram|signal|messaging|sms|mms|chat|discord/i, 'mail-unread-symbolic'],
  [/phone|dialer|call/i, 'phone-symbolic'],
  [/mail|gmail|outlook/i, 'mail-unread-symbolic'],
]

const SOURCE_ICON = 'phone-symbolic'

function iconFor(entry) {
  const text = `${entry?.package ?? ''} ${entry?.app ?? ''}`
  for (const [pattern, icon] of PACKAGE_ICONS) {
    if (pattern.test(text)) return icon
  }
  return SOURCE_ICON
}

/** Fonte única do celular: um "app" na lista de notificações. */
class PhoneSource extends MessageTray.Source {
  constructor() {
    super({
      title: 'Celular',
      icon_name: SOURCE_ICON,
    })
  }

  getIcon() {
    return new Gio.ThemedIcon({ name: SOURCE_ICON })
  }
}

/**
 * Adaptador do MessageTray.
 *
 * @param {object} options
 * @param {(id: string) => void} [options.onDismiss] usuário dispensou aqui
 * @param {(id: string, text: string) => void} [options.onReply] resposta rápida
 * @returns {{post: Function, dismiss: Function, destroy: Function}}
 */
export function createNativeNotifier({ onDismiss = null, onReply = null } = {}) {
  let source = null
  let dialog = null
  let dialogInput = null

  /** ids removidos por nós: o `destroy` deles não avisa o celular */
  const silent = new Set()
  const live = new Map()

  function ensureSource() {
    if (source) return source

    try {
      source = new PhoneSource()
      Main.messageTray.add(source)
    } catch (error) {
      console.error(`ModuDock: lista de notificações do Shell indisponível — ${error}`)
      source = null
    }

    return source
  }

  function drop(id, { notify = false } = {}) {
    const notification = live.get(id)
    live.delete(id)
    if (!notification) return

    if (!notify) silent.add(id)

    try {
      notification.destroy()
    } catch {
      // já tinha sumido
    }
  }

  function closeDialog() {
    if (!dialog) return
    try {
      dialog.close()
    } catch {
      // o diálogo já pode ter fechado
    }
    dialog = null
    dialogInput = null
  }

  /** Resposta Rápida: caixa de texto do próprio Shell, aberta pela ação. */
  function openReply(entry) {
    closeDialog()

    try {
      dialog = new ModalDialog.ModalDialog({ style_class: 'modudock-phone-reply' })

      const box = new St.BoxLayout({ vertical: true, style_class: 'modudock-phone-reply-box' })
      box.add_child(new St.Label({
        text: entry.title ? `${entry.app} · ${entry.title}` : entry.app,
        style_class: 'modudock-phone-reply-title',
      }))

      dialogInput = new St.Entry({
        style_class: 'modudock-phone-reply-entry',
        hint_text: 'Escreva a resposta',
        can_focus: true,
        x_expand: true,
      })
      box.add_child(dialogInput)

      dialog.contentLayout.add_child(box)
      dialog.setInitialKeyFocus(dialogInput)

      const send = () => {
        const text = dialogInput?.get_text?.().trim() ?? ''
        closeDialog()
        if (text) onReply?.(entry.id, text)
      }

      dialogInput.clutter_text.connect('activate', send)

      dialog.addButton({ label: 'Cancelar', action: () => closeDialog() })
      dialog.addButton({ label: 'Enviar', default: true, action: send })
      dialog.open()
    } catch (error) {
      console.error(`ModuDock: diálogo de resposta não abriu — ${error}`)
      closeDialog()
    }
  }

  return {
    /**
     * Desenha (ou atualiza) a notificação espelhada.
     * @param {object} entry notificação normalizada
     * @param {{quiet?: boolean}} options sem banner, só na lista
     */
    post(entry, { quiet = false } = {}) {
      const owner = ensureSource()
      if (!owner || !entry?.id) return

      drop(entry.id)

      try {
        const notification = new MessageTray.Notification({
          source: owner,
          title: entry.app,
          body: [entry.title, entry.text].filter(Boolean).join('\n') || 'Notificação do celular',
          gicon: new Gio.ThemedIcon({ name: iconFor(entry) }),
          resident: Boolean(entry.ongoing),
        })

        if (entry.canReply) notification.addAction('Responder', () => openReply(entry))
        notification.addAction('Dispensar', () => {
          drop(entry.id)
          onDismiss?.(entry.id)
        })

        notification.connect('destroy', () => {
          live.delete(entry.id)
          if (silent.delete(entry.id)) return
          onDismiss?.(entry.id)
        })

        // `acknowledged` antes de entrar na lista: o Shell nunca mostra banner
        // para um aviso já reconhecido.
        if (quiet) notification.acknowledged = true

        live.set(entry.id, notification)
        owner.addNotification(notification)
      } catch (error) {
        console.error(`ModuDock: notificação do celular não exibida — ${error}`)
      }
    },

    /** Tira a notificação da lista sem avisar o celular de volta. */
    dismiss(id) {
      drop(id)
    },

    destroy() {
      closeDialog()

      for (const id of [...live.keys()]) drop(id)

      try {
        source?.destroy?.()
      } catch {
        // a fonte pode já ter sido removida pela Shell
      }
      source = null
      live.clear()
      silent.clear()
    },
  }
}
