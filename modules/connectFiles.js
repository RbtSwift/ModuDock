/*
 * ModuDock — Connect (Módulo 1): Arquivos P2P.
 *
 * Botão e popover próprios: recebimento rápido, pasta de destino, ofertas,
 * transferências em andamento, histórico e o pedido de envio (a escolha dos
 * arquivos fica nas Preferências, porque o Shell não abre seletor de arquivos).
 */

import Gio from 'gi://Gio'

import { ConnectModule } from './connectModule.js'
import { formatBytes } from './phoneFiles.js'
import { makeTextLabel, layout } from './baseModule.js'

export class ConnectFilesModule extends ConnectModule {
  static get moduleId() {
    return 'connect-files'
  }

  static get requiresPhone() {
    return true
  }

  static get iconName() {
    return 'send-to-symbolic'
  }

  static get label() {
    return 'Transferência de Arquivos'
  }

  static get menuWidth() {
    return 360
  }

  get files() {
    return this._manager?.files ?? null
  }

  _ready() {
    return Boolean(this.files)
  }

  _isActive() {
    const files = this.files
    return Boolean(files && (files.transfers?.length || files.offers?.length))
  }

  _statusText() {
    const files = this.files
    if (!files) return 'desligado'
    if (files.transfers?.length) return `${files.transfers.length} transferência(s)`
    if (files.offers?.length) return `${files.offers.length} oferta(s)`
    return ''
  }

  _renderBody() {
    const files = this.files

    if (!files) {
      this._addNote('Transferência de arquivos desligada. Ligue em Preferências → Connect.')
      return
    }

    if (!this.connected) {
      this._addBlocked('Conecte um celular para enviar e receber arquivos.')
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

    this._addNote(files.quickReceive
      ? 'Aceita sozinho os arquivos dos celulares pareados.'
      : 'Pergunta antes de aceitar cada transferência.')

    for (const offer of files.offers) this._offerRow(offer)
    for (const transfer of files.transfers) this._transferRow(transfer)

    if (!files.offers.length && !files.transfers.length) {
      this._addNote(
        'Nenhuma transferência agora. Mande do app ModuDock no celular ou use “Enviar arquivos” nas Preferências.',
      )
    }

    const recent = files.history.slice(0, 3)
    if (!recent.length) return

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

  _offerRow(offer) {
    const box = layout({ x_expand: true, spacing: 8 })

    const lines = layout({ vertical: true, spacing: 1, x_expand: true })
    lines.add_child(makeTextLabel({ text: offer.name, ellipsize: true }))
    lines.add_child(makeTextLabel({
      text: `${formatBytes(offer.total)} · ${offer.device}`,
      dim: true,
    }))
    box.add_child(lines)

    box.add_child(this._chip('Recusar', () => {
      this.files?.reject(offer.id)
      this._render()
    }))
    box.add_child(this._chip('Aceitar', () => {
      this.files?.accept(offer.id)
      this._render()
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
      this._render()
    }))

    this._addBox(box)
  }
}
