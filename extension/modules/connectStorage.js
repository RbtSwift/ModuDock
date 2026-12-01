/*
 * ModuDock — Connect (Módulo 7): Armazenamento remoto.
 *
 * Botão e popover próprios: monta o servidor anunciado pelo celular (SFTP ou
 * WebDAV) pelo GVfs — o caminho nativo do Nautilus —, abre, desmonta e pede o
 * endereço de novo quando o app ainda não mandou.
 */

import { ConnectModule } from './connectModule.js'
import { makeTextLabel, layout } from './baseModule.js'

export class ConnectStorageModule extends ConnectModule {
  static get moduleId() {
    return 'connect-storage'
  }

  static get requiresPhone() {
    return true
  }

  static get iconName() {
    return 'folder-remote-symbolic'
  }

  static get label() {
    return 'Armazenamento remoto'
  }

  _ready() {
    return Boolean(this.storage)
  }

  _isActive() {
    return Boolean(this.storage?.mounted)
  }

  _statusText() {
    const storage = this.storage
    if (!storage) return 'desligado'
    if (storage.mounted) return 'montado'
    return storage.info ? `${storage.info.protocol.toUpperCase()} · ${storage.info.host}` : ''
  }

  _renderBody() {
    const storage = this.storage

    if (!storage) {
      this._addNote('Armazenamento remoto desligado. Ligue em Preferências → Connect.')
      return
    }

    if (!this.connected) {
      this._addBlocked('Conecte um celular para montar a memória dele no Nautilus.')
      return
    }

    const line = layout({ x_expand: true, spacing: 8 })
    line.add_child(this.makeIcon(
      storage.mounted ? 'folder-remote-symbolic' : 'folder-symbolic',
      { size: 16 },
    ))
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

    if (storage.info) return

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
