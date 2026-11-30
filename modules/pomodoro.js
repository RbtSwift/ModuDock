/*
 * Pad2PS Dock (Beta) — Módulo 10: Pomodoro e cronômetro.
 *
 * Contador compacto na barra, abas de foco/pausa e cronômetro livre no popover,
 * ciclos do dia em GSettings, alerta sonoro (canberra) e notificação nativa.
 */

import Clutter from 'gi://Clutter'
import GLib from 'gi://GLib'
import St from 'gi://St'

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { BaseModule, formatDuration, makeTextLabel,
  layout,
} from './baseModule.js'

const MODES = {
  focus: { label: 'Foco', setting: 'pomodoro-focus' },
  short: { label: 'Pausa Curta', setting: 'pomodoro-short-break' },
  long: { label: 'Pausa Longa', setting: 'pomodoro-long-break' },
}

export class PomodoroModule extends BaseModule {
  static get moduleId() {
    return 'pomodoro'
  }

  enable() {
    this._mode = 'focus'
    this._remaining = 0
    this._running = false
    this._deadline = 0
    this._stopwatch = false
    this._stopwatchSeconds = 0
    this._tickId = 0

    this._buildButton()
    this._buildMenu()
    this.attachButton(this._button)

    this._reset()
  }

  /* --------------------------------------------------------------- barra */

  _buildButton() {
    const box = this.makePanelBox({ spacing: 4 })
    this._icon = this.makeIcon('alarm-symbolic')
    this._label = makeTextLabel({ text: '' })
    this._label.visible = false
    box.add_child(this._icon)
    box.add_child(this._label)

    this._button = this.makePanelButton(box)
    this._button.connect('clicked', () => this._menu.toggle())
  }

  _buildMenu() {
    const { menu, manager } = this.makeMenu(this._button, { width: 340 })
    this._menu = menu
    this._menuManager = manager

    // Os quatro modos não cabem numa linha só no popover: os rótulos eram
    // cortados em "Paus...". Ficam dois por linha.
    this._modeBox = layout({ x_expand: true, spacing: 4 })
    this._modeSecondRow = layout({ x_expand: true, spacing: 4 })
    this._modeRows = layout({ vertical: true, x_expand: true, spacing: 4 })
    this._modeRows.add_child(this._modeBox)
    this._modeRows.add_child(this._modeSecondRow)
    const modeItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    modeItem.add_child(this._modeRows)
    menu.addMenuItem(modeItem)

    this._modeButtons = new Map()
    for (const [mode, info] of Object.entries(MODES)) {
      const button = new St.Button({
        style_class: 'button',
        child: makeTextLabel({ text: info.label }),
        can_focus: true,
      })
      button.connect('clicked', () => this._selectMode(mode))
      this._modeButtons.set(mode, button)
      const row = mode === 'long' ? this._modeSecondRow : this._modeBox
      row.add_child(button)
    }

    const stopwatchButton = new St.Button({
      style_class: 'button',
      child: makeTextLabel({ text: 'Cronômetro' }),
      can_focus: true,
    })
    stopwatchButton.connect('clicked', () => this._selectStopwatch())
    this._modeSecondRow.add_child(stopwatchButton)

    this._timeLabel = makeTextLabel({ text: '25:00', heading: true })
    this._timeLabel.x_align = Clutter.ActorAlign.CENTER
    const timeItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    timeItem.add_child(this._timeLabel)
    menu.addMenuItem(timeItem)

    this._cyclesLabel = makeTextLabel({ text: 'Ciclos hoje: 0', dim: true })
    this._cyclesLabel.x_align = Clutter.ActorAlign.CENTER
    const cyclesItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    cyclesItem.add_child(this._cyclesLabel)
    menu.addMenuItem(cyclesItem)

    const controls = layout({ x_expand: true, spacing: 6 })

    this._startButton = new St.Button({
      style_class: 'button',
      child: makeTextLabel({ text: 'Iniciar' }),
      x_expand: true,
      can_focus: true,
    })
    this._startButton.connect('clicked', () => this._toggle())
    controls.add_child(this._startButton)

    this._resetButton = new St.Button({
      style_class: 'button',
      child: makeTextLabel({ text: 'Resetar' }),
      x_expand: true,
      can_focus: true,
    })
    this._resetButton.connect('clicked', () => this._reset())
    controls.add_child(this._resetButton)

    const controlsItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    controlsItem.add_child(controls)
    menu.addMenuItem(controlsItem)
  }

  /* -------------------------------------------------------------- estado */

  _modeDuration(mode) {
    return this._settings.get_int(MODES[mode]?.setting ?? 'pomodoro-focus') * 60
  }

  _selectMode(mode) {
    this._stopwatch = false
    this._mode = mode
    this._reset()
  }

  _selectStopwatch() {
    this._stopwatch = true
    this._running = false
    this._stopwatchSeconds = 0
    this._stopTicking()
    this._updateLabels()
    this._updateModeButtons()
  }

  _reset() {
    this._running = false
    this._stopTicking()
    this._remaining = this._modeDuration(this._mode)
    this._deadline = 0
    this._updateLabels()
    this._updateModeButtons()
  }

  _toggle() {
    if (this._running) {
      this._pause()
      return
    }

    this._running = true
    this._startTicking()

    if (this._stopwatch) {
      this._deadline = GLib.get_monotonic_time() / 1000000 + this._stopwatchSeconds
    } else {
      this._deadline = GLib.get_monotonic_time() / 1000000 + this._remaining
    }

    this._updateLabels()
  }

  _pause() {
    this._running = false
    this._stopTicking()

    const now = GLib.get_monotonic_time() / 1000000
    if (this._stopwatch) this._stopwatchSeconds = Math.max(0, this._deadline - now)
    else this._remaining = Math.max(0, this._deadline - now)

    this._updateLabels()
  }

  _startTicking() {
    this._stopTicking()
    this._tickId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
      const now = GLib.get_monotonic_time() / 1000000
      const left = this._deadline - now

      if (left <= 0) {
        if (this._stopwatch) {
          this._stopwatchSeconds = 0
          this._running = false
          this._stopTicking()
        } else {
          this._complete()
        }
        this._updateLabels()
        return GLib.SOURCE_REMOVE
      }

      this._updateLabels()
      return GLib.SOURCE_CONTINUE
    })
    this._timers.add(this._tickId)
  }

  _stopTicking() {
    if (!this._tickId) return
    this._timers.delete(this._tickId)
    GLib.source_remove(this._tickId)
    this._tickId = 0
  }

  _complete() {
    this._running = false
    this._stopTicking()

    if (this._mode === 'focus') {
      const cycles = this._settings.get_int('pomodoro-cycles') + 1
      this._settings.set_int('pomodoro-cycles', cycles)
    }

    if (this._settings.get_boolean('pomodoro-play-sound'))
      GLib.spawn_command_line_async('canberra-gtk-play -i complete 2>/dev/null || true')

    this.notify(
      'Pad2PS Dock (Beta)',
      this._mode === 'focus' ? 'Foco concluído. Hora da pausa!' : 'Pausa concluída. Bora focar!',
    )

    this._remaining = this._modeDuration(this._mode)
    this._cyclesLabel.text = `Ciclos hoje: ${this._settings.get_int('pomodoro-cycles')}`
  }

  _updateLabels() {
    let seconds
    if (this._stopwatch) {
      seconds = this._running
        ? Math.max(0, this._deadline - GLib.get_monotonic_time() / 1000000)
        : this._stopwatchSeconds
    } else {
      seconds = this._running
        ? Math.max(0, this._deadline - GLib.get_monotonic_time() / 1000000)
        : this._remaining
    }

    const text = formatDuration(seconds)
    this._timeLabel.text = text
    this._label.text = this._running ? text : ''
    this._label.visible = this._running
    this._icon.icon_name = this._running ? 'alarm-symbolic' : 'alarm-symbolic'
    this._startButton.child.text = this._running ? 'Pausar' : 'Iniciar'
    this._cyclesLabel.text = `Ciclos hoje: ${this._settings.get_int('pomodoro-cycles')}`
    this._timeLabel.text = text
  }

  _updateModeButtons() {
    for (const [mode, button] of this._modeButtons) {
      const active = !this._stopwatch && mode === this._mode
      button.set_style(active ? 'font-weight: bold;' : null)
      button.opacity = active ? 255 : 170
    }
  }

  destroy() {
    this._stopTicking()
    super.destroy()
  }
}
