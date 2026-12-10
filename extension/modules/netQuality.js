/*
 * ModuDock — Rede & Velocidade: notas de qualidade.
 *
 * Quatro notas de 0 a 100 ("Navegar", "Jogar", "Assistir", "Chamada") a partir
 * do resultado de um teste. Nada de biblioteca: só contas, então o arquivo roda
 * igual dentro do Shell e num `gjs` puro (tests/net).
 *
 * As notas não usam degraus: cada métrica é convertida por uma curva contínua
 * (interpolação linear entre âncoras), então 12,4 Mbps e 12,5 Mbps não caem em
 * faixas diferentes por acaso. O arredondamento é o único passo discreto.
 */

/** Limita um número ao intervalo. */
function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

/** Número finito ou o padrão (nunca NaN vindo da rede). */
function num(value, fallback = 0) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

/**
 * Curva contínua: pontos `[x, y]` em ordem crescente de x.
 * Fora da faixa, devolve o primeiro/último y (sem extrapolar).
 */
export function curve(value, points) {
  const x = num(value)
  if (x <= points[0][0]) return points[0][1]

  for (let index = 1; index < points.length; index++) {
    const [x1, y1] = points[index]
    if (x > x1) continue

    const [x0, y0] = points[index - 1]
    const span = x1 - x0
    if (span <= 0) return y1
    return y0 + ((x - x0) / span) * (y1 - y0)
  }

  return points[points.length - 1][1]
}

/* Âncoras: cada nota tem as próprias curvas porque os limiares são diferentes
 * (25 Mbps já é ótimo para navegar e fraco para 4K). Os valores foram
 * escolhidos para bater com as faixas do README do módulo. */
const ANCHORS = {
  browse: {
    download: [[0, 0], [2, 14], [5, 30], [10, 56], [18, 84], [25, 100], [1000, 100]],
    ping: [[0, 100], [40, 100], [80, 72], [120, 56], [180, 28], [400, 0]],
  },
  gaming: {
    ping: [[0, 100], [20, 100], [45, 88], [85, 52], [150, 22], [300, 0]],
    load: [[0, 100], [45, 100], [85, 58], [200, 18], [600, 0]],
    jitter: [[0, 100], [5, 100], [10, 86], [25, 52], [60, 18], [200, 0]],
    throughput: [[0, 0], [5, 40], [15, 100], [1000, 100]],
  },
  streaming: {
    download: [[0, 0], [5, 26], [10, 38], [25, 68], [50, 100], [1000, 100]],
    pingDownload: [[0, 100], [50, 100], [100, 78], [200, 50], [400, 16], [1000, 0]],
    jitter: [[0, 100], [5, 100], [10, 86], [25, 52], [60, 18], [200, 0]],
  },
  videoCall: {
    upload: [[0, 0], [1, 4], [3, 10], [6, 50], [10, 85], [15, 100], [1000, 100]],
    download: [[0, 0], [3, 30], [10, 70], [15, 100], [1000, 100]],
    pingUpload: [[0, 100], [50, 100], [100, 70], [150, 42], [300, 8], [600, 0]],
    jitter: [[0, 100], [10, 100], [25, 55], [60, 18], [200, 0]],
  },
}

/** Decimal curto no padrão brasileiro (usado nos motivos dos tooltips). */
function decimal(value, digits = 1) {
  return num(value).toFixed(digits).replace('.', ',')
}

/** Faixa visual da nota: verde/ciano, âmbar ou vermelho. */
export function qualityTone(score) {
  if (score === null || score === undefined) return 'neutral'
  if (score >= 80) return 'good'
  if (score >= 50) return 'fair'
  return 'bad'
}

/**
 * Notas de qualidade de uma conexão.
 *
 * @param {{downloadMbps?: number, uploadMbps?: number, pingIdleMs?: number,
 *          pingDownloadMs?: number, pingUploadMs?: number, jitterMs?: number}} test
 * @returns {{scores: {browse: number, gaming: number, streaming: number,
 *          videoCall: number}, reasons: {browse: string, gaming: string,
 *          streaming: string, videoCall: string}, tons: object}}
 */
export function scoreSpeed(test = {}) {
  const downloadMbps = Math.max(0, num(test.downloadMbps))
  const uploadMbps = Math.max(0, num(test.uploadMbps))
  const pingIdleMs = Math.max(0, num(test.pingIdleMs))
  const pingDownloadMs = Math.max(0, num(test.pingDownloadMs, pingIdleMs))
  const pingUploadMs = Math.max(0, num(test.pingUploadMs, pingIdleMs))
  const jitterMs = Math.max(0, num(test.jitterMs))

  // Sem teste (ou teste vazio): zero em tudo, nunca nota inventada.
  const empty =
    downloadMbps <= 0 &&
    uploadMbps <= 0 &&
    pingIdleMs <= 0 &&
    pingDownloadMs <= 0 &&
    pingUploadMs <= 0

  const scores = { browse: 0, gaming: 0, streaming: 0, videoCall: 0 }
  const reasons = {
    browse: 'Sem teste concluído ainda.',
    gaming: 'Sem teste concluído ainda.',
    streaming: 'Sem teste concluído ainda.',
    videoCall: 'Sem teste concluído ainda.',
  }

  if (empty) {
    return {
      scores,
      reasons,
      tons: {
        browse: 'neutral',
        gaming: 'neutral',
        streaming: 'neutral',
        videoCall: 'neutral',
      },
    }
  }

  // Latência extrema puxa a nota para baixo mesmo com download de fibra:
  // fator contínuo que vai de 1 (até 120 ms) a 0,85 (240 ms ou mais).
  const latencyFactor = 1 - 0.15 * clamp((pingIdleMs - 120) / 120, 0, 1)
  const idleScore = curve(pingIdleMs, ANCHORS.browse.ping)
  const browse =
    (0.6 * curve(downloadMbps, ANCHORS.browse.download) + 0.4 * idleScore) *
    latencyFactor

  // Jogos: o pior ping sob carga é o que decide a sensação de lag.
  const worstLoad = Math.max(pingDownloadMs, pingUploadMs)
  const loadScore =
    0.5 * curve(worstLoad, ANCHORS.gaming.load) +
    0.5 * curve(jitterMs, ANCHORS.gaming.jitter)
  const throughput =
    0.5 * curve(downloadMbps, ANCHORS.gaming.throughput) +
    0.5 * curve(uploadMbps, ANCHORS.gaming.throughput)
  // Bufferbloat severo não é só uma nota menor: a conexão engasga quando
  // alguém envia ou baixa algo. Fator contínuo de 1 a 0,5 entre 80 e 320 ms
  // de diferença entre o ping sob carga e o ocioso.
  const bloatSeverity = clamp((worstLoad - pingIdleMs - 80) / 240, 0, 1)
  const bloatFactor = 1 - 0.5 * bloatSeverity
  const gaming =
    (0.5 * curve(pingIdleMs, ANCHORS.gaming.ping) + 0.3 * loadScore + 0.2 * throughput) *
    bloatFactor

  // Assistir: vazão manda; o resto é estabilidade do ping de download.
  const stability =
    0.7 * curve(pingDownloadMs, ANCHORS.streaming.pingDownload) +
    0.3 * curve(jitterMs, ANCHORS.streaming.jitter)
  const streaming = 0.8 * curve(downloadMbps, ANCHORS.streaming.download) + 0.2 * stability

  // Chamada: o upload é o gargalo da câmera; o ping de upload é o do áudio.
  const callLatency =
    0.7 * curve(pingUploadMs, ANCHORS.videoCall.pingUpload) +
    0.3 * curve(jitterMs, ANCHORS.videoCall.jitter)
  const videoCall =
    0.45 * curve(uploadMbps, ANCHORS.videoCall.upload) +
    0.25 * curve(downloadMbps, ANCHORS.videoCall.download) +
    0.3 * callLatency

  scores.browse = Math.round(clamp(browse, 0, 100))
  scores.gaming = Math.round(clamp(gaming, 0, 100))
  scores.streaming = Math.round(clamp(streaming, 0, 100))
  scores.videoCall = Math.round(clamp(videoCall, 0, 100))

  const bufferbloat = Math.max(0, worstLoad - pingIdleMs)
  const bloatNote =
    bufferbloat > 40 ? ` · bufferbloat alto (+${Math.round(bufferbloat)} ms sob carga)` : ''

  reasons.browse =
    `Download de ${decimal(downloadMbps)} Mbps · Ping ocioso de ` +
    `${Math.round(pingIdleMs)} ms`
  reasons.gaming =
    `Ping ${Math.round(pingIdleMs)} ms · Jitter ${decimal(jitterMs)} ms` +
    `${bloatNote} · ${decimal(Math.min(downloadMbps, uploadMbps))} Mbps de vazão`
  reasons.streaming =
    `Download de ${decimal(downloadMbps)} Mbps` +
    (downloadMbps >= 50
      ? ' · dá 4K em várias telas'
      : downloadMbps >= 25
        ? ' · dá 4K em uma tela'
        : ' · 4K pede 50 Mbps')
  reasons.videoCall =
    `Upload de ${decimal(uploadMbps)} Mbps · Ping de upload de ` +
    `${Math.round(pingUploadMs)} ms`

  return {
    scores,
    reasons,
    tons: {
      browse: qualityTone(scores.browse),
      gaming: qualityTone(scores.gaming),
      streaming: qualityTone(scores.streaming),
      videoCall: qualityTone(scores.videoCall),
    },
  }
}

/** Rótulo humano usado no tooltip curto de cada card. */
export const QUALITY_LABELS = {
  browse: 'Navegar',
  gaming: 'Jogar',
  streaming: 'Assistir',
  videoCall: 'Chamada',
}
