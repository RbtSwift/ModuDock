/*
 * ModuDock — Rede & Velocidade: relatórios TXT e PDF.
 *
 * O TXT é uma tabela alinhada em pt-BR; o PDF é desenhado com Cairo + Pango
 * (cairo_pdf_surface), que já vêm com o gjs — nenhum navegador headless, nenhum
 * pacote novo. A4, margens de 46 pt, cards de resumo, gráfico vetorial de
 * evolução e tabela com cabeçalho repetido a cada página.
 *
 * Só GLib/Cairo/Pango aqui: nada de St, então o módulo é testável num `gjs`
 * puro (tests/net) e não depende do Shell estar desenhando.
 */

import cairo from 'cairo'
import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import Pango from 'gi://Pango'
import PangoCairo from 'gi://PangoCairo'

const A4_WIDTH = 595.28
const A4_HEIGHT = 841.89
const MARGIN = 46
const CONTENT_WIDTH = A4_WIDTH - MARGIN * 2

const INK = '#1d2127'
const MUTED = '#5f6672'
const LINE = '#d8dce3'
const CYAN = '#008f87'
const PURPLE = '#7c3aed'
const AMBER = '#b45309'

/*
 * A tabela não tem larguras fixas: cada coluna recebe o que precisa para o
 * cabeçalho inteiro (medido com Pango) mais as células, e a sobra é dividida
 * entre todas. Assim nenhum título sai com reticências, nem na página 1 nem
 * nos cabeçalhos repetidos.
 */
const COLUMNS = [
  { title: 'Data/Hora', align: 'left' },
  { title: 'Conexão', align: 'left' },
  { title: 'Download', align: 'right' },
  { title: 'Upload', align: 'right' },
  { title: 'Ping', align: 'right' },
  { title: 'Jitter', align: 'right' },
  { title: 'MB', arrow: 'down', align: 'right' },
  { title: 'MB', arrow: 'up', align: 'right' },
  { title: 'Nav.', align: 'right' },
  { title: 'Jogar', align: 'right' },
  { title: 'Assistir', align: 'right' },
  { title: 'Chamada', align: 'right' },
]

const HEADER_FONT = 'Sans Bold 7'
const HEADER_FONT_TIGHT = 'Sans Bold 6.5'
const CELL_FONT = 'Sans 7.2'
const COLUMN_PADDING = 8
const ARROW_ADVANCE = 6
const ARROW_GAP = 3

const ROWS_PER_PAGE_FIRST = 15
const ROWS_PER_PAGE = 22

/* ------------------------------------------------------------- utilidades */

function value(input, digits = 1) {
  const parsed = Number(input)
  if (!Number.isFinite(parsed)) return '—'
  return parsed.toFixed(digits).replace('.', ',')
}

/**
 * Consumo de dados em MB/GB/TB.
 *
 * O motor conta bytes; o relatório mostra a unidade que o número pede. Entrada
 * sem contador (histórico anterior a esse campo) vira "—", não "0 MB".
 */
export function dataSize(input) {
  const total = Math.max(0, Number(input) || 0)
  if (total <= 0) return '—'

  const units = ['MB', 'GB', 'TB']
  let size = total / (1024 * 1024)
  let index = 0
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024
    index++
  }
  return `${value(size, size < 10 ? 1 : 0)} ${units[index]}`
}

/**
 * Consumo para as células MB ↓ / MB ↑ do PDF.
 *
 * O cabeçalho já diz MB, então a célula traz só o número: "814" em vez de
 * "814 MB", que era o que estourava a coluna. Acima de 1000 MB vira "1,0 GB"
 * para caber com o mesmo tamanho de antes; sem contador, "—".
 */
export function dataCell(input) {
  const total = Math.max(0, Number(input) || 0)
  if (total <= 0) return '—'

  const megabytes = total / (1024 * 1024)
  if (megabytes < 999.5) return String(Math.round(megabytes))

  const gigabytes = megabytes / 1024
  return `${value(gigabytes, gigabytes < 10 ? 1 : 0)} GB`
}

function percent(input) {
  const parsed = Number(input)
  if (!Number.isFinite(parsed)) return '—'
  return `${Math.round(parsed)}%`
}

function dateOf(entry) {
  const date = new Date(entry.timestamp)
  return Number.isNaN(date.getTime()) ? null : date
}

/** "10/12 — 14:20" (curto: cabe na tabela do popover e do PDF). */
export function shortDate(timestamp) {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return '—'
  const pad = (input) => String(input).padStart(2, '0')
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** "10/12/2026 14:20" (relatórios). */
export function longDate(timestamp) {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return '—'
  const pad = (input) => String(input).padStart(2, '0')
  return (
    `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}`
  )
}

/** Mais antigo primeiro: a tabela e o gráfico do relatório são cronológicos. */
export function chronological(entries = []) {
  return [...entries].sort((a, b) =>
    String(a.timestamp).localeCompare(String(b.timestamp)),
  )
}

/** Médias, picos e mínimos de uma lista. */
export function summarize(entries = []) {
  const list = (entries ?? []).filter(Boolean)
  if (list.length === 0) return { count: 0 }

  const stats = (key, { ignoreZero = false } = {}) => {
    const values = list
      .map((entry) => Number(entry[key]))
      .filter((input) => Number.isFinite(input) && (!ignoreZero || input > 0))
    if (values.length === 0) return { average: 0, max: 0, min: 0 }

    return {
      average: Math.round((values.reduce((sum, input) => sum + input, 0) / values.length) * 10) / 10,
      max: Math.round(Math.max(...values) * 10) / 10,
      min: Math.round(Math.min(...values) * 10) / 10,
    }
  }

  const totalBytes = (key) =>
    list.reduce((sum, entry) => sum + Math.max(0, Number(entry[key]) || 0), 0)

  return {
    count: list.length,
    download: stats('downloadMbps'),
    upload: stats('uploadMbps'),
    ping: stats('pingIdleMs', { ignoreZero: true }),
    data: { download: totalBytes('downloadBytes'), upload: totalBytes('uploadBytes') },
    first: list[0],
    last: list[list.length - 1],
  }
}

/** Provedor e tipo de conexão dominantes na lista. */
export function contextOf(entries = []) {
  const list = (entries ?? []).filter(Boolean)
  const ispCount = new Map()
  const typeCount = new Map()

  for (const entry of list) {
    if (entry.isp) ispCount.set(entry.isp, (ispCount.get(entry.isp) ?? 0) + 1)
    if (entry.connectionType)
      typeCount.set(entry.connectionType, (typeCount.get(entry.connectionType) ?? 0) + 1)
  }

  const top = (map) =>
    [...map.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name).slice(0, 2)

  return {
    isp: top(ispCount).join(' / ') || 'Não informado',
    connection: top(typeCount).join(' / ') || 'Não informada',
  }
}

/* -------------------------------------------------------------------- TXT */

/**
 * Relatório em texto puro, com colunas de largura fixa.
 * @param {Array<object>} entries
 * @param {{generatedAt?: Date}} options
 */
export function buildTextReport(entries = [], { generatedAt = new Date() } = {}) {
  const list = chronological(entries)
  const summary = summarize(list)
  const context = contextOf(list)
  const period =
    list.length > 0
      ? `${longDate(list[0].timestamp)} → ${longDate(list[list.length - 1].timestamp)}`
      : 'Nenhum teste salvo'

  const lines = []
  const rule = '='.repeat(108)

  lines.push(rule)
  lines.push('RELATÓRIO DE VELOCIDADE DE INTERNET — MODUDOCK')
  lines.push(rule)
  lines.push(`Gerado em: ${longDate(generatedAt.toISOString())}`)
  lines.push(`Período:   ${period}`)
  lines.push(`Testes:    ${summary.count}`)
  lines.push(`Provedor:  ${context.isp}`)
  lines.push(`Conexão:   ${context.connection}`)
  lines.push('')

  if (summary.count === 0) {
    lines.push('Nenhum teste de velocidade salvo até agora.')
    lines.push('Abra Rede e Velocidade no ModuDock, aba Teste, e clique em INICIAR.')
    lines.push('')
    return lines.join('\n')
  }

  lines.push('RESUMO (Mbps para download e upload; ms para ping)')
  lines.push('           Média      Pico      Mínimo')
  for (const [label, stat] of [
    ['Download', summary.download],
    ['Upload', summary.upload],
    ['Ping', summary.ping],
  ]) {
    lines.push(
      `${label.padEnd(10)} ${value(stat.average).padStart(8)} ` +
        `${value(stat.max).padStart(9)} ${value(stat.min).padStart(10)}`,
    )
  }
  lines.push(
    `Dados:     ↓ ${dataSize(summary.data.download)} · ↑ ${dataSize(summary.data.upload)}`,
  )
  lines.push('')

  lines.push('TESTES (do mais antigo para o mais recente)')
  const header =
    'Data/Hora'.padEnd(19) +
    'Conexão'.padEnd(9) +
    'Down'.padStart(8) +
    'Up'.padStart(8) +
    'Ping'.padStart(7) +
    'Jitter'.padStart(8) +
    'MB ↓'.padStart(9) +
    'MB ↑'.padStart(9) +
    'Nav.'.padStart(6) +
    'Jogar'.padStart(7) +
    'Assist.'.padStart(9) +
    'Chamada'.padStart(9)
  lines.push(header)
  lines.push('-'.repeat(header.length))

  for (const entry of list) {
    const connection = entry.connectionType === 'Wi-Fi' ? 'Wi-Fi' : 'Cabo'
    lines.push(
      longDate(entry.timestamp).padEnd(19) +
        connection.padEnd(9) +
        value(entry.downloadMbps).padStart(8) +
        value(entry.uploadMbps).padStart(8) +
        value(entry.pingIdleMs, 0).padStart(7) +
        value(entry.jitterMs).padStart(8) +
        dataSize(entry.downloadBytes).padStart(9) +
        dataSize(entry.uploadBytes).padStart(9) +
        percent(entry.scores?.browse).padStart(6) +
        percent(entry.scores?.gaming).padStart(7) +
        percent(entry.scores?.streaming).padStart(9) +
        percent(entry.scores?.videoCall).padStart(9),
    )
  }

  lines.push('')
  lines.push('Notas: Nav. = Navegar · Jogar · Assist. = Assistir · Chamada = Videochamada.')
  lines.push('Medição: speed.cloudflare.com (ping ocioso, download, upload e pings sob carga).')
  lines.push('')
  return lines.join('\n')
}

/** Escreve o TXT e devolve o caminho final. */
export function writeTextReport(path, entries, options = {}) {
  const text = buildTextReport(entries, options)
  GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755)
  GLib.file_set_contents(path, new TextEncoder().encode(text))
  return { path, bytes: text.length }
}

/* -------------------------------------------------------------------- PDF */

function setInk(cr, spec) {
  const hex = String(spec).replace('#', '')
  const values = [0, 2, 4].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255)
  cr.setSourceRGB(values[0], values[1], values[2])
}

/** Texto com Pango numa posição (linha de base no topo do layout). */
function text(cr, content, x, y, options = {}) {
  const {
    font = 'Sans 9',
    fill = INK,
    width = 0,
    align = 'left',
    ellipsize = false,
  } = options

  const layout = PangoCairo.create_layout(cr)
  layout.set_font_description(Pango.FontDescription.from_string(font))
  layout.set_text(String(content), -1)
  if (width > 0) {
    layout.set_width(Math.round(width * Pango.SCALE))
    layout.set_wrap(Pango.WrapMode.WORD_CHAR)
    layout.set_alignment(
      align === 'right'
        ? Pango.Alignment.RIGHT
        : align === 'center'
          ? Pango.Alignment.CENTER
          : Pango.Alignment.LEFT,
    )
    if (ellipsize) layout.set_ellipsize(Pango.EllipsizeMode.END)
  }

  const [, logical] = layout.get_pixel_extents()
  let drawX = x
  if (width <= 0 && align === 'right') drawX = x - logical.width
  if (width <= 0 && align === 'center') drawX = x - logical.width / 2

  setInk(cr, fill)
  cr.moveTo(drawX, y)
  PangoCairo.show_layout(cr, layout)
  return logical
}

/** Largura e altura que um texto ocupa com uma fonte, sem desenhar nada. */
function measureText(cr, content, font) {
  const layout = PangoCairo.create_layout(cr)
  layout.set_font_description(Pango.FontDescription.from_string(font))
  layout.set_text(String(content), -1)
  const [, logical] = layout.get_pixel_extents()
  return logical
}

/**
 * Seta ↓/↑ desenhada com Cairo (haste + ponta cheia), não com o glifo da fonte.
 *
 * O glifo de "↓" da fonte Sans tem haste fina: em zoom baixo no PDF ele some e
 * o cabeçalho parece só "MB". Desenhada, a seta aparece em qualquer tamanho e
 * não depende da fonte do sistema.
 * @returns {number} largura ocupada
 */
function arrowIcon(cr, direction, x, centerY, size, fill) {
  const width = size * 0.78
  const half = size / 2
  const head = size * 0.46
  const centerX = x + width / 2
  const sign = direction === 'up' ? -1 : 1
  const tip = centerY + half * sign
  const tail = centerY - half * sign
  const base = tip - head * sign

  setInk(cr, fill)
  cr.setLineWidth(Math.max(0.9, size * 0.13))
  cr.setLineCap(cairo.LineCap.ROUND)
  cr.moveTo(centerX, tail)
  cr.lineTo(centerX, base)
  cr.stroke()

  cr.newPath()
  cr.moveTo(centerX, tip)
  cr.lineTo(centerX - width / 2, base)
  cr.lineTo(centerX + width / 2, base)
  cr.closePath()
  cr.fill()
  return width
}

function roundedRect(cr, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2)
  cr.newSubPath()
  cr.arc(x + width - r, y + r, r, -Math.PI / 2, 0)
  cr.arc(x + width - r, y + height - r, r, 0, Math.PI / 2)
  cr.arc(x + r, y + height - r, r, Math.PI / 2, Math.PI)
  cr.arc(x + r, y + r, r, Math.PI, (3 * Math.PI) / 2)
  cr.closePath()
}

/** Um card de resumo (média/pico/mínimo). */
function summaryCard(cr, x, y, width, title, stat, unit, accent) {
  const height = 64
  cr.setSourceRGBA(0.96, 0.97, 0.98, 1)
  roundedRect(cr, x, y, width, height, 8)
  cr.fill()

  cr.setSourceRGBA(0, 0, 0, 0.05)
  cr.setLineWidth(0.7)
  roundedRect(cr, x, y, width, height, 8)
  cr.stroke()

  cr.setSourceRGBA(
    ...accent.map((channel) => channel),
    1,
  )
  cr.rectangle(x, y + 8, 3, height - 16)
  cr.fill()

  text(cr, title, x + 12, y + 8, { font: 'Sans Bold 8', fill: MUTED })
  text(cr, `${value(stat.average)} ${unit}`, x + 12, y + 22, {
    font: 'Sans Bold 15',
    fill: INK,
  })
  text(
    cr,
    `Pico ${value(stat.max)} · Mínimo ${value(stat.min)} ${unit}`,
    x + 12,
    y + 44,
    { font: 'Sans 7.5', fill: MUTED },
  )
}

/** "Dados usados: ↓ 25 GB · ↑ 14 GB" com as setas desenhadas. */
function drawDataLine(cr, x, y, summary) {
  const font = 'Sans 8.5'
  const height = measureText(cr, 'Ag', font).height
  const centerY = y + height / 2

  const run = (content, cursor) => {
    text(cr, content, cursor, y, { font, fill: MUTED })
    return cursor + measureText(cr, content, font).width
  }

  let cursor = run('Dados usados:', x)
  cursor += 7
  cursor += arrowIcon(cr, 'down', cursor, centerY, 8, MUTED) + 5
  cursor = run(dataSize(summary.data.download), cursor)
  cursor = run('   ·   ', cursor)
  cursor += arrowIcon(cr, 'up', cursor, centerY, 8, MUTED) + 5
  run(dataSize(summary.data.upload), cursor)
}

/** Cabeçalho, resumo e gráfico da primeira página. */
function drawFirstPage(cr, list, summary, context, generatedAt) {
  let y = MARGIN

  text(cr, 'Relatório de Velocidade de Internet — ModuDock', MARGIN, y, {
    font: 'Sans Bold 15',
    fill: INK,
    width: CONTENT_WIDTH,
  })
  y += 26

  const period =
    list.length > 0
      ? `${longDate(list[0].timestamp)} → ${longDate(list[list.length - 1].timestamp)}`
      : 'Nenhum teste salvo'
  text(cr, `Gerado em ${longDate(generatedAt.toISOString())}`, MARGIN, y, {
    font: 'Sans 8.5',
    fill: MUTED,
  })
  y += 13
  text(cr, `Provedor: ${context.isp}   ·   Conexão: ${context.connection}`, MARGIN, y, {
    font: 'Sans 8.5',
    fill: MUTED,
  })
  y += 13
  text(cr, `Período: ${period}   ·   ${summary.count} teste(s)`, MARGIN, y, {
    font: 'Sans 8.5',
    fill: MUTED,
  })
  y += 13
  drawDataLine(cr, MARGIN, y, summary)

  y += 26
  cr.setSourceRGB(0, 0, 0)
  cr.setSourceRGBA(0.85, 0.87, 0.9, 1)
  cr.setLineWidth(0.8)
  cr.moveTo(MARGIN, y)
  cr.lineTo(A4_WIDTH - MARGIN, y)
  cr.stroke()

  y += 18
  const gap = 10
  const cardWidth = (CONTENT_WIDTH - gap * 2) / 3
  summaryCard(cr, MARGIN, y, cardWidth, 'Download', summary.download, 'Mbps', [
    0, 0.56, 0.53,
  ])
  summaryCard(cr, MARGIN + cardWidth + gap, y, cardWidth, 'Upload', summary.upload, 'Mbps', [
    0.49, 0.23, 0.93,
  ])
  summaryCard(
    cr,
    MARGIN + (cardWidth + gap) * 2,
    y,
    cardWidth,
    'Ping ocioso',
    summary.ping,
    'ms',
    [0.71, 0.33, 0.04],
  )

  y += 64 + 24
  y = drawChart(cr, list, y)
  return y + 22
}

/** Gráfico vetorial simples: download em ciano, upload em roxo. */
function drawChart(cr, list, top) {
  text(cr, 'Evolução dos testes', MARGIN, top, { font: 'Sans Bold 10', fill: INK })
  let y = top + 18

  const height = 116
  const chartWidth = CONTENT_WIDTH
  const maxValue = Math.max(
    1,
    ...list.map((entry) => Math.max(entry.downloadMbps ?? 0, entry.uploadMbps ?? 0)),
  )
  const peak = maxValue <= 50 ? Math.ceil(maxValue / 10) * 10 : Math.ceil(maxValue / 100) * 100

  cr.setSourceRGBA(0.93, 0.94, 0.96, 1)
  cr.setLineWidth(0.6)
  for (let step = 0; step <= 4; step++) {
    const lineY = y + (height / 4) * step
    cr.moveTo(MARGIN, lineY)
    cr.lineTo(MARGIN + chartWidth, lineY)
    cr.stroke()
    text(cr, `${Math.round(peak - (peak / 4) * step)}`, MARGIN - 4, lineY - 5, {
      font: 'Sans 6.5',
      fill: MUTED,
      align: 'right',
    })
  }

  if (list.length >= 2) {
    const inset = 4
    const plotWidth = chartWidth - inset * 2
    const stepX = plotWidth / (list.length - 1)
    const pointY = (input) => y + height - (Math.min(input, peak) / peak) * height

    const line = (key, spec) => {
      cr.setSourceRGBA(...spec, 1)
      cr.setLineWidth(1.6)
      list.forEach((entry, index) => {
        const x = MARGIN + inset + index * stepX
        const py = pointY(Number(entry[key]) || 0)
        if (index === 0) cr.moveTo(x, py)
        else cr.lineTo(x, py)
      })
      cr.stroke()

      cr.setSourceRGBA(...spec, 1)
      list.forEach((entry, index) => {
        const x = MARGIN + inset + index * stepX
        const py = pointY(Number(entry[key]) || 0)
        cr.arc(x, py, 1.6, 0, Math.PI * 2)
        cr.fill()
      })
    }

    line('downloadMbps', [0, 0.56, 0.53])
    line('uploadMbps', [0.49, 0.23, 0.93])
  } else {
    text(
      cr,
      'O gráfico aparece a partir do segundo teste salvo.',
      MARGIN,
      y + height / 2,
      { font: 'Sans 8', fill: MUTED },
    )
  }

  // Legenda
  const legendY = y + height + 10
  cr.setSourceRGB(0, 0.56, 0.53)
  cr.rectangle(MARGIN, legendY + 3, 10, 2.5)
  cr.fill()
  text(cr, 'Download (Mbps)', MARGIN + 14, legendY - 3, { font: 'Sans 7.5', fill: MUTED })

  cr.setSourceRGB(0.49, 0.23, 0.93)
  cr.rectangle(MARGIN + 120, legendY + 3, 10, 2.5)
  cr.fill()
  text(cr, 'Upload (Mbps)', MARGIN + 134, legendY - 3, { font: 'Sans 7.5', fill: MUTED })

  return y + height + 22
}

/** Células de uma linha, na ordem de COLUMNS. */
function cellsOf(entry) {
  return [
    longDate(entry.timestamp),
    entry.connectionType === 'Wi-Fi' ? 'Wi-Fi' : 'Cabo',
    value(entry.downloadMbps),
    value(entry.uploadMbps),
    value(entry.pingIdleMs, 0),
    value(entry.jitterMs),
    dataCell(entry.downloadBytes),
    dataCell(entry.uploadBytes),
    percent(entry.scores?.browse),
    percent(entry.scores?.gaming),
    percent(entry.scores?.streaming),
    percent(entry.scores?.videoCall),
  ]
}

/** Largura natural das colunas para um preenchimento e uma fonte de cabeçalho. */
function naturalWidths(cr, rows, font, padding) {
  return COLUMNS.map((column, index) => {
    const head =
      measureText(cr, column.title, font).width +
      (column.arrow ? ARROW_GAP + ARROW_ADVANCE : 0)
    const cell = rows.reduce(
      (max, cells) => Math.max(max, measureText(cr, cells[index], CELL_FONT).width),
      0,
    )
    return Math.max(head, cell) + padding
  })
}

/**
 * Larguras da tabela medidas com Pango: cabeçalho inteiro + maior célula.
 * A sobra de CONTENT_WIDTH é dividida igualmente entre as colunas.
 * @returns {{widths: number[], minimums: number[], headerFont: string}}
 */
export function columnLayout(cr, entries = []) {
  const rows = (entries ?? []).map(cellsOf)
  let headerFont = HEADER_FONT
  let widths = naturalWidths(cr, rows, headerFont, COLUMN_PADDING)

  if (widths.reduce((sum, width) => sum + width, 0) > CONTENT_WIDTH) {
    headerFont = HEADER_FONT_TIGHT
    widths = naturalWidths(cr, rows, headerFont, 4)
  }

  const minimums = naturalWidths(cr, rows, headerFont, 2)
  const total = widths.reduce((sum, width) => sum + width, 0)
  if (total <= CONTENT_WIDTH) {
    const extra = (CONTENT_WIDTH - total) / COLUMNS.length
    widths = widths.map((width) => width + extra)
  } else {
    // Só chega aqui com textos fora do comum: encolhe sem passar do mínimo.
    const scale = CONTENT_WIDTH / total
    widths = widths.map((width, index) => Math.max(minimums[index], width * scale))
  }

  return { widths, minimums, headerFont }
}

/** Cabeçalho da tabela, repetido em cada página. */
function drawTableHeader(cr, top, layout) {
  let x = MARGIN
  const height = 18

  cr.setSourceRGBA(0.95, 0.96, 0.97, 1)
  cr.rectangle(MARGIN, top, CONTENT_WIDTH, height)
  cr.fill()

  COLUMNS.forEach((column, index) => {
    const width = layout.widths[index]
    const logical = measureText(cr, column.title, layout.headerFont)
    const total = logical.width + (column.arrow ? ARROW_GAP + ARROW_ADVANCE : 0)
    const startX = column.align === 'right' ? x + width - 3 - total : x + 3

    // Sem largura aqui: o alinhamento já veio do startX, e um layout com
    // largura empurraria o título por cima da seta.
    text(cr, column.title, startX, top + 5, { font: layout.headerFont, fill: MUTED })
    if (column.arrow)
      arrowIcon(
        cr,
        column.arrow,
        startX + logical.width + ARROW_GAP,
        top + 5 + logical.height / 2,
        ARROW_ADVANCE,
        MUTED,
      )
    x += width
  })

  return top + height
}

function drawRow(cr, entry, top, index, layout) {
  const height = 17
  if (index % 2 === 1) {
    cr.setSourceRGBA(0.975, 0.98, 0.985, 1)
    cr.rectangle(MARGIN, top, CONTENT_WIDTH, height)
    cr.fill()
  }

  const cells = cellsOf(entry)

  let x = MARGIN
  cells.forEach((cell, columnIndex) => {
    const column = COLUMNS[columnIndex]
    const width = layout.widths[columnIndex]
    text(cr, cell, x, top + 4, {
      font: CELL_FONT,
      fill: INK,
      align: column.align,
      width: width - 3,
      ellipsize: true,
    })
    x += width
  })

  return top + height
}

/**
 * Gera o PDF completo.
 * @param {string} path
 * @param {Array<object>} entries
 * @param {{generatedAt?: Date}} options
 */
export function writePdfReport(path, entries = [], { generatedAt = new Date() } = {}) {
  const list = chronological(entries)
  const summary = summarize(list)
  const context = contextOf(list)

  GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755)

  const surface = new cairo.PDFSurface(path, A4_WIDTH, A4_HEIGHT)
  const cr = new cairo.Context(surface)

  let y = list.length > 0 ? drawFirstPage(cr, list, summary, context, generatedAt) : MARGIN

  if (list.length === 0) {
    text(cr, 'Relatório de Velocidade de Internet — ModuDock', MARGIN, y, {
      font: 'Sans Bold 15',
      fill: INK,
      width: CONTENT_WIDTH,
    })
    y += 30
    text(cr, `Gerado em ${longDate(generatedAt.toISOString())}`, MARGIN, y, {
      font: 'Sans 8.5',
      fill: MUTED,
    })
    y += 26
    text(cr, 'Nenhum teste de velocidade salvo até agora.', MARGIN, y, {
      font: 'Sans 11',
      fill: INK,
    })
    y += 18
    text(
      cr,
      'Abra Rede e Velocidade no ModuDock, aba Teste, e clique em INICIAR.',
      MARGIN,
      y,
      { font: 'Sans 9', fill: MUTED },
    )
  } else {
    text(cr, 'Todos os testes', MARGIN, y, { font: 'Sans Bold 10', fill: INK })
    y += 18

    const layout = columnLayout(cr, list)
    y = drawTableHeader(cr, y, layout)

    let page = 1
    let rowsOnPage = 0
    let limit = ROWS_PER_PAGE_FIRST

    list.forEach((entry, index) => {
      if (rowsOnPage >= limit || y + 17 > A4_HEIGHT - MARGIN - 22) {
        drawPageFooter(cr, page)
        cr.showPage()
        page++
        limit = ROWS_PER_PAGE
        rowsOnPage = 0
        y = MARGIN
        text(cr, 'Relatório de Velocidade de Internet — ModuDock', MARGIN, y, {
          font: 'Sans Bold 9',
          fill: MUTED,
        })
        y += 16
        y = drawTableHeader(cr, y, layout)
      }

      y = drawRow(cr, entry, y, index, layout)
      rowsOnPage++
    })

    drawPageFooter(cr, page)

    if (page === 1) {
      y += 18
      text(
        cr,
        'Ping = latência ociosa. As notas vão de 0% a 100%: Navegar, Jogar, Assistir e Chamada.',
        MARGIN,
        y,
        { font: 'Sans 7', fill: MUTED },
      )
    }
  }

  surface.finish()

  let bytes = 0
  try {
    bytes = Number(Gio.File.new_for_path(path).query_info(
      'standard::size',
      Gio.FileQueryInfoFlags.NONE,
      null,
    ).get_size())
  } catch {
    bytes = 0
  }

  return { path, bytes }
}

function drawPageFooter(cr, page) {
  text(cr, `ModuDock · página ${page}`, A4_WIDTH - MARGIN, A4_HEIGHT - 30, {
    font: 'Sans 7',
    fill: MUTED,
    align: 'right',
  })
}

/** Pasta padrão para os relatórios: Documentos, Downloads ou a pasta pessoal. */
export function reportDirectory() {
  for (const directory of [
    GLib.UserDirectory.DIRECTORY_DOCUMENTS,
    GLib.UserDirectory.DIRECTORY_DOWNLOADS,
  ]) {
    const path = GLib.get_user_special_dir(directory)
    if (path) return path
  }
  const home = GLib.get_home_dir()
  return home || GLib.get_tmp_dir()
}

/** Caminho completo do relatório sugerido. */
export function reportPath(extension, directory = reportDirectory(), date = new Date()) {
  const pad = (input) => String(input).padStart(2, '0')
  const name = `ModuDock_Velocidade_${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.${extension}`
  return GLib.build_filenamev([directory, name])
}
