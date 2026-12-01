/*
 * ModuDock — Connect (Módulo 3): Clipboard e texto rápido.
 *
 * Botão e popover próprios: enviar texto ou link para o celular, sincronizar o
 * que é copiado aqui, abrir links recebidos e repetir os últimos envios.
 */

import { ConnectModule } from './connectModule.js'
import { shortText } from './phoneClipboard.js'
import { makeTextLabel, layout } from './baseModule.js'

export class ConnectClipboardModule extends ConnectModule {
  static get moduleId() {
    return 'connect-clipboard'
  }

  static get requiresPhone() {
    return true
  }

  static get iconName() {
    return 'edit-paste-symbolic'
  }

  static get label() {
    return 'Clipboard e Texto Rápido'
  }

  static get menuWidth() {
    return 360
  }

  get clipboard() {
    return this._manager?.clipboard ?? null
  }

  _ready() {
    return Boolean(this.clipboard)
  }

  _isActive() {
    return Boolean(this.clipboard?.syncEnabled && this.connected)
  }

  _statusText() {
    const clip = this.clipboard
    if (!clip) return 'desligado'
    return clip.syncEnabled ? 'sincronizando' : ''
  }

  _renderBody() {
    const clip = this.clipboard

    if (!clip) {
      this._addNote('Área de transferência desligada. Ligue em Preferências → Connect.')
      return
    }

    if (!this.connected) {
      this._addBlocked('Conecte um celular para mandar e receber textos.')
      return
    }

    const row = layout({ x_expand: true, spacing: 8 })
    const entry = this._entry('text', 'Texto ou link para o celular')

    const send = () => {
      const value = entry.get_text().trim()
      if (!value) return

      if (!clip.quickSend(value)) {
        this.notify('ModuDock', 'Nenhum celular conectado para enviar o texto.')
        return
      }

      this._drafts.text = ''
      entry.set_text('')
      this._render()
    }

    entry.clutter_text.connect('activate', send)
    row.add_child(entry)
    row.add_child(this._chip('Enviar', send))
    this._addBox(row)

    this._switchItem('Sincronizar o que eu copio', clip.syncEnabled, (state) => {
      this._settings.set_boolean('connect-clipboard-sync', state)
      this._render()
    })
    this._switchItem('Abrir links recebidos', clip.openLinks, (state) => {
      this._settings.set_boolean('connect-clipboard-open-links', state)
    })

    this._addNote(clip.openLinks
      ? 'Link que chegar do celular abre no navegador; o resto é copiado aqui.'
      : 'O que chegar do celular é copiado aqui em silêncio, link inclusive.')

    if (clip.status) this._addNote(clip.status)

    const recent = clip.history.slice(0, 3)

    if (!recent.length) {
      this._addNote('Copie algo no PC ou mande um texto do celular para começar.')
      return
    }

    for (const item of recent) {
      const line = layout({ x_expand: true, spacing: 8 })
      line.add_child(makeTextLabel({
        text: `${item.dir === 'in' ? '↓' : '↑'} ${shortText(item.text, 46)}`,
        dim: true,
        x_expand: true,
        ellipsize: true,
      }))

      line.add_child(this._chip(item.link ? 'Abrir' : 'Copiar', () => {
        if (item.link && clip.openLinks) {
          clip.openLink(item.text)
        } else if (!clip.copyHere(item.text)) {
          this.notify('ModuDock', 'Não foi possível copiar o texto.')
        }
        this._render()
      }))

      this._addBox(line)
    }
  }
}
