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
 * O popover segue o desenho do Quick Settings: estado no topo (nome, bateria
 * e endereço), a lista de aparelhos com conectar/desconectar em um clique e o
 * pareamento embaixo, com PIN de 6 dígitos e QR Code desenhado localmente.
 * Depois vêm os módulos da aba Connect: transferência de arquivos P2P (só com
 * o celular conectado) e o link para o navegador (funciona sem celular).
 *
 * Toda a rede fica em phoneLinkCore.js, os arquivos em phoneFiles.js e o link
 * do navegador em browserShare.js; aqui só há desenho e clique.
 */

import Clutter from 'gi://Clutter'
import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import St from 'gi://St'

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { BaseModule, layout, makeHeading, makeTextLabel } from './baseModule.js'
import { shortText } from './phoneClipboard.js'
import { formatBytes } from './phoneFiles.js'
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
    this._pairingLabel = null

    // O redesenho recria os campos de texto: guarda o que estava escrito para
    // um evento qualquer do celular não apagar o que está sendo digitado.
    this._draftText = this._textEntry?.get_text?.() ?? this._draftText ?? ''
    this._draftSmsTo = this._smsTo?.get_text?.() ?? this._draftSmsTo ?? ''
    this._draftSmsText = this._smsText?.get_text?.() ?? this._draftSmsText ?? ''

    this._textEntry = null
    this._smsTo = null
    this._smsText = null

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
    this._renderFiles()
    this._renderBrowser()
    this._renderClipboard()
    this._renderNotify()
    this._renderMedia()
    this._renderCalls()
    this._renderStorage()
    this._renderScreen()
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
      text: `${pairing.host}:${pairing.port} · o celular precisa estar na mesma rede`,
      dim: true,
      wrap: true,
    }))
  }

  /** Linha com interruptor nativo (St.Switch), como os itens do Quick Settings. */
  _switchItem(label, active, onChange) {
    const box = layout({ x_expand: true, spacing: 8 })

    const text = makeTextLabel({ text: label, x_expand: true })
    const toggle = new St.Switch({
      active,
      can_focus: true,
      reactive: true,
      y_align: Clutter.ActorAlign.CENTER,
    })

    toggle.connect('notify::active', () => onChange(toggle.active))

    box.add_child(text)
    box.add_child(toggle)

    const item = new PopupMenu.PopupBaseMenuItem({ reactive: true, can_focus: false })
    item.add_child(box)
    item.connect('activate', () => {
      toggle.active = !toggle.active
    })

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

  _tickPairing() {
    const pairing = this._core?.pairing
    if (!pairing || !this._pairingLabel) return

    this._pairingLabel.text =
      `Vale por ${clock((pairing.expiresAt - Date.now()) / 1000)}`
  }

  /* ------------------------------------------------- Connect: arquivos */

  /*
   * Módulo 1 da aba Connect. Depende do app ModuDock no celular: sem sessão,
   * tudo aparece bloqueado, com o mesmo aviso. O Recebimento Rápido aceita
   * sozinho o que vem de aparelho pareado; o resto pede Aceitar no popover.
   */
  _renderFiles() {
    const files = this.files
    const connected = this._core.isDeviceConnected

    this._addHeading('Arquivos')

    if (!files) {
      this._addBox(makeTextLabel({
        text: 'Transferência de arquivos desligada. Ligue em Preferências → Connect.',
        dim: true,
        wrap: true,
      }))
      return
    }

    if (!connected) {
      const box = layout({ x_expand: true, spacing: 8 })
      const icon = this.makeIcon('changes-prevent-symbolic', { size: 14 })
      icon.opacity = 140
      box.add_child(icon)
      box.add_child(makeTextLabel({
        text: 'Conecte um celular para usar a transferência de arquivos.',
        dim: true,
        x_expand: true,
        wrap: true,
      }))
      this._addBox(box).opacity = 150
      return
    }

    const folderRow = layout({ x_expand: true, spacing: 8 })
    folderRow.add_child(this.makeIcon('folder-download-symbolic', { size: 16 }))
    folderRow.add_child(makeTextLabel({
      text: `Receber em ${files.folderLabel}`,
      dim: true,
      x_expand: true,
      ellipsize: true,
    }))
    folderRow.add_child(this._chip('Abrir', () => {
      try {
        Gio.AppInfo.launch_default_for_uri(files.folder.get_uri(), null)
      } catch (error) {
        this.notify('ModuDock', `Não foi possível abrir a pasta: ${error.message ?? error}`)
      }
    }))
    this._addBox(folderRow)

    this._switchItem('Recebimento Rápido', files.quickReceive, (state) => {
      this._settings.set_boolean('connect-files-quick-receive', state)
    })

    this._addBox(makeTextLabel({
      text: files.quickReceive
        ? 'Aceita sozinho os arquivos dos celulares pareados.'
        : 'Pergunta antes de aceitar cada transferência.',
      dim: true,
      wrap: true,
    }))

    for (const offer of files.offers) this._offerRow(offer)
    for (const transfer of files.transfers) this._transferRow(transfer)

    if (!files.offers.length && !files.transfers.length) {
      this._addBox(makeTextLabel({
        text: 'Nenhuma transferência agora. Mande do app ModuDock no celular ou use “Enviar arquivos” nas Preferências.',
        dim: true,
        wrap: true,
      }))
    }

    const recent = files.history.slice(0, 3)
    if (recent.length) {
      const lines = layout({ vertical: true, spacing: 2, x_expand: true })
      lines.add_child(makeTextLabel({ text: 'Recentes', dim: true }))
      for (const entry of recent) {
        const arrow = entry.direction === 'out' ? '↑' : '↓'
        const what = entry.names?.[0] ?? `${entry.files} arquivo(s)`
        lines.add_child(makeTextLabel({
          text: `${arrow} ${what} · ${formatBytes(entry.bytes)}`,
          dim: true,
          ellipsize: true,
        }))
      }
      this._addBox(lines)
    }
  }

  _offerRow(offer) {
    const box = layout({ x_expand: true, spacing: 8 })

    const lines = layout({ vertical: true, spacing: 1, x_expand: true })
    lines.add_child(makeTextLabel({
      text: offer.name,
      ellipsize: true,
    }))
    lines.add_child(makeTextLabel({
      text: `${formatBytes(offer.total)} · ${offer.device}`,
      dim: true,
    }))
    box.add_child(lines)

    box.add_child(this._chip('Recusar', () => {
      this.files?.reject(offer.id)
      this._scheduleRender()
    }))
    box.add_child(this._chip('Aceitar', () => {
      this.files?.accept(offer.id)
      this._scheduleRender()
    }))

    this._addBox(box)
  }

  _transferRow(transfer) {
    const arrow = transfer.direction === 'out' ? '↑' : '↓'
    const label = transfer.direction === 'out' ? 'Enviando' : 'Recebendo'

    const box = layout({ x_expand: true, spacing: 8 })

    const lines = layout({ vertical: true, spacing: 1, x_expand: true })
    lines.add_child(makeTextLabel({
      text: `${arrow} ${label} ${transfer.name}`,
      ellipsize: true,
    }))
    lines.add_child(makeTextLabel({
      text: `${transfer.percent}% · ${formatBytes(transfer.bytes)} de ${formatBytes(transfer.total)}`,
      dim: true,
    }))
    box.add_child(lines)

    box.add_child(this._chip('Cancelar', () => {
      this.files?.cancel(transfer.id)
      this._scheduleRender()
    }))

    this._addBox(box)
  }

  /* --------------------------------------------- Connect: navegador */

  /*
   * Módulo 2 da aba Connect. Funciona sem celular e sem app: é um link HTTP
   * temporário na rede local, com QR Code para abrir no navegador.
   */
  _renderBrowser() {
    const share = this.share

    this._addHeading('Enviar pelo navegador')

    if (!share) {
      this._addBox(makeTextLabel({
        text: 'Envio via navegador desligado. Ligue em Preferências → Connect.',
        dim: true,
        wrap: true,
      }))
      return
    }

    if (share.active) {
      this._addBox(makeTextLabel({
        text: share.url,
        wrap: true,
      }))

      this._addQr(share.url, QR_SIZE)

      const buttons = layout({ x_expand: true, spacing: 8 })
      buttons.add_child(this._chip('Copiar link', () => {
        this.copyToClipboard(share.url)
        this.notify('ModuDock', 'Link copiado. Abra no navegador de qualquer aparelho da rede.')
      }))
      buttons.add_child(this._chip('Parar', () => {
        share.stop('parado no popover')
        this._scheduleRender()
      }))
      this._addBox(buttons)

      const minutes = Math.max(0, Math.ceil((share.expiresAt - Date.now()) / 60000))
      this._addBox(makeTextLabel({
        text: `${share.files.length} arquivo(s) · ${formatBytes(share.total)} · expira em ${minutes} min`,
        dim: true,
        wrap: true,
      }))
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
      this._scheduleRender()
    }))
    this._addBox(buttons)

    let selected = []
    try {
      selected = this._settings?.get_strv('connect-browser-files') ?? []
    } catch {
      // schema antigo sem a chave
    }

    this._addBox(makeTextLabel({
      text: selected.length
        ? `${selected.length} caminho(s) escolhidos nas Preferências.`
        : 'Nenhum arquivo escolhido ainda: use Preferências → Connect → Envio via Navegador.',
      dim: true,
      wrap: true,
    }))
  }

  /** Aviso de módulo bloqueado, o mesmo desenho do bloqueio de arquivos. */
  _addBlocked(text) {
    const box = layout({ x_expand: true, spacing: 8 })
    const icon = this.makeIcon('changes-prevent-symbolic', { size: 14 })
    icon.opacity = 140
    box.add_child(icon)
    box.add_child(makeTextLabel({ text, dim: true, x_expand: true, wrap: true }))
    this._addBox(box).opacity = 150
  }

  /* -------------------------------------------- texto rápido (Módulo 3) */

  _renderClipboard() {
    const clip = this.clipboard
    const connected = this._core.isDeviceConnected

    this._addHeading('Texto rápido')

    if (!clip) {
      this._addBox(makeTextLabel({
        text: 'Área de transferência desligada. Ligue em Preferências → Connect.',
        dim: true,
        wrap: true,
      }))
      return
    }

    if (!connected) {
      this._addBlocked('Conecte um celular para mandar e receber textos.')
      return
    }

    const row = layout({ x_expand: true, spacing: 8 })
    this._textEntry = new St.Entry({
      style_class: 'pad2ps-phone-text',
      hint_text: 'Texto ou link para o celular',
      can_focus: true,
      x_expand: true,
    })

    if (this._draftText) this._textEntry.set_text(this._draftText)

    const send = () => {
      const value = this._textEntry.get_text().trim()
      if (!value) return

      if (!clip.quickSend(value)) {
        this.notify('ModuDock', 'Nenhum celular conectado para enviar o texto.')
        return
      }

      this._draftText = ''
      this._textEntry.set_text('')
      this._render()
    }

    this._textEntry.clutter_text.connect('activate', send)
    row.add_child(this._textEntry)
    row.add_child(this._chip('Enviar', send))
    this._addBox(row)

    this._switchItem('Sincronizar o que eu copio', clip.syncEnabled, (state) => {
      this._settings.set_boolean('connect-clipboard-sync', state)
      this._render()
    })
    this._switchItem('Abrir links recebidos', clip.openLinks, (state) => {
      this._settings.set_boolean('connect-clipboard-open-links', state)
    })

    this._addBox(makeTextLabel({
      text: clip.openLinks
        ? 'Link que chegar do celular abre no navegador; o resto é copiado aqui.'
        : 'O que chegar do celular é copiado aqui em silêncio, link inclusive.',
      dim: true,
      wrap: true,
    }))

    if (clip.status) {
      this._addBox(makeTextLabel({ text: clip.status, dim: true, wrap: true }))
    }

    const recent = clip.history.slice(0, 3)

    if (!recent.length) {
      this._addBox(makeTextLabel({
        text: 'Copie algo no PC ou mande um texto do celular para começar.',
        dim: true,
        wrap: true,
      }))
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

  /* ----------------------------------- notificações e SMS (Módulo 4) */

  _renderNotify() {
    const notify = this.phoneNotify
    const connected = this._core.isDeviceConnected

    this._addHeading('Notificações e SMS')

    if (!notify) {
      this._addBox(makeTextLabel({
        text: 'Notificações do Android desligadas. Ligue em Preferências → Connect.',
        dim: true,
        wrap: true,
      }))
      return
    }

    if (!connected) {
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

    const to = new St.Entry({
      style_class: 'pad2ps-phone-text',
      hint_text: 'Número',
      can_focus: true,
    })
    to.set_width(120)

    const text = new St.Entry({
      style_class: 'pad2ps-phone-text',
      hint_text: 'Mensagem (SMS)',
      can_focus: true,
      x_expand: true,
    })

    this._smsTo = to
    this._smsText = text

    if (this._draftSmsTo) to.set_text(this._draftSmsTo)
    if (this._draftSmsText) text.set_text(this._draftSmsText)

    const sendSms = () => {
      const address = to.get_text().trim()
      const body = text.get_text().trim()
      if (!address || !body) return

      if (!notify.sendSms(address, body)) {
        this.notify('ModuDock', 'Nenhum celular conectado para enviar o SMS.')
        return
      }

      this._draftSmsText = ''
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

  /* ------------------------------------ mídia e volume (Módulo 5) */

  _renderMedia() {
    const media = this.media
    const connected = this._core.isDeviceConnected

    this._addHeading('Mídia e volume')

    if (!media) {
      this._addBox(makeTextLabel({
        text: 'Mídia do celular desligada. Ligue em Preferências → Connect.',
        dim: true,
        wrap: true,
      }))
      return
    }

    if (!connected) {
      this._addBlocked('Conecte um celular para controlar a mídia dos dois lados.')
      return
    }

    const pc = media.pc
    if (pc?.title) {
      const line = layout({ x_expand: true, spacing: 8 })
      line.add_child(this.makeIcon(pc.playing ? 'media-playback-start-symbolic' : 'media-playback-pause-symbolic', { size: 16 }))
      line.add_child(makeTextLabel({
        text: pc.artist ? `${pc.title} · ${pc.artist}` : pc.title,
        x_expand: true,
        ellipsize: true,
      }))
      line.add_child(makeTextLabel({ text: pc.playing ? 'PC tocando' : 'PC pausado', dim: true }))
      this._addBox(line)
    }

    const volume = media.volume
    if (media.volumeAvailable && volume) {
      const line = layout({ x_expand: true, spacing: 8 })
      line.add_child(this.makeIcon(volume.muted ? 'audio-volume-muted-symbolic' : 'audio-volume-high-symbolic', { size: 16 }))
      line.add_child(makeTextLabel({
        text: `Volume do PC: ${volume.percent}%${volume.muted ? ' (mudo)' : ''}`,
        x_expand: true,
      }))
      line.add_child(this._chip('−10', () => this._setPcVolume(-10)))
      line.add_child(this._chip('+10', () => this._setPcVolume(10)))
      line.add_child(this._chip(volume.muted ? 'Ouvir' : 'Mudo', () => {
        media.toggleMute()
        this._render()
      }))
      this._addBox(line)
    }

    const phone = media.phone
    const line = layout({ x_expand: true, spacing: 8 })
    line.add_child(this.makeIcon('phone-symbolic', { size: 16 }))
    line.add_child(makeTextLabel({
      text: phone?.title ? `Celular: ${phone.title}` : 'Celular: nada tocando',
      dim: !phone,
      x_expand: true,
      ellipsize: true,
    }))
    line.add_child(this._chip('⏮', () => this._mediaCommand('previous')))
    line.add_child(this._chip(phone?.playing ? '⏸' : '▶', () => this._mediaCommand('play-pause')))
    line.add_child(this._chip('⏭', () => this._mediaCommand('next')))
    this._addBox(line)
  }

  _mediaCommand(action) {
    const media = this.media
    if (!media?.sendCommand(action))
      this.notify('ModuDock', 'Nenhum celular conectado para comandar a mídia.')
    else this._render()
  }

  _setPcVolume(delta) {
    const media = this.media
    const current = media?.volume?.percent ?? 50
    media?.setVolumePercent(current + delta)
    this._render()
  }

  /* --------------------------- chamadas e Localizar (Módulo 6) */

  _renderCalls() {
    const calls = this.calls
    const connected = this._core.isDeviceConnected

    this._addHeading('Chamadas e Localizar Celular')

    if (!calls) {
      this._addBox(makeTextLabel({
        text: 'Chamadas desligadas. Ligue em Preferências → Connect.',
        dim: true,
        wrap: true,
      }))
      return
    }

    if (!connected) {
      this._addBlocked('Conecte um celular para receber chamadas e localizar o aparelho.')
      return
    }

    const call = calls.call
    if (call) {
      const line = layout({ x_expand: true, spacing: 8 })
      line.add_child(this.makeIcon('phone-symbolic', { size: 16 }))
      line.add_child(makeTextLabel({
        text: `${call.state === 'active' ? 'Em chamada' : 'Chamando'}: ${call.label}`,
        x_expand: true,
        ellipsize: true,
      }))
      line.add_child(this._chip('Silenciar', () => { calls.muteCall(); this._render() }))
      line.add_child(this._chip('Recusar', () => { calls.rejectCall(); this._render() }))
      this._addBox(line)
    }

    const ring = layout({ x_expand: true, spacing: 8 })
    ring.add_child(this.makeIcon('find-location-symbolic', { size: 16 }))
    ring.add_child(makeTextLabel({
      text: calls.ringing
        ? 'O celular está tocando no volume máximo'
        : 'Faz o aparelho tocar, mesmo no silencioso',
      dim: !calls.ringing,
      x_expand: true,
      wrap: true,
    }))
    ring.add_child(this._chip(calls.ringing ? 'Parar toque' : 'Localizar celular', () => {
      calls.toggleRing()
      this._render()
    }))
    this._addBox(ring)
  }

  /* --------------------------- armazenamento remoto (Módulo 7) */

  _renderStorage() {
    const storage = this.storage
    const connected = this._core.isDeviceConnected

    this._addHeading('Armazenamento do celular')

    if (!storage) {
      this._addBox(makeTextLabel({
        text: 'Armazenamento remoto desligado. Ligue em Preferências → Connect.',
        dim: true,
        wrap: true,
      }))
      return
    }

    if (!connected) {
      this._addBlocked('Conecte um celular para montar a memória dele no Nautilus.')
      return
    }

    const line = layout({ x_expand: true, spacing: 8 })
    line.add_child(this.makeIcon(storage.mounted ? 'folder-remote-symbolic' : 'folder-symbolic', { size: 16 }))
    line.add_child(makeTextLabel({
      text: storage.status || (storage.info
        ? `${storage.info.protocol.toUpperCase()} · ${storage.info.host}`
        : 'Fora do ar'),
      dim: !storage.mounted,
      x_expand: true,
      ellipsize: true,
    }))
    line.add_child(this._chip(storage.mounted ? 'Abrir' : 'Montar', () => {
      if (storage.mounted) storage.openFiles()
      else storage.mountAndOpen()
      this._render()
    }))
    if (storage.mounted) {
      line.add_child(this._chip('Desmontar', () => {
        storage.unmount()
        this._render()
      }))
    }
    this._addBox(line)

    if (!storage.info) {
      const ask = layout({ x_expand: true, spacing: 8 })
      ask.add_child(makeTextLabel({
        text: 'O endereço vem do app ModuDock no celular.',
        dim: true,
        x_expand: true,
        wrap: true,
      }))
      ask.add_child(this._chip('Pedir endereço', () => {
        storage.requestInfo()
        this.notify('ModuDock', 'Pedido do endereço enviado ao celular.')
      }))
      this._addBox(ask)
    }
  }

  /* ------------------------ espelhamento de tela (Módulo 8) */

  _renderScreen() {
    const screen = this.screen
    const connected = this._core.isDeviceConnected

    this._addHeading('Espelhamento de tela')

    if (!screen) {
      this._addBox(makeTextLabel({
        text: 'Espelhamento desligado. Ligue em Preferências → Connect.',
        dim: true,
        wrap: true,
      }))
      return
    }

    if (!connected) {
      this._addBlocked('Conecte um celular para abrir a tela dele aqui.')
      return
    }

    const line = layout({ x_expand: true, spacing: 8 })
    line.add_child(this.makeIcon('video-display-symbolic', { size: 16 }))
    line.add_child(makeTextLabel({
      text: screen.status || (screen.mirroring ? 'Espelhando' : 'Pronto para espelhar'),
      dim: !screen.mirroring,
      x_expand: true,
      ellipsize: true,
    }))
    line.add_child(this._chip(screen.mirroring ? 'Parar' : 'Abrir tela', () => {
      screen.toggle()
      this._render()
    }))
    this._addBox(line)

    if (!screen.available) {
      this._addBox(makeTextLabel({
        text: `Falta instalar: ${screen.missing.join(', ') || 'scrcpy'} — ${screen.installHint}`,
        dim: true,
        wrap: true,
      }))
    }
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
      this._smsTo?.set_text(thread.address || thread.name)
      this._smsText?.grab_key_focus()
    }

    box.add_child(this._chip('Responder', fill))

    const item = this._addBox(box, { reactive: true })
    item.connect('activate', fill)
    return item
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
