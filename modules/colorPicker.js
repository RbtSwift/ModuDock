/*
 * ModuDock — Módulo 14: Conta-Gotas & Régua de Tela.
 *
 * Inspirado no color-picker (histórico de cores na barra) e no eyedropper
 * (lupa do sistema e cópia rápida), sem código de nenhum dos dois. O
 * conta-gotas usa o seletor nativo do GNOME Shell pelo D-Bus
 * (`org.gnome.Shell.Screenshot.PickColor`) — é o mesmo de "Capturar cor" da
 * interface de captura de tela, com lupa e Esc para cancelar — então a cor sai
 * exata, sem depender de screenshot salvo em disco. A régua é um overlay
 * transparente sobre o monitor principal: clique e arraste para medir, com as
 * medidas em pixels no próprio overlay.
 */

import cairo from 'gi://cairo'

import Clutter from 'gi://Clutter'
import Gio from 'gi://Gio'
import St from 'gi://St'

import * as Main from 'resource:///org/gnome/shell/ui/main.js'
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { BaseModule, layout, makeTextLabel } from './baseModule.js'

const HISTORY_LIMIT = 12
const SCREENSHOT_BUS = 'org.gnome.Shell.Screenshot'
const SCREENSHOT_PATH = '/org/gnome/Shell/Screenshot'

/* --------------------------------------------------------------- cores */

function clampByte(value) {
  return Math.max(0, Math.min(255, Math.round(Number(value) || 0)))
}

function hexToRgb(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? '').trim())
  if (!match) return null

  const value = match[1]
  return {
    r: parseInt(value.slice(0, 2), 16) / 255,
    g: parseInt(value.slice(2, 4), 16) / 255,
    b: parseInt(value.slice(4, 6), 16) / 255,
  }
}

function toHex(color) {
  return `#${[color.r, color.g, color.b]
    .map((value) => clampByte(value * 255).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()}`
}

function toRgbText(color) {
  return `rgb(${clampByte(color.r * 255)}, ${clampByte(color.g * 255)}, ${clampByte(color.b * 255)})`
}

function toHslText(color) {
  const r = color.r
  const g = color.g
  const b = color.b
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const lightness = (max + min) / 2
  const delta = max - min

  let hue = 0
  let saturation = 0

  if (delta > 0.0001) {
    saturation = delta / (1 - Math.abs(2 * lightness - 1))
    if (max === r) hue = ((g - b) / delta) % 6
    else if (max === g) hue = (b - r) / delta + 2
    else hue = (r - g) / delta + 4
    hue *= 60
    if (hue < 0) hue += 360
  }

  return `hsl(${Math.round(hue)}, ${Math.round(saturation * 100)}%, ${Math.round(lightness * 100)}%)`
}

function formatColor(color, format) {
  if (format === 'rgb') return toRgbText(color)
  if (format === 'hsl') return toHslText(color)
  return toHex(color)
}

/**
 * Lê a resposta do PickColor em qualquer das formas que o Shell já usou:
 * a{sv} com "color" (r, g, b entre 0 e 1) ou uma string "rgb(...)".
 */
function parsePickColor(reply) {
  let unpacked
  try {
    unpacked = reply.deepUnpack()
  } catch {
    return null
  }

  const dict = Array.isArray(unpacked) ? unpacked[0] : unpacked
  if (!dict || typeof dict !== 'object') return null

  let value = dict.color ?? Object.values(dict)[0]
  if (value && typeof value.deepUnpack === 'function') value = value.deepUnpack()
  if (Array.isArray(value) && value.length === 1) value = value[0]

  if (typeof value === 'string') {
    const rgb = /rgb\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i.exec(value)
    if (rgb) {
      return {
        r: clampByte(rgb[1]) / 255,
        g: clampByte(rgb[2]) / 255,
        b: clampByte(rgb[3]) / 255,
      }
    }
    return hexToRgb(value)
  }

  if (Array.isArray(value) && value.length >= 3) {
    const numbers = value.slice(0, 3).map((item) => Number(item))
    if (numbers.some((item) => !Number.isFinite(item))) return null
    const scale = numbers.some((item) => item > 1) ? 255 : 1
    return {
      r: numbers[0] / scale,
      g: numbers[1] / scale,
      b: numbers[2] / scale,
    }
  }

  return null
}

/* --------------------------------------------------------------- régua */

/*
 * Overlay de medição. As cores do traço são fixas de propósito: a régua é
 * desenhada sobre qualquer conteúdo da tela, então precisa de contraste
 * próprio (linha branca com contorno escuro), como a interface de captura do
 * próprio Shell.
 */
export class ScreenRuler {
  constructor(monitor) {
    this._monitor = monitor
    this._overlay = null
    this._area = null
    this._label = null
    this._hint = null
    this._start = null
    this._current = null
    this._cursor = null
    this._dragging = false
    this._onClose = null
  }

  get isOpen() {
    return !!this._overlay
  }

  open(onClose) {
    if (this._overlay) return

    this._onClose = onClose
    const { x, y, width, height } = this._monitor

    this._overlay = new St.Widget({
      x,
      y,
      width,
      height,
      reactive: true,
      style: 'background-color: rgba(0, 0, 0, 0.18);',
    })

    this._area = new St.DrawingArea({
      x: 0,
      y: 0,
      width,
      height,
      reactive: true,
      can_focus: true,
    })
    this._area.connect('repaint', () => this._draw())
    this._area.connect('button-press-event', (_area, event) => this._press(event))
    this._area.connect('motion-event', (_area, event) => this._motion(event))
    this._area.connect('button-release-event', (_area, event) => this._release(event))
    this._area.connect('key-press-event', (_area, event) => this._key(event))

    this._label = makeTextLabel({ text: '' })
    this._label.set_style(
      'background-color: rgba(0, 0, 0, 0.78); color: #ffffff; ' +
        'border-radius: 6px; padding: 4px 10px; font-weight: bold;',
    )
    this._label.hide()

    this._hint = makeTextLabel({
      text: 'Clique e arraste para medir · Esc ou botão direito fecha',
    })
    this._hint.set_style(
      'background-color: rgba(0, 0, 0, 0.78); color: #ffffff; ' +
        'border-radius: 6px; padding: 4px 10px;',
    )
    this._hint.set_position(16, 16)

    this._overlay.add_child(this._area)
    this._overlay.add_child(this._label)
    this._overlay.add_child(this._hint)
    Main.uiGroup.add_child(this._overlay)

    global.stage.set_key_focus(this._area)
    this._area.queue_repaint()
  }

  close() {
    if (!this._overlay) return

    this._overlay.destroy()
    this._overlay = null
    this._area = null
    this._label = null
    this._hint = null
    this._start = null
    this._current = null
    this._cursor = null
    this._dragging = false

    const callback = this._onClose
    this._onClose = null
    callback?.()
  }

  _point(event) {
    const [x, y] = event.get_coords()
    return [x - this._monitor.x, y - this._monitor.y]
  }

  _press(event) {
    if (event.get_button() !== 1) {
      this.close()
      return Clutter.EVENT_STOP
    }

    this._cursor = this._point(event)
    this._start = this._cursor
    this._current = this._cursor
    this._dragging = true
    this._label.hide()
    this._hint.text = 'Solte para medir · Esc cancela'
    this._area.queue_repaint()
    return Clutter.EVENT_STOP
  }

  _motion(event) {
    this._cursor = this._point(event)

    if (this._dragging) {
      this._current = this._cursor
      this._updateLabel()
    }

    this._area.queue_repaint()
    return Clutter.EVENT_PROPAGATE
  }

  _release(event) {
    if (!this._dragging) return Clutter.EVENT_PROPAGATE

    this._dragging = false
    this._current = this._point(event)
    this._cursor = this._current
    const measurement = this._measurement()

    if (measurement.distance < 3) {
      this._start = null
      this._current = null
      this._label.hide()
      this._hint.text = 'Clique e arraste para medir · Esc ou botão direito fecha'
    } else {
      this._updateLabel()
      this._hint.text = 'Clique para medir de novo · Esc ou botão direito fecha'
    }

    this._area.queue_repaint()
    return Clutter.EVENT_STOP
  }

  _key(event) {
    if (event.get_key_symbol() === Clutter.KEY_Escape) {
      this.close()
      return Clutter.EVENT_STOP
    }
    return Clutter.EVENT_PROPAGATE
  }

  _measurement() {
    if (!this._start || !this._current) return { dx: 0, dy: 0, distance: 0 }

    const dx = Math.round(this._current[0] - this._start[0])
    const dy = Math.round(this._current[1] - this._start[1])
    return { dx, dy, distance: Math.round(Math.hypot(dx, dy)) }
  }

  _updateLabel() {
    if (!this._label || !this._current) return

    const { dx, dy, distance } = this._measurement()
    this._label.text = Math.abs(dx) === 0 && Math.abs(dy) === 0
      ? ''
      : `${Math.abs(dx) > 0 ? `${Math.abs(dx)} × ` : ''}${Math.abs(dy)} px · ${distance} px`

    if (!this._label.text) {
      this._label.hide()
      return
    }

    const [width, height] = this._area.get_surface_size()
    const [x, y] = this._current
    this._label.show()
    this._label.set_position(
      Math.max(8, Math.min(x + 14, width - 240)),
      Math.max(8, Math.min(y + 14, height - 40)),
    )
  }

  _draw() {
    if (!this._area) return

    const cr = this._area.get_context()
    if (!cr) return

    const [width, height] = this._area.get_surface_size()
    cr.setOperator(cairo.Operator.CLEAR)
    cr.paint()
    cr.setOperator(cairo.Operator.OVER)

    const point = this._cursor ?? this._current ?? this._start
    if (!point) {
      cr.$dispose()
      return
    }

    // Cruz do cursor, atravessando a tela inteira.
    cr.setLineWidth(1)
    cr.setSourceRGBA(1, 1, 1, 0.5)
    cr.moveTo(point[0] + 0.5, 0)
    cr.lineTo(point[0] + 0.5, height)
    cr.moveTo(0, point[1] + 0.5)
    cr.lineTo(width, point[1] + 0.5)
    cr.stroke()

    if (this._start) {
      const [x1, y1] = this._start
      const [x2, y2] = this._current ?? this._start

      // Guias horizontais/verticais até o destino.
      cr.setLineWidth(1)
      cr.setSourceRGBA(1, 1, 1, 0.45)
      cr.moveTo(x1, y1)
      cr.lineTo(x2, y1)
      cr.lineTo(x2, y2)
      cr.stroke()

      // Linha principal: contorno escuro e traço branco por cima.
      cr.setLineWidth(4)
      cr.setSourceRGBA(0, 0, 0, 0.55)
      cr.moveTo(x1, y1)
      cr.lineTo(x2, y2)
      cr.stroke()

      cr.setLineWidth(2)
      cr.setSourceRGBA(1, 1, 1, 0.95)
      cr.moveTo(x1, y1)
      cr.lineTo(x2, y2)
      cr.stroke()

      for (const [px, py] of [[x1, y1], [x2, y2]]) {
        cr.arc(px, py, 3, 0, Math.PI * 2)
        cr.setSourceRGBA(1, 1, 1, 0.95)
        cr.fill()
      }
    }

    cr.$dispose()
  }
}

/* --------------------------------------------------------------- módulo */

export class ColorPickerModule extends BaseModule {
  static get moduleId() {
    return 'colorpicker'
  }

  enable() {
    this._current = null
    this._picking = false
    this._ruler = null

    this._buildButton()
    this._buildMenu()
    this.attachButton(this._button)

    this._settings.connectObject(
      'changed::colorpicker-format', () => {
        if (this._menu?.isOpen) {
          this._renderCurrent()
          this._renderHistory()
        }
      },
      this,
    )
    this._settings.connectObject(
      'changed::colorpicker-history', () => {
        if (this._menu?.isOpen) this._renderHistory()
      },
      this,
    )
  }

  destroy() {
    this._ruler?.close()
    this._ruler = null

    try {
      this._settings.disconnectObject(this)
    } catch {
      // o schema pode já ter sido descarregado no teardown da Shell
    }
    super.destroy()
  }

  /* --------------------------------------------------------------- barra */

  _buildButton() {
    const box = this.makePanelBox({ spacing: 4 })
    this._icon = this.makeIcon('applications-graphics-symbolic')
    box.add_child(this._icon)

    this._button = this.makePanelButton(box)
    this._button.connect('clicked', () => this.toggleMenu())
    this._button.accessible_name = 'Conta-gotas de cor e régua de tela'
  }

  /* ------------------------------------------------------------- popover */

  _buildMenu() {
    const { menu, manager } = this.makeMenu(this._button, { width: 340 })
    this._menu = menu
    this._menuManager = manager

    this.addTextItem(menu, 'Conta-gotas de cor', { heading: true, dim: false })

    this._pickItem = this.addActionItem(
      menu,
      'edit-find-symbolic',
      'Pegar cor da tela',
      () => this._pick(),
    )

    const current = layout({ x_expand: true, spacing: 8 })
    this._swatch = new St.Widget({
      style: 'background-color: rgba(127, 127, 127, 0.35); border-radius: 4px; ' +
        'border: 1px solid rgba(0, 0, 0, 0.25);',
    })
    this._swatch.set_size(24, 24)
    this._swatch.y_align = Clutter.ActorAlign.CENTER

    this._valueLabel = makeTextLabel({ text: 'Nenhuma cor ainda', dim: true })
    this._valueLabel.x_expand = true

    this._copyButton = new St.Button({
      style_class: 'icon-button',
      can_focus: true,
      child: this.makeIcon('edit-copy-symbolic', { size: 16 }),
      visible: false,
    })
    this._copyButton.accessible_name = 'Copiar cor'
    this._copyButton.connect('clicked', () => this._copyCurrent())

    current.add_child(this._swatch)
    current.add_child(this._valueLabel)
    current.add_child(this._copyButton)

    const currentItem = new PopupMenu.PopupBaseMenuItem({
      reactive: false,
      can_focus: false,
    })
    currentItem.add_child(current)
    menu.addMenuItem(currentItem)

    this.addTextItem(menu, 'Cores recentes', { heading: true, dim: false })
    this._historyBox = layout({ vertical: true, x_expand: true, spacing: 4 })

    const historyItem = new PopupMenu.PopupBaseMenuItem({
      reactive: false,
      can_focus: false,
    })
    historyItem.add_child(this._historyBox)
    menu.addMenuItem(historyItem)

    this._clearItem = this.addActionItem(
      menu,
      'edit-clear-symbolic',
      'Limpar histórico',
      () => {
        this._settings.set_strv('colorpicker-history', [])
        this._renderHistory()
      },
    )

    this.addTextItem(menu, 'Régua de tela', { heading: true, dim: false })

    this.addActionItem(
      menu,
      'select-rectangular-symbolic',
      'Medir na tela',
      () => this._openRuler(),
    )

    this.addTextItem(
      menu,
      'A régua cobre o monitor principal: clique e arraste para medir; ' +
        'Esc ou botão direito fecha. O conta-gotas usa o seletor nativo do ' +
        'GNOME (Esc cancela) e copia a cor no formato escolhido.',
      { dim: true, wrap: true },
    )
  }

  /* ------------------------------------------------------------- desenho */

  _renderCurrent() {
    if (!this._swatch) return

    if (!this._current) {
      this._swatch.set_style(
        'background-color: rgba(127, 127, 127, 0.35); border-radius: 4px; ' +
          'border: 1px solid rgba(0, 0, 0, 0.25);',
      )
      this._valueLabel.text = 'Nenhuma cor ainda'
      this._valueLabel.opacity = 178
      this._copyButton.visible = false
      return
    }

    const format = this._settings.get_string('colorpicker-format')
    const hex = toHex(this._current)
    this._swatch.set_style(
      `background-color: ${hex}; border-radius: 4px; ` +
        'border: 1px solid rgba(0, 0, 0, 0.25);',
    )
    this._valueLabel.text = formatColor(this._current, format)
    this._valueLabel.opacity = 255
    this._copyButton.visible = true
  }

  _renderHistory() {
    if (!this._historyBox) return

    this._historyBox.destroy_all_children()

    const history = this._settings.get_strv('colorpicker-history')
    this._clearItem.visible = history.length > 0

    if (history.length === 0) {
      this._historyBox.add_child(
        makeTextLabel({
          text: 'As cores pegas aparecem aqui para copiar de novo.',
          dim: true,
          wrap: true,
        }),
      )
      return
    }

    const format = this._settings.get_string('colorpicker-format')

    let row = null
    history.forEach((hex, index) => {
      if (index % 3 === 0) {
        row = layout({ x_expand: true, spacing: 4 })
        this._historyBox.add_child(row)
      }

      const color = hexToRgb(hex)
      if (!color) return

      const content = layout({ spacing: 6 })
      const swatch = new St.Widget({
        style: `background-color: ${hex}; border-radius: 3px; ` +
          'border: 1px solid rgba(0, 0, 0, 0.25);',
      })
      swatch.set_size(14, 14)
      swatch.y_align = Clutter.ActorAlign.CENTER
      content.add_child(swatch)
      content.add_child(makeTextLabel({ text: hex }))

      const button = new St.Button({
        style_class: 'button',
        can_focus: true,
        x_expand: true,
        child: content,
      })
      button.accessible_name = `Copiar ${formatColor(color, format)}`
      button.connect('clicked', () => {
        this.copyToClipboard(formatColor(color, format))
        this._current = color
        this._renderCurrent()
        this.notify('Cor copiada', formatColor(color, format))
      })

      row?.add_child(button)
    })
  }

  _copyCurrent() {
    if (!this._current) return

    const text = formatColor(
      this._current,
      this._settings.get_string('colorpicker-format'),
    )
    this.copyToClipboard(text)
    this.notify('Cor copiada', text)
  }

  onMenuOpen() {
    this._renderCurrent()
    this._renderHistory()
  }

  /* ----------------------------------------------------------- conta-gotas */

  async _pick() {
    if (this._picking) return

    this._picking = true
    this._pickItem.reactive = false
    this._pickItem.label.text = 'Clique na tela…'

    const result = await this.attempt(() => this._callPickColor())

    this._picking = false
    this._pickItem.reactive = true
    this._pickItem.label.text = 'Pegar cor da tela'

    if (!result.ok) {
      this.notify(
        'Não foi possível pegar a cor',
        `${result.error?.message ?? result.error}`,
        'dialog-error-symbolic',
      )
      return
    }

    const color = parsePickColor(result.value)
    if (!color) {
      this.notify(
        'Cor não reconhecida',
        'O Shell respondeu num formato que este módulo não entendeu.',
        'dialog-error-symbolic',
      )
      return
    }

    this._current = color

    const hex = toHex(color)
    const history = this._settings
      .get_strv('colorpicker-history')
      .filter((item) => item.toUpperCase() !== hex)
    history.unshift(hex)
    this._settings.set_strv(
      'colorpicker-history',
      history.slice(0, HISTORY_LIMIT),
    )

    const text = formatColor(
      color,
      this._settings.get_string('colorpicker-format'),
    )
    if (this._settings.get_boolean('colorpicker-copy-auto'))
      this.copyToClipboard(text)

    this._renderCurrent()
    this._renderHistory()
    this.notify('Cor copiada', `${hex} · ${text}`)
  }

  /** Chama o seletor nativo do Shell; resolve com a resposta crua do D-Bus. */
  _callPickColor() {
    return new Promise((resolve, reject) => {
      Gio.DBus.session.call(
        SCREENSHOT_BUS,
        SCREENSHOT_PATH,
        SCREENSHOT_BUS,
        'PickColor',
        null,
        null,
        Gio.DBusCallFlags.NONE,
        -1,
        this.cancellable,
        (bus, result) => {
          try {
            resolve(bus.call_finish(result))
          } catch (error) {
            reject(error)
          }
        },
      )
    })
  }

  /* --------------------------------------------------------------- régua */

  _openRuler() {
    this._menu?.close()

    if (this._ruler?.isOpen) return

    const monitor = Main.layoutManager.primaryMonitor
    if (!monitor) {
      this.notify(
        'Sem monitor',
        'Não foi possível identificar a tela para medir.',
        'dialog-error-symbolic',
      )
      return
    }

    this._ruler = new ScreenRuler(monitor)
    this._ruler.open(() => {
      this._ruler = null
    })
  }
}
