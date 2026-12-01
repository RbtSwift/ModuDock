/*
 * ModuDock — Connect (Módulo 2): Enviar pelo navegador.
 *
 * Funciona sem celular e sem app: um link HTTP temporário na rede local, com
 * QR Code e a fila de arquivos escolhida nas Preferências. Por isso é o único
 * módulo do Connect que não depende de um aparelho conectado.
 */

import { ConnectModule } from './connectModule.js'
import { formatBytes } from './phoneFiles.js'
import { makeTextLabel, layout } from './baseModule.js'

export class ConnectBrowserModule extends ConnectModule {
  static get moduleId() {
    return 'connect-browser'
  }

  static get requiresPhone() {
    return false
  }

  static get iconName() {
    return 'web-browser-symbolic'
  }

  static get label() {
    return 'Compartilhamento Web e QR'
  }

  static get menuWidth() {
    return 360
  }

  get share() {
    return this._manager?.share ?? null
  }

  _ready() {
    return Boolean(this.share)
  }

  _isActive() {
    return Boolean(this.share?.active)
  }

  _statusText() {
    const share = this.share
    if (!share) return 'desligado'
    return share.active ? 'link no ar' : ''
  }

  _renderBody() {
    const share = this.share

    if (!share) {
      this._addNote('Envio via navegador desligado. Ligue em Preferências → Connect.')
      return
    }

    if (share.active) {
      this._addBox(makeTextLabel({ text: share.url, wrap: true }))
      this._addQr(share.url)

      const buttons = layout({ x_expand: true, spacing: 8 })
      buttons.add_child(this._chip('Copiar link', () => {
        this.copyToClipboard(share.url)
        this.notify('ModuDock', 'Link copiado. Abra no navegador de qualquer aparelho da rede.')
      }))
      buttons.add_child(this._chip('Parar', () => {
        share.stop('parado no popover')
        this._render()
      }))
      this._addBox(buttons)

      const minutes = Math.max(0, Math.ceil((share.expiresAt - Date.now()) / 60000))
      this._addNote(
        `${share.files.length} arquivo(s) · ${formatBytes(share.total)} · expira em ${minutes} min`,
      )
      return
    }

    const box = layout({ x_expand: true, spacing: 8 })
    box.add_child(this.makeIcon('web-browser-symbolic', { size: 16 }))
    box.add_child(makeTextLabel({
      text: 'Sem app: um link local e um QR Code para baixar (ou enviar) arquivos pelo navegador.',
      dim: true,
      x_expand: true,
      wrap: true,
    }))
    this._addBox(box)

    const buttons = layout({ x_expand: true, spacing: 8 })
    buttons.add_child(this._chip('Gerar link agora', () => {
      const result = share.start()
      if (!result.ok) {
        this.notify(
          'ModuDock',
          result.error ?? 'Escolha os arquivos em Preferências → Connect.',
        )
      }
      this._render()
    }))
    this._addBox(buttons)

    let selected = []
    try {
      selected = this._settings?.get_strv('connect-browser-files') ?? []
    } catch {
      // schema antigo sem a chave
    }

    this._addNote(selected.length
      ? `${selected.length} caminho(s) escolhidos nas Preferências.`
      : 'Nenhum arquivo escolhido ainda: use Preferências → Connect → Envio via Navegador.')
  }
}
