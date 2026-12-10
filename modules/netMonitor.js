/*
 * ModuDock — Módulo 12: Rede & Velocidade.
 *
 * O popover tem duas abas. Em "Teste" fica o essencial de cara: um botão
 * circular (anel ciano) com INICIAR/RETESTAR/Cancelar, as velocidades de
 * download (ciano) e upload (roxo), os três pings (ocioso, sob download e sob
 * upload) e quatro notas de 0% a 100% — Navegar, Jogar, Assistir e Chamada.
 * O resto (tráfego ao vivo, interfaces, IP, provedor, jitter) fica na sanfona
 * "Mais detalhes técnicos", recolhida por padrão. Em "Histórico" ficam os
 * testes salvos, com média, exclusão e exportação em PDF/TXT.
 *
 * O tráfego continua vindo de /proc/net/dev, a interface padrão de
 * /proc/net/route, o teste do speed.cloudflare.com (netTestEngine) e as notas
 * de netQuality. Os campos do popover são St.Button/St.Label nativos, então o
 * tema claro/escuro manda no fundo e no texto; as cores de acento (ciano, roxo,
 * âmbar) são só dos números e das barras.
 */

import cairo from 'cairo'
import Clutter from 'gi://Clutter'
import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import Pango from 'gi://Pango'
import St from 'gi://St'

import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js'
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { connectPad2psColorScheme, disconnectPad2psColorScheme, isPad2psDark } from '../pad2psTheme.js'
import { BaseModule, layout, makeTextLabel } from './baseModule.js'
import { http } from './httpClient.js'
import { sanitizeEntry, SpeedHistory } from './netHistory.js'
import { fetchMetadata, SpeedTestEngine, CancelledError, isoNow, makeTestId, connectionTitle, parseServerUrl, serverFromSettings, MAX_STREAMS } from './netTestEngine.js'
import { GAUGE_SCALE, GAUGE_START_ANGLE, GAUGE_SWEEP, gaugeFraction, gaugeTopLabel, valueFontSize, easeOutCubic, easeOutQuint } from './netGauge.js'
import { scoreSpeed } from './netQuality.js'
import { reportPath, shortDate, writePdfReport, writeTextReport } from './netReport.js'

const MENU_WIDTH = 420
// O anel fino externo (progresso do teste) precisa de 7 px além do arco da
// escala: 104 cortava o traço no topo do widget.
const RING_SIZE = 118
const META_TTL_SECONDS = 600
const CONNECTION_TTL_SECONDS = 30

/* Acentos nos dois temas: o ciano claro some no branco e o roxo escuro some
 * no preto, então cada tema tem o próprio tom (o valor escuro é o pedido no
 * desenho: #00D4C8 e #A855F7). */
const ACCENTS = {
  dark: {
    down: '#00D4C8',
    up: '#A855F7',
    idle: '#E5A50A',
    good: '#2EC27E',
    fair: '#E5A50A',
    bad: '#FF6B6B',
  },
  light: {
    down: '#00877F',
    up: '#7C3AED',
    idle: '#A86000',
    good: '#1B7F45',
    fair: '#9A6100',
    bad: '#C01C28',
  },
}

/** Paleta de acento do tema atual. */
function accents() {
  return isPad2psDark() ? ACCENTS.dark : ACCENTS.light
}

/** "#00D4C8" → [0, 0.83, 0.78] (Cairo usa 0..1). */
function hexColor(hex) {
  const value = String(hex ?? '').replace('#', '')
  return [0, 2, 4].map((index) => parseInt(value.slice(index, index + 2), 16) / 255)
}

/** Cor da nota: verde/ciano, âmbar ou vermelho. */
function toneColor(value) {
  const palette = accents()
  if (value >= 80) return palette.good
  if (value >= 50) return palette.fair
  return palette.bad
}

const PING_HOST = '1.1.1.1'

function readText(path) {
  try {
    const [ok, contents] = GLib.file_get_contents(path)
    if (!ok || !contents) return ''
    return new TextDecoder().decode(contents)
  } catch {
    return ''
  }
}

/** Uma casa decimal no padrão brasileiro. */
function decimal(value, digits = 1) {
  return Number(value).toFixed(digits).replace('.', ',')
}

/** Velocidade \"de verdade\": 1000 bits por kb/s. */
function formatBits(bitsPerSecond) {
  if (!Number.isFinite(bitsPerSecond) || bitsPerSecond <= 0) return '0 b/s'
  const units = ['b/s', 'kb/s', 'Mb/s', 'Gb/s']
  let value = bitsPerSecond
  let index = 0
  while (value >= 1000 && index < units.length - 1) {
    value /= 1000
    index++
  }
  return `${decimal(value, value >= 100 ? 0 : 1)} ${units[index]}`
}

/** Velocidade em bytes: 1024 por kB (a que aparece nos downloads). */
function formatBytesRate(bytesPerSecond) {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '0 B/s'
  const units = ['B/s', 'kB/s', 'MB/s', 'GB/s']
  let value = bytesPerSecond
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index++
  }
  return `${decimal(value, value >= 100 ? 0 : 1)} ${units[index]}`
}

function formatRate(bytesPerSecond, unit) {
  return unit === 'bytes'
    ? formatBytesRate(bytesPerSecond)
    : formatBits(bytesPerSecond * 8)
}

/** Versão curta da barra: ↓12,4Mb (sem espaço, para caber no painel). */
function formatCompact(bytesPerSecond, unit) {
  const bits = unit !== 'bytes'
  const suffix = bits ? 'b' : 'B'
  const base = bits ? 1000 : 1024
  const steps = ['', 'k', 'M', 'G']
  let value = bits ? bytesPerSecond * 8 : bytesPerSecond
  let index = 0
  while (value >= base && index < steps.length - 1) {
    value /= base
    index++
  }
  const text = value >= 10 ? String(Math.round(value)) : decimal(value, 1)
  return `${text}${steps[index]}${suffix}`
}

function formatTotal(bytes) {
  const units = ['B', 'kB', 'MB', 'GB', 'TB']
  let value = Math.max(0, Number(bytes) || 0)
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index++
  }
  return `${decimal(value, value >= 100 ? 0 : 1)} ${units[index]}`
}

/** Contadores de /proc/net/dev por interface. */
function readInterfaces() {
  const stats = new Map()
  const lines = readText('/proc/net/dev').split('\n')

  for (const line of lines.slice(2)) {
    const colon = line.indexOf(':')
    if (colon < 0) continue

    const name = line.slice(0, colon).trim()
    if (!name) continue

    const fields = line
      .slice(colon + 1)
      .trim()
      .split(/\s+/)
      .map((value) => Number(value) || 0)

    stats.set(name, { rx: fields[0] ?? 0, tx: fields[8] ?? 0 })
  }

  return stats
}

/** Interface da rota padrão (destino 00000000 em /proc/net/route). */
function defaultInterface() {
  for (const line of readText('/proc/net/route').split('\n').slice(1)) {
    const fields = line.trim().split(/\s+/)
    if (fields.length > 2 && fields[1] === '00000000') return fields[0]
  }
  return null
}

/** IP local da interface que fala com a internet (UDP, nenhum pacote sai). */
function localIpv4() {
  let socket = null
  try {
    const address = Gio.InetAddress.new_from_string(PING_HOST)
    const target = Gio.InetSocketAddress.new(address, 53)
    socket = Gio.Socket.new(
      Gio.SocketFamily.IPV4,
      Gio.SocketType.DATAGRAM,
      Gio.SocketProtocol.UDP,
    )
    socket.connect(target, null)
    return socket.get_local_address()?.get_address()?.to_string() ?? ''
  } catch {
    return ''
  } finally {
    try {
      socket?.close()
    } catch {
      // socket já fechado
    }
  }
}

/** Roda um comando curto e devolve a saída (ou '' quando ele não existe). */
function runCommand(argv) {
  return new Promise((resolve) => {
    let process
    try {
      process = Gio.Subprocess.new(
        argv,
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
      )
    } catch {
      resolve('')
      return
    }

    process.communicate_utf8_async(null, null, (source, result) => {
      try {
        const [, stdout] = source.communicate_utf8_finish(result)
        resolve(stdout ?? '')
      } catch {
        resolve('')
      }
    })
  })
}

/** Item de popover que só carrega conteúdo (nada de foco nem hover). */
function plainItem(menu, child) {
  const item = new PopupMenu.PopupBaseMenuItem({
    reactive: false,
    can_focus: false,
  })
  child.x_expand = true
  item.add_child(child)
  menu.addMenuItem(item)
  return item
}

export class NetMonitorModule extends BaseModule {
  static get moduleId() {
    return 'netmon'
  }

  enable() {
    this._stats = new Map()
    this._rates = new Map()
    this._previous = new Map()
    this._interface = null
    this._unit = 'bits'
    this._tab = 'test'
    this._testing = false
    this._pinging = false
    this._detailsOpen = false
    this._engine = null
    this._lastEntry = null
    this._lastScores = null
    this._meta = null
    this._metaAt = 0
    this._metaLoading = false
    this._connection = null
    this._connectionAt = 0
    this._connectionLoading = false
    this._notice = ''
    this._noticeSticky = false
    this._phase = ''
    this._fraction = 0
    this._hoverStart = false
    this._timerId = 0
    this._history = new SpeedHistory()
    this._historyEntries = this._history.readSync()
    this._expanded = new Set()
    this._exportFolder = ''
    this._localIp = ''
    this._gaugeShown = 0
    this._gaugeTarget = 0
    this._gaugeTimer = 0
    this._gaugeReturning = false
    this._series = { download: [], upload: [] }
    this._serverLatency = 0

    if (this._historyEntries.length) this._useLatestEntry(this._historyEntries[0])

    this._buildButton()
    this._buildMenu()
    this.attachButton(this._button)

    this._startTimer()

    this._settings.connectObject(
      'changed::netmon-interval', () => this._startTimer(), this)
    this._settings.connectObject(
      'changed::netmon-show-label', () => this._updateButton(), this)
    this._settings.connectObject(
      'changed::netmon-unit', () => {
        this._unit = this._settings.get_string('netmon-unit')
        this._updateButton()
        if (this._menu?.isOpen) this._render()
      }, this)
    this._settings.connectObject(
      'changed::netmon-test-size', () => this._renderNotice(), this)
    this._settings.connectObject(
      'changed::netmon-server-mode', () => this._syncServerUi(), this)
    this._settings.connectObject(
      'changed::netmon-server-url', () => this._syncServerUi(), this)
    this._settings.connectObject(
      'changed::netmon-server-streams', () => this._syncServerUi(), this)

    this._themeChangedId = connectPad2psColorScheme(() => this._applyAccents())

    this._render()
  }

  destroy() {
    if (this._timerId) {
      GLib.source_remove(this._timerId)
      this._timerId = 0
    }
    this._engine?.destroy()
    this._engine = null
    this._stopGaugeTimer()

    disconnectPad2psColorScheme(this._themeChangedId)
    this._themeChangedId = 0

    try {
      this._settings.disconnectObject(this)
    } catch {
      // o schema pode já ter sido descarregado no teardown da Shell
    }

    this._previous.clear()
    this._rates.clear()
    super.destroy()
  }

  /* --------------------------------------------------------------- barra */

  _buildButton() {
    const box = this.makePanelBox({ spacing: 4 })
    this._icon = this.makeIcon('network-transmit-receive-symbolic')
    this._downLabel = makeTextLabel({ text: '—' })
    this._upLabel = makeTextLabel({ text: '—', dim: true })

    box.add_child(this._icon)
    box.add_child(this._downLabel)
    box.add_child(this._upLabel)

    this._button = this.makePanelButton(box)
    this._button.connect('clicked', () => this.toggleMenu())
    this._button.accessible_name = 'Rede e velocidade'
  }

  _updateButton() {
    const show = this._settings.get_boolean('netmon-show-label')
    this._downLabel.visible = show
    this._upLabel.visible = show
  }

  _startTimer() {
    if (this._timerId) {
      GLib.source_remove(this._timerId)
      this._timerId = 0
    }

    this._unit = this._settings.get_string('netmon-unit')
    this._updateButton()
    this._sample()

    const seconds = Math.max(1, this._settings.get_int('netmon-interval') || 1)
    this._timerId = GLib.timeout_add_seconds(
      GLib.PRIORITY_DEFAULT,
      seconds,
      () => {
        this._sample()
        return GLib.SOURCE_CONTINUE
      },
    )
  }

  /* ------------------------------------------------------------- popover */

  _buildMenu() {
    const { menu, manager } = this.makeMenu(this._button, { width: MENU_WIDTH })
    this._menu = menu
    this._menuManager = manager

    this._buildHeader()
    menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem())

    this._testPage = layout({ vertical: true, x_expand: true, spacing: 4 })
    this._historyPage = layout({ vertical: true, x_expand: true, spacing: 0 })
    this._historyPage.visible = false

    plainItem(menu, this._testPage)
    plainItem(menu, this._historyPage)

    this._buildTestPage()
    this._buildHistoryPage()

    this._setTab('test')
  }

  _buildHeader() {
    const header = layout({ spacing: 10, x_expand: true })

    this._statusDot = new St.Widget({
      style_class: 'pad2ps-net-dot',
      y_align: Clutter.ActorAlign.CENTER,
    })
    this._statusLabel = makeTextLabel({
      text: 'Verificando a conexão…',
      heading: true,
      ellipsize: true,
    })
    this._statusLabel.x_expand = true
    this._statusLabel.x_align = Clutter.ActorAlign.START

    this._statusDot.y_align = Clutter.ActorAlign.CENTER
    header.add_child(this._statusDot)
    header.add_child(this._statusLabel)
    header.add_child(this._makeTabs())

    plainItem(this._menu, header)
  }

  /** Seletor segmentado discreto: Teste | Histórico. */
  _makeTabs() {
    const box = layout({ style_class: 'pad2ps-net-tabs', spacing: 2 })
    this._tabButtons = {}

    for (const [id, label] of [
      ['test', 'Teste'],
      ['history', 'Histórico'],
    ]) {
      const text = makeTextLabel({ text: label })
      const button = new St.Button({
        style_class: 'pad2ps-net-tab',
        child: text,
        reactive: true,
        can_focus: true,
        track_hover: true,
      })
      button.connect('clicked', () => this._setTab(id))
      this._tabButtons[id] = button
      box.add_child(button)
    }

    return box
  }

  _setTab(id) {
    this._tab = id === 'history' ? 'history' : 'test'

    for (const [key, button] of Object.entries(this._tabButtons ?? {})) {
      if (key === this._tab) button.add_style_class_name('pad2ps-net-tab-active')
      else button.remove_style_class_name('pad2ps-net-tab-active')
    }

    if (this._testPage) this._testPage.visible = this._tab === 'test'
    if (this._historyPage) this._historyPage.visible = this._tab === 'history'

    if (this._tab === 'history') this._renderHistory()
    else this._renderTest()
  }

  /* --------------------------------------------------------- aba Teste */

  _buildTestPage() {
    const page = this._testPage

    /* Bloco central: botão circular + as duas velocidades. */
    const main = layout({ spacing: 14, x_expand: true, vertical: false })
    main.add_child(this._makeStartButton())

    const speeds = layout({ spacing: 10, x_expand: true })
    this._downBlock = this._makeSpeedBlock('↓', 'DOWNLOAD', accents().down)
    this._upBlock = this._makeSpeedBlock('↑', 'UPLOAD', accents().up)
    speeds.add_child(this._downBlock.box)
    speeds.add_child(this._upBlock.box)
    main.add_child(speeds)

    const mainBox = layout({ vertical: true, spacing: 4, x_expand: true })
    mainBox.add_child(main)
    // Uma única linha de status: em repouso o último teste e o jitter, durante
    // o teste a fase atual. Antes havia duas linhas dizendo a mesma hora.
    this._noteLabel = makeTextLabel({ text: '', dim: true, ellipsize: true })
    mainBox.add_child(this._noteLabel)
    page.add_child(mainBox)

    /* Linha dos três pings. */
    const pings = layout({ spacing: 6, x_expand: true })
    this._pingIdle = this._makePingChip('⇄', 'Ocioso', accents().idle,
      'Latência medida sem nenhuma carga na conexão. É o tempo de ida e volta do seu provedor até o servidor de teste.')
    this._pingDownload = this._makePingChip('↓', 'Download', accents().down,
      'Latência medida enquanto o download estava cheio. Se for muito maior que o ping ocioso, sua internet sofre de bufferbloat: tudo trava quando alguém baixa um arquivo.')
    this._pingUpload = this._makePingChip('↑', 'Upload', accents().up,
      'Latência medida enquanto o upload estava cheio. É o que a sua câmera sente quando você envia vídeo em uma chamada.')

    pings.add_child(this._pingIdle.box)
    pings.add_child(this._pingDownload.box)
    pings.add_child(this._pingUpload.box)
    page.add_child(pings)

    /* Cards de uso. */
    const cardsTitle = makeTextLabel({ text: 'O que dá para fazer com essa internet', dim: true })
    cardsTitle.add_style_class_name('pad2ps-net-cards-title')
    const cardsBox = layout({ spacing: 6, x_expand: true })
    this._cards = {}
    for (const [key, label, icon, hint] of [
      ['browse', 'Navegar', 'web-browser-symbolic', 'Abas, vídeos leves e downloads do dia a dia.'],
      ['gaming', 'Jogar', 'input-gaming-symbolic', 'Jogos online: o que mais pesa é o ping e o jitter.'],
      ['streaming', 'Assistir', 'video-display-symbolic', 'Streaming em HD e 4K: o que mais pesa é o download.'],
      ['videoCall', 'Chamada', 'camera-video-symbolic', 'Chamadas de vídeo: o que mais pesa é o upload e a latência.'],
    ]) {
      const card = this._makeQualityCard(label, icon, hint)
      this._cards[key] = card
      cardsBox.add_child(card.box)
    }

    const cardsWrap = layout({ vertical: true, spacing: 6, x_expand: true })
    cardsWrap.add_child(cardsTitle)
    cardsWrap.add_child(cardsBox)
    page.add_child(cardsWrap)

    /* Sanfona técnica. */
    this._makeDetails(page)
  }

  _makeStartButton() {
    const size = RING_SIZE
    const box = new St.Widget({
      style_class: 'pad2ps-net-ring',
      layout_manager: new Clutter.BinLayout(),
      width: size,
      height: size,
      y_align: Clutter.ActorAlign.CENTER,
    })

    this._ring = new St.DrawingArea({ width: size, height: size })
    this._ring.connect('repaint', () => this._drawGauge())
    box.add_child(this._ring)

    this._ringLabel = new St.Label({
      text: 'INICIAR',
      x_align: Clutter.ActorAlign.CENTER,
      y_align: Clutter.ActorAlign.CENTER,
      style_class: 'pad2ps-net-ring-label',
    })
    // O BinLayout não limita a largura, mas o Label tenta caber na alocação:
    // sem isto "RETESTAR" vira "RETEST…" dentro do anel.
    this._ringLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE
    box.add_child(this._ringLabel)

    this._startButton = new St.Button({
      style_class: 'pad2ps-net-start',
      child: box,
      reactive: true,
      can_focus: true,
      track_hover: true,
    })
    this._startButton.accessible_name = 'Iniciar teste de velocidade'
    this._startButton.connect('clicked', () => this._onStartClicked())
    this._startButton.connect('enter-event', () => {
      this._hoverStart = true
      this._syncStartLabel()
      return Clutter.EVENT_PROPAGATE
    })
    this._startButton.connect('leave-event', () => {
      this._hoverStart = false
      this._syncStartLabel()
      return Clutter.EVENT_PROPAGATE
    })

    return this._startButton
  }

  _makeSpeedBlock(arrow, title, accent) {
    const box = layout({ vertical: true, spacing: 0, x_expand: true, style_class: 'pad2ps-net-speed' })

    const label = makeTextLabel({ text: `${arrow} ${title}` })
    label.add_style_class_name('pad2ps-net-speed-title')
    label.set_style(`color: ${accent};`)

    const value = new St.Label({ text: '—' })
    value.add_style_class_name('pad2ps-net-value')
    value.set_style(`color: ${accent};`)

    // "Mbps" e o selo da escala ("1000+") na mesma linha: o selo só aparece
    // quando o número passa do fim do arco, então não polui o repouso.
    const unitRow = layout({ spacing: 4, x_expand: true })
    const unit = makeTextLabel({ text: 'Mbps', dim: true })
    const cap = makeTextLabel({ text: '', dim: true })
    cap.add_style_class_name('pad2ps-net-cap')
    unitRow.add_child(unit)
    unitRow.add_child(cap)

    box.add_child(label)
    box.add_child(value)
    box.add_child(unitRow)

    return { box, value, label, unit, cap, accent, title, mbps: 0, size: 24 }
  }

  /**
   * Velocidade no bloco grande, com fonte e selo adaptados ao valor.
   *
   * 10G na mesma fonte de 24 px estoura a coluna: acima de 10 Gbps a fonte cai
   * para 20 px e, acima de 100 Gbps, para 17 px. Acima de 1000 Mbps o selo diz
   * até onde a escala foi (1000+, 2000+).
   */
  _setSpeedValue(block, mbps) {
    if (!block) return

    const numeric = Number(mbps)
    if (!Number.isFinite(numeric) || numeric <= 0) {
      block.mbps = 0
      block.size = 24
      block.value.text = '—'
      block.cap.text = ''
      block.value.set_style(`color: ${block.accent};`)
      return
    }

    block.mbps = numeric
    block.size = valueFontSize(numeric)
    block.value.text = decimal(numeric, numeric >= 1000 ? 0 : 1)
    block.cap.text = gaugeTopLabel(numeric)
    block.value.set_style(
      `color: ${block.accent};${block.size !== 24 ? ` font-size: ${block.size}px;` : ''}`,
    )
  }

  _makePingChip(arrow, title, accent, tooltip) {
    const box = layout({ spacing: 4, style_class: 'pad2ps-net-chip', x_expand: true })

    const symbol = makeTextLabel({ text: arrow })
    symbol.set_style(`color: ${accent};`)
    symbol.add_style_class_name('pad2ps-net-chip-arrow')

    const value = makeTextLabel({ text: '—' })
    value.x_expand = true

    const name = makeTextLabel({ text: 'ms', dim: true })

    box.add_child(symbol)
    box.add_child(value)
    box.add_child(name)
    box.tooltip_text = tooltip

    return { box, value, arrow: symbol }
  }

  _makeQualityCard(label, icon, hint) {
    const box = layout({
      vertical: true,
      spacing: 3,
      x_expand: true,
      style_class: 'pad2ps-net-card',
    })

    const top = layout({ spacing: 5, x_expand: true })
    const glyph = new St.Icon({
      icon_name: icon,
      icon_size: 14,
      y_align: Clutter.ActorAlign.CENTER,
      style_class: 'system-status-icon',
    })
    const title = makeTextLabel({ text: label })
    title.add_style_class_name('pad2ps-net-card-title')
    title.x_expand = true
    top.add_child(glyph)
    top.add_child(title)

    const pct = new St.Label({ text: '—' })
    pct.add_style_class_name('pad2ps-net-card-pct')

    // A trilha ocupa a largura do cartão (o box estica no eixo cruzado), então
    // o preenchimento vem da largura ALOCADA. Com uma constante em px o verde
    // parava em ~75%: o cartão é mais largo que a constante, a trilha cinza
    // esticava até a borda e o preenchimento não.
    const track = new St.Widget({
      style_class: 'pad2ps-net-bar',
      height: 4,
      x_expand: true,
      x_align: Clutter.ActorAlign.FILL,
      y_align: Clutter.ActorAlign.CENTER,
    })
    const fill = new St.Widget({
      style_class: 'pad2ps-net-bar-fill',
      height: 4,
      width: 0,
      x_align: Clutter.ActorAlign.START,
      y_align: Clutter.ActorAlign.FILL,
    })
    track.add_child(fill)

    box.add_child(top)
    box.add_child(pct)
    box.add_child(track)
    box.tooltip_text = hint

    const card = { box, pct, fill, track, label, value: 0 }
    // A largura só existe depois do layout (e muda com o fator de escala):
    // reaplica o preenchimento sempre que ela mudar.
    track.connect('notify::width', () => this._applyCardFill(card))

    return card
  }

  /* --------------------------------------------------- detalhes técnicos */

  _makeDetails(page) {
    const header = layout({ spacing: 6, x_expand: true })
    const label = makeTextLabel({ text: 'Mais detalhes técnicos' })
    label.x_expand = true
    this._detailsChevron = new St.Icon({
      icon_name: 'pan-down-symbolic',
      icon_size: 12,
      y_align: Clutter.ActorAlign.CENTER,
      style_class: 'system-status-icon',
    })
    header.add_child(label)
    header.add_child(this._detailsChevron)

    this._detailsButton = new St.Button({
      child: header,
      style_class: 'pad2ps-net-disclosure',
      reactive: true,
      can_focus: true,
      track_hover: true,
      x_expand: true,
    })
    this._detailsButton.accessible_name = 'Mostrar ou esconder os detalhes técnicos'
    this._detailsButton.connect('clicked', () => this._toggleDetails())
    page.add_child(this._detailsButton)

    // A sanfona rola por dentro: aberta, o popover passa de 900 px numa tela
    // pequena e o topo sairia da tela. O bloco técnico para em 320 px.
    const content = layout({ vertical: true, spacing: 8, x_expand: true })
    this._detailsContent = content

    const details = new St.ScrollView({
      style_class: 'pad2ps-net-details',
      hscrollbar_policy: St.PolicyType.NEVER,
      vscrollbar_policy: St.PolicyType.AUTOMATIC,
      x_expand: true,
      clip_to_allocation: true,
      child: content,
    })
    details.set_style('max-height: 320px;')
    details.visible = false
    this._detailsBox = details

    /* Tráfego ao vivo. */
    content.add_child(this._sectionLabel('Tráfego ao vivo'))
    this._trafficDown = this._detailRow(content, 'Recebendo')
    this._trafficUp = this._detailRow(content, 'Enviando')
    this._trafficTotal = this._detailRow(content, 'Desde o boot')

    content.add_child(this._sectionLabel('Conexão e rede'))
    this._ifaceRow = this._detailRow(content, 'Interface')
    this._localIpRow = this._detailRow(content, 'IP local')
    this._publicIpRow = this._detailRow(content, 'IP público')
    this._ispRow = this._detailRow(content, 'Provedor')
    this._serverRow = this._detailRow(content, 'Servidor')
    this._jitterRow = this._detailRow(content, 'Jitter')

    this._makeServerSection(content)

    content.add_child(this._sectionLabel('Outras interfaces ativas'))
    this._interfaceSection = layout({ vertical: true, spacing: 2, x_expand: true })
    content.add_child(this._interfaceSection)

    /* Último teste: consumo real e a curva da medição. */
    content.add_child(this._sectionLabel('Último teste'))
    this._dataRow = this._detailRow(content, 'Dados usados')

    this._spark = new St.DrawingArea({ height: 48, x_expand: true })
    this._spark.connect('repaint', () => this._drawSparkline())
    this._spark.tooltip_text =
      'Curva da última medição: ciano no download (esquerda) e roxo no upload (direita).'
    content.add_child(this._spark)

    content.add_child(this._sectionLabel('Diagnóstico rápido'))

    const pingRow = layout({ spacing: 8, x_expand: true })
    this._pingOnlyButton = new St.Button({
      style_class: 'pad2ps-net-action',
      reactive: true,
      can_focus: true,
      track_hover: true,
      child: layout({
        spacing: 6,
        style_class: 'pad2ps-net-action-content',
      }),
    })
    this._pingOnlyButton.get_first_child().add_child(
      this.makeIcon('network-wireless-signal-good-symbolic', { size: 14 }),
    )
    this._pingOnlyLabel = makeTextLabel({ text: 'Testar apenas ping' })
    this._pingOnlyButton.get_first_child().add_child(this._pingOnlyLabel)
    this._pingOnlyButton.connect('clicked', () => this._runPingOnly())
    pingRow.add_child(this._pingOnlyButton)
    this._pingNotice = makeTextLabel({ text: '', dim: true, ellipsize: true })
    this._pingNotice.x_expand = true
    pingRow.add_child(this._pingNotice)
    content.add_child(pingRow)

    this._consumptionNote = makeTextLabel({ text: '', dim: true, wrap: true })
    content.add_child(this._consumptionNote)

    this._footer = makeTextLabel({ text: '', dim: true })
    content.add_child(this._footer)

    page.add_child(details)
    this._renderNotice()
  }

  _sectionLabel(text) {
    const label = makeTextLabel({ text, heading: true })
    label.add_style_class_name('pad2ps-net-section')
    return label
  }

  _detailRow(container, title) {
    const row = layout({ spacing: 8, x_expand: true })
    const label = makeTextLabel({ text: title, dim: true })
    label.x_expand = true

    // Provedor e servidor vêm compridos: ellipsize com o texto inteiro no
    // tooltip, em vez de esticar a linha para fora do popover.
    const value = makeTextLabel({ text: '—', ellipsize: true })
    value.x_align = Clutter.ActorAlign.END
    value.set_style('max-width: 250px;')

    row.add_child(label)
    row.add_child(value)
    container.add_child(row)
    return value
  }

  /** Grava o valor de uma linha técnica e mantém o tooltip completo. */
  _setDetail(label, text) {
    if (!label) return
    label.text = text
    label.tooltip_text = text
  }

  _toggleDetails() {
    this._detailsOpen = !this._detailsOpen
    this._detailsBox.visible = this._detailsOpen
    this._detailsChevron.icon_name = this._detailsOpen
      ? 'pan-up-symbolic'
      : 'pan-down-symbolic'
    if (this._detailsOpen) this._render()
  }

  /* -------------------------------------------------- servidor de teste */

  /**
   * Escolha explícita do destino: Cloudflare (padrão) ou servidor próprio.
   *
   * O motor não troca de servidor pelo menor ping: o teste de internet é
   * sempre contra o Cloudflare até o usuário escolher a LAN aqui.
   */
  _makeServerSection(content) {
    content.add_child(this._sectionLabel('Servidor de teste'))

    const modes = layout({ spacing: 6, x_expand: true })
    this._serverButtons = {}
    for (const [id, label] of [['cloudflare', 'Cloudflare'], ['custom', 'Personalizado / LAN']]) {
      const button = new St.Button({
        style_class: 'pad2ps-net-choice',
        reactive: true,
        can_focus: true,
        track_hover: true,
        x_expand: true,
        child: makeTextLabel({ text: label }),
      })
      button.connect('clicked', () => this._setServerMode(id))
      this._serverButtons[id] = button
      modes.add_child(button)
    }
    content.add_child(modes)

    const urlRow = layout({ spacing: 6, x_expand: true })
    this._serverEntry = new St.Entry({
      style_class: 'pad2ps-net-entry',
      hint_text: 'http://192.168.1.10:3000',
      can_focus: true,
      x_expand: true,
    })
    this._serverEntry.clutter_text.connect('activate', () => this._saveServerUrl())
    this._serverEntry.clutter_text.connect('key-focus-out', () => this._saveServerUrl())

    this._serverCheck = new St.Button({
      style_class: 'pad2ps-net-link',
      reactive: true,
      can_focus: true,
      track_hover: true,
      child: makeTextLabel({ text: 'Verificar' }),
    })
    this._serverCheck.connect('clicked', () => this._checkServer())

    urlRow.add_child(this._serverEntry)
    urlRow.add_child(this._serverCheck)
    this._serverUrlRow = urlRow
    content.add_child(urlRow)

    const streamsRow = layout({ spacing: 6, x_expand: true })
    this._serverStreamsRow = streamsRow
    this._streamsMinus = this._streamButton('−', -1)
    this._streamsLabel = makeTextLabel({ text: '6 conexões', dim: true })
    this._streamsLabel.x_expand = true
    this._streamsLabel.x_align = Clutter.ActorAlign.CENTER
    this._streamsPlus = this._streamButton('+', 1)
    streamsRow.add_child(this._streamsMinus)
    streamsRow.add_child(this._streamsLabel)
    streamsRow.add_child(this._streamsPlus)
    content.add_child(streamsRow)

    this._serverNote = makeTextLabel({ text: '', dim: true, wrap: true })
    content.add_child(this._serverNote)

    this._syncServerUi()
  }

  _streamButton(symbol, delta) {
    const button = new St.Button({
      style_class: 'pad2ps-net-choice',
      reactive: true,
      can_focus: true,
      track_hover: true,
      child: makeTextLabel({ text: symbol }),
    })
    button.connect('clicked', () => {
      const current = this._settings.get_int('netmon-server-streams') || 6
      const value = Math.min(MAX_STREAMS, Math.max(1, current + delta))
      this._settings.set_int('netmon-server-streams', value)
      this._syncServerUi()
      this._renderNotice()
      if (this._menu?.isOpen) this._render()
    })
    return button
  }

  /** Modo, URL, conexões e botão ativo refletem o que está na preferência. */
  _syncServerUi() {
    if (!this._serverEntry) return

    const mode = this._settings.get_string('netmon-server-mode')
    const url = this._settings.get_string('netmon-server-url')
    const streams = Math.min(
      MAX_STREAMS,
      Math.max(1, this._settings.get_int('netmon-server-streams') || 6),
    )

    for (const [id, button] of Object.entries(this._serverButtons ?? {})) {
      if (id === mode) button.add_style_class_name('pad2ps-net-choice-active')
      else button.remove_style_class_name('pad2ps-net-choice-active')
    }

    if (this._serverEntry.text !== url) this._serverEntry.text = url
    this._serverUrlRow.visible = mode === 'custom'
    this._serverStreamsRow.visible = mode === 'custom'
    this._streamsLabel.text = `${streams} ${streams === 1 ? 'conexão' : 'conexões'}`

    if (!this._serverNote.text) {
      this._serverNote.text = mode === 'custom'
        ? 'Lê /downloading e envia para /upload no servidor informado.'
        : 'Destino público padrão. O teste de internet nunca troca sozinho para a LAN.'
    }
  }

  _setServerMode(mode) {
    this._settings.set_string('netmon-server-mode', mode === 'custom' ? 'custom' : 'cloudflare')
    if (this._serverNote) this._serverNote.text = ''
    this._syncServerUi()
    this._renderNotice()
    this._renderConnection()
    if (this._menu?.isOpen) this._render()
  }

  _saveServerUrl() {
    if (!this._serverEntry) return

    const raw = String(this._serverEntry.text ?? '').trim()
    const current = this._settings.get_string('netmon-server-url')
    if (raw === current) return

    if (raw && !parseServerUrl(raw)) {
      this._serverNote.text =
        'Endereço inválido. Use http://IP:porta, como http://192.168.1.10:3000.'
      this._serverNote.set_style(`color: ${accents().bad};`)
      return
    }

    this._serverNote.set_style('')
    this._serverNote.text = ''
    this._settings.set_string('netmon-server-url', raw)
    this._settings.set_string('netmon-server-mode', raw ? 'custom' : 'cloudflare')
    this._syncServerUi()
    this._renderNotice()
    if (this._menu?.isOpen) this._render()
  }

  /** Servidor que o próximo teste vai usar (ou o erro do endereço). */
  _resolveServer() {
    const mode = this._settings.get_string('netmon-server-mode')
    const url = this._settings.get_string('netmon-server-url').trim()
    const streams = this._settings.get_int('netmon-server-streams')

    if (mode === 'custom') {
      if (!parseServerUrl(url)) {
        return {
          server: null,
          error: 'Informe o endereço do servidor em "Mais detalhes técnicos", como http://192.168.1.10:3000.',
        }
      }
      return { server: serverFromSettings({ mode, url, streams }) }
    }

    return { server: serverFromSettings({ mode: 'cloudflare' }) }
  }

  _activeServer() {
    return this._resolveServer().server
  }

  /** "Cloudflare GRU · 5 ms" ou "LAN 192.168.1.10:3000 · 1 ms". */
  _serverSummary() {
    const server = this._activeServer()
    if (!server) return 'endereço não configurado'

    const latency = Math.round(Number(this._serverLatency) || 0)
    const suffix = latency > 0 ? ` · ${latency} ms` : ''

    if (server.id === 'custom') return `LAN ${server.host}${suffix}`

    const place = String(this._meta?.serverLocation ?? '')
    if (!place) return `Cloudflare${suffix}`
    return `${place.startsWith('Cloudflare') ? place : `Cloudflare · ${place}`}${suffix}`
  }

  /** Mede só a latência do destino escolhido e mostra o resultado na sanfona. */
  async _checkServer() {
    if (this._testing || this._pinging) return

    const { server, error } = this._resolveServer()
    if (!server) {
      this._serverNote.text = error
      this._serverNote.set_style(`color: ${accents().bad};`)
      return
    }

    this._serverNote.set_style('')
    this._serverNote.text = 'Medindo a latência do servidor…'
    this._pinging = true

    const engine = new SpeedTestEngine()
    try {
      const result = await engine.pingOnly({ server })
      this._serverLatency = result.pingIdleMs
      this._serverNote.text =
        `${server.id === 'custom'
          ? `LAN ${server.host}`
          : result.meta?.serverLocation || 'Cloudflare'}` +
        ` · ${Math.round(result.pingIdleMs)} ms · jitter ${decimal(result.jitterMs)} ms`
      if (result.meta?.ip) this._meta = result.meta
      this._renderConnection()
      if (this._menu?.isOpen) this._render()
    } catch (err) {
      this._serverNote.text = `Sem resposta — ${err?.message ?? err}`
      this._serverNote.set_style(`color: ${accents().bad};`)
    } finally {
      engine.destroy()
      this._pinging = false
    }
  }

  /* ------------------------------------------------------- aba Histórico */

  _buildHistoryPage() {
    const page = this._historyPage

    this._historySummary = makeTextLabel({ text: 'Nenhum teste salvo', dim: true, wrap: true })
    page.add_child(this._historySummary)

    this._historyList = layout({ vertical: true, spacing: 4, x_expand: true })

    this._historyScroll = new St.ScrollView({
      style_class: 'pad2ps-net-scroll',
      hscrollbar_policy: St.PolicyType.NEVER,
      vscrollbar_policy: St.PolicyType.AUTOMATIC,
      x_expand: true,
      clip_to_allocation: true,
      child: this._historyList,
    })
    this._historyScroll.set_style('max-height: 300px;')
    page.add_child(this._historyScroll)

    const actions = layout({ spacing: 6, x_expand: true })
    this._pdfButton = this._historyAction('document-save-symbolic', 'Exportar PDF', () => this._export('pdf'))
    this._txtButton = this._historyAction('text-x-generic-symbolic', 'Exportar TXT', () => this._export('txt'))
    this._clearButton = this._historyAction('user-trash-symbolic', 'Limpar', () => this._confirmClear())
    actions.add_child(this._pdfButton)
    actions.add_child(this._txtButton)
    actions.add_child(this._clearButton)
    page.add_child(actions)

    this._exportStatus = makeTextLabel({ text: '', dim: true, wrap: true })
    this._exportStatus.visible = false
    page.add_child(this._exportStatus)

    this._exportActions = layout({ spacing: 6, x_expand: true })
    this._exportActions.visible = false
    this._openFolderButton = new St.Button({
      style_class: 'pad2ps-net-link',
      reactive: true,
      can_focus: true,
      track_hover: true,
      child: makeTextLabel({ text: 'Abrir pasta' }),
    })
    this._openFolderButton.connect('clicked', () => this._openExportFolder())
    this._exportActions.add_child(this._openFolderButton)
    page.add_child(this._exportActions)

    this._renderHistory()
  }

  _historyAction(iconName, label, callback) {
    const content = layout({ spacing: 6, style_class: 'pad2ps-net-action-content' })
    content.add_child(this.makeIcon(iconName, { size: 14 }))
    content.add_child(makeTextLabel({ text: label }))

    const button = new St.Button({
      style_class: 'pad2ps-net-action',
      reactive: true,
      can_focus: true,
      track_hover: true,
      x_expand: true,
      child: content,
    })
    button.connect('clicked', () => callback())
    return button
  }

  _renderHistory() {
    if (!this._historyList) return

    this._historyList.destroy_all_children()
    const entries = this._historyEntries ?? []
    const summary = SpeedHistory.summarize(entries)

    if (entries.length === 0) {
      this._historySummary.text = 'Nenhum teste salvo ainda'
      const empty = layout({ vertical: true, spacing: 4, style_class: 'pad2ps-net-empty' })
      empty.add_child(makeTextLabel({ text: 'Rode um teste na aba Teste.', dim: true }))
      empty.add_child(makeTextLabel({
        text: 'Cada teste concluído aparece aqui e pode ser exportado em PDF ou TXT.',
        dim: true,
        wrap: true,
      }))
      this._historyList.add_child(empty)
      this._setHistoryActionsEnabled(false)
      return
    }

    this._setHistoryActionsEnabled(true)
    this._historySummary.text =
      `${summary.count} ${summary.count === 1 ? 'teste' : 'testes'} · ` +
      `média ↓ ${Math.round(summary.download.average)} Mbps · ` +
      `↑ ${Math.round(summary.upload.average)} Mbps\n` +
      `Ping médio ⇄ ${Math.round(summary.ping.average)} ms`

    for (const entry of entries) this._historyList.add_child(this._makeHistoryRow(entry))

    if (this._exportStatus.text) {
      this._exportStatus.visible = true
      this._exportActions.visible = Boolean(this._exportFolder)
    }
  }

  _setHistoryActionsEnabled(enabled) {
    for (const button of [this._pdfButton, this._txtButton, this._clearButton]) {
      if (!button) continue
      button.reactive = enabled
      button.can_focus = enabled
      button.opacity = enabled ? 255 : 120
    }
  }

  _makeHistoryRow(entry) {
    const expanded = this._expanded.has(entry.id)

    const content = layout({ vertical: true, spacing: 2, x_expand: true })
    content.x_align = Clutter.ActorAlign.FILL

    const line = layout({ spacing: 8, x_expand: true })
    const when = makeTextLabel({ text: shortDate(entry.timestamp) })
    when.x_expand = true
    when.x_align = Clutter.ActorAlign.START

    const wifi = entry.connectionType === 'Wi-Fi'
    const typeIcon = this.makeIcon(
      wifi ? 'network-wireless-signal-good-symbolic' : 'network-wired-symbolic',
      { size: 13 },
    )
    typeIcon.tooltip_text = `${entry.connectionType}${entry.networkName ? ` · ${entry.networkName}` : ''}`

    const down = makeTextLabel({ text: `↓ ${decimal(entry.downloadMbps)}` })
    down.set_style(`color: ${accents().down};`)
    const up = makeTextLabel({ text: `↑ ${decimal(entry.uploadMbps)}` })
    up.set_style(`color: ${accents().up};`)
    const ping = makeTextLabel({ text: `${Math.round(entry.pingIdleMs)} ms`, dim: true })

    line.add_child(when)
    line.add_child(typeIcon)
    line.add_child(down)
    line.add_child(up)
    line.add_child(ping)

    // O cabeçalho é o botão que expande; o botão de excluir fica fora dele,
    // senão o clique em excluir também expandiria a linha já apagada.
    const lineButton = new St.Button({
      style_class: 'pad2ps-net-hist-line',
      reactive: true,
      can_focus: true,
      x_expand: true,
      child: line,
    })
    lineButton.connect('clicked', () => {
      if (this._expanded.has(entry.id)) this._expanded.delete(entry.id)
      else this._expanded.add(entry.id)
      this._renderHistory()
    })
    content.add_child(lineButton)

    if (expanded) {
      const details = layout({ vertical: true, spacing: 2, x_expand: true })

      details.add_child(makeTextLabel({
        text:
          `Ping ocioso ${Math.round(entry.pingIdleMs)} ms · ` +
          `download ${Math.round(entry.pingDownloadMs)} ms · ` +
          `upload ${Math.round(entry.pingUploadMs)} ms · ` +
          `jitter ${decimal(entry.jitterMs)} ms`,
        dim: true,
        wrap: true,
      }))

      details.add_child(makeTextLabel({
        text:
          `${entry.isp || 'Provedor não informado'}` +
          `${entry.serverLocation ? ` · ${entry.serverLocation}` : ''}`,
        dim: true,
        wrap: true,
      }))

      // Consumo só aparece onde foi medido: registro antigo não mostra "0 MB".
      if (entry.downloadBytes || entry.uploadBytes) {
        details.add_child(makeTextLabel({
          text:
            `Dados ${formatTotal(entry.downloadBytes)} ↓ · ` +
            `${formatTotal(entry.uploadBytes)} ↑`,
          dim: true,
          wrap: true,
        }))
      }

      // Duas linhas de dois cards: quatro notas numa linha só não cabem em
      // 420 px e o Label cortava "Navegar 10… · Chamada 1…".
      const scoreRows = [
        [['browse', 'Navegar'], ['gaming', 'Jogar']],
        [['streaming', 'Assistir'], ['videoCall', 'Chamada']],
      ]
      for (const pair of scoreRows) {
        const row = layout({ spacing: 8, x_expand: true })
        for (const [key, label] of pair) {
          const value = Number(entry.scores?.[key]) || 0
          const item = makeTextLabel({ text: `${label} ${value}%` })
          item.set_style(`color: ${toneColor(value)};`)
          item.x_expand = true
          row.add_child(item)
        }
        details.add_child(row)
      }

      const actions = layout({ spacing: 6, x_expand: true })
      const remove = new St.Button({
        style_class: 'pad2ps-net-delete',
        reactive: true,
        can_focus: true,
        track_hover: true,
        child: this.makeIcon('user-trash-symbolic', { size: 13 }),
      })
      remove.accessible_name = 'Excluir este teste'
      remove.tooltip_text = 'Excluir este teste do histórico'
      remove.connect('clicked', () => this._removeEntry(entry.id))
      actions.add_child(remove)
      actions.x_align = Clutter.ActorAlign.END
      details.add_child(actions)

      content.add_child(details)
    }

    return content
  }

  _removeEntry(id) {
    this._expanded.delete(id)
    this._historyEntries = this._history.removeSync(id)
    this._renderHistory()
  }

  _confirmClear() {
    if (!this._historyEntries.length) return

    const dialog = new ModalDialog.ModalDialog({ style_class: 'modudock-net-confirm' })

    const content = layout({ vertical: true, spacing: 8, x_expand: true })
    content.add_child(makeTextLabel({ text: 'Limpar todo o histórico?', heading: true }))
    content.add_child(makeTextLabel({
      text:
        'Todos os testes salvos serão apagados. Os arquivos PDF e TXT já ' +
        'exportados continuam no disco.',
      dim: true,
      wrap: true,
    }))
    dialog.contentLayout.add_child(content)

    dialog.setButtons([
      {
        label: 'Cancelar',
        action: () => dialog.close(),
        key: Clutter.KEY_Escape,
      },
      {
        label: 'Limpar',
        action: () => {
          this._historyEntries = this._history.clearSync()
          this._expanded.clear()
          this._lastEntry = null
          this._lastScores = null
          this._renderHistory()
          this._renderTest()
          dialog.close()
        },
        default: true,
      },
    ])

    this._menu?.close()
    dialog.open()
  }

  /* ---------------------------------------------------------- exportação */

  _export(format) {
    const entries = this._historyEntries ?? []
    if (entries.length === 0) {
      this._showExportStatus('Nenhum teste salvo para exportar.')
      return
    }

    const path = reportPath(format)
    this._exportFolder = GLib.path_get_dirname(path)

    try {
      if (format === 'pdf') writePdfReport(path, entries)
      else writeTextReport(path, entries)
    } catch (error) {
      this._showExportStatus(`Não foi possível gerar o ${format.toUpperCase()} — ${error?.message ?? error}`)
      return
    }

    this._showExportStatus(`Salvo em ${path}`)
  }

  _showExportStatus(message) {
    if (!this._exportStatus) return
    this._exportStatus.text = message
    this._exportStatus.visible = true
    this._exportActions.visible = Boolean(this._exportFolder)
  }

  _openExportFolder() {
    if (!this._exportFolder) return
    try {
      Gio.AppInfo.launch_default_for_uri(`file://${this._exportFolder}`, null)
    } catch (error) {
      this._showExportStatus(`A pasta fica em ${this._exportFolder}`)
      console.error(`ModuDock: não foi possível abrir a pasta — ${error}`)
    }
  }

  /* -------------------------------------------------------------- coleta */

  _selectedInterface(stats) {
    const chosen = this._settings.get_string('netmon-interface').trim()
    if (chosen && stats.has(chosen)) return chosen
    if (this._interface && stats.has(this._interface)) return this._interface

    const route = defaultInterface()
    if (route && stats.has(route)) return route

    // Loopback só entra quando escolhido em Preferências: ele nunca é a
    // interface "principal" de quem quer ver o tráfego da internet.
    let busiest = null
    let most = -1
    for (const [name, values] of stats) {
      if (name === 'lo') continue
      const total = values.rx + values.tx
      if (total > most) {
        most = total
        busiest = name
      }
    }
    return busiest
  }

  _sample() {
    const now = GLib.get_monotonic_time() / 1000000
    const stats = readInterfaces()
    const rates = new Map()

    for (const [name, values] of stats) {
      const previous = this._previous.get(name)
      if (previous) {
        const delta = Math.max(0.2, now - previous.time)
        rates.set(name, {
          down: Math.max(0, (values.rx - previous.rx) / delta),
          up: Math.max(0, (values.tx - previous.tx) / delta),
        })
      }
    }

    this._stats = stats
    this._rates = rates
    this._previous = new Map()
    for (const [name, values] of stats)
      this._previous.set(name, { rx: values.rx, tx: values.tx, time: now })

    this._interface = this._selectedInterface(stats)
    this._updateButton()

    const rate = rates.get(this._interface) ?? { down: 0, up: 0 }
    this._downLabel.text = `↓${formatCompact(rate.down, this._unit)}`
    this._upLabel.text = `↑${formatCompact(rate.up, this._unit)}`

    if (this._menu?.isOpen) this._render()
  }

  _render() {
    if (!this._menu) return

    const name = this._interface
    const values = name ? this._stats.get(name) : null
    const rate = this._rates.get(name) ?? { down: 0, up: 0 }

    this._renderConnection()

    if (this._trafficDown) {
      this._setDetail(this._trafficDown, name ? formatRate(rate.down, this._unit) : '—')
      this._setDetail(this._trafficUp, name ? formatRate(rate.up, this._unit) : '—')
      this._setDetail(
        this._trafficTotal,
        values
          ? `${formatTotal(values.rx)} ↓ · ${formatTotal(values.tx)} ↑`
          : '—',
      )
    }

    if (this._ifaceRow) {
      this._setDetail(
        this._ifaceRow,
        name
          ? `${name}${name === defaultInterface() ? ' · rota padrão' : ''}`
          : 'Nenhuma interface com tráfego',
      )
    }

    if (this._localIpRow) {
      if (!this._localIp) this._localIp = localIpv4()
      this._setDetail(this._localIpRow, this._localIp || '—')
    }

    const meta = this._meta
    this._setDetail(this._publicIpRow, meta?.ip || '—')
    this._setDetail(this._ispRow, meta?.isp || '—')
    this._setDetail(this._serverRow, this._serverSummary())
    this._setDetail(
      this._jitterRow,
      this._lastEntry ? `${decimal(this._lastEntry.jitterMs)} ms` : '—',
    )

    if (this._detailsOpen) this._renderInterfaces()

    this._renderTest()
    this._renderNotice()

    const time = GLib.DateTime.new_now_local().format('%H:%M:%S')
    if (this._footer) this._footer.text = `Atualizado às ${time}`
  }

  _renderConnection() {
    if (!this._statusLabel) return

    const connection = this._connection
    if (!this._interface) {
      this._statusDot.set_style(`background-color: ${accents().bad};`)
      this._statusLabel.text = 'Sem conexão'
      this._statusLabel.tooltip_text = ''
      return
    }

    if (!connection || connection.interfaceName !== this._interface)
      this._refreshConnection()

    const type = connection?.type ?? 'Cabo'
    const name = connection?.networkName ?? ''
    const icon = type === 'Wi-Fi'
      ? 'network-wireless-signal-good-symbolic'
      : 'network-wired-symbolic'

    // Cabo mostra o provedor do /meta ("Cabo · N-Multimidia"); Wi-Fi mostra o
    // SSID. Com servidor personalizado o cabeçalho avisa "Cabo · LAN", para
    // ninguém confundir a medição da rede local com a da internet.
    const server = this._activeServer()
    const lan = server?.id === 'custom'

    this._statusDot.set_style(`background-color: ${accents().good};`)
    this._statusLabel.text = lan ? `${type} · LAN` : connectionTitle(connection, this._meta)
    this._statusLabel.tooltip_text =
      `${this._interface}${name ? ` · ${name}` : ''}` +
      `${lan ? ` · servidor LAN ${server.host}` : ''}` +
      `${this._meta?.serverLocation ? ` · ${this._meta.serverLocation}` : ''}`
    if (this._icon) this._icon.icon_name = icon
  }

  _refreshConnection() {
    const interfaceName = this._interface
    if (!interfaceName || this._connectionLoading) return

    const recent = GLib.get_monotonic_time() / 1000000 - this._connectionAt
    if (this._connection?.interfaceName === interfaceName && recent < CONNECTION_TTL_SECONDS)
      return

    this._connectionLoading = true

    const wifi = GLib.file_test(
      `/sys/class/net/${interfaceName}/wireless`,
      GLib.FileTest.EXISTS,
    )

    const readName = async () => {
      if (wifi) {
        const output = await runCommand(['nmcli', '-t', '-f', 'ACTIVE,SSID', 'dev', 'wifi'])
        const line = output
          .split('\n')
          .map((item) => item.trim())
          .find((item) => item.startsWith('yes:'))
        return line ? line.slice(4).replaceAll('\\:', ':') : ''
      }

      const output = await runCommand([
        'nmcli', '-t', '-f', 'GENERAL.CONNECTION', 'dev', 'show', interfaceName,
      ])
      const value = output.split('\n')[0].split(':').slice(1).join(':').trim()
      return value === '--' ? '' : value
    }

    readName()
      .catch(() => '')
      .then((networkName) => {
        this._connection = {
          interfaceName,
          type: wifi ? 'Wi-Fi' : 'Cabo',
          networkName,
        }
        this._connectionAt = GLib.get_monotonic_time() / 1000000
        this._connectionLoading = false
        if (this._menu?.isOpen) this._renderConnection()
      })
  }

  _renderInterfaces() {
    if (!this._interfaceSection) return
    this._interfaceSection.destroy_all_children()

    const others = [...this._stats.entries()]
      .filter(([name]) => name !== this._interface && name !== 'lo')
      .sort((a, b) => b[1].rx + b[1].tx - (a[1].rx + a[1].tx))
      .slice(0, 6)

    if (others.length === 0) {
      const item = layout({ spacing: 8, x_expand: true })
      item.add_child(makeTextLabel({
        text: this._stats.size ? 'Nenhuma outra interface com tráfego' : 'Nenhuma interface lida',
        dim: true,
      }))
      this._interfaceSection.add_child(item)
      return
    }

    for (const [name, values] of others) {
      const rate = this._rates.get(name) ?? { down: 0, up: 0 }
      const row = layout({ spacing: 8, x_expand: true })

      const label = makeTextLabel({ text: name, ellipsize: true })
      label.x_expand = true

      const down = makeTextLabel({ text: `↓${formatCompact(rate.down, this._unit)}`, dim: true })
      down.x_align = Clutter.ActorAlign.END
      const up = makeTextLabel({ text: `↑${formatCompact(rate.up, this._unit)}`, dim: true })
      up.x_align = Clutter.ActorAlign.END
      const total = makeTextLabel({ text: formatTotal(values.rx + values.tx), dim: true })
      total.set_style('min-width: 64px;')
      total.x_align = Clutter.ActorAlign.END

      row.add_child(label)
      row.add_child(down)
      row.add_child(up)
      row.add_child(total)
      this._interfaceSection.add_child(row)
    }

    if (this._stats.has('lo')) {
      const lo = this._stats.get('lo')
      const row = layout({ spacing: 8, x_expand: true })
      const label = makeTextLabel({ text: 'lo (loopback)', dim: true })
      label.x_expand = true
      const total = makeTextLabel({ text: formatTotal(lo.rx + lo.tx), dim: true })
      total.x_align = Clutter.ActorAlign.END
      row.add_child(label)
      row.add_child(total)
      this._interfaceSection.add_child(row)
    }
  }

  /* --------------------------------------------------------------- teste */

  onMenuOpen() {
    this._render()
    this._loadMeta()
    this._refreshConnection()
    if (this._lastEntry) this._renderTest()
    if (this._tab === 'history') this._renderHistory()
  }

  _loadMeta() {
    const recent = GLib.get_monotonic_time() / 1000000 - this._metaAt
    if (this._metaLoading || (this._meta && recent < META_TTL_SECONDS)) return

    this._metaLoading = true
    fetchMetadata()
      .then((meta) => {
        if (!meta?.ip) return
        this._meta = meta
        this._metaAt = GLib.get_monotonic_time() / 1000000
      })
      .catch(() => {
        // sem metadados o popover continua útil
      })
      .finally(() => {
        this._metaLoading = false
        if (this._menu?.isOpen) this._render()
      })
  }

  _useLatestEntry(entry) {
    this._lastEntry = entry
    this._lastScores = scoreSpeed(entry)
  }

  /** Reaplica as cores de acento quando o sistema troca claro/escuro. */
  _applyAccents() {
    const palette = accents()

    if (this._downBlock) {
      this._downBlock.accent = palette.down
      this._downBlock.label.set_style(`color: ${palette.down};`)
      this._setSpeedValue(this._downBlock, this._downBlock.mbps)
    }
    if (this._upBlock) {
      this._upBlock.accent = palette.up
      this._upBlock.label.set_style(`color: ${palette.up};`)
      this._setSpeedValue(this._upBlock, this._upBlock.mbps)
    }

    this._pingIdle?.arrow.set_style(`color: ${palette.idle};`)
    this._pingDownload?.arrow.set_style(`color: ${palette.down};`)
    this._pingUpload?.arrow.set_style(`color: ${palette.up};`)
    this._spark?.queue_repaint()
    this._renderTest()
    this._renderConnection()
  }

  /** Dados usados na última medição + repintura da curva. */
  _renderLastTest() {
    if (this._dataRow) {
      const entry = this._lastEntry
      const down = Number(entry?.downloadBytes) || 0
      const up = Number(entry?.uploadBytes) || 0
      this._setDetail(
        this._dataRow,
        !entry ? '—' : down || up ? `${formatTotal(down)} ↓ · ${formatTotal(up)} ↑` : 'não medido',
      )
    }
    if (!this._testing) this._spark?.queue_repaint()
  }

  _onStartClicked() {
    if (this._testing) {
      this._cancelTest()
      return
    }
    this._runTest()
  }

  _cancelTest() {
    this._engine?.cancel()
  }

  _syncStartLabel() {
    if (!this._ringLabel) return

    if (this._testing) {
      const phase = {
        ping: 'Ping',
        download: 'Download',
        upload: 'Upload',
      }[this._phase] ?? 'Testando'
      this._ringLabel.text = this._hoverStart ? 'Cancelar' : phase
      this._startButton.accessible_name = 'Cancelar o teste de velocidade'
      return
    }

    this._ringLabel.text = this._lastEntry ? 'RETESTAR' : 'INICIAR'
    this._startButton.accessible_name = 'Iniciar teste de velocidade'
  }

  /**
   * Velocímetro em Cairo dentro do botão.
   *
   * O arco de dentro é a escala não linear (0 · 1 · 10 · 100 · 500 · 1000+),
   * com marcas nas âncoras e um ponto no fim do traço. O progresso do teste
   * saiu daqui: virou o anel fino externo, que não se confunde com a agulha.
   * Nenhuma imagem, nenhum SVG: só traços e a matemática de netGauge.js.
   */
  _drawGauge() {
    if (!this._ring) return

    const cr = this._ring.get_context()
    const [width, height] = this._ring.get_surface_size()
    if (width <= 0 || height <= 0) return

    const centerX = width / 2
    const centerY = height / 2
    // 13 px de folga: 7 para o traço do arco, 6 para o anel externo.
    const radius = Math.min(width, height) / 2 - 13
    if (radius <= 4) return
    const [red, green, blue] = this._ringColor()

    cr.setLineCap(cairo.LineCap.ROUND)

    // Trilha da escala.
    cr.setLineWidth(7)
    cr.setSourceRGBA(0.5, 0.5, 0.5, 0.22)
    cr.arc(centerX, centerY, radius, GAUGE_START_ANGLE, GAUGE_START_ANGLE + GAUGE_SWEEP)
    cr.stroke()

    // Marcas das âncoras (0, 1, 10, 100, 500, 1000).
    cr.setLineWidth(1.4)
    cr.setSourceRGBA(0.5, 0.5, 0.5, 0.5)
    for (const tick of GAUGE_SCALE) {
      const angle = GAUGE_START_ANGLE + GAUGE_SWEEP * tick.fraction
      const inner = radius - 7
      const outer = radius - 3
      cr.moveTo(centerX + Math.cos(angle) * inner, centerY + Math.sin(angle) * inner)
      cr.lineTo(centerX + Math.cos(angle) * outer, centerY + Math.sin(angle) * outer)
      cr.stroke()
    }

    // Valor atual (posição não linear).
    const fraction = gaugeFraction(this._gaugeShown)
    if (fraction > 0.004) {
      const end = GAUGE_START_ANGLE + GAUGE_SWEEP * fraction
      cr.setLineWidth(7)
      cr.setSourceRGBA(red, green, blue, 0.95)
      cr.arc(centerX, centerY, radius, GAUGE_START_ANGLE, end)
      cr.stroke()

      cr.setSourceRGBA(red, green, blue, 1)
      cr.arc(centerX + Math.cos(end) * radius, centerY + Math.sin(end) * radius, 4, 0, Math.PI * 2)
      cr.fill()
    }

    // Anel fino externo: progresso do teste, em cima do círculo completo.
    const ringRadius = radius + 7
    cr.setLineWidth(2)
    cr.setSourceRGBA(0.5, 0.5, 0.5, 0.18)
    cr.arc(centerX, centerY, ringRadius, 0, Math.PI * 2)
    cr.stroke()

    const progress = this._testProgress()
    if (progress > 0) {
      cr.setSourceRGBA(red, green, blue, this._testing ? 0.9 : 0.32)
      cr.arc(
        centerX,
        centerY,
        ringRadius,
        -Math.PI / 2,
        -Math.PI / 2 + Math.PI * 2 * progress,
      )
      cr.stroke()
    }
  }

  /** Cor do arco: âmbar no ping, ciano no download, roxo no upload. */
  _ringColor() {
    const palette = accents()
    const hex = this._testing
      ? { ping: palette.idle, download: palette.down, upload: palette.up }[this._phase]
      : palette.down
    return hexColor(hex ?? palette.down)
  }

  /** Progresso do teste no anel externo (0 a 1; em repouso, cheio e discreto). */
  _testProgress() {
    if (!this._testing) return 1

    const base = { ping: 0, download: 0.12, upload: 0.62 }[this._phase] ?? 0
    const span = { ping: 0.12, download: 0.5, upload: 0.38 }[this._phase] ?? 0.12
    return Math.min(1, base + span * Math.max(0, Math.min(1, this._fraction)))
  }

  /** Novo alvo da agulha; quem manda durante o retorno ao zero é o retorno. */
  _setGaugeTarget(mbps, { animate = true } = {}) {
    this._gaugeTarget = Math.max(0, Number(mbps) || 0)
    if (this._gaugeReturning) return

    this._stopGaugeTimer()
    if (!animate) {
      this._gaugeShown = this._gaugeTarget
      this._ring?.queue_repaint()
      return
    }
    this._animateGauge(this._gaugeTarget, 180)
  }

  /** Suaviza o número ao vivo: 180 ms, para não piscar a cada amostra. */
  _animateGauge(target, durationMs) {
    const from = this._gaugeShown
    if (Math.abs(target - from) < 0.05) {
      this._gaugeShown = target
      this._ring?.queue_repaint()
      return
    }

    const started = GLib.get_monotonic_time()
    this._gaugeTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
      const t = Math.min(1, (GLib.get_monotonic_time() - started) / (durationMs * 1000))
      this._gaugeShown = from + (target - from) * easeOutCubic(t)
      this._ring?.queue_repaint()
      if (t >= 1) {
        this._gaugeShown = target
        this._gaugeTimer = 0
        return GLib.SOURCE_REMOVE
      }
      return GLib.SOURCE_CONTINUE
    })
  }

  _stopGaugeTimer() {
    if (!this._gaugeTimer) return
    GLib.source_remove(this._gaugeTimer)
    this._gaugeTimer = 0
  }

  /**
   * Retorno ao zero em ~700 ms (easeOutQuint).
   *
   * Acontece entre Download → Upload e ao concluir; é rápido de propósito,
   * para não segurar o começo da etapa seguinte. O alvo que chegou durante a
   * animação fica guardado e sobe quando a agulha chega ao zero.
   */
  _startGaugeReturn(durationMs = 700) {
    this._stopGaugeTimer()
    const from = this._gaugeShown

    if (from < 0.5) {
      this._gaugeShown = 0
      this._ring?.queue_repaint()
      return
    }

    const started = GLib.get_monotonic_time()
    this._gaugeReturning = true
    this._gaugeTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
      const t = Math.min(1, (GLib.get_monotonic_time() - started) / (durationMs * 1000))
      this._gaugeShown = from * (1 - easeOutQuint(t))
      this._ring?.queue_repaint()
      if (t >= 1) {
        this._gaugeShown = 0
        this._gaugeTimer = 0
        this._gaugeReturning = false
        if (this._gaugeTarget > 0) this._setGaugeTarget(this._gaugeTarget)
        return GLib.SOURCE_REMOVE
      }
      return GLib.SOURCE_CONTINUE
    })
  }

  /** Curva da última medição, em Cairo, dentro da sanfona. */
  _drawSparkline() {
    if (!this._spark) return

    const cr = this._spark.get_context()
    const [width, height] = this._spark.get_surface_size()
    if (width <= 0 || height <= 0) return

    const baseline = height - 1.5
    cr.setLineWidth(1)
    cr.setSourceRGBA(0.5, 0.5, 0.5, 0.25)
    cr.moveTo(0, baseline)
    cr.lineTo(width, baseline)
    cr.stroke()

    const download = this._series?.download ?? []
    const upload = this._series?.upload ?? []
    if (download.length < 2 && upload.length < 2) return

    const peak = Math.max(1, ...download.map((point) => point.mbps), ...upload.map((point) => point.mbps))
    const padding = 3
    const palette = accents()

    const curve = (points, from, to, hex) => {
      if (points.length < 2) return
      const [red, green, blue] = hexColor(hex)
      cr.setSourceRGBA(red, green, blue, 0.95)
      cr.setLineWidth(1.6)
      cr.setLineJoin(cairo.LineJoin.ROUND)
      cr.setLineCap(cairo.LineCap.ROUND)
      points.forEach((point, index) => {
        const x = from + ((to - from) * index) / (points.length - 1)
        const y = baseline - (Math.min(point.mbps, peak) / peak) * (height - padding * 2)
        if (index === 0) cr.moveTo(x, y)
        else cr.lineTo(x, y)
      })
      cr.stroke()
    }

    const middle = width / 2
    curve(download, padding, middle - 3, palette.down)
    curve(upload, middle + 3, width - padding, palette.up)
  }

  _setPhase(phase, fraction) {
    const changed = phase !== this._phase
    this._phase = phase
    this._fraction = Math.max(0, Math.min(1, Number(fraction) || 0))
    this._syncStartLabel()
    this._ring?.queue_repaint()

    if (this._testing && changed) {
      this._notice = {
        ping: 'Medindo o ping ocioso e o jitter…',
        download: 'Medindo o download e o ping sob carga…',
        upload: 'Medindo o upload e o ping sob carga…',
      }[phase] ?? ''
      this._renderNotice()

      // Agulha volta ao zero em ~700 ms no começo e na virada para o upload;
      // a nova etapa entra por cima, sem esperar a animação terminar.
      if (phase === 'ping' || phase === 'upload') this._startGaugeReturn()
      if (phase === 'download' || phase === 'upload') this._series[phase] = []
    }
  }

  async _runTest() {
    if (this._testing) return

    if (!this._interface) {
      this._notice = 'Sem conexão: conecte o cabo ou o Wi-Fi e tente de novo.'
      this._renderNotice()
      return
    }

    // Destino explícito: modo personalizado com endereço inválido para aqui em
    // vez de cair calado no Cloudflare e entregar um número de outra rede.
    const { server, error } = this._resolveServer()
    if (!server) {
      this._noticeSticky = true
      this._notice = error
      this._renderNotice()
      return
    }

    this._testing = true
    this._noticeSticky = false
    this._notice = ''
    this._series = { download: [], upload: [] }
    this._renderNotice()
    this._syncStartLabel()
    this._startButton.reactive = true

    this._engine = new SpeedTestEngine()
    this._setPhase('ping', 0)

    const sizeMB = Math.min(5, Math.max(1, this._settings.get_int('netmon-test-size') || 5))
    const startedAt = new Date()

    try {
      const result = await this._engine.run({
        sizeMB,
        server,
        onPhase: (phase, fraction) => this._setPhase(phase, fraction),
        onProgress: (phase, mbps) => {
          // Zero no começo da etapa é o contador ainda sem janela de 1 s:
          // manter o último número é melhor que piscar um travessão.
          if (mbps > 0) {
            this._setSpeedValue(phase === 'upload' ? this._upBlock : this._downBlock, mbps)
            this._setGaugeTarget(mbps)
          }
          this._setPhase(phase, this._fraction)
        },
      })

      const scored = scoreSpeed(result)
      const connection = this._connection ?? {}
      const entry = sanitizeEntry({
        id: makeTestId(startedAt),
        timestamp: isoNow(startedAt),
        connectionType: connection.type === 'Wi-Fi' ? 'Wi-Fi' : 'Cabo',
        interfaceName: this._interface ?? '',
        networkName: connection.networkName ?? '',
        isp: result.meta?.isp ?? '',
        publicIp: result.meta?.ip ?? '',
        serverLocation: result.server?.id === 'custom'
          ? `LAN ${result.server.host}`
          : result.meta?.serverLocation ?? '',
        downloadMbps: result.downloadMbps,
        uploadMbps: result.uploadMbps,
        pingIdleMs: result.pingIdleMs,
        pingDownloadMs: result.pingDownloadMs,
        pingUploadMs: result.pingUploadMs,
        jitterMs: result.jitterMs,
        downloadBytes: result.downloadBytes,
        uploadBytes: result.uploadBytes,
        scores: scored.scores,
      })

      if (entry) {
        this._historyEntries = this._history.addSync(entry)
        this._lastEntry = entry
        this._lastScores = scored
        this._expanded.delete(entry.id)
        // A linha de status é montada em _renderTest, para não duplicar a hora.
      }

      if (result.meta?.ip) this._meta = result.meta
      this._series = result.series ?? { download: [], upload: [] }
      this._serverLatency = result.pingIdleMs
      this._syncServerUi()
      this._renderTest()
      if (this._tab === 'history') this._renderHistory()
    } catch (error) {
      this._noticeSticky = true
      if (error instanceof CancelledError) {
        this._notice = 'Teste cancelado. Nada foi salvo no histórico.'
      } else {
        this._notice =
          `Não foi possível completar o teste — ${error?.message ?? error}`
      }
      this._renderNotice()
    } finally {
      this._testing = false
      this._phase = ''
      this._fraction = 0
      this._engine?.destroy()
      this._engine = null
      this._syncStartLabel()
      // Ao concluir a agulha desce até o zero e sobe de novo até o resultado:
      // sem isso ela salta do upload para o download de uma vez.
      this._startGaugeReturn()
      this._renderTest()
    }
  }

  async _runPingOnly() {
    if (this._testing || this._pinging) return

    this._pinging = true
    this._pingOnlyButton.reactive = false
    this._pingOnlyLabel.text = 'Medindo ping…'
    this._pingNotice.text = 'Amostras curtas, sem gastar MB de download.'

    const { server } = this._resolveServer()
    const engine = new SpeedTestEngine()
    try {
      const result = await engine.pingOnly({ server })
      this._pingIdle.value.text = `${Math.round(result.pingIdleMs)}`
      this._setDetail(this._jitterRow, `${decimal(result.jitterMs)} ms`)
      this._pingNotice.text =
        `${Math.round(result.pingIdleMs)} ms · jitter ${decimal(result.jitterMs)} ms`
    } catch (error) {
      this._pingNotice.text =
        `Falhou — ${error?.message ?? error}`
    } finally {
      engine.destroy()
      this._pinging = false
      this._pingOnlyButton.reactive = true
      this._pingOnlyLabel.text = 'Testar apenas ping'
    }
  }

  _renderTest() {
    if (!this._downBlock) return

    // Durante o teste os números grandes são a leitura ao vivo do motor:
    // a amostra de tráfego a cada segundo não pode sobrescrevê-los.
    if (this._testing) {
      this._syncStartLabel()
      this._ring?.queue_repaint()
      return
    }

    const entry = this._lastEntry
    this._setSpeedValue(this._downBlock, entry ? entry.downloadMbps : 0)
    this._setSpeedValue(this._upBlock, entry ? entry.uploadMbps : 0)
    this._setGaugeTarget(entry ? entry.downloadMbps : 0)
    this._renderLastTest()

    if (entry) {
      this._pingIdle.value.text = `${Math.round(entry.pingIdleMs)}`
      this._pingDownload.value.text = `${Math.round(entry.pingDownloadMs)}`
      this._pingUpload.value.text = `${Math.round(entry.pingUploadMs)}`

      const time = shortDate(entry.timestamp).split(' ').pop()
      if (!this._noticeSticky) {
        this._notice = `Último teste às ${time} · Jitter ${decimal(entry.jitterMs)} ms`
        this._renderNotice()
      }
    } else {
      this._pingIdle.value.text = '—'
      this._pingDownload.value.text = '—'
      this._pingUpload.value.text = '—'
      if (!this._noticeSticky) {
        this._notice = 'Nenhum teste ainda · toque em INICIAR'
        this._renderNotice()
      }
    }

    const scored = this._lastScores
    for (const [key, card] of Object.entries(this._cards ?? {})) {
      if (!entry || !scored) {
        card.pct.text = '—'
        card.pct.set_style('color: inherit;')
        card.value = 0
        this._applyCardFill(card)
        continue
      }

      const value = Math.max(0, Math.min(100, Number(scored.scores?.[key]) || 0))
      card.pct.text = `${value}%`
      card.pct.set_style(`color: ${toneColor(value)};`)
      card.value = value
      this._applyCardFill(card)
      card.fill.set_style(`background-color: ${toneColor(value)};`)
      card.box.tooltip_text = `${scored.reasons?.[key] ?? ''}`
    }

    this._syncStartLabel()
    this._ring?.queue_repaint()
  }

  /**
   * Preenchimento da barra em relação à trilha real: 100% = trilha inteira,
   * 50% = metade, 0% = nada. Usa a largura alocada da trilha (px lógicos),
   * então o fator de escala do monitor não muda a proporção.
   */
  _applyCardFill(card) {
    const width = Math.max(0, Math.round(card.track.get_width?.() ?? 0))
    const value = Math.max(0, Math.min(100, Number(card.value) || 0))
    if (!width || value <= 0) {
      card.fill.width = 0
      return
    }
    card.fill.width = Math.max(1, Math.round((width * value) / 100))
  }

  _renderNotice() {
    if (this._noteLabel) this._noteLabel.text = this._notice

    if (this._consumptionNote) {
      const chunkMB = Math.min(5, Math.max(1, this._settings.get_int('netmon-test-size') || 5))
      const server = this._activeServer()
      const lan = server?.id === 'custom'
      const streams = lan
        ? Math.min(MAX_STREAMS, Math.max(1, this._settings.get_int('netmon-server-streams') || 6))
        : 5

      this._consumptionNote.text =
        `O teste mede 7 s em cada sentido com ${streams} conexões ao mesmo tempo, em ` +
        (lan ? 'fluxo contínuo' : `blocos de ${chunkMB} MB`) +
        ` pelo ${lan ? `servidor LAN ${server.host}` : 'speed.cloudflare.com'}. ` +
        '"Testar apenas ping" gasta menos de 100 kB.'
    }
  }
}
