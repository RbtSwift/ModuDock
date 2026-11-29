/*
 * Pad2PS Dock (Beta Zorin) — Módulo 2: área de transferência estilo Deepin.
 *
 * O motor vem do Clipboard Indicator (MIT, ver clipboardStore.js): o Shell
 * avisa quando o dono da seleção muda (`Meta.Selection` `owner-changed`) e a
 * leitura é feita com `get_content` mimetype por mimetype, exatamente como a
 * extensão de referência faz no GNOME 47–51. A versão anterior amostrava o
 * clipboard a cada segundo com `get_text` e ficava muda justamente no caso que
 * importa (texto e prints não entravam no histórico).
 *
 * Interface: `.panel-button` na barra, `.popup-menu-content` no popover,
 * `.popup-menu-item` na lista e `.icon-button` nas ações de cada item.
 */

import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import Meta from 'gi://Meta'
import St from 'gi://St'

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { BaseModule, makeTextLabel, layout } from './baseModule.js'
import { ClipboardEntry, ClipboardStore } from './clipboardStore.js'

/* Ordem de leitura: texto primeiro (é o caso comum) e imagens por último. */
const TEXT_MIMETYPES = [
  'text/plain;charset=utf-8',
  'UTF8_STRING',
  'text/plain',
  'STRING',
]
const IMAGE_MIMETYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]

const MAX_TEXT_LENGTH = 20000
const MAX_ROWS = 60
const THUMB_SIZE = 24

export class ClipboardModule extends BaseModule {
  static get moduleId() {
    return 'clipboard'
  }

  enable() {
    this._items = []
    this._query = ''
    this._capturing = false
    this._ready = false
    this._destroyed = false
    this._selectionId = 0

    this._store = new ClipboardStore()

    this._buildButton()
    this._buildMenu()
    this.attachButton(this._button)

    this._clipboard = St.Clipboard.get_default()

    // Aviso de mudança no dono da seleção: sem polling, o histórico só é
    // tocado quando algo é realmente copiado.
    this._selection = global.display.get_selection()
    this._selectionId = this._selection.connect('owner-changed',
      (_selection, selectionType) => {
        if (selectionType === Meta.SelectionType.SELECTION_CLIPBOARD) this._capture()
      })

    this._settings.connectObject(
      'changed::clipboard-history-limit',
      () => {
        this._trim()
        this._store.write(this._items)
        this._render()
      },
      'changed::clipboard-capture-images',
      () => this._capture(),
      this,
    )

    // O histórico é lido do disco antes da primeira captura, para que a entrada
    // atual suba ao topo em vez de virar uma duplicata.
    this._store.read().then((entries) => {
      if (this._destroyed) return
      this._items = entries
      this._ready = true
      this._render()
      this._capture()
    })
  }

  destroy() {
    this._destroyed = true
    if (this._selectionId) {
      this._selection.disconnect(this._selectionId)
      this._selectionId = 0
    }
    this._settings.disconnectObject(this)
    super.destroy()
  }

  /**
   * Abrir o popover também relê o clipboard: o Shell entrega o histórico pronto
   * (o render sozinho já não abre vazio) e uma cópia perdida entre eventos
   * aparece na hora.
   */
  onMenuOpen() {
    this._capture()
    this._renderList()
  }

  /* --------------------------------------------------------------- barra */

  _buildButton() {
    const box = this.makePanelBox({ spacing: 4 })
    this._icon = this.makeIcon('edit-paste-symbolic')
    box.add_child(this._icon)

    this._badge = makeTextLabel({ text: '' })
    this._badge.visible = false
    box.add_child(this._badge)

    this._button = this.makePanelButton(box)
    this._button.connect('clicked', () => this._menu.toggle())
  }

  _buildMenu() {
    const { menu, manager } = this.makeMenu(this._button, { width: 360 })
    this._menu = menu
    this._menuManager = manager

    const searchItem = new PopupMenu.PopupBaseMenuItem({ reactive: true, can_focus: false })
    this._searchEntry = new St.Entry({
      hint_text: 'Buscar no histórico…',
      can_focus: true,
      x_expand: true,
    })
    this._searchEntry.clutter_text.connect('text-changed', () => {
      this._query = this._searchEntry.get_text().trim().toLowerCase()
      this._renderList()
    })
    searchItem.add_child(this._searchEntry)
    menu.addMenuItem(searchItem)

    this._scroll = new St.ScrollView({
      hscrollbar_policy: St.PolicyType.NEVER,
      vscrollbar_policy: St.PolicyType.AUTOMATIC,
      style_class: 'vfade',
    })
    this._scroll.set_style('max-height: 320px;')

    this._listBox = layout({ vertical: true, x_expand: true })
    this._scroll.set_child(this._listBox)

    const scrollItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    scrollItem.add_child(this._scroll)
    menu.addMenuItem(scrollItem)

    menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem())

    const footer = layout({ x_expand: true })
    this._clearButton = new St.Button({
      style_class: 'button',
      child: makeTextLabel({ text: 'Limpar não fixados' }),
      x_expand: true,
      can_focus: true,
    })
    this._clearButton.connect('clicked', () => this._clearUnpinned())
    footer.add_child(this._clearButton)

    const footerItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    footerItem.add_child(footer)
    menu.addMenuItem(footerItem)
  }

  /* ----------------------------------------------------------- captura */

  async _capture() {
    // Antes do histórico do disco chegar, uma captura seria sobrescrita pela
    // carga; a leitura logo depois de `_ready` já pega o clipboard atual.
    if (this._capturing || this._destroyed || !this._ready) return
    this._capturing = true

    try {
      const entry = await this._readClipboard()
      if (entry && !this._destroyed) this._accept(entry)
    } catch (error) {
      console.error(`Pad2PS Dock (Beta Zorin): falha ao ler a área de transferência — ${error}`)
    } finally {
      this._capturing = false
    }
  }

  /**
   * Lê a área de transferência mimetype por mimetype, como o Clipboard
   * Indicator: `get_content` devolve os bytes do tipo pedido e `null` quando o
   * dono da seleção não oferece aquele tipo.
   */
  async _readClipboard() {
    const types = [...TEXT_MIMETYPES]
    if (this._settings.get_boolean('clipboard-capture-images'))
      types.push(...IMAGE_MIMETYPES)

    for (const mimetype of types) {
      const entry = await this._readMimetype(mimetype)
      if (entry) return entry
    }

    return null
  }

  _readMimetype(mimetype) {
    return new Promise((resolve) => {
      let done = false
      let timeoutId = 0

      // Um mimetype que o dono da seleção não oferece pode nunca chamar o
      // callback; sem este limite a captura ficaria presa e o módulo pararia de
      // registrar tudo. Estourou, tenta o próximo tipo.
      const finish = (entry) => {
        if (done) return
        done = true
        if (timeoutId) {
          const id = timeoutId
          timeoutId = 0
          GLib.source_remove(id)
        }
        resolve(entry)
      }

      timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
        timeoutId = 0
        finish(null)
        return GLib.SOURCE_REMOVE
      })

      this._clipboard.get_content(St.ClipboardType.CLIPBOARD, mimetype,
        (_clipboard, bytes) => {
          if (!bytes || bytes.get_size() === 0) {
            finish(null)
            return
          }

          // O GNOME troca o mimetype nas cópias seguintes (issue 8233 do
          // gnome-shell): ler UTF8_STRING e guardar como texto é o mesmo ajuste
          // que a extensão de referência faz.
          const type = mimetype === 'UTF8_STRING' ? 'text/plain;charset=utf-8' : mimetype
          finish(new ClipboardEntry(type, bytes.get_data(), false))
        })
    })
  }

  _accept(entry) {
    if (entry.isText()) {
      const value = entry.getStringValue()
      if (value.trim().length === 0) return
      if (value.length > MAX_TEXT_LENGTH) entry.setText(value.slice(0, MAX_TEXT_LENGTH))
    }

    const existing = this._items.findIndex((item) => item.equals(entry))
    if (existing === 0) return

    if (existing > 0) {
      // Já estava no histórico: só volta para o topo, preservando o fixado.
      const [item] = this._items.splice(existing, 1)
      this._items.unshift(item)
    } else {
      this._items.unshift(entry)
      this._trim()
    }

    this._store.write(this._items)
    this._render()
  }

  /** Mantém o limite do histórico; entradas fixadas nunca saem. */
  _trim() {
    const limit = this._settings.get_int('clipboard-history-limit')

    while (this._items.length > limit) {
      const index = this._items.findLastIndex((item) => !item.pinned)
      if (index < 0) break

      const [dropped] = this._items.splice(index, 1)
      this._store.removeImage(dropped)
    }
  }

  _clearUnpinned() {
    for (const item of this._items) {
      if (!item.pinned) this._store.removeImage(item)
    }
    this._items = this._items.filter((item) => item.pinned)
    this._store.write(this._items)
    this._render()
  }

  /* ------------------------------------------------------------- render */

  _render() {
    const count = this._items.length
    this._badge.text = count > 0 ? String(count) : ''
    this._badge.visible = count > 0
    if (this._menu?.isOpen) this._renderList()
  }

  _renderList() {
    this._listBox.destroy_all_children()

    const items = this._items.filter((item) => {
      if (!this._query) return true
      return item.getStringValue().toLowerCase().includes(this._query)
    })

    if (items.length === 0) {
      this._listBox.add_child(
        makeTextLabel({
          text: this._query ? 'Nada encontrado para esta busca.' : 'O histórico está vazio.',
          dim: true,
          wrap: true,
        }),
      )
      return
    }

    for (const item of items.slice(0, MAX_ROWS))
      this._listBox.add_child(this._buildRow(item))
  }

  _buildRow(item) {
    const itemActor = new PopupMenu.PopupBaseMenuItem({ reactive: true })

    const box = layout({ x_expand: true, spacing: 8 })
    box.add_child(this._rowIcon(item))

    // Uma linha só, com reticências: texto longo não pode empurrar as ações.
    const text = makeTextLabel({
      text: item.getStringValue().replace(/\s+/g, ' ').trim(),
      ellipsize: true,
    })
    text.x_expand = true
    box.add_child(text)

    if (item.isImage())
      box.add_child(makeTextLabel({ text: this._caption(item), dim: true }))

    itemActor.add_child(box)

    const actions = layout({ spacing: 2 })
    actions.add_child(
      this._actionButton(item.pinned ? 'starred-symbolic' : 'view-pin-symbolic', () => {
        item.pinned = !item.pinned
        this._store.write(this._items)
        this._render()
      }),
    )
    actions.add_child(this._actionButton('edit-copy-symbolic', () => this._copyBack(item)))
    actions.add_child(
      this._actionButton('user-trash-symbolic', () => {
        this._items = this._items.filter((candidate) => candidate !== item)
        this._store.removeImage(item)
        this._store.write(this._items)
        this._render()
      }),
    )
    itemActor.add_child(actions)

    itemActor.connect('activate', () => this._copyBack(item))
    return itemActor
  }

  _rowIcon(item) {
    if (!item.isImage())
      return this._rowGlyph(
        /^https?:\/\/\S+$/i.test(item.getStringValue().trim())
          ? 'web-browser-symbolic'
          : 'text-x-generic-symbolic')

    if (this._store.hasImage(item)) {
      return new St.Icon({
        gicon: new Gio.FileIcon({
          file: Gio.File.new_for_path(this._store.imagePath(item)),
        }),
        icon_size: THUMB_SIZE,
        style_class: 'pad2ps-module-art-small',
      })
    }

    // Ainda gravando o PNG: desenha o ícone genérico e redesenha a lista
    // quando o arquivo existir (mutar o ícone depois não recarrega a textura).
    this._store.saveImage(item).then(() => {
      if (!this._destroyed && this._menu?.isOpen) this._renderList()
    })
    return this._rowGlyph('image-x-generic-symbolic')
  }

  _rowGlyph(iconName) {
    return new St.Icon({ icon_name: iconName, icon_size: THUMB_SIZE })
  }

  _caption(item) {
    if (item.isImage())
      return `${Math.max(1, Math.round(item.asBytes().get_size() / 1024))} kB`
    return `${item.getStringValue().length}`
  }

  _actionButton(iconName, callback) {
    const button = new St.Button({
      style_class: 'icon-button',
      child: this.makeIcon(iconName, { size: 12 }),
      can_focus: true,
    })
    button.connect('clicked', () => callback())
    return button
  }

  _copyBack(item) {
    try {
      this._clipboard.set_content(St.ClipboardType.CLIPBOARD, item.mimetype(), item.asBytes())
      this.notify('Pad2PS Dock (Beta Zorin)', item.isImage()
        ? 'Imagem copiada de volta para a área de transferência.'
        : 'Texto copiado de volta para a área de transferência.')
    } catch (error) {
      console.error(`Pad2PS Dock (Beta Zorin): não foi possível copiar de volta — ${error}`)
      this.notify('Pad2PS Dock (Beta Zorin)', 'Não foi possível copiar de volta.')
    }
  }
}
