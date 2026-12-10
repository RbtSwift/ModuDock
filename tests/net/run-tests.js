/*
 * Testes do módulo Rede & Velocidade (gjs puro, sem Shell).
 *
 *   make test-net      (ou: gjs -m tests/net/run-tests.js)
 *
 * Cobrem as quatro notas de qualidade, o parser do /meta do Cloudflare, a
 * mediana/jitter, o histórico em disco (incluindo arquivo corrompido) e os
 * relatórios TXT e PDF. O teste real de rede fica atrás de MODUDOCK_NET_LIVE=1
 * para o `make check` nunca depender de internet.
 */

import cairo from 'cairo'
import GLib from 'gi://GLib'
import Gio from 'gi://Gio'
import System from 'system'

import { curve, qualityTone, scoreSpeed } from '../../modules/netQuality.js'
import {
  cloudflareServer,
  connectionTitle,
  jitterOf,
  MAX_STREAMS,
  median,
  parseIpWho,
  parseMeta,
  parseServerUrl,
  parseTrace,
  PING_TIMEOUT_MS,
  rttStats,
  serverFromSettings,
  shortProvider,
  SpeedTestEngine,
  steadyMbps,
  TimeoutError,
  trimmedMean,
  withTimeout,
} from '../../modules/netTestEngine.js'
import {
  GAUGE_MAX,
  gaugeFraction,
  gaugeTopLabel,
  GAUGE_SCALE,
  easeOutQuint,
  valueFontSize,
} from '../../modules/netGauge.js'
import { SpeedHistory, sanitizeEntry, suggestedFileName } from '../../modules/netHistory.js'
import {
  buildTextReport,
  columnLayout,
  dataCell,
  dataSize,
  longDate,
  reportPath,
  summarize,
  writePdfReport,
  writeTextReport,
} from '../../modules/netReport.js'

let passed = 0
const failures = []

function check(name, task) {
  try {
    task()
    passed++
    console.log(`  ok  ${name}`)
  } catch (error) {
    failures.push(`${name}: ${error?.message ?? error}`)
    console.log(`  FALHOU  ${name} — ${error?.message ?? error}`)
  }
}

async function checkAsync(name, task) {
  try {
    await task()
    passed++
    console.log(`  ok  ${name}`)
  } catch (error) {
    failures.push(`${name}: ${error?.message ?? error}`)
    console.log(`  FALHOU  ${name} — ${error?.message ?? error}`)
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message ?? 'condição falsa')
}

function equal(actual, expected, message) {
  if (actual !== expected)
    throw new Error(`${message ?? 'valor'}: esperado ${expected}, veio ${actual}`)
}

function close(actual, expected, tolerance, message) {
  if (Math.abs(actual - expected) > tolerance)
    throw new Error(`${message ?? 'valor'}: esperado ~${expected}, veio ${actual}`)
}

/* ------------------------------------------------------------- pastas */

const workDir = GLib.build_filenamev([
  GLib.get_tmp_dir(),
  `modudock-net-tests-${GLib.get_monotonic_time()}`,
])
GLib.mkdir_with_parents(workDir, 0o700)

/**
 * Número de páginas via pdfinfo (poppler). Devolve null quando o pdfinfo não
 * existe: a contagem é uma verificação extra, não um requisito do teste.
 */
function countPdfPages(path) {
  try {
    const process = Gio.Subprocess.new(
      ['pdfinfo', path],
      Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
    )
    const [, stdout] = process.communicate_utf8(null, null)
    const match = /Pages:\s*(\d+)/.exec(stdout ?? '')
    return match ? Number(match[1]) : null
  } catch {
    return null
  }
}

function removeWorkDir() {
  try {
    const folder = Gio.File.new_for_path(workDir)
    const children = folder.enumerate_children(
      'standard::name',
      Gio.FileQueryInfoFlags.NONE,
      null,
    )
    let info
    while ((info = children.next_file(null)) !== null)
      folder.get_child(info.get_name()).delete(null)
    children.close(null)
    folder.delete(null)
  } catch {
    // pasta temporária: o sistema limpa depois
  }
}

/* -------------------------------------------------------------- notas */

console.log('SpeedQualityScorer')
check('fibra ótima fica em 100 nas quatro notas', () => {
  const { scores } = scoreSpeed({
    downloadMbps: 500, uploadMbps: 250, pingIdleMs: 4,
    pingDownloadMs: 6, pingUploadMs: 8, jitterMs: 1,
  })
  equal(scores.browse, 100, 'navegar')
  equal(scores.gaming, 100, 'jogar')
  equal(scores.streaming, 100, 'assistir')
  equal(scores.videoCall, 100, 'chamada')
})

check('download abaixo de 5 Mbps derruba Navegar para menos de 60', () => {
  const { scores } = scoreSpeed({
    downloadMbps: 4.9, uploadMbps: 1, pingIdleMs: 40,
    pingDownloadMs: 50, pingUploadMs: 50, jitterMs: 5,
  })
  assert(scores.browse < 60, `navegar veio ${scores.browse}`)
})

check('ping acima de 180 ms derruba Navegar e Jogar', () => {
  const { scores } = scoreSpeed({
    downloadMbps: 300, uploadMbps: 100, pingIdleMs: 200,
    pingDownloadMs: 260, pingUploadMs: 300, jitterMs: 40,
  })
  assert(scores.browse <= 65, `navegar veio ${scores.browse}`)
  assert(scores.gaming < 50, `jogar veio ${scores.gaming}`)
})

check('download abaixo de 10 Mbps derruba Assistir para menos de 60', () => {
  const { scores } = scoreSpeed({
    downloadMbps: 9, uploadMbps: 5, pingIdleMs: 20,
    pingDownloadMs: 25, pingUploadMs: 30, jitterMs: 3,
  })
  assert(scores.streaming < 60, `assistir veio ${scores.streaming}`)
})

check('upload abaixo de 3 Mbps derruba Chamada para menos de 60', () => {
  const { scores } = scoreSpeed({
    downloadMbps: 60, uploadMbps: 2.9, pingIdleMs: 20,
    pingDownloadMs: 30, pingUploadMs: 60, jitterMs: 6,
  })
  assert(scores.videoCall < 60, `chamada veio ${scores.videoCall}`)
})

check('bufferbloat severo derruba Jogar', () => {
  const { scores } = scoreSpeed({
    downloadMbps: 100, uploadMbps: 20, pingIdleMs: 8,
    pingDownloadMs: 320, pingUploadMs: 340, jitterMs: 12,
  })
  assert(scores.gaming < 45, `jogar veio ${scores.gaming}`)
})

check('notas são inteiros entre 0 e 100', () => {
  for (const download of [0, 0.5, 4, 25, 90, 1300]) {
    const { scores } = scoreSpeed({
      downloadMbps: download, uploadMbps: download / 3,
      pingIdleMs: 12, pingDownloadMs: 18, pingUploadMs: 22, jitterMs: 4,
    })
    for (const value of Object.values(scores)) {
      assert(Number.isInteger(value), `nota não inteira: ${value}`)
      assert(value >= 0 && value <= 100, `nota fora da faixa: ${value}`)
    }
  }
})

check('curva é contínua (sem degraus) e monotônica', () => {
  let previous = -1
  for (let value = 0; value <= 60; value += 0.5) {
    const current = curve(value, [[0, 0], [25, 100], [1000, 100]])
    assert(current >= previous, `curva caiu em ${value}`)
    assert(current - previous <= 3.5, `salto de ${current - previous} em ${value}`)
    previous = current
  }
  close(curve(25, [[0, 0], [25, 100], [1000, 100]]), 100, 0.001, 'âncora')
})

check('teste vazio (offline/zero) fica em 0 sem motivo inventado', () => {
  const result = scoreSpeed({})
  for (const value of Object.values(result.scores)) equal(value, 0, 'nota')
  assert(result.reasons.browse.includes('Sem teste'), 'motivo')
})

check('faixas visuais: 80 verde, 50 âmbar, abaixo vermelho', () => {
  equal(qualityTone(100), 'good')
  equal(qualityTone(80), 'good')
  equal(qualityTone(79), 'fair')
  equal(qualityTone(50), 'fair')
  equal(qualityTone(49), 'bad')
  equal(qualityTone(0), 'bad')
})

/* ------------------------------------------------------------ metadados */

console.log('Cloudflare /meta')
check('lê a resposta real do /meta', () => {
  const meta = parseMeta({
    ip: '189.1.2.3',
    asOrganization: 'Claro NXT Telecomunicacoes Ltda',
    city: 'Sao Paulo',
    country: 'BR',
    colo: 'GRU',
    asn: 28573,
  })
  equal(meta.ip, '189.1.2.3', 'ip')
  equal(meta.isp, 'Claro NXT Telecomunicacoes Ltda', 'provedor')
  equal(meta.city, 'Sao Paulo', 'cidade')
  equal(meta.colo, 'GRU', 'colo')
  assert(meta.serverLocation.includes('GRU'), 'servidor')
  assert(meta.serverLocation.includes('Sao Paulo'), 'servidor com cidade')
})

check('resposta vazia ou estranha não quebra', () => {
  equal(Object.keys(parseMeta(null)).length, 0, 'null')
  equal(Object.keys(parseMeta('texto')).length, 0, 'texto')
  const parcial = parseMeta({ ip: '1.2.3.4' })
  equal(parcial.isp, '', 'provedor ausente')
  equal(parcial.serverLocation, '', 'servidor ausente')
})

check('trace do Cloudflare entrega IP, colo e país', () => {
  const meta = parseTrace('ip=2804:2cac::1\ncolo=GRU\nloc=BR\ntls=TLSv1.3\n')
  equal(meta.ip, '2804:2cac::1', 'ip')
  equal(meta.colo, 'GRU', 'colo')
  equal(meta.country, 'BR', 'país')
  assert(meta.serverLocation.includes('GRU'), 'servidor')
})

check('ipwho.is completa provedor e cidade', () => {
  const meta = parseIpWho({
    ip: '45.175.35.16',
    success: true,
    city: 'Sao Paulo',
    country_code: 'BR',
    connection: { isp: 'Vivo Fibra', org: 'Telefonica Brasil', asn: 27699 },
  })
  equal(meta.isp, 'Vivo Fibra', 'provedor')
  equal(meta.city, 'Sao Paulo', 'cidade')
  equal(meta.asn, '27699', 'asn')
  equal(Object.keys(parseIpWho({ success: false })).length, 0, 'falha')
})

check('mediana e jitter', () => {
  equal(median([5, 1, 3]), 3, 'mediana ímpar')
  equal(median([4, 1, 3, 2]), 2.5, 'mediana par')
  equal(median([]), 0, 'lista vazia')
  // Deltas 2, 3, 2 → metade mais baixa (2 e 2) → 2,0.
  close(jitterOf([10, 12, 9, 11]), 2, 0.01, 'jitter')
  equal(jitterOf([10]), 0, 'uma amostra')
  // Deltas 1, 2, 1, 1 → metade mais baixa (1 e 1) → 1,0.
  close(jitterOf([5, 6, 4, 5, 4]), 1, 0.01, 'jitter estável')
  // Um pico isolado de 300 ms cai fora da metade mais baixa: o jitter fica em
  // 1,0 ms, e não nos ~50 ms que a média de todos os deltas daria.
  close(jitterOf([10, 11, 12, 11, 10, 311, 310]), 1, 0.01, 'pico isolado')
})

/* ------------------------------------------------------------ calibração */

console.log('Calibração do motor')

check('ping ignora as amostras de aquecimento (TCP + TLS)', () => {
  // As duas primeiras pagam o handshake e não podem contaminar a mediana.
  const stats = rttStats([34, 22, 5, 4, 6, 5, 4], { warmups: 2 })
  equal(stats.samples, 5, 'amostras válidas')
  equal(stats.median, 5, 'mediana')
  close(stats.jitter, 1, 0.01, 'jitter')
  equal(rttStats([], { warmups: 2 }).samples, 0, 'lista vazia')
  equal(rttStats([1, 2], { warmups: 4 }).samples, 0, 'só aquecimento')
})

check('média aparada larga os extremos', () => {
  const values = [1, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 500]
  const mean = trimmedMean(values)
  equal(mean, 100, 'sem os extremos')
  equal(trimmedMean([]), 0, 'vazia')
  equal(trimmedMean([10, 20]), 15, 'lista curta')
})

check('vazão ignora o slow start e calcula o regime estável', () => {
  // 1,5 s a 10 Mbps de arranque e depois 800 Mbps constantes (100 MB/s).
  const samples = []
  let bytes = 0
  for (let index = 0; index <= 45; index++) {
    samples.push({ at: index * 200, bytes })
    bytes += index * 200 < 1500 ? 2.5e5 : 20e6
  }

  const mbps = steadyMbps(samples, { warmupMs: 1500, windowMs: 1000 })
  close(mbps, 800, 25, 'regime estável')
  assert(mbps > 700, `não pode herdar o arranque: ${mbps}`)

  const naive = (samples[samples.length - 1].bytes * 8) / (samples[samples.length - 1].at / 1000) / 1e6
  assert(naive < mbps, `média simples (${naive}) deve ficar abaixo do regime estável`)
})

check('vazão sem dado suficiente devolve 0', () => {
  equal(steadyMbps([]), 0, 'vazia')
  equal(steadyMbps([{ at: 0, bytes: 0 }]), 0, 'um ponto')
  equal(steadyMbps([{ at: 0, bytes: 0 }, { at: 300, bytes: 0 }]), 0, 'sem bytes')
})

check('nome curto do provedor', () => {
  equal(shortProvider('N-MULTIMIDIA TELECOMUNICACOES LTDA - ME'), 'N-Multimidia', 'razão social')
  equal(shortProvider('Claro NXT Telecomunicacoes Ltda'), 'Claro NXT', 'caixa mista')
  equal(shortProvider('Vivo S.A.'), 'Vivo', 'sociedade anônima')
  equal(shortProvider(''), '', 'vazio')
})

check('título do cabeçalho: Cabo + provedor, Wi-Fi + SSID', () => {
  equal(
    connectionTitle(
      { type: 'Cabo', networkName: 'Conexão cabeada 1' },
      { isp: 'N-MULTIMIDIA TELECOMUNICACOES LTDA - ME' },
    ),
    'Cabo · N-Multimidia',
    'cabo'
  )
  equal(
    connectionTitle({ type: 'Wi-Fi', networkName: 'Casa 5G' }, { isp: 'Vivo Fibra' }),
    'Wi-Fi · Casa 5G',
    'wi-fi'
  )
  equal(
    connectionTitle({ type: 'Cabo', networkName: 'Conexão cabeada 1' }, null),
    'Cabo · Conexão cabeada 1',
    'sem /meta usa o perfil'
  )
  equal(connectionTitle({}, null), 'Cabo', 'sem nome')
})


/* ------------------------------------------------------------- histórico */

console.log('Histórico JSON')
const historyPath = GLib.build_filenamev([workDir, 'speedtest-history.json'])
const history = new SpeedHistory(historyPath)

function entry(index, overrides = {}) {
  return sanitizeEntry({
    id: `teste-${index}`,
    timestamp: `2026-12-${String(index).padStart(2, '0')}T14:20:31-03:00`,
    connectionType: index % 2 === 0 ? 'Wi-Fi' : 'Cabo',
    interfaceName: 'wlp2s0f0u5u2',
    networkName: index % 2 === 0 ? 'Casa 5G' : '',
    isp: 'Provedor Exemplo',
    publicIp: '203.0.113.7',
    serverLocation: 'Cloudflare GRU · Sao Paulo, BR',
    downloadMbps: 300 + index,
    uploadMbps: 150 + index,
    pingIdleMs: 8 + index,
    pingDownloadMs: 12 + index,
    pingUploadMs: 15 + index,
    jitterMs: 1.5,
    scores: { browse: 98, gaming: 95, streaming: 100, videoCall: 96 },
    ...overrides,
  })
}

check('arquivo ausente vira lista vazia', () => {
  equal(history.readSync().length, 0, 'leitura')
})

check('grava, lê na ordem do mais novo e mantém os campos', () => {
  history.addSync(entry(10))
  history.addSync(entry(12))
  const list = history.addSync(entry(11))
  equal(list.length, 3, 'quantidade')
  equal(list[0].id, 'teste-11', 'mais novo primeiro')
  equal(list[2].id, 'teste-10', 'mais antigo no fim')
  equal(list[0].scores.videoCall, 96, 'notas preservadas')
  assert(GLib.file_test(historyPath, GLib.FileTest.EXISTS), 'arquivo criado')
})

check('histórico antigo sem bytes continua válido', () => {
  const old = sanitizeEntry({
    id: 'antigo',
    timestamp: '2026-01-02T03:04:05-03:00',
    downloadMbps: 10,
  })
  equal(old.downloadBytes, 0, 'download desconhecido')
  equal(old.uploadBytes, 0, 'upload desconhecido')
  equal(old.downloadMbps, 10, 'velocidade intacta')
  equal(sanitizeEntry({ id: 'x', timestamp: 'y', downloadBytes: -4 }).downloadBytes, 0, 'negativo')
})

check('bytes do teste persistem no JSON', () => {
  const path = GLib.build_filenamev([workDir, 'speedtest-bytes.json'])
  const store = new SpeedHistory(path)
  store.addSync(entry(21, { downloadBytes: 812 * 1048576, uploadBytes: 448 * 1048576 }))

  const [saved] = store.readSync()
  equal(saved.downloadBytes, 812 * 1048576, 'download')
  equal(saved.uploadBytes, 448 * 1048576, 'upload')
})

check('exclui um teste e limpa tudo', () => {
  const rest = history.removeSync('teste-12')
  equal(rest.length, 2, 'após excluir')
  equal(history.readSync().length, 2, 'relido')
  history.clearSync()
  equal(history.readSync().length, 0, 'após limpar')
})

check('JSON corrompido não derruba nada e o próximo teste regrava', () => {
  GLib.file_set_contents(historyPath, new TextEncoder().encode('{ isto não é json'))
  equal(history.readSync().length, 0, 'leitura tolerante')
  const list = history.addSync(entry(13))
  equal(list.length, 1, 'regravado')
  const raw = new TextDecoder().decode(GLib.file_get_contents(historyPath)[1])
  equal(JSON.parse(raw).entries.length, 1, 'JSON válido')
})

check('limite de 500 registros', () => {
  const many = []
  for (let index = 0; index < 520; index++)
    many.push(entry(index + 100, { timestamp: `2026-11-01T10:00:${String(index % 60).padStart(2, '0')}-03:00` }))
  history.writeSync(many)
  equal(history.readSync().length, 500, 'limite')
})

check('nome sugerido do arquivo', () => {
  const name = suggestedFileName('pdf', new Date(2026, 11, 10))
  equal(name, 'ModuDock_Velocidade_2026-12-10.pdf', 'nome')
})

/* --------------------------------------------------- velocímetro e escala */

console.log('Velocímetro não linear')

check('escala não linear cobre 0 a 1000 sem pular', () => {
  equal(gaugeFraction(0), 0, 'zero')
  equal(gaugeFraction(-5), 0, 'negativo')
  equal(gaugeFraction(NaN), 0, 'NaN')
  equal(gaugeFraction(1000), 1, 'teto')
  equal(gaugeFraction(2500), 1, 'acima do teto')

  const anchors = Object.fromEntries(GAUGE_SCALE.map((tick) => [tick.value, tick.fraction]))
  close(gaugeFraction(1), anchors[1], 0.0001, 'âncora 1 Mbps')
  close(gaugeFraction(100), anchors[100], 0.0001, 'âncora 100 Mbps')
  close(gaugeFraction(500), anchors[500], 0.0001, 'âncora 500 Mbps')

  // 3 Mbps precisa mexer o ponteiro bem antes da âncora de 10.
  assert(gaugeFraction(3) > anchors[1], '3 Mbps anda')
  assert(gaugeFraction(3) < anchors[10], '3 Mbps antes de 10')
  assert(gaugeFraction(300) > anchors[100], '300 acima de 100')

  // Monotônica: nenhum valor maior pode aparecer antes de um menor.
  let previous = -1
  for (const value of [0, 0.5, 1, 2, 5, 10, 25, 50, 100, 250, 500, 750, 1000, 5000]) {
    const fraction = gaugeFraction(value)
    assert(fraction >= previous, `fração de ${value} andou para trás`)
    previous = fraction
  }
  equal(GAUGE_MAX, 1000, 'teto da escala')
})

check('selo acima da escala e fonte adaptativa', () => {
  equal(gaugeTopLabel(0), '', 'sem selo no zero')
  equal(gaugeTopLabel(999.9), '', 'sem selo perto do teto')
  equal(gaugeTopLabel(1000), '1000+', 'teto')
  equal(gaugeTopLabel(1800), '1000+', 'faixa de 1000')
  equal(gaugeTopLabel(2000), '2000+', 'faixa de 2000')
  equal(gaugeTopLabel(2500), '2000+', 'LAN 2,5G')
  equal(gaugeTopLabel(10000), '10000+', 'LAN 10G')

  equal(valueFontSize(800), 24, 'fibra')
  equal(valueFontSize(2500), 24, '2,5G cabe')
  equal(valueFontSize(10000), 20, '10G menor')
  equal(valueFontSize(120000), 17, 'acima de 100G')
})

check('retorno ao zero desacelera (easeOutQuint)', () => {
  equal(easeOutQuint(0), 0, 'início')
  equal(easeOutQuint(1), 1, 'fim')
  close(easeOutQuint(0.5), 0.96875, 0.0001, 'meio do caminho')

  let previous = 0
  for (const step of [0.1, 0.25, 0.5, 0.75, 0.9]) {
    const current = easeOutQuint(step)
    assert(current > previous, 'cresce')
    previous = current
  }
  // 700 ms é o alvo da animação de retorno, não 3 s.
  assert(easeOutQuint(0.7) > 0.99, 'quase parado aos 70% do tempo')
})

/* ---------------------------------------------------- servidores do teste */

console.log('Servidor padrão e personalizado')

check('Cloudflare é o padrão e mantém os fluxos', () => {
  const server = cloudflareServer()
  equal(server.id, 'cloudflare', 'id')
  equal(server.chunked, true, 'blocos por requisição')
  equal(server.streams.download, 5, 'download')
  equal(server.streams.upload, 4, 'upload')
  equal(serverFromSettings({}).id, 'cloudflare', 'padrão')
})

check('URL personalizada vira servidor com /downloading e /upload', () => {
  const server = parseServerUrl('http://192.168.1.10:3000/')
  equal(server.id, 'custom', 'id')
  equal(server.host, '192.168.1.10:3000', 'host com porta')
  equal(server.downloadUrl, 'http://192.168.1.10:3000/downloading', 'download')
  equal(server.uploadUrl, 'http://192.168.1.10:3000/upload', 'upload')
  equal(server.pingMethod, 'HEAD', 'ping sem corpo')
  equal(server.chunked, false, 'arquivo inteiro')

  equal(parseServerUrl('ftp://192.168.1.10'), null, 'esquema inválido')
  equal(parseServerUrl('192.168.1.10:3000'), null, 'sem esquema')
  equal(parseServerUrl(''), null, 'vazio')
})

check('conexões do servidor personalizado respeitam o limite', () => {
  const server = serverFromSettings({
    mode: 'custom',
    url: 'https://nas.local:8443',
    streams: 99,
  })
  equal(server.id, 'custom', 'modo')
  equal(server.streams.download, MAX_STREAMS, 'teto')
  assert(server.streams.upload >= 1 && server.streams.upload <= MAX_STREAMS, 'upload no limite')

  const low = serverFromSettings({ mode: 'custom', url: 'https://nas.local', streams: 1 })
  equal(low.streams.download, 1, 'mínimo')

  // Endereço inválido no modo personalizado cai no Cloudflare só aqui, e quem
  // chama mostra o aviso: o motor nunca troca de servidor durante o teste.
  equal(serverFromSettings({ mode: 'custom', url: 'x', streams: 8 }).id, 'cloudflare', 'inválido')
})

/* ------------------------------------------------------------- relatórios */

console.log('Relatórios TXT e PDF')
const sample = [
  entry(1, { downloadMbps: 120.4, uploadMbps: 40.1, pingIdleMs: 12 }),
  entry(2, { downloadMbps: 300.7, uploadMbps: 150.2, pingIdleMs: 8 }),
  entry(3, { downloadMbps: 210.3, uploadMbps: 95.6, pingIdleMs: 15 }),
]

check('resumo estatístico', () => {
  const summary = summarize(sample)
  equal(summary.count, 3, 'contagem')
  close(summary.download.average, 210.5, 0.1, 'média de download')
  close(summary.download.max, 300.7, 0.1, 'pico de download')
  close(summary.download.min, 120.4, 0.1, 'mínimo de download')
})

check('TXT tem cabeçalho, resumo, tabela e acentos', () => {
  const text = buildTextReport(sample, { generatedAt: new Date(2026, 11, 10, 14, 20) })
  assert(text.includes('RELATÓRIO DE VELOCIDADE DE INTERNET — MODUDOCK'), 'título')
  assert(text.includes('RESUMO'), 'resumo')
  assert(text.includes('Provedor Exemplo'), 'provedor')
  assert(text.includes('Download'), 'coluna')
  assert(text.includes('Navegar') || text.includes('Nav.'), 'notas')
  assert(text.includes('10/12/2026'), 'data')
  assert(!text.includes('�'), 'sem caractere quebrado')
})

check('TXT vazio explica o que fazer', () => {
  const text = buildTextReport([])
  assert(text.includes('Nenhum teste'), 'mensagem')
})

check('TXT é gravado no disco', () => {
  const path = GLib.build_filenamev([workDir, 'report.txt'])
  const result = writeTextReport(path, sample)
  assert(GLib.file_test(path, GLib.FileTest.EXISTS), 'arquivo')
  assert(result.bytes > 100, 'tamanho')
  const [, contents] = GLib.file_get_contents(path)
  assert(new TextDecoder().decode(contents).includes('MODUDOCK'), 'conteúdo')
})

check('PDF tem header %PDF, tamanho e ao menos uma página', () => {
  const path = GLib.build_filenamev([workDir, 'report.pdf'])
  const result = writePdfReport(path, sample, { generatedAt: new Date() })
  const [, contents] = GLib.file_get_contents(path)
  equal(new TextDecoder().decode(contents.slice(0, 5)), '%PDF-', 'header')
  assert(Number(result.bytes) > 1000, 'tamanho')
  const pages = countPdfPages(path)
  if (pages !== null) assert(pages >= 1, `páginas ${pages}`)
})

check('PDF com 60 testes quebra em várias páginas', () => {
  const many = []
  for (let index = 0; index < 60; index++) many.push(entry(index + 1))
  const path = GLib.build_filenamev([workDir, 'report-60.pdf'])
  const result = writePdfReport(path, many)
  assert(result.bytes > 2000, 'tamanho')
  const pages = countPdfPages(path)
  assert(pages === null || pages >= 2, `páginas ${pages}`)
})

check('PDF sem testes continua válido', () => {
  const path = GLib.build_filenamev([workDir, 'report-empty.pdf'])
  writePdfReport(path, [])
  const [, contents] = GLib.file_get_contents(path)
  equal(new TextDecoder().decode(contents.slice(0, 5)), '%PDF-', 'header')
})

check('caminho do relatório respeita o dia', () => {
  const path = reportPath('pdf', '/tmp', new Date(2026, 11, 10))
  equal(path, '/tmp/ModuDock_Velocidade_2026-12-10.pdf', 'caminho')
})

check('data longa em pt-BR', () => {
  equal(longDate('2026-12-10T14:20:31-03:00'), '10/12/2026 14:20', 'data')
})

check('consumo de dados no TXT e no PDF', () => {
  equal(dataSize(0), '—', 'sem contador')
  equal(dataSize(812 * 1048576), '812 MB', 'MB')
  equal(dataSize(1.5 * 1024 * 1048576), '1,5 GB', 'GB')

  const withData = [
    entry(1, { downloadBytes: 812 * 1048576, uploadBytes: 448 * 1048576 }),
    entry(2, { downloadBytes: 1024 * 1048576, uploadBytes: 256 * 1048576 }),
  ]
  const text = buildTextReport(withData, { generatedAt: new Date(2026, 11, 10, 14, 20) })
  assert(text.includes('Dados:'), 'linha de dados no resumo')
  assert(text.includes('MB ↓'), 'coluna de download')
  assert(text.includes('MB ↑'), 'coluna de upload')
  assert(text.includes('1,8 GB'), 'total somado')

  equal(summarize(withData).data.download, 1836 * 1048576, 'total de bytes')

  const path = GLib.build_filenamev([workDir, 'report-data.pdf'])
  writePdfReport(path, withData, { generatedAt: new Date() })
  const [, contents] = GLib.file_get_contents(path)
  equal(new TextDecoder().decode(contents.slice(0, 5)), '%PDF-', 'PDF válido')
})

check('célula MB do PDF traz só o número (sem " MB")', () => {
  equal(dataCell(0), '—', 'sem contador')
  equal(dataCell(undefined), '—', 'registro antigo')
  equal(dataCell(814 * 1048576), '814', 'MB inteiro')
  equal(dataCell(50.4 * 1048576), '50', 'arredonda para inteiro')
  equal(dataCell(999 * 1048576), '999', 'ainda em MB')
  equal(dataCell(1024 * 1048576), '1,0 GB', 'passa de 1000 MB')
  equal(dataCell(2.5 * 1024 * 1048576), '2,5 GB', 'GB')
})

check('colunas do PDF cabem o cabeçalho inteiro, sem reticências', () => {
  const surface = new cairo.ImageSurface(cairo.Format.ARGB32, 8, 8)
  const cr = new cairo.Context(surface)
  const rich = [
    entry(1, { downloadBytes: 812 * 1048576, uploadBytes: 448 * 1048576, downloadMbps: 808.8 }),
    entry(2, { downloadBytes: 2.5 * 1024 * 1048576, uploadBytes: 1024 * 1048576 }),
  ]
  const layout = columnLayout(cr, rich)
  const total = layout.widths.reduce((sum, width) => sum + width, 0)
  equal(layout.widths.length, 12, 'doze colunas')
  assert(total <= 503.29, `soma das colunas ${total.toFixed(2)} <= 503,28`)
  assert(total > 500, `soma das colunas ${total.toFixed(2)} usa a largura útil`)
  layout.widths.forEach((width, index) => {
    assert(width >= layout.minimums[index], `coluna ${index} cabe o cabeçalho`)
  })
})

/* ---------------------------------------------------------- rede ao vivo */

if (GLib.getenv('MODUDOCK_NET_LIVE') === '1') {
  console.log('Rede ao vivo (Cloudflare)')
  const engine = new SpeedTestEngine()
  try {
    const result = await engine.pingOnly()
    console.log(`  ping ocioso ${result.pingIdleMs} ms · jitter ${result.jitterMs} ms · ${result.meta?.isp ?? 'sem provedor'}`)
    assert(result.pingIdleMs > 0, 'ping maior que zero')
  } finally {
    engine.destroy()
  }
}

/* ------------------------------------------------------------ resiliência */

console.log('Resiliência e timeout')
await checkAsync('timeout de amostra cancela a requisição e não trava o teste', async () => {
  let cancelled = false
  let caught = null
  const started = GLib.get_monotonic_time()

  try {
    await withTimeout(
      () => new Promise(() => {}),
      60,
      () => {
        cancelled = true
      },
    )
  } catch (error) {
    caught = error
  }

  const elapsedMs = (GLib.get_monotonic_time() - started) / 1000
  assert(caught instanceof TimeoutError, 'erro de timeout')
  assert(cancelled, 'cancelou a requisição pendurada')
  assert(elapsedMs < 1000, `não passou do prazo (${Math.round(elapsedMs)} ms)`)

  const fast = await withTimeout(() => Promise.resolve('ok'), 500)
  equal(fast, 'ok', 'resolve antes do prazo')
  equal(PING_TIMEOUT_MS, 5000, 'prazo de 5 s por amostra')
})

removeWorkDir()

console.log('')
if (failures.length) {
  console.log(`${failures.length} teste(s) falharam:`)
  for (const failure of failures) console.log(`  - ${failure}`)
  System.exit(1)
}

console.log(`Todos os ${passed} testes passaram.`)
