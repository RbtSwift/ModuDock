/*
 * Pad2PS Dock (Beta Zorin) — Player de música: progresso em volta da pílula.
 *
 * St não sabe desenhar um contorno parcial, então a barra é um St.DrawingArea
 * transparente por cima da pílula. O traçado em si mora em musicProgressPath.js
 * (Cairo puro, testável fora do Shell). Por não ser reativo, o ator deixa todos
 * os cliques passarem para os botões embaixo.
 */

import St from 'gi://St'

import { strokePillProgress } from './musicProgressPath.js'

const STROKE = 2

export class PillProgress {
  /** @param {number} stroke largura da linha, em pixels */
  constructor(stroke = STROKE) {
    this._stroke = stroke
    this._ratio = 0
    this._color = { r: 0.6, g: 0.6, b: 0.6 }

    this.actor = new St.DrawingArea({
      reactive: false,
      can_focus: false,
      x_expand: true,
      y_expand: true,
    })
    this.actor.connect('repaint', () => this._draw())
  }

  setProgress(ratio) {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0))
    if (Math.abs(clamped - this._ratio) < 0.001) return
    this._ratio = clamped
    this.actor.queue_repaint()
  }

  /** @param {{r: number, g: number, b: number}} color canais em 0..1 */
  setColor(color) {
    if (!color) return
    this._color = color
    this.actor.queue_repaint()
  }

  reset() {
    this._ratio = 0
    this.actor.queue_repaint()
  }

  _draw() {
    const cr = this.actor.get_context()
    if (!cr) return

    const [width, height] = this.actor.get_surface_size()
    strokePillProgress(cr, width, height, this._ratio, this._color, this._stroke)
    cr.$dispose()
  }
}
