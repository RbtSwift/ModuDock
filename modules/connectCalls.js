/*
 * ModuDock — Connect (Módulo 6): Chamadas e Localizar Celular.
 *
 * Botão e popover próprios: a chamada em andamento (ou tocando) com as ações
 * rápidas e o Localizar Celular, que faz o aparelho tocar no volume máximo.
 * O banner nativo da chamada é criado pelo serviço, não por este módulo.
 */

import { ConnectModule } from './connectModule.js'
import { makeTextLabel, layout } from './baseModule.js'

export class ConnectCallsModule extends ConnectModule {
  static get moduleId() {
    return 'connect-calls'
  }

  static get requiresPhone() {
    return true
  }

  static get iconName() {
    return 'phone-symbolic'
  }

  static get label() {
    return 'Chamadas e Localizar Celular'
  }

  _ready() {
    return Boolean(this.calls)
  }

  _isActive() {
    return Boolean(this.calls && (this.calls.hasCall || this.calls.ringing))
  }

  _statusText() {
    const calls = this.calls
    if (!calls) return 'desligado'
    if (calls.call) return calls.call.label
    if (calls.ringing) return 'celular tocando'
    return ''
  }

  _renderBody() {
    const calls = this.calls

    if (!calls) {
      this._addNote('Chamadas desligadas. Ligue em Preferências → Connect.')
      return
    }

    if (!this.connected) {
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
      line.add_child(this._chip('Silenciar', () => {
        calls.muteCall()
        this._render()
      }))
      line.add_child(this._chip('Recusar', () => {
        calls.rejectCall()
        this._render()
      }))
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
}
