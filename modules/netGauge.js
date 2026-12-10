/*
 * ModuDock — Rede & Velocidade: escala e animação do velocímetro.
 *
 * A agulha de um velocímetro linear fica parada no começo em link de 5 Mbps e
 * colada no fim em link de 800 Mbps. Aqui a escala é não linear: 0, 1, 10, 100,
 * 500 e 1000 Mbps dividem o mesmo arco, então 3 Mbps já mexe o ponteiro e
 * 900 Mbps ainda tem para onde subir. Acima de 1000 Mbps o arco fica cheio e o
 * selo mostra o topo da faixa (1000+, 2000+…).
 *
 * Só matemática aqui: nada de St, Clutter ou Cairo. Assim os testes rodam num
 * `gjs` puro e a UI só desenha o que estas funções devolvem.
 */

/** O arco começa apontando para baixo-esquerda e varre 240° no sentido horário. */
export const GAUGE_START_ANGLE = (150 * Math.PI) / 180
export const GAUGE_SWEEP = (240 * Math.PI) / 180

/**
 * Âncoras da escala: valor em Mbps e posição no arco (0 = começo, 1 = fim).
 * As posições crescem, mas os valores não: é isso que dá a leitura logarítmica.
 */
export const GAUGE_SCALE = [
  { value: 0, fraction: 0 },
  { value: 1, fraction: 0.16 },
  { value: 10, fraction: 0.36 },
  { value: 100, fraction: 0.58 },
  { value: 500, fraction: 0.8 },
  { value: 1000, fraction: 1 },
]

/** Teto da escala, em Mbps. */
export const GAUGE_MAX = 1000

function clamp(value, min = 0, max = 1) {
  return Math.min(max, Math.max(min, value))
}

/**
 * Posição no arco (0 a 1) para uma velocidade em Mbps.
 *
 * Entre duas âncoras a interpolação é linear, então o ponteiro anda sem saltos.
 * Valores negativos, NaN e zero ficam no começo; acima de 1000 ficam no fim.
 */
export function gaugeFraction(mbps) {
  const value = Number(mbps)
  if (!Number.isFinite(value) || value <= 0) return 0
  if (value >= GAUGE_MAX) return 1

  for (let index = 1; index < GAUGE_SCALE.length; index++) {
    const lower = GAUGE_SCALE[index - 1]
    const upper = GAUGE_SCALE[index]
    if (value <= upper.value) {
      const span = upper.value - lower.value
      const t = span > 0 ? (value - lower.value) / span : 1
      return clamp(lower.fraction + t * (upper.fraction - lower.fraction))
    }
  }
  return 1
}

/**
 * Selo do topo da escala: vazio até 999 Mbps, depois "1000+", "2000+"…
 * Serve para o número grande não mentir quando passa do fim do arco.
 */
export function gaugeTopLabel(mbps) {
  const value = Number(mbps)
  if (!Number.isFinite(value) || value < GAUGE_MAX) return ''
  const step = Math.floor(value / GAUGE_MAX) * GAUGE_MAX
  return `${Math.max(GAUGE_MAX, step)}+`
}

/**
 * Tamanho da fonte do número grande, em px.
 *
 * Link de fibra cabe em 24 px. LAN de 2,5G (2500) e 10G (10000) precisa de
 * menos, senão o número estoura a coluna e empurra o bloco de upload.
 */
export function valueFontSize(mbps) {
  const value = Number(mbps)
  if (!Number.isFinite(value) || value < 10000) return 24
  if (value < 100000) return 20
  return 17
}

/** Desaceleração forte no começo e cauda longa: t em 0..1. */
export function easeOutQuint(progress) {
  const t = clamp(Number(progress) || 0) - 1
  return t * t * t * t * t + 1
}

/** Suavização mais curta, para o número ao vivo não pular. */
export function easeOutCubic(progress) {
  const t = clamp(Number(progress) || 0) - 1
  return t * t * t + 1
}

/** Pontos do desenho do arco para um raio e uma fração (0 a 1). */
export function arcAngles(fraction) {
  const span = GAUGE_SWEEP * clamp(Number(fraction) || 0)
  return { start: GAUGE_START_ANGLE, end: GAUGE_START_ANGLE + span }
}
