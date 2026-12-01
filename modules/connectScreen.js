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
    return 'Espelhamento de Tela'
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

  /** Popover quando falta scrcpy/adb: um clique baixa o build oficial. */
  _renderInstall(screen) {
    const feature = screen.missing.join(' e ') || 'scrcpy'
    this._addNote(screen.status || `O computador ainda não tem o ${feature}.`)

    const line = layout({ x_expand: true, spacing: 8 })
    line.add_child(makeTextLabel({
      text: screen.installing ? 'Baixando do GitHub…' : 'Instalar scrcpy e adb',
      x_expand: true,
      ellipsize: true,
    }))
    line.add_child(this._chip(screen.installing ? 'Aguarde' : 'Instalar', () => {
      screen.installTools()
      this._render()
    }))
    this._addBox(line)

    this._addNote(
      'Sem root e sem senha: baixa o build estático oficial do GitHub (~18 MB, ' +
        'com scrcpy, adb e o server) e extrai em ~/.local/share/modudock/scrcpy.',
    )
  }

  onMenuOpen() {
    // O `adb devices` é uma consulta curta: relê ao abrir, como o app do
    // celular relê os pareados, em vez de a cada redesenho.
    this.screen?.refreshDevices?.()
    super.onMenuOpen()
  }

  _renderBody() {
    const screen = this.screen

    if (!screen) {
      this._addNote('Espelhamento desligado. Ligue em Preferências → Connect.')
      return
    }

    // Sem as ferramentas nada mais faz sentido — e isso não depende do
    // celular estar conectado, então a instalação aparece primeiro.
    if (screen.available === false) {
      this._renderInstall(screen)
      return
    }

    if (screen.mirroring) {
      const line = layout({ x_expand: true, spacing: 8 })
      line.add_child(this.makeIcon('video-display-symbolic', { size: 16 }))

      const label = makeTextLabel({
        text: screen.status || 'Espelhando',
        ellipsize: true,
      })
      label.x_expand = true
      line.add_child(label)

      line.add_child(this._chip('Parar', () => {
        screen.stop()
        this._render()
      }))
      this._addBox(line)
      return
    }

    this._renderDevices(screen)
    this._renderPairing(screen)
    this._renderQuality()
  }

  /* Aparelhos que o adb já vê: o cabo vem primeiro, o Wi‑Fi pareado depois. */
  _renderDevices(screen) {
    const devices = screen.adbDevices
    const ready = devices.filter((device) => device.state === 'device')
    const unauthorized = devices.filter((device) => device.state === 'unauthorized')

    if (!ready.length && !unauthorized.length) {
      this._addNote(
        'Nenhum aparelho no adb: ligue o cabo USB (e autorize a depuração no ' +
          'celular) ou pareie por Wi‑Fi logo abaixo.'
      )
      return
    }

    this._addHeading('Abrir tela')

    for (const device of ready) {
      const line = layout({ x_expand: true, spacing: 8 })
      line.add_child(this.makeIcon('video-display-symbolic', { size: 16 }))

      const label = makeTextLabel({
        text: device.model || device.serial,
        ellipsize: true,
      })
      label.x_expand = true
      line.add_child(label)

      line.add_child(this._chip('Abrir tela', () => {
        screen.start()
        this._render()
      }))
      this._addBox(line)
    }

    if (unauthorized.length) {
      this._addNote(
        'O celular está no cabo: toque em “Permitir depuração USB” na tela ' +
          'dele (pode marcar “Sempre permitir”).'
      )
    }
  }

  /*
   * O pareamento é o da Depuração sem fio do próprio Android, não o do
   * Connect: o celular mostra um código de 6 dígitos e um IP:porta em “Parear
   * o dispositivo com um código de pareamento”, e quem digita é este PC.
   */
  _renderPairing(screen) {
    this._addHeading('Depuração por Wi‑Fi (ADB)')
    this._addNote(
      'No celular: Opções do desenvolvedor → Depuração sem fio → Parear o ' +
        'dispositivo com um código de pareamento. O código e o IP:porta ' +
        'aparecem lá, não aqui.'
    )

    const pinRow = layout({ x_expand: true, spacing: 6 })
    const address = this._entry('adb-pair', 'IP:porta do pareamento')
    const code = this._entry('adb-code', 'código', { width: 96 })
    pinRow.add_child(address)
    pinRow.add_child(code)
    this._addBox(pinRow)

    const pairRow = layout({ x_expand: true, spacing: 8 })
    pairRow.add_child(this._chip('Parear', () => {
      screen.pairWireless(address.get_text(), code.get_text())
      this._render()
    }))
    this._addBox(pairRow)

    const connectRow = layout({ x_expand: true, spacing: 6 })
    const wireless = this._entry('adb-wireless', 'IP:porta da Depuração sem fio')
    if (!wireless.get_text() && screen.pairedHost)
      wireless.set_text(`${screen.pairedHost}:`)
    connectRow.add_child(wireless)
    connectRow.add_child(this._chip('Conectar', () => {
      screen.connectWireless(wireless.get_text())
      this._render()
    }))
    this._addBox(connectRow)

    if (screen.status) this._addNote(screen.status)
  }

  _renderQuality() {
    let maxSize = 0
    let bitrate = 0
    try {
      maxSize = this._settings.get_int('connect-screen-max-size')
      bitrate = this._settings.get_int('connect-screen-bitrate')
    } catch {
      // schema antigo sem as chaves
    }

    if (!maxSize && !bitrate) return

    this._addNote(
      `Qualidade: até ${maxSize || 'original'} px · ${bitrate || 8} Mb/s ` +
        '(ajuste em Preferências → Connect).'
    )
  }
}
