/*
 * Pad2PS Dock (Beta Zorin) — Player de música: cores tiradas da capa.
 *
 * O método (reduzir a capa, agrupar os pixels por faixa de matiz e escolher a
 * faixa com mais peso, escurecendo o tom para o fundo da pílula) vem do Dhruva
 * GNOME Extension, src/ui/modules/music/MusicColorExtractor.js, de NarkAgni
 * (GPL-3.0-or-later). Aqui está reescrito em versão curta e sem estado, para o
 * Pad2PS: nada de cor fixa, o tom sai sempre da capa que está tocando.
 */

import GdkPixbuf from 'gi://GdkPixbuf'

const SAMPLE_SIZE = 48
const HUE_BUCKETS = 12
const MIN_SATURATION = 0.2
const MIN_VALUE = 0.12
const MAX_VALUE = 0.96
const BACKGROUND_FACTOR = 0.22
const BACKGROUND_ALPHA = 0.9
const MIN_CONTRAST = 3
const LIGHTEN_STEP = 0.08
const WHITE_MIX = 0.35

/* Texto de apoio sobre a pílula colorida (ou sobre o tema, sem capa). */
const TEXT_PRIMARY = 'rgba(255, 255, 255, 0.98)'
const TEXT_SECONDARY = 'rgba(255, 255, 255, 0.74)'

function channelLuminance(value) {
  const channel = value / 255
  return channel <= 0.03928
    ? channel / 12.92
    : Math.pow((channel + 0.055) / 1.055, 2.4)
}

function relativeLuminance([r, g, b]) {
  return (
    0.2126 * channelLuminance(r) +
    0.7152 * channelLuminance(g) +
    0.0722 * channelLuminance(b)
  )
}

function contrastRatio(a, b) {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/** Clareia o tom até ele ter contraste suficiente sobre o fundo escurecido. */
function readableAccent(accent, background) {
  let color = accent
  for (
    let mix = LIGHTEN_STEP;
    contrastRatio(color, background) < MIN_CONTRAST && mix <= 1;
    mix += LIGHTEN_STEP
  )
    color = accent.map((value) => Math.round(value + (255 - value) * mix))
  return color
}

function hueOf(r, g, b) {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const delta = max - min
  if (delta === 0) return 0

  let hue
  if (max === r) hue = ((g - b) / delta) % 6
  else if (max === g) hue = (b - r) / delta + 2
  else hue = (r - g) / delta + 4

  hue *= 60
  return hue < 0 ? hue + 360 : hue
}

function rgbCss([r, g, b], alpha = 1) {
  return alpha >= 1
    ? `rgb(${r}, ${g}, ${b})`
    : `rgba(${r}, ${g}, ${b}, ${alpha})`
}

/**
 * @param {GdkPixbuf.Pixbuf} pixbuf
 * @returns {null | {accent: {r: number, g: number, b: number},
 *   accentCss: string, background: string, border: string,
 *   borderHover: string, onAccent: string, lyric: string,
 *   title: string, artist: string}}
 */
export function colorsFromPixbuf(pixbuf) {
  if (!pixbuf) return null

  let sample
  try {
    sample = pixbuf.scale_simple(
      SAMPLE_SIZE,
      SAMPLE_SIZE,
      GdkPixbuf.InterpType.BILINEAR,
    )
  } catch {
    return null
  }
  if (!sample) return null

  const pixels = sample.get_pixels()
  const channels = sample.get_n_channels()
  const rowstride = sample.get_rowstride()
  const width = sample.get_width()
  const height = sample.get_height()

  const buckets = Array.from({ length: HUE_BUCKETS }, () => ({
    weight: 0,
    r: 0,
    g: 0,
    b: 0,
  }))
  let totalR = 0
  let totalG = 0
  let totalB = 0
  let count = 0

  for (let y = 0; y < height; y++) {
    const row = y * rowstride
    for (let x = 0; x < width; x++) {
      const index = row + x * channels
      const r = pixels[index]
      const g = pixels[index + 1]
      const b = pixels[index + 2]

      totalR += r
      totalG += g
      totalB += b
      count++

      const max = Math.max(r, g, b) / 255
      const min = Math.min(r, g, b) / 255
      const saturation = max === 0 ? 0 : (max - min) / max

      if (saturation < MIN_SATURATION || max < MIN_VALUE || max > MAX_VALUE)
        continue

      // Pixels com saturação alta e brilho médio pesam mais: são os que dão
      // a "cara" da capa sem puxar para o branco ou para o preto.
      const weight = saturation * (1 - Math.abs(max - 0.6))
      const bucket = buckets[Math.floor(hueOf(r, g, b) / (360 / HUE_BUCKETS)) % HUE_BUCKETS]

      bucket.weight += weight
      bucket.r += r * weight
      bucket.g += g * weight
      bucket.b += b * weight
    }
  }

  const best = buckets.reduce(
    (previous, current) => (current.weight > previous.weight ? current : previous),
    buckets[0],
  )

  let accentRgb
  if (best.weight > 1) {
    accentRgb = [
      Math.round(best.r / best.weight),
      Math.round(best.g / best.weight),
      Math.round(best.b / best.weight),
    ]
  } else if (count > 0) {
    accentRgb = [
      Math.round(totalR / count),
      Math.round(totalG / count),
      Math.round(totalB / count),
    ]
  } else {
    return null
  }

  const backgroundRgb = accentRgb.map((value) =>
    Math.round(value * BACKGROUND_FACTOR),
  )
  const accent = readableAccent(accentRgb, backgroundRgb)
  const [r, g, b] = accent

  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255
  const lyric = accent.map((value) =>
    Math.round(value + (255 - value) * WHITE_MIX),
  )

  return {
    accent: { r: r / 255, g: g / 255, b: b / 255 },
    accentRgb: accent,
    accentCss: rgbCss(accent),
    background: rgbCss(backgroundRgb, BACKGROUND_ALPHA),
    border: rgbCss(accent, 0.3),
    borderHover: rgbCss(accent, 0.6),
    onAccent: luminance > 0.6 ? '#121212' : '#ffffff',
    lyric: rgbCss(lyric),
    title: TEXT_PRIMARY,
    artist: TEXT_SECONDARY,
  }
}

/** Lê a capa já em disco e devolve as cores (ou null se não for imagem). */
export function colorsFromFile(path) {
  if (!path) return null

  let pixbuf
  try {
    pixbuf = GdkPixbuf.Pixbuf.new_from_file_at_scale(path, SAMPLE_SIZE, SAMPLE_SIZE, true)
  } catch {
    return null
  }

  return colorsFromPixbuf(pixbuf)
}
