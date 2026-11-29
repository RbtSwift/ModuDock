/*
 * Pad2PS Dock (Beta) — Módulo 2: área de transferência estilo Deepin.
 *
 * Texto pelo St.Clipboard (X11 e Wayland) e imagens pelo wl-paste no Wayland,
 * com as miniaturas em /tmp/pad2ps-clipboard-beta. Interface nativa:
 * `.panel-button` na barra, `.popup-menu-content` no popover, `.popup-menu-item`
 * na lista e `.icon-button` nas ações de cada item.
 */

import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import St from 'gi://St'

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { BaseModule, makeTextLabel,
  layout,
} from './baseModule.js'

const CACHE_DIR = '/tmp/pad2ps-clipboard-beta'
const CLIPBOARD_TEXT = 'text/plain;charset=utf-8'
const MAX_TEXT_LENGTH = 20000
const MAX_ROWS = 60

function runCommand(argv) {
  return new Promise((resolve) => {
    let process
    try {
      process = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE)
    } catch {
      resolve(false)
      return
    }
    process.wait_check_async(null, (_process, result) => {
      try {
        resolve(_process.wait_check_finish(result))
      } catch {
        resolve(false)
      }
    })
  })
}

export class ClipboardModule extends BaseModule {
  static get moduleId() {
    return 'clipboard'
  }

  enable() {
    this._items = []
    this._signature = ''
    this._query = ''
    this._isWayland = GLib.getenv('XDG_SESSION_TYPE') === 'wayland'
    this._imageBusy = false

    GLib.mkdir_with_parents(CACHE_DIR, 0o700)

    this._buildButton()
    this._buildMenu()
    this.attachButton(this._button)

    // O St.Clipboard do GNOME Shell 51 não expõe mais 'owner-changed', então a
    // captura é por amostragem de 1s (get_text é assíncrono e barato) e as
    // imagens entram num intervalo próprio, mais folgado, para não rodar
    // wl-paste a cada segundo.
    this._clipboard = St.Clipboard.get_default()
    this.runInterval(1, () => this._capture())
    this.runInterval(4, () => this._captureImage())

    this._settings.connectObject(
      'changed::clipboard-history-limit',
      () => this._trim(),
      'changed::clipboard-capture-images',
      () => this._captureImage(),
      this,
    )

    this._capture()
  }

  destroy() {
    this._clipboard?.disconnectObject(this)
    this._settings.disconnectObject(this)
    super.destroy()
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
    this._clearButton.connect('clicked', () => {
      this._items = this._items.filter((item) => item.pinned)
      this._render()
    })
    footer.add_child(this._clearButton)

    const footerItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    footerItem.add_child(footer)
    menu.addMenuItem(footerItem)
  }

  /* ----------------------------------------------------------- captura */

  _capture() {
    this._clipboard.get_text(CLIPBOARD_TEXT, (_clipboard, text) => {
      if (text) {
        const value = text.slice(0, MAX_TEXT_LENGTH)
        const signature = `text:${value}`
        if (signature !== this._signature) {
          this._signature = signature
          this._prepend({
            kind: 'text',
            value,
            isLink: /^https?:\/\/\S+$/i.test(value.trim()),
            pinned: false,
          })
        }
      }
    })
  }

  /** wl-paste assíncrono: nunca bloqueia o Shell, mesmo com imagens grandes. */
  async _captureImage() {
    if (!this._isWayland || this._imageBusy) return
    if (!this._settings.get_boolean('clipboard-capture-images')) return

    this._imageBusy = true
    const stamp = `${GLib.get_monotonic_time()}`
    const temp = GLib.build_filenamev([CACHE_DIR, `capture-${stamp}.png`])

    const ok = await runCommand([
      'sh',
      '-c',
      `wl-paste --no-newline --list-types 2>/dev/null | grep -qx image/png && wl-paste --no-newline --type image/png > '${temp}'`,
    ])

    this._imageBusy = false
    if (!ok) return

    const file = Gio.File.new_for_path(temp)
    let bytes
    try {
      ;[, bytes] = file.load_contents(null)
    } catch {
      return
    }

    if (!bytes || bytes.length === 0) {
      try {
        file.delete(null)
      } catch {
        /* arquivo temporário */
      }
      return
    }

    this._lastImageDigest ??= ''
    const digest = GLib.compute_checksum_for_bytes(GLib.ChecksumType.MD5, bytes)

    if (digest === this._lastImageDigest) {
      try {
        file.delete(null)
      } catch {
        /* arquivo temporário */
      }
      return
    }
    this._lastImageDigest = digest

    const path = GLib.build_filenamev([CACHE_DIR, `image-${digest}.png`])
    file.move(Gio.File.new_for_path(path), Gio.FileCopyFlags.OVERWRITE, null, null)

    this._prepend({ kind: 'image', path, pinned: false })
  }

  _prepend(item) {
    this._items.unshift(item)
    this._trim()
  }

  _trim() {
    const limit = this._settings.get_int('clipboard-history-limit')
    while (this._items.length > limit) {
      const index = this._items.map((item) => item.pinned).lastIndexOf(false)
      if (index < 0) break
      this._items.splice(index, 1)
    }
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
      return (item.value ?? item.path ?? '').toLowerCase().includes(this._query)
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
    box.style = 'max-width: 300px;'

    if (item.kind === 'image') {
      box.add_child(
        new St.Icon({
          gicon: Gio.icon_new_for_string(item.path),
          icon_size: 32,
          style_class: 'pad2ps-module-art-small',
        }),
      )
    } else {
      box.add_child(this.makeIcon(item.isLink ? 'web-browser-symbolic' : 'text-x-generic-symbolic'))
    }

    const text = makeTextLabel({
      text: item.kind === 'image' ? 'Imagem copiada' : (item.value ?? ''),
      wrap: true,
    })
    text.style = 'max-width: 200px;'
    box.add_child(text)

    box.add_child(
      makeTextLabel({
        text: item.kind === 'image' ? 'img' : `${(item.value ?? '').length}`,
        dim: true,
      }),
    )

    itemActor.add_child(box)

    const actions = layout({ spacing: 2 })
    actions.add_child(
      this._actionButton(item.pinned ? 'starred-symbolic' : 'view-pin-symbolic', () => {
        item.pinned = !item.pinned
        this._render()
      }),
    )
    actions.add_child(this._actionButton('edit-copy-symbolic', () => this._copyBack(item)))
    actions.add_child(
      this._actionButton('user-trash-symbolic', () => {
        this._items = this._items.filter((candidate) => candidate !== item)
        this._render()
      }),
    )
    itemActor.add_child(actions)

    itemActor.connect('activate', () => this._copyBack(item))
    return itemActor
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
    if (item.kind === 'image') {
      GLib.spawn_command_line_async(
        `sh -c 'wl-copy --type image/png < "${item.path.replaceAll('"', '\\"')}"'`,
      )
      this.notify('Pad2PS Dock (Beta)', 'Imagem copiada de volta para a área de transferência.')
      return
    }

    this.copyToClipboard(item.value)
    this.notify('Pad2PS Dock (Beta)', 'Texto copiado de volta para a área de transferência.')
  }
}
