/*
 * ModuDock — Connect (Módulo 8): Espelhamento de tela.
 *
 * Botão e popover próprios: abre a tela do Android numa janela do GNOME pelo
 * scrcpy sobre ADB Wi‑Fi, para e volta. Resolução e bitrate ficam nas
 * Preferências; sem scrcpy/adb o popover diz o que falta, em vez de falhar
 * em silêncio.
 */

import { ConnectModule } from './connectModule.js'
import { makeTextLabel, layout } from './baseModule.js'

export class ConnectScreenModule extends ConnectModule {
  static get moduleId() {
    return 'connect-screen'
  }

  static get requiresPhone() {
    return true
  }

  static get iconName() {
    return 'video-display-symbolic'
  }

  static get label() {
    return 'Espelhamento de tela'
  }

  _ready() {
    return Boolean(this.screen?.available)
  }

  _isActive() {
    return Boolean(this.screen?.mirroring)
  }

  _statusText() {
    const screen = this.screen
    if (!screen) return 'desligado'
    if (screen.available === false) return `falta ${screen.missing.join(', ') || 'scrcpy'}`
    return screen.mirroring ? 'espelhando' : ''
  }

  _renderBody() {
    const screen = this.screen

    if (!screen) {
      this._addNote('Espelhamento desligado. Ligue em Preferências → Connect.')
      return
    }

    if (!this.connected) {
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

    if (screen.available === false) {
      this._addNote(
        `Falta instalar: ${screen.missing.join(', ') || 'scrcpy'} — ${screen.installHint}`,
      )
      return
    }

    let maxSize = 0
    let bitrate = 0
    try {
      maxSize = this._settings.get_int('connect-screen-max-size')
      bitrate = this._settings.get_int('connect-screen-bitrate')
    } catch {
      // schema antigo sem as chaves
    }

    if (maxSize || bitrate) {
      this._addNote(
        `Qualidade: até ${maxSize || 'original'} px · ${bitrate || 8} Mb/s ` +
          '(ajuste em Preferências → Connect).'
      )
    }
  }
}
