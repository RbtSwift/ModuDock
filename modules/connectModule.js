/*
 * ModuDock — Connect: base comum dos oito módulos da aba Connect.
 *
 * Cada recurso do Connect (arquivos, navegador, texto, notificações, mídia,
 * chamadas, armazenamento e tela) é um módulo normal da barra: tem interruptor
 * próprio, posição e monitor escolhidos nas Preferências, botão e popover
 * separados. Nada disso mora no popover do Celular — lá só fica a conexão.
 *
 * O que é comum fica aqui: botão `.panel-button` com ícone symbolic, popover
 * nativo, redesenho adiado (fora do sinal de abertura), espelho do estado do
 * celular e os ajudantes de desenho. Cada módulo só implementa `_renderBody()`.
 */

import Clutter from 'gi://Clutter'
import GLib from 'gi://GLib'
import St from 'gi://St'

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { BaseModule, layout, makeHeading, makeTextLabel } from './baseModule.js'
import { encodeQr } from './qrEncoder.js'

const QR_SIZE = 176
const QR_MARGIN = 4

export class ConnectModule extends BaseModule {
  /** Ícone da barra e do card das Preferências. */
  static get iconName() {
    return 'application-x-addon-symbolic'
  }

  /** Nome curto usado no tooltip do botão. */
  static get label() {
    return this.moduleId
  }

  /** Largura do popover: cada módulo tem listas de tamanhos diferentes. */
  static get menuWidth() {
    return 340
  }

  enable() {
    this._renderId = 0
    this._entries = []
    this._drafts = this._drafts ?? {}
    this._subscriptions = []

    this._buildButton()
    this._buildMenu()
    this.attachButton(this._button)

    if (this.phone) {
      // O bus é JSON puro: qualquer evento do celular atualiza o botão, e o
      // popover só é redesenhado quando está aberto.
      this._subscriptions.push(this.phone.bus.on('*', () => this._onCoreEvent()))
    }

    this.runInterval(2, () => this._onTick(), { immediate: false })
    this._updateButton()
  }

  destroy() {
    for (const id of this._subscriptions ?? []) this.phone?.bus?.off(id)
    this._subscriptions = []

    if (this._renderId) {
      GLib.source_remove(this._renderId)
      this._renderId = 0
    }

    this._entries = []
    super.destroy()
  }

  /* --------------------------------------------------------------- barra */

  _buildButton() {
    const box = this.makePanelBox({ spacing: 4 })
    this._icon = this.makeIcon(this.constructor.iconName)
    box.add_child(this._icon)

    this._button = this.makePanelButton(box)
    this._button.connect('clicked', () => this.toggleMenu())
    this._button.tooltip_text = this._title()
  }

  _title() {
    return this.constructor.label
  }

  /** `:checked` é o mesmo destaque que o tema dá ao Wi‑Fi e ao Bluetooth. */
  _updateButton() {
    if (!this._button) return

    if (this._isActive()) this._button.add_style_pseudo_class('checked')
    else this._button.remove_style_pseudo_class('checked')

    this._icon.opacity = this._ready() ? 255 : 140
    this._button.tooltip_text = this._statusText()
      ? `${this._title()} — ${this._statusText()}`
      : this._title()
  }

  /** O serviço existe nesta sessão (interruptor ligado). */
  _ready() {
    return Boolean(this.phone?.isDeviceConnected)
  }

  /** Destaque do botão: em uso agora (espelhando, montado, transferindo…). */
  _isActive() {
    return Boolean(this.phone?.isDeviceConnected)
  }

  /** Linha curta do tooltip; vazia quando não há nada a dizer. */
  _statusText() {
    return ''
  }

  /* ------------------------------------------------------------- popover */

  _buildMenu() {
    const { menu, manager } = this.makeMenu(this._button, {
      width: this.constructor.menuWidth,
    })
    this._menu = menu
    this._menuManager = manager

    this._section = new PopupMenu.PopupMenuSection()
    menu.addMenuItem(this._section)

    // O conteúdo nasce junto com o botão, como nos módulos que funcionam
    // (pomodoro, rede, música): montar dentro do `open-state-changed` deixava
    // o popover sem posição no primeiro clique.
    this._render()
  }

  onMenuOpen() {
    this._updateButton()
    this._scheduleRender()
  }

  onMenuClose() {}

  _onCoreEvent() {
    this._updateButton()
    if (this._menu?.isOpen) this._scheduleRender()
  }

  /** Serviços que mudam sozinhos (volume, transferência, espelhamento). */
  _onTick() {
    this._updateButton()
    if (!this._menu?.isOpen) return

    // O redesenho recria os campos: com um deles em foco, espera sair para
    // não apagar o que está sendo digitado (código de pareamento, caminho…).
    if (this._focusedEntry()) return

    this._scheduleRender()
  }

  /**
   * Campo de texto com o foco de teclado agora.
   *
   * O foco de um `St.Entry` fica no `ClutterText` de dentro, então olhar só
   * o `St.Entry` deixava passar o redesenho que apagava o campo no meio da
   * digitação.
   */
  _focusedEntry() {
    return (this._entries ?? []).find(({ entry }) => {
      try {
        return Boolean(entry?.clutter_text?.has_key_focus?.() || entry?.has_key_focus?.())
      } catch {
        return false
      }
    }) ?? null
  }

  /**
   * Redesenho adiado. Com um campo em foco ele é adiado de novo: qualquer
   * evento do celular (ou a resposta do `adb devices`) recria o popover, e
   * recriar o campo com o cursor dentro era o que fazia o foco "sair" do
   * nada. Como o texto também é guardado em `_drafts`, nada se perde.
   */
  _scheduleRender() {
    if (this._renderId) return

    this._renderId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
      this._renderId = 0
      if (!this._menu?.isOpen) return GLib.SOURCE_REMOVE

      if (this._focusedEntry()) {
        this._scheduleRender()
        return GLib.SOURCE_REMOVE
      }

      this._render()
      return GLib.SOURCE_REMOVE
    })
  }

  get connected() {
    return Boolean(this.phone?.isDeviceConnected)
  }

  _clearSection() {
    // O redesenho recria os campos de texto: guarda o que estava escrito para
    // um evento do celular não apagar o que está sendo digitado.
    this._captureDrafts()
    this._entries = []
    this._pairingLabel = null
    this._section?.removeAll()
  }

  _captureDrafts() {
    for (const { name, entry } of this._entries) {
      try {
        this._drafts[name] = entry.get_text()
      } catch {
        // ator já destruído
      }
    }
  }

  _render() {
    if (!this._section) return
    this._clearSection()
    this._renderBody()
  }

  /* Conteúdo do popover: cada módulo implementa o seu. */
  _renderBody() {}

  /* ------------------------------------------------------------- desenho */

  _addHeading(label) {
    const item = new PopupMenu.PopupBaseMenuItem({
      reactive: false,
      can_focus: false,
    })
    item.add_child(makeHeading(label))
    this._section.addMenuItem(item)
    return item
  }

  _addBox(box, { reactive = false, activate = null, canFocus = null } = {}) {
    const item = new PopupMenu.PopupBaseMenuItem({
      reactive,
      can_focus: canFocus ?? reactive,
    })
    item.add_child(box)
    if (activate) item.connect('activate', activate)
    this._section.addMenuItem(item)
    return item
  }

  _chip(label, callback) {
    const button = new St.Button({
      style_class: 'pad2ps-phone-chip',
      can_focus: true,
      child: makeTextLabel({ text: label }),
    })
    button.connect('clicked', callback)
    return button
  }

  /**
   * Linha com interruptor nativo, como os itens do Quick Settings.
   *
   * `St.Switch` não existe no Shell (o interruptor de verdade é o
   * `PopupMenu.Switch`), e o `PopupSwitchMenuItem` já entrega rótulo, estado e
   * o sinal `toggled`. Isso importa além da aparência: com `St.Switch` o
   * `enable()` do módulo lançava `TypeError: Switch is not a constructor`, o
   * gerenciador destruía o módulo e o botão nunca chegava à barra.
   */
  _switchItem(label, active, onChange) {
    const item = new PopupMenu.PopupSwitchMenuItem(label, active, { reactive: true })
    item.connect('toggled', (_item, state) => onChange(state))
    this._section.addMenuItem(item)
    return item
  }

  /** Entrada de texto com o rascunho preservado entre redesenhos. */
  _entry(name, hint, { width = 0 } = {}) {
    const entry = new St.Entry({
      style_class: 'pad2ps-phone-text',
      hint_text: hint,
      can_focus: true,
      x_expand: true,
    })
    if (width) entry.set_width(width)

    const draft = this._drafts?.[name]
    if (draft) entry.set_text(draft)

    this._entries.push({ name, entry })
    return entry
  }

  /** Aviso de recurso bloqueado/desligado, no padrão dos módulos. */
  _addBlocked(text) {
    const box = layout({ x_expand: true, spacing: 8 })
    const icon = this.makeIcon('changes-prevent-symbolic', { size: 14 })
    icon.opacity = 140
    box.add_child(icon)
    box.add_child(makeTextLabel({ text, dim: true, x_expand: true, wrap: true }))
    this._addBox(box).opacity = 150
  }

  _addNote(text) {
    return this._addBox(makeTextLabel({ text, dim: true, wrap: true }))
  }

  /* Cairo puro, igual ao módulo de QR: quadrados escuros sobre branco. */
  _addQr(uri, size = QR_SIZE) {
    let matrix = null
    try {
      matrix = encodeQr(uri)
    } catch (error) {
      console.error(`ModuDock: QR do Connect não gerado — ${error}`)
    }

    const area = new St.DrawingArea({ width: size, height: size })
    area.add_style_class_name('pad2ps-phone-qr')
    area.connect('repaint', () => {
      const cr = area.get_context()
      const [width, height] = area.get_surface_size()

      cr.setSourceRGBA(1, 1, 1, 1)
      cr.rectangle(0, 0, width, height)
      cr.fill()

      if (matrix) {
        const scale = Math.min(width, height) / (matrix.size + QR_MARGIN * 2)
        cr.setSourceRGBA(0, 0, 0, 1)
        for (let y = 0; y < matrix.size; y++) {
          for (let x = 0; x < matrix.size; x++) {
            if (!matrix.isDark(x, y)) continue
            cr.rectangle(
              (x + QR_MARGIN) * scale,
              (y + QR_MARGIN) * scale,
              Math.ceil(scale),
              Math.ceil(scale),
            )
          }
        }
        cr.fill()
      }

      cr.$dispose()
    })

    this._addBox(area)
    return area
  }
}
