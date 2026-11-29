/*
 * Pad2PS Dock (Beta Zorin) — Módulo 9: encurtador de links + QR Code.
 *
 * O QR é desenhado localmente com Cairo em um St.DrawingArea (qrEncoder.js),
 * sem serviço externo. O encurtamento usa is.gd/TinyURL (sem chave) ou
 * Bitly/Dub (chave opcional).
 */

import St from 'gi://St'

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { BaseModule, makeTextLabel,
  layout,
} from './baseModule.js'
import { formatError, http, queryString } from './httpClient.js'
import { encodeQr, QR_MAX_TEXT_LENGTH } from './qrEncoder.js'

const QR_SIZE = 220
const QR_MARGIN = 4

export class QrShortenerModule extends BaseModule {
  static get moduleId() {
    return 'qr'
  }

  enable() {
    this._shortUrl = ''
    this._qr = null

    this._buildButton()
    this._buildMenu()
    this.attachButton(this._button)
  }

  /* --------------------------------------------------------------- barra */

  _buildButton() {
    const box = this.makePanelBox({ spacing: 0 })
    box.add_child(this.makeIcon('view-grid-symbolic'))
    this._button = this.makePanelButton(box)
    this._button.connect('clicked', () => this._menu.toggle())
  }

  _buildMenu() {
    const { menu, manager } = this.makeMenu(this._button, { width: 300 })
    this._menu = menu
    this._menuManager = manager

    const entryBox = layout({ x_expand: true, spacing: 6 })
    this._urlEntry = new St.Entry({
      hint_text: 'https://…',
      style_class: 'pad2ps-module-entry',
      can_focus: true,
      x_expand: true,
    })
    entryBox.add_child(this._urlEntry)

    const pasteButton = new St.Button({
      style_class: 'icon-button',
      child: this.makeIcon('edit-paste-symbolic', { size: 16 }),
      can_focus: true,
    })
    pasteButton.connect('clicked', async () => {
      const text = await this.pasteFromClipboard()
      if (text) this._urlEntry.set_text(text.trim())
    })
    entryBox.add_child(pasteButton)

    const entryItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    entryItem.add_child(entryBox)
    menu.addMenuItem(entryItem)

    const generateItem = new PopupMenu.PopupImageMenuItem(
      'Encurtar & Gerar QR',
      'view-refresh-symbolic',
    )
    generateItem.connect('activate', () => this._generate())
    menu.addMenuItem(generateItem)

    this._qrArea = new St.DrawingArea({ width: QR_SIZE, height: QR_SIZE })
    this._qrArea.connect('repaint', () => this._drawQr())
    this._qrItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    this._qrItem.add_child(this._qrArea)
    menu.addMenuItem(this._qrItem)

    this._linkBox = layout({ x_expand: true, spacing: 6 })
    this._linkLabel = makeTextLabel({ text: 'Cole um link e gere o QR.', dim: true, wrap: true })
    this._linkLabel.x_expand = true
    this._linkBox.add_child(this._linkLabel)

    this._copyButton = new St.Button({
      style_class: 'icon-button',
      child: this.makeIcon('edit-copy-symbolic', { size: 16 }),
      can_focus: true,
      visible: false,
    })
    this._copyButton.connect('clicked', () => {
      if (!this._shortUrl) return
      this.copyToClipboard(this._shortUrl)
      this.notify('Pad2PS Dock (Beta Zorin)', 'Link curto copiado.')
    })
    this._linkBox.add_child(this._copyButton)

    const linkItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    linkItem.add_child(this._linkBox)
    menu.addMenuItem(linkItem)
  }

  /* ------------------------------------------------------------- ações */

  async _generate() {
    const original = this._urlEntry.get_text().trim()
    if (!original) {
      this._linkLabel.text = 'Informe uma URL.'
      return
    }

    if (!/^https?:\/\//i.test(original)) {
      this._linkLabel.text = 'A URL precisa começar com http:// ou https://.'
      return
    }

    this._linkLabel.text = 'Encurtando…'
    this._copyButton.visible = false

    const service = this._settings.get_string('qr-service')
    const apiKey = this._settings.get_string('qr-api-key')

    const result = await this.attempt(() => this._shorten(service, original, apiKey))
    this._shortUrl = result.ok ? result.value : original

    this._linkLabel.text = result.ok
      ? this._shortUrl
      : `${original}\n(não foi possível encurtar: ${formatError(result.error)})`
    this._copyButton.visible = result.ok

    this._renderQr(this._shortUrl)
  }

  async _shorten(service, url, apiKey) {
    switch (service) {
    case 'tinyurl': {
      const text = await http.fetchText(
        `https://tinyurl.com/api-create.php${queryString({ url })}`,
        { ttl: 0 },
      )
      if (!/^https?:\/\//.test(text.trim())) throw new Error('resposta inválida do TinyURL')
      return text.trim()
    }
    case 'bitly': {
      if (!apiKey) throw new Error('falta o token do Bitly')
      const data = await http.fetchJson('https://api-ssl.bitly.com/v4/shorten', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ long_url: url }),
        contentType: 'application/json',
        ttl: 0,
      })
      return data?.link ?? url
    }
    case 'dub': {
      if (!apiKey) throw new Error('falta a chave do Dub.co')
      const data = await http.fetchJson('https://api.dub.co/links', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ url }),
        contentType: 'application/json',
        ttl: 0,
      })
      return data?.shortLink ?? url
    }
    case 'isgd':
    default: {
      const text = await http.fetchText(
        `https://is.gd/create.php${queryString({ format: 'simple', url })}`,
        { ttl: 0 },
      )
      if (!/^https?:\/\//.test(text.trim())) throw new Error(text.trim() || 'resposta inválida do is.gd')
      return text.trim()
    }
    }
  }

  /* --------------------------------------------------------------- QR */

  _renderQr(text) {
    if (text.length > QR_MAX_TEXT_LENGTH) {
      this._qr = null
      this._qrArea.queue_repaint()
      this._linkLabel.text = `Link longo demais para o QR (máx. ${QR_MAX_TEXT_LENGTH} caracteres).`
      return
    }

    try {
      this._qr = encodeQr(text)
    } catch (error) {
      this._qr = null
      this._linkLabel.text = `Erro no QR: ${formatError(error)}`
    }
    this._qrArea.queue_repaint()
  }

  /** Cairo puro: quadrados escuros sobre fundo branco, um módulo por célula. */
  _drawQr() {
    const cr = this._qrArea.get_context()
    const [width, height] = this._qrArea.get_surface_size()

    cr.setSourceRGBA(1, 1, 1, 1)
    cr.rectangle(0, 0, width, height)
    cr.fill()

    if (!this._qr) {
      cr.$dispose()
      return
    }

    const quiet = QR_MARGIN
    const scale = Math.min(width, height) / (this._qr.size + quiet * 2)
    cr.setSourceRGBA(0, 0, 0, 1)

    for (let y = 0; y < this._qr.size; y++) {
      for (let x = 0; x < this._qr.size; x++) {
        if (!this._qr.isDark(x, y)) continue
        cr.rectangle(
          (x + quiet) * scale,
          (y + quiet) * scale,
          Math.ceil(scale),
          Math.ceil(scale),
        )
      }
    }
    cr.fill()
    cr.$dispose()
  }

  onMenuOpen() {
    if (!this._qr) this._qrArea.queue_repaint()
  }
}
