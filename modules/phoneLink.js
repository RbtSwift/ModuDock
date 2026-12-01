/*
 * ModuDock — Módulo: Celular (sincronização na rede local).
 *
 * Não é um módulo de Preferências: o botão é fixo na barra, ao lado dos
 * indicadores de rede, Wi‑Fi e energia, e o configura em Preferências →
 * Connect. A cara é a de um botão do próprio Shell: `.panel-button` na barra,
 * ícone symbolic e popover `.popup-menu-content` — nada de cor ou fonte fixa. O
 * destaque de "conectado" usa o pseudo-classe `:checked`, que é exatamente o
 * que o tema pinta no Wi-Fi/Bluetooth ligados; desconectado, o ícone fica
 * apagado e sem destaque.
 *
 * O popover segue o desenho do Quick Settings: estado no topo (nome, bateria
 * e endereço), a lista de aparelhos com conectar/desconectar em um clique e o
 * pareamento embaixo, com PIN de 6 dígitos e QR Code desenhado localmente.
 *
 * Toda a rede fica em phoneLinkCore.js; aqui só há desenho e clique.
 */

import GLib from 'gi://GLib'
import St from 'gi://St'

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { BaseModule, layout, makeHeading, makeTextLabel } from './baseModule.js'
import {
  batteryIcon,
  deviceTypeIcon,
  deviceTypeLabel,
  normalizeBattery,
} from './phoneLinkProtocol.js'
import { encodeQr } from './qrEncoder.js'

const MENU_WIDTH = 360
const QR_SIZE = 176
const QR_MARGIN = 4

function clock(seconds) {
  const total = Math.max(0, Math.floor(seconds))
  const minutes = Math.floor(total / 60)
  const rest = total % 60
  return `${minutes}:${String(rest).padStart(2, '0')}`
}

function batteryText(battery) {
  const normalized = normalizeBattery(battery)
  if (normalized.level === null) return ''
  return normalized.charging ? `${normalized.label} · carregando` : normalized.label
}

export class PhoneLinkModule extends BaseModule {
  /** Id das chaves de GSettings (`phone-*`). */
  static get moduleId() {
    return 'phone'
  }

  /**
   * Botão fixo: não aparece em Preferências → Módulos Extras e não tem
   * interruptor. O gerenciador o coloca junto dos indicadores do sistema
   * (rede, Wi‑Fi, energia), como o próprio Wi‑Fi do Shell.
   */
  static get fixedPosition() {
    return 'system'
  }

  /* Este é o botão que cria a conexão, então ele nunca fica bloqueado. */
  static get requiresPhone() {
    return false
  }

  enable() {
    this._core = this.phone ?? global.modudockPhone ?? null
    this._subscriptions = []
    this._renderId = 0
    this._qr = null
    this._pairingLabel = null

    this._buildButton()
    this._buildMenu()
    this.attachButton(this._button)

    if (this._core) {
      // O bus é JSON puro: qualquer evento do núcleo atualiza a barra, e o
      // popover só é redesenhado quando está aberto.
      this._subscriptions.push(this._core.bus.on('*', () => this._onCoreEvent()))
    } else {
      console.error('ModuDock: módulo Celular sem núcleo de rede (phoneLinkCore)')
    }

    this.runInterval(5, () => this._updateButton(), { immediate: false })
    this.runInterval(1, () => this._tickPairing(), { immediate: false })
    this._updateButton()
  }

  destroy() {
    for (const id of this._subscriptions ?? []) this._core?.bus?.off(id)
    this._subscriptions = []

    if (this._renderId) {
      GLib.source_remove(this._renderId)
      this._renderId = 0
    }

    this._qr = null
    this._pairingLabel = null
    this._core = null

    super.destroy()
  }

  /* --------------------------------------------------------------- barra */

  _buildButton() {
    const box = this.makePanelBox({ spacing: 6 })
    this._icon = this.makeIcon('smartphone-symbolic')
    this._label = makeTextLabel({ text: '' })
    this._label.visible = false

    box.add_child(this._icon)
    box.add_child(this._label)

    this._button = this.makePanelButton(box)
    this._button.add_style_class_name('pad2ps-phone-pill')
    this._button.connect('clicked', () => this.toggleMenu())
  }

  _updateButton() {
    if (!this._button) return

    const connected = this._core?.isDeviceConnected ?? false
    const device = connected ? this._core?.connectedDevice : null
    const showLabel = this._settings?.get_boolean('phone-show-label') ?? true

    this._icon.icon_name = connected
      ? deviceTypeIcon(device?.type)
      : 'smartphone-symbolic'
    this._icon.opacity = connected ? 255 : 160

    this._label.text = device?.name ?? ''
    this._label.visible = Boolean(connected && showLabel && device?.name)

    // `:checked` é o mesmo estado que o tema pinta nos toggles do Quick
    // Settings — nada de cor própria no código.
    if (connected) this._button.add_style_pseudo_class('checked')
    else this._button.remove_style_pseudo_class('checked')

    this._button.tooltip_text = connected
      ? `${device?.name ?? 'Celular'} conectado`
      : 'Celular: nenhum aparelho conectado'
  }

  /* ------------------------------------------------------------- popover */

  _buildMenu() {
    const { menu, manager } = this.makeMenu(this._button, { width: MENU_WIDTH })
    this._menu = menu
    this._menuManager = manager

    this._section = new PopupMenu.PopupMenuSection()
    menu.addMenuItem(this._section)
  }

  onMenuOpen() {
    this._updateButton()
    this._render()
  }

  onMenuClose() {
    this._qr = null
    this._pairingLabel = null
  }

  _onCoreEvent() {
    this._updateButton()
    if (this._menu?.isOpen) this._scheduleRender()
  }

  /** Vários anúncios seguidos não precisam de vários redesenhos. */
  _scheduleRender() {
    if (this._renderId) return

    this._renderId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
      this._renderId = 0
      if (this._menu?.isOpen) this._render()
      return GLib.SOURCE_REMOVE
    })
  }

  _clearSection() {
    this._qr = null
    this._pairingLabel = null
    this._section.removeAll()
  }

  _addHeading(label) {
    const item = new PopupMenu.PopupBaseMenuItem({
      reactive: false,
      can_focus: false,
    })
    item.add_child(makeHeading(label))
    this._section.addMenuItem(item)
    return item
  }

  _addBox(box, { reactive = false, activate = null } = {}) {
    const item = new PopupMenu.PopupBaseMenuItem({
      reactive,
      can_focus: reactive,
    })
    item.add_child(box)
    if (activate) item.connect('activate', activate)
    this._section.addMenuItem(item)
    return item
  }

  _render() {
    if (!this._section) return
    this._clearSection()

    if (!this._core) {
      this._addBox(makeTextLabel({
        text: 'O núcleo da rede local não carregou nesta sessão.',
        dim: true,
        wrap: true,
      }))
      return
    }

    this._renderStatus()
    this._renderDevices()
    this._renderPairing()
    this._renderMobileFeatures()
    this._renderFooter()
  }

  /* Cabeçalho: estado, nome e bateria — igual ao topo do Quick Settings. */
  _renderStatus() {
    const core = this._core
    const connected = core.isDeviceConnected
    const device = core.connectedDevice
    const battery = normalizeBattery(device?.battery)

    const box = layout({ x_expand: true, spacing: 12 })

    box.add_child(this.makeIcon(
      connected ? deviceTypeIcon(device?.type) : 'smartphone-symbolic',
      { size: 32, styleClass: 'system-status-icon' },
    ))

    const lines = layout({ vertical: true, spacing: 2, x_expand: true })
    lines.add_child(makeTextLabel({
      text: connected ? (device?.name ?? 'Celular') : 'Nenhum celular conectado',
      heading: true,
    }))

    const status = connected
      ? [
          `Conectado · ${deviceTypeLabel(device?.type)}`,
          device?.address ? `· ${device.address}` : '',
        ].filter(Boolean).join(' ')
      : 'Toque em um aparelho da lista ou pareie um novo celular.'

    lines.add_child(makeTextLabel({ text: status, dim: true, wrap: true }))

    if (connected && battery.level !== null) {
      const batteryRow = layout({ spacing: 4 })
      batteryRow.add_child(this.makeIcon(
        batteryIcon(battery.level, battery.charging),
        { size: 14 },
      ))
      batteryRow.add_child(makeTextLabel({ text: batteryText(battery), dim: true }))
      lines.add_child(batteryRow)
    }

    box.add_child(lines)
    this._addBox(box)

    if (connected) {
      const item = new PopupMenu.PopupImageMenuItem(
        'Desconectar',
        'network-offline-symbolic',
      )
      item.connect('activate', () => {
        this._core.disconnect(device?.id)
        this._scheduleRender()
      })
      this._section.addMenuItem(item)
    }
  }

  /* Lista: pareados primeiro, depois o que apareceu na rede. */
  _renderDevices() {
    const devices = this._core.devices

    this._addHeading('Dispositivos')

    if (!devices.length) {
      this._addBox(makeTextLabel({
        text: 'Nenhum aparelho na rede. Abra o ModuDock no celular na mesma rede Wi-Fi.',
        dim: true,
        wrap: true,
      }))
      return
    }

    for (const device of devices) this._deviceRow(device)
  }

  _deviceRow(device) {
    const battery = normalizeBattery(device.battery)

    const box = layout({ x_expand: true, spacing: 10 })

    box.add_child(this.makeIcon(deviceTypeIcon(device.type), { size: 24 }))

    const lines = layout({ vertical: true, spacing: 1, x_expand: true })
    lines.add_child(makeTextLabel({ text: device.name }))

    const details = []
    if (device.connected) details.push('Conectado')
    else if (device.trusted) details.push(device.online ? 'Pareado · na rede' : 'Pareado · fora da rede')
    else details.push('Encontrado na rede')

    if (device.address) details.push(device.address)
    if (battery.level !== null) details.push(batteryText(battery))

    const subtitle = layout({ spacing: 4 })
    if (battery.level !== null) {
      subtitle.add_child(this.makeIcon(
        batteryIcon(battery.level, battery.charging),
        { size: 12 },
      ))
    }
    subtitle.add_child(makeTextLabel({ text: details.join(' · '), dim: true }))
    lines.add_child(subtitle)

    box.add_child(lines)

    if (device.trusted) box.add_child(this._forgetButton(device))
    box.add_child(this._connectButton(device))

    this._addBox(box)
  }

  _connectButton(device) {
    const label = device.connected
      ? 'Desconectar'
      : device.trusted
        ? 'Conectar'
        : 'Parear'

    const button = new St.Button({
      style_class: 'pad2ps-phone-chip',
      can_focus: true,
      reactive: true,
      child: makeTextLabel({ text: label, dim: !device.connected }),
    })

    button.connect('clicked', () => {
      if (device.connected) {
        this._core.disconnect(device.id)
      } else if (device.trusted) {
        const result = this._core.connect(device.id)
        if (!result.ok) {
          this.notify(
            'ModuDock',
            result.error ?? 'Não foi possível conectar no celular.',
          )
        }
      } else {
        // Sem pareamento não existe sessão: gera o PIN e mostra o QR.
        this._core.startPairing()
        this.notify(
          'ModuDock',
          `Use o código ${this._core.pairing?.pin ?? ''} no ModuDock do celular.`,
        )
      }
      this._scheduleRender()
    })

    return button
  }

  _forgetButton(device) {
    const button = new St.Button({
      style_class: 'icon-button',
      can_focus: true,
      child: this.makeIcon('user-trash-symbolic', { size: 14 }),
    })
    button.tooltip_text = 'Esquecer aparelho (apaga a chave do pareamento)'

    button.connect('clicked', () => {
      this._core.unpair(device.id)
      this._scheduleRender()
    })

    return button
  }

  /* Pareamento: PIN de 6 dígitos + QR com host, porta e PIN. */
  _renderPairing() {
    const pairing = this._core.pairing

    this._addHeading('Parear novo celular')

    if (!pairing) {
      const item = new PopupMenu.PopupImageMenuItem(
        'Gerar código de 6 dígitos',
        'dialog-password-symbolic',
      )
      item.connect('activate', () => {
        this._core.startPairing()
        this._scheduleRender()
      })
      this._section.addMenuItem(item)

      this._addBox(makeTextLabel({
        text: 'O código vale 5 minutos e serve uma vez. O QR leva o endereço, a porta e o PIN de uma vez.',
        dim: true,
        wrap: true,
      }))
      return
    }

    const pinBox = layout({ vertical: true, spacing: 4, x_expand: true })
    const pin = makeTextLabel({ text: pairing.pin })
    pin.add_style_class_name('pad2ps-phone-pin')
    pinBox.add_child(pin)

    this._pairingLabel = makeTextLabel({
      text: `Vale por ${clock((pairing.expiresAt - Date.now()) / 1000)}`,
      dim: true,
    })
    pinBox.add_child(this._pairingLabel)
    this._addBox(pinBox)

    this._qrArea = new St.DrawingArea({ width: QR_SIZE, height: QR_SIZE })
    this._qrArea.add_style_class_name('pad2ps-phone-qr')
    this._qrArea.connect('repaint', () => this._drawQr())
    this._addBox(this._qrArea)

    this._qr = this._encode(pairing.uri)
    this._qrArea.queue_repaint()

    const buttons = layout({ x_expand: true, spacing: 8 })
    buttons.add_child(this._chip('Copiar código', () => {
      this.copyToClipboard(pairing.pin)
      this.notify('ModuDock', `Código ${pairing.pin} copiado.`)
    }))
    buttons.add_child(this._chip('Copiar link do QR', () => {
      this.copyToClipboard(pairing.uri)
      this.notify('ModuDock', 'Link de pareamento copiado.')
    }))
    buttons.add_child(this._chip('Cancelar', () => {
      this._core.cancelPairing()
      this._scheduleRender()
    }))
    this._addBox(buttons)

    this._addBox(makeTextLabel({
      text: `${pairing.host}:${pairing.port} · o celular precisa estar na mesma rede`,
      dim: true,
      wrap: true,
    }))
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

  _encode(uri) {
    try {
      return encodeQr(uri)
    } catch (error) {
      console.error(`ModuDock: QR do pareamento não gerado — ${error}`)
      return null
    }
  }

  /** Cairo puro, igual ao módulo de QR: quadrados escuros sobre branco. */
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

    const scale = Math.min(width, height) / (this._qr.size + QR_MARGIN * 2)

    cr.setSourceRGBA(0, 0, 0, 1)
    for (let y = 0; y < this._qr.size; y++) {
      for (let x = 0; x < this._qr.size; x++) {
        if (!this._qr.isDark(x, y)) continue
        cr.rectangle(
          (x + QR_MARGIN) * scale,
          (y + QR_MARGIN) * scale,
          Math.ceil(scale),
          Math.ceil(scale),
        )
      }
    }
    cr.fill()
    cr.$dispose()
  }

  _tickPairing() {
    const pairing = this._core?.pairing
    if (!pairing || !this._pairingLabel) return

    this._pairingLabel.text =
      `Vale por ${clock((pairing.expiresAt - Date.now()) / 1000)}`
  }

  /*
   * Recursos que dependem do celular (Etapa 2). Enquanto não há sessão eles
   * aparecem bloqueados, com o mesmo aviso para todos; quando o celular
   * conecta, ficam liberados sem precisar reabrir o popover.
   */
  _renderMobileFeatures() {
    const connected = this._core.isDeviceConnected

    this._addHeading('Recursos do celular')

    for (const label of [
      'Notificações do celular',
      'Arquivos e fotos',
      'Área de transferência compartilhada',
      'Espelhamento da tela',
    ]) {
      const box = layout({ x_expand: true, spacing: 8 })

      const icon = this.makeIcon(
        connected ? 'object-select-symbolic' : 'changes-prevent-symbolic',
        { size: 14 },
      )
      icon.opacity = connected ? 255 : 140
      box.add_child(icon)

      const text = makeTextLabel({
        text: connected ? label : `${label} — conecte um celular`,
        dim: !connected,
        x_expand: true,
      })
      box.add_child(text)

      const item = this._addBox(box)
      item.opacity = connected ? 255 : 150
    }

    this._addBox(makeTextLabel({
      text: connected
        ? 'Estes recursos chegam na próxima etapa; o celular já está pareado e conectado.'
        : 'Conecte um celular para liberar os recursos acima.',
      dim: true,
      wrap: true,
    }))
  }

  _renderFooter() {
    const core = this._core

    this._addBox(makeTextLabel({
      text: `Rede local · ${core.host}:${core.serverPort} · descoberta UDP ${core.udpPort}`,
      dim: true,
      wrap: true,
    }))

    const item = new PopupMenu.PopupImageMenuItem(
      'Procurar aparelhos agora',
      'view-refresh-symbolic',
    )
    item.connect('activate', () => core.refresh())
    this._section.addMenuItem(item)
  }
}
