/*
 * ModuDock — Módulo: Celular (sincronização na rede local).
 *
 * Não é um módulo de Preferências: o botão é fixo na barra, junto dos
 * indicadores de rede, Wi‑Fi e energia, e o configura em Preferências →
 * Connect. A cara é a de um botão do próprio Shell: `.panel-button` na barra,
 * ícone symbolic e popover `.popup-menu-content` — nada de cor ou fonte fixa. O
 * destaque de "conectado" usa o pseudo-classe `:checked`, que é exatamente o
 * que o tema pinta no Wi-Fi/Bluetooth ligados; desconectado, o ícone fica
 * apagado e sem destaque.
 *
 * O popover segue o desenho do Quick Settings e trata só da conexão: estado no
 * topo (nome, bateria e endereço), a lista de aparelhos com conectar e
 * desconectar em um clique e o pareamento embaixo, com PIN de 6 dígitos e QR
 * Code desenhado localmente. Os oito recursos da aba Connect têm módulo, botão
 * e popover próprios (connectModule.js e connect*.js).
 *
 * O botão é fixo em TODOS os monitores, como os indicadores do sistema, e cada
 * instância espelha o mesmo estado do núcleo compartilhado.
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
const QR_SIZE = 216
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

  /**
   * Fixo em todos os monitores: o gerenciador cria uma instância por monitor e
   * as recria quando a dock ganha ou perde uma tela (monitors-changed). O estado
   * é o do núcleo compartilhado, então todas mostram o mesmo nome e bateria.
   */
  static get allMonitors() {
    return true
  }

  enable() {
    this._core = this.phone ?? global.modudockPhone ?? null
    this._subscriptions = []
    this._renderId = 0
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
    this._button.connect('clicked', () => {
      // Log curto de propósito: se o popover não abrir, o journal diz se o
      // clique chegou no botão.
      console.log('ModuDock: clique no botão do celular')
      this.toggleMenu()
    })
  }

  /** Sem popover montado o clique não faz nada — e isso precisa aparecer. */
  toggleMenu() {
    if (!this._menu) {
      console.warn('ModuDock: botão do celular sem popover montado')
      return
    }

    super.toggleMenu()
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

    // O conteúdo nasce aqui, como nos módulos que funcionam (pomodoro, rede,
    // música): montar tudo dentro do `open-state-changed` deixava o popover
    // sem posição no primeiro clique. Na abertura só atualizamos o que mudou.
    this._render()
  }

  onMenuOpen() {
    console.log('ModuDock: popover do celular aberto')
    this._updateButton()
    // Fora do sinal de abertura: um erro de desenho aqui não derruba o open().
    this._scheduleRender()
  }

  onMenuClose() {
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
    // O popover do Celular não tem campo de texto: só o contador do PIN some a
    // cada redesenho. Os campos (texto, SMS) vivem nos módulos do Connect.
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

    this._addQr(pairing.uri, QR_SIZE)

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
      text: `${(pairing.hosts?.length ? pairing.hosts : [pairing.host]).join(' ou ')}:${pairing.port} · o celular precisa estar na mesma rede`,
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
      console.error(`ModuDock: QR do Connect não gerado — ${error}`)
      return null
    }
  }

  /* Cairo puro, igual ao módulo de QR: quadrados escuros sobre branco. */
  _addQr(uri, size) {
    const matrix = this._encode(uri)

    const area = new St.DrawingArea({ width: size, height: size })
    area.add_style_class_name('pad2ps-phone-qr')
    area.connect('repaint', () => {
      const cr = area.get_context()
      const [width, height] = area.get_surface_size()

      cr.setSourceRGBA(1, 1, 1, 1)
      cr.rectangle(0, 0, width, height)
      cr.fill()

      if (matrix) {
        // Módulo com tamanho inteiro e centralizado: retângulos em
        // coordenadas fracionárias saíam borrados e a câmera não lia.
        const total = matrix.size + QR_MARGIN * 2
        const module = Math.max(1, Math.floor(Math.min(width, height) / total))
        const span = module * total
        const offsetX = Math.floor((width - span) / 2)
        const offsetY = Math.floor((height - span) / 2)

        cr.setSourceRGBA(0, 0, 0, 1)
        for (let y = 0; y < matrix.size; y++) {
          for (let x = 0; x < matrix.size; x++) {
            if (!matrix.isDark(x, y)) continue
            cr.rectangle(
              offsetX + (x + QR_MARGIN) * module,
              offsetY + (y + QR_MARGIN) * module,
              module,
              module,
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

  _tickPairing() {
    const pairing = this._core?.pairing
    if (!pairing || !this._pairingLabel) return

    this._pairingLabel.text =
      `Vale por ${clock((pairing.expiresAt - Date.now()) / 1000)}`
  }

  _renderFooter() {
    const core = this._core

    this._addBox(makeTextLabel({
      text: `Rede local · ${(core.hosts?.length ? core.hosts : [core.host]).join(' · ')}:${core.serverPort} · descoberta UDP ${core.udpPort}`,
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
