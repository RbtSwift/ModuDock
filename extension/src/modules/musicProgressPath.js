/*
 * Pad2PS Dock (Beta) — Player de música: traçado do progresso da pílula.
 *
 * Só Cairo, sem St, para o desenho poder ser testado fora do Shell. O caminho
 * começa no topo central e segue no sentido horário (como no MusicPillSlider do
 * Dhruva): a linha colorida cresce pelo contorno arredondado conforme a faixa.
 */

import cairo from 'gi://cairo'

/** Limpa o canvas e desenha a parte já tocada do contorno. */
export function strokePillProgress(cr, width, height, ratio, color, stroke = 2) {
  cr.setOperator(cairo.Operator.CLEAR)
  cr.paint()
  cr.setOperator(cairo.Operator.OVER)

  const filled = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0))
  if (filled <= 0.001 || width < 6 || height < 6) return

  const half = stroke / 2
  const left = half
  const top = half
  const right = width - half
  const bottom = height - half
  const radius = Math.max(2, Math.min((bottom - top) / 2, (right - left) / 2))

  const midX = width / 2
  const straightTop = right - radius - midX
  const straightSide = bottom - radius - (top + radius)
  const straightBottom = right - radius - (left + radius)
  const straightTopLeft = midX - (left + radius)
  const arc = (Math.PI / 2) * radius

  const perimeter =
    straightTop * 2 +
    straightTopLeft +
    straightSide * 2 +
    straightBottom +
    arc * 4

  let remaining = perimeter * filled
  const take = (length) => Math.max(0, Math.min(remaining, length))
  const sweep = (length) => (length <= 0 ? 0 : (length / arc) * (Math.PI / 2))

  cr.setLineWidth(stroke)
  cr.setLineCap(cairo.LineCap.ROUND)
  cr.setSourceRGBA(color.r, color.g, color.b, 0.92)
  cr.moveTo(midX, top)

  if (remaining > 0) {
    const length = take(straightTop)
    cr.lineTo(midX + length, top)
    remaining -= length
  }
  if (remaining > 0) {
    const length = take(arc)
    cr.arc(
      right - radius,
      top + radius,
      radius,
      -Math.PI / 2,
      -Math.PI / 2 + sweep(length),
    )
    remaining -= length
  }
  if (remaining > 0) {
    const length = take(straightSide)
    cr.lineTo(right, top + radius + length)
    remaining -= length
  }
  if (remaining > 0) {
    const length = take(arc)
    cr.arc(right - radius, bottom - radius, radius, 0, sweep(length))
    remaining -= length
  }
  if (remaining > 0) {
    const length = take(straightBottom)
    cr.lineTo(right - radius - length, bottom)
    remaining -= length
  }
  if (remaining > 0) {
    const length = take(arc)
    cr.arc(
      left + radius,
      bottom - radius,
      radius,
      Math.PI / 2,
      Math.PI / 2 + sweep(length),
    )
    remaining -= length
  }
  if (remaining > 0) {
    const length = take(straightSide)
    cr.lineTo(left, bottom - radius - length)
    remaining -= length
  }
  if (remaining > 0) {
    const length = take(arc)
    cr.arc(
      left + radius,
      top + radius,
      radius,
      Math.PI,
      Math.PI + sweep(length),
    )
    remaining -= length
  }
  if (remaining > 0) cr.lineTo(left + radius + take(straightTopLeft), top)

  cr.stroke()
}
