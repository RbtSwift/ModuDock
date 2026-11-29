/*
 * Pad2PS Dock (Beta Zorin) — Player de música: traçado do progresso da pílula.
 *
 * Só Cairo, sem St, para o desenho poder ser testado fora do Shell. O caminho
 * começa no topo central e segue no sentido horário (como no MusicPillSlider do
 * Dhruva): a linha colorida cresce pelo contorno arredondado conforme a faixa.
 *
 * O comprimento de cada trecho é medido do jeito que ele é desenhado: somar
 * esses trechos é o perímetro de verdade do contorno. (Antes a reta de cima era
 * contada duas vezes e um trecho entrava negativo, então o anel fechava antes
 * do fim da música — em uma pílula de 200x40, com ~86% da faixa.)
 */

import cairo from 'gi://cairo'

/**
 * Contorno da pílula, na ordem em que é desenhado.
 * @returns {{steps: Array<object>, length: number}}
 */
export function pillProgressOutline(width, height, stroke = 2) {
  const half = Math.max(0, stroke) / 2
  const left = half
  const top = half
  const right = Math.max(left, width - half)
  const bottom = Math.max(top, height - half)
  const radius = Math.max(2, Math.min((bottom - top) / 2, (right - left) / 2))
  const midX = width / 2
  const quarter = (Math.PI / 2) * radius

  const steps = [
    { kind: 'line', from: [midX, top], to: [right - radius, top] },
    { kind: 'arc', center: [right - radius, top + radius], start: -Math.PI / 2, radius },
    { kind: 'line', from: [right, top + radius], to: [right, bottom - radius] },
    { kind: 'arc', center: [right - radius, bottom - radius], start: 0, radius },
    { kind: 'line', from: [right - radius, bottom], to: [left + radius, bottom] },
    { kind: 'arc', center: [left + radius, bottom - radius], start: Math.PI / 2, radius },
    { kind: 'line', from: [left, bottom - radius], to: [left, top + radius] },
    { kind: 'arc', center: [left + radius, top + radius], start: Math.PI, radius },
    { kind: 'line', from: [left + radius, top], to: [midX, top] },
  ]

  for (const step of steps) {
    if (step.kind === 'arc') {
      step.length = quarter
      continue
    }
    const [x1, y1] = step.from
    const [x2, y2] = step.to
    step.length = Math.hypot(x2 - x1, y2 - y1)
  }

  const length = steps.reduce((total, step) => total + step.length, 0)
  return { steps, length }
}

/** Limpa o canvas e desenha a parte já tocada do contorno. */
export function strokePillProgress(cr, width, height, ratio, color, stroke = 2) {
  cr.setOperator(cairo.Operator.CLEAR)
  cr.paint()
  cr.setOperator(cairo.Operator.OVER)

  const filled = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0))
  if (filled <= 0.001 || width < 6 || height < 6) return

  const { steps, length } = pillProgressOutline(width, height, stroke)
  if (length <= 0) return

  let remaining = length * filled

  cr.setLineWidth(stroke)
  cr.setLineCap(cairo.LineCap.ROUND)
  cr.setSourceRGBA(color.r, color.g, color.b, 0.92)

  const [startX, startY] = steps[0].from
  cr.moveTo(startX, startY)

  for (const step of steps) {
    if (remaining <= 0) break

    const drawn = Math.min(remaining, step.length)
    if (drawn <= 0) continue

    if (step.kind === 'line') {
      const [x1, y1] = step.from
      const [x2, y2] = step.to
      const t = drawn / step.length
      cr.lineTo(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t)
    } else {
      const [cx, cy] = step.center
      cr.arc(cx, cy, step.radius, step.start, step.start + drawn / step.radius)
    }

    remaining -= drawn
  }

  cr.stroke()
}
