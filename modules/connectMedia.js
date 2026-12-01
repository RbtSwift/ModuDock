/*
 * ModuDock — Connect (Módulo 5): Mídia e volume.
 *
 * Botão e popover próprios: o player do PC (MPRIS) e o volume do sistema à
 * vista, e os controles do player do celular (anterior, pausar, próxima) que
 * viajam pela sessão autenticada.
 */

import { ConnectModule } from './connectModule.js'
import { makeTextLabel, layout } from './baseModule.js'

export class ConnectMediaModule extends ConnectModule {
  static get moduleId() {
    return 'connect-media'
  }

  static get requiresPhone() {
    return true
  }

  static get iconName() {
    return 'audio-volume-high-symbolic'
  }

  static get label() {
    return 'Mídia e Volume'
  }

  _ready() {
    return Boolean(this.media)
  }

  _isActive() {
    return Boolean(this.media && (this.connected || this.media.pc?.playing))
  }

  _statusText() {
    const media = this.media
    if (!media) return 'desligado'
    return media.pc?.title ?? ''
  }

  _renderBody() {
    const media = this.media

    if (!media) {
      this._addNote('Mídia do celular desligada. Ligue em Preferências → Connect.')
      return
    }

    if (!this.connected) {
      this._addBlocked('Conecte um celular para controlar a mídia dos dois lados.')
      return
    }

    const pc = media.pc
    if (pc?.title) {
      const line = layout({ x_expand: true, spacing: 8 })
      line.add_child(this.makeIcon(
        pc.playing ? 'media-playback-start-symbolic' : 'media-playback-pause-symbolic',
        { size: 16 },
      ))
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
      line.add_child(this.makeIcon(
        volume.muted ? 'audio-volume-muted-symbolic' : 'audio-volume-high-symbolic',
        { size: 16 },
      ))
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
    if (!media?.sendCommand(action)) {
      this.notify('ModuDock', 'Nenhum celular conectado para comandar a mídia.')
      return
    }
    this._render()
  }

  _setPcVolume(delta) {
    const media = this.media
    const current = media?.volume?.percent ?? 50
    media?.setVolumePercent(current + delta)
    this._render()
  }
}
