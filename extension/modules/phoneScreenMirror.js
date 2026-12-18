/*
 * ModuDock — Connect, Módulo 8: espelhamento e controle da tela do Android.
 *
 * O caminho mais compatível com Wayland é o `scrcpy`, que desenha uma janela
 * normal do jeito que o GNOME entende e não precisa de X11. O Android negocia
 * o ADB por Wi‑Fi na sessão já pareada; o desktop só abre a janela.
 *
 *   modudock.screen.offer  {serial, host, port, name, width, height}
 *   modudock.screen.start  {}      o PC pede para começar (o celular manda o offer)
 *   modudock.screen.state  {mirroring, serial, name}
 *
 * Se o `scrcpy` (ou o `adb`) não estiver instalado, o módulo não finge que
 * funcionou: o estado diz o que falta, com o comando de instalação do Fedora.
 * A checagem é feita na hora, sem depender de variável de ambiente.
 *
 * O lançador é injetável (`runner`), então a lógica e o protocolo dão para
 * testar com `gjs` puro.
 */

import Gio from 'gi://Gio'
import GLib from 'gi://GLib'

import { localIPv4Interfaces } from './phoneLinkProtocol.js'

/* Mensagens do protocolo. */
export const SCREEN_MESSAGE = {
  OFFER: 'modudock.screen.offer',
  START: 'modudock.screen.start',
  STOP: 'modudock.screen.stop',
  STATE: 'modudock.screen.state',
}

/* Eventos no barramento do celular. */
export const SCREEN_EVENT = {
  OFFER: 'connect.screen.offer',
  CHANGED: 'connect.screen.changed',
  ERROR: 'connect.screen.error',
}

const DEFAULT_ADB_PORT = 5555
const INSTALL_HINT = 'use o botão Instalar do módulo'

/** Pasta do build estático oficial (do usuário, sem root). */
export const SCRCPY_HOME = GLib.build_filenamev([
  GLib.get_user_data_dir(),
  'modudock',
  'scrcpy',
])

/** Release mais recente: de lá saem o nome e a URL do tar.gz x86_64. */
const RELEASE_API = 'https://api.github.com/repos/genymobile/scrcpy/releases/latest'

function isExecutable(path) {
  try {
    return GLib.file_test(path, GLib.FileTest.IS_EXECUTABLE)
  } catch {
    return false
  }
}

/**
 * Executável dentro da pasta do build estático: o tar.gz extrai uma pasta
 * `scrcpy-linux-x86_64-vX.Y.Z/` com `scrcpy` e `adb` lado a lado.
 */
function executableIn(dir, name) {
  if (!dir) return null

  const direct = GLib.build_filenamev([dir, name])
  if (isExecutable(direct)) return direct

  try {
    const children = Gio.File.new_for_path(dir).enumerate_children(
      'standard::name,standard::type',
      Gio.FileQueryInfoFlags.NONE,
      null,
    )
    let info
    while ((info = children.next_file(null))) {
      if (info.get_file_type() !== Gio.FileType.DIRECTORY) continue
      const nested = GLib.build_filenamev([dir, info.get_name(), name])
      if (isExecutable(nested)) return nested
    }
  } catch {
    // a pasta ainda não existe
  }

  return null
}

/** scrcpy/adb do sistema ou do build estático baixado pelo módulo. */
export function findTool(name, root = SCRCPY_HOME) {
  return GLib.find_program_in_path(name) ?? executableIn(root, name)
}

/**
 * Oferta de espelhamento normalizada.
 *
 * `serial` é o endereço que o `scrcpy` entende (`ip:porta`) e é o campo que o
 * app Android deve mandar; host/porta são aceitos para quem ainda não tem.
 */
export function normalizeOffer(raw) {
  if (!raw || typeof raw !== 'object') return null

  const host = String(raw.host ?? raw.address ?? '').trim()
  const port = Number(raw.port) > 0 ? Math.round(Number(raw.port)) : DEFAULT_ADB_PORT
  const serial = String(raw.serial ?? (host ? `${host}:${port}` : '')).trim()
  if (!serial) return null

  return {
    serial,
    host: host || serial.split(':')[0],
    port,
    name: String(raw.name ?? serial).slice(0, 120),
    width: Math.max(0, Number(raw.width) || 0),
    height: Math.max(0, Number(raw.height) || 0),
  }
}

/** Argumentos do scrcpy a partir das preferências. */
export function scrcpyArgs(offer, { maxSize = 1280, bitrate = 4, title = null, binary = 'scrcpy' } = {}) {
  const args = [binary, '--serial', offer.serial]

  if (maxSize > 0) args.push('--max-size', String(Math.round(maxSize)))
  if (bitrate > 0) args.push('--video-bitrate', `${Math.round(bitrate)}M`)
  if (title) args.push('--window-title', title)

  return args
}

/**
 * O que o `adb devices -l` lista agora.
 *
 * O USB aparece pelo número de série; o Wi‑Fi pelos `ip:porta` conectados. O
 * `unauthorized` é o celular que ainda não aceitou a chave deste PC — o
 * popover usa esse estado para pedir o "Permitir depuração USB".
 *
 * `no permissions` é o caso do celular no cabo sem regra udev do Android: o
 * adb enxerga o aparelho, mas o sistema não deixa abrir o USB. Sem esse
 * estado o popover diria "nenhum aparelho", escondendo a causa.
 */
export function parseAdbDevices(text) {
  const devices = []
  const states = [
    'device',
    'unauthorized',
    'offline',
    'authorizing',
    'recovery',
    'sideload',
  ]

  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('List of devices') || line.startsWith('*')) continue

    // A linha é `serial<TAB>estado<resto>`; no caso sem permissão o próprio
    // estado vem com uma explicação entre parênteses.
    const match = line.match(/^(\S+)\s+(.+)$/)
    if (!match) continue

    const [, serial, rest] = match
    const first = rest.split(/\s+/)[0]
    const state = states.includes(first)
      ? first
      : (/no permissions/i.test(rest) ? 'no-permissions' : '')
    if (!state) continue

    const model = line.match(/model:(\S+)/)?.[1]?.replace(/_/g, ' ') ?? ''
    devices.push({ serial, state, model })
  }

  return devices
}

/** Aceita `192.168.1.8:40483` (com espaço em volta); sem porta, porta 0. */
export function parseAddress(text) {
  const value = String(text ?? '').trim().replace(/\s+/g, '')
  const match = value.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)(?::(\d{1,5}))?$/)
  if (!match) return null

  const port = match[2] ? Number(match[2]) : 0
  if (port > 65535) return null

  return { host: match[1], port }
}

/** Laçador de verdade: `scrcpy`/`adb` do sistema, sem shell no meio. */
export class ScrcpyRunner {
  constructor({ root = SCRCPY_HOME } = {}) {
    this.root = root
    this.scrcpy = null
    this.adb = null
    this._process = null
    // Última falha do `adb devices` que não é "lista vazia": o popover
    // mostra isso em vez de fingir que não há aparelho.
    this.lastDevicesError = ''
    this.refresh()
  }

  /**
   * Relê o PATH **e** a pasta do build estático: instalar pelo módulo passa a
   * valer na hora, sem reiniciar o Shell.
   */
  refresh() {
    this.scrcpy = findTool('scrcpy', this.root)
    this.adb = findTool('adb', this.root)
    return this.missing
  }

  get missing() {
    const missing = []
    if (!this.scrcpy) missing.push('scrcpy')
    if (!this.adb) missing.push('adb')
    return missing
  }

  get available() {
    return Boolean(this.scrcpy)
  }

  /**
   * Roda um comando curto e entrega a saída no callback — o popover não fica
   * esperando o subprocesso terminar no meio do desenho.
   */
  command(argv, onDone) {
    let process
    try {
      process = Gio.Subprocess.new(
        argv,
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
      )
    } catch (error) {
      onDone({ ok: false, output: String(error.message ?? error) })
      return
    }

    process.communicate_utf8_async(null, null, (source, result) => {
      let stdout = ''
      let stderr = ''
      try {
        ;[, stdout, stderr] = source.communicate_utf8_finish(result)
      } catch (error) {
        stderr = String(error.message ?? error)
      }
      onDone({ ok: true, output: `${stdout ?? ''}${stderr ?? ''}`.trim() })
    })
  }

  /** Relê o `adb devices -l` (USB e os `ip:porta` já conectados). */
  devices(onDone) {
    if (!this.adb) {
      onDone([])
      return
    }

    this.command([this.adb, 'devices', '-l'], (result) => {
      const text = String(result.output ?? '')
      const lines = text.split('\n').map((line) => line.trim()).filter(Boolean)
      this.lastDevicesError = /List of devices attached/.test(text)
        ? ''
        : (lines[lines.length - 1] ?? '').slice(0, 140)
      onDone(result.ok ? parseAdbDevices(text) : [])
    })
  }

  /** `adb pair` com o código de 6 dígitos que o celular mostra. */
  pair(address, code, onDone) {
    if (!this.adb) {
      onDone({ ok: false, message: 'falta o adb' })
      return
    }

    this.command([this.adb, 'pair', address, code], (result) => {
      onDone({
        ok: /Successfully paired/i.test(result.output),
        message: result.output,
      })
    })
  }

  /** `adb connect` no IP:porta da Depuração sem fio (pela ponte do PC). */
  connect(address, onDone) {
    if (!this.adb) {
      onDone({ ok: false, message: 'falta o adb' })
      return
    }

    this.command([this.adb, 'connect', address], (result) => {
      onDone({
        ok: /connected to/i.test(result.output) && !/failed/i.test(result.output),
        message: result.output,
      })
    })
  }

  /** Roda um comando curto e devolve a saída (usado no `adb connect`). */
  run(argv) {
    try {
      const process = Gio.Subprocess.new(
        argv,
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE,
      )
      const [ok, stdout] = process.communicate_utf8(null, null)
      return ok ? String(stdout ?? '') : null
    } catch (error) {
      console.error(`ModuDock: falha ao rodar ${argv[0]} — ${error}`)
      return null
    }
  }

  /** Abre a janela do scrcpy; devolve true quando o processo nasceu. */
  spawn(argv, onExit = null) {
    try {
      const process = Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE)
      this._process = process

      process.wait_async(null, (source, result) => {
        try {
          source.wait_finish(result)
        } catch {
          // fim normal do scrcpy
        }
        if (this._process === process) this._process = null
        onExit?.()
      })

      return true
    } catch (error) {
      console.error(`ModuDock: scrcpy não abriu — ${error}`)
      return false
    }
  }

  get running() {
    return Boolean(this._process)
  }

  stop() {
    if (!this._process) return false

    try {
      this._process.force_exit()
    } catch {
      return false
    } finally {
      this._process = null
    }

    return true
  }
}

/* ---------------------------------------------------------------- ponte */

/**
 * Ponte TCP entre o adb e o celular.
 *
 * O adb não escolhe por qual placa sai: com o PC no cabo (192.168.1.10, rota
 * padrão) e no Wi‑Fi (192.168.1.9), a conexão para o celular sai pelo cabo e
 * morre em `No route to host` — o roteador isola o com fio do Wi‑Fi. Aqui o
 * adb fala com `127.0.0.1:porta` e cada conexão nasce presa ao endereço deste
 * PC que realmente alcança o celular: `bind` antes do `connect`, sem root.
 *
 * A leitura é assíncrona (o `read_bytes_async` usa uma thread do GIO, então o
 * Shell continua desenhando); a escrita é curta, no tamanho do handshake do
 * adb. A ponte vale enquanto o espelhamento usa o celular; sair do módulo a
 * fecha.
 */
export class AdbBridge {
  constructor({ localAddress, host, port }) {
    this.localAddress = localAddress
    this.host = host
    this.port = port

    this.address = ''
    this._listener = null
    this._links = new Set()
  }

  get listening() {
    return Boolean(this._listener)
  }

  start() {
    if (this._listener) return true

    const listener = Gio.SocketListener.new()

    try {
      // O `add_address` devolve [ok, endereço efetivo] no GJS; só escuta
      // em 127.0.0.1, senão a ponte ficaria aberta para a rede.
      const [ok, effective] = listener.add_address(
        Gio.InetSocketAddress.new_from_string('127.0.0.1', 0),
        Gio.SocketType.STREAM,
        Gio.SocketProtocol.TCP,
        null,
      )

      if (!ok) throw new Error('o listener não abriu')
      this.address = `127.0.0.1:${effective.get_port()}`
    } catch (error) {
      console.error(`ModuDock: ponte do adb não abriu — ${error}`)
      try {
        listener.close()
      } catch {
        // já fechado
      }
      return false
    }

    this._listener = listener
    this._accept()
    return true
  }

  stop() {
    for (const link of [...this._links]) this._close(link)
    this._links.clear()

    try {
      this._listener?.close()
    } catch {
      // já fechado
    }
    this._listener = null
    this.address = ''
  }

  /**
   * Aceita a próxima conexão do adb. O `accept_async` espera na thread do
   * GIO, então o Shell continua desenhando; depois de aceitar, já arma a
   * seguinte.
   */
  _accept() {
    const listener = this._listener
    if (!listener) return

    listener.accept_async(null, (source, result) => {
      let connection = null
      try {
        // O fim do aceite também devolve o `source_object`: o GJS entrega
        // [conexão, source_object], e só a conexão interessa aqui.
        ;[connection] = source.accept_finish(result)
      } catch (error) {
        // listener fechado (módulo desligado): nada a fazer
        return
      }

      if (!this._listener) {
        try {
          connection.close(null)
        } catch {
          // já fechado
        }
        return
      }

      console.log(`ModuDock: adb chegou na ponte ${this.address}`)
      this._accept()
      this._open(connection)
    })
  }

  /** O lado do celular sai preso ao endereço deste PC que o alcança. */
  _open(inbound) {
    const socket = Gio.Socket.new(
      Gio.SocketFamily.IPV4,
      Gio.SocketType.STREAM,
      Gio.SocketProtocol.TCP,
    )

    let outbound = null
    try {
      // Sem o timeout, um celular que sumiu da rede deixaria o Shell
      // esperando o TCP desistir; 5 s é o bastante para a rede local.
      socket.set_timeout(5)
      socket.bind(Gio.InetSocketAddress.new_from_string(this.localAddress, 0), false)
      socket.connect(Gio.InetSocketAddress.new_from_string(this.host, this.port), null)
      outbound = socket.connection_factory_create_connection()

      console.log(
        `ModuDock: ponte ${this.localAddress} → ${this.host}:${this.port} aberta`,
      )
    } catch (error) {
      console.error(
        `ModuDock: ponte ${this.localAddress} → ${this.host}:${this.port} falhou — ${error.message}`,
      )
      try {
        inbound.close(null)
      } catch {
        // já fechado
      }
      try {
        socket.close()
      } catch {
        // já fechado
      }
      return
    }

    const link = {
      inbound,
      outbound,
      inboundSocket: inbound.get_socket(),
      outboundSocket: outbound.get_socket(),
      closed: false,
    }
    this._links.add(link)

    // Dois sentidos; a ponte só fecha quando os dois acabam.
    let ended = 0
    const finish = () => {
      ended++
      if (ended >= 2) this._close(link)
    }

    this._pump(link, inbound.get_input_stream(), outbound.get_output_stream(), link.outboundSocket, finish)
    this._pump(link, outbound.get_input_stream(), inbound.get_output_stream(), link.inboundSocket, finish)
  }

  /**
   * Copia um sentido. O fim dos dados de um lado é só meio-fim: desliga a
   * escrita do outro com `shutdown` e deixa o sentido contrário vivo — é o
   * que o adb faz ao terminar de mandar o comando e ainda esperar a resposta.
   */
  _pump(link, input, output, target, onEnd) {
    const read = () => {
      if (link.closed) return

      input.read_bytes_async(64 * 1024, GLib.PRIORITY_DEFAULT, null, (source, result) => {
        if (link.closed) return

        let bytes = null
        try {
          bytes = source.read_bytes_finish(result)
        } catch (error) {
          this._close(link)
          return
        }

        if (!bytes || !bytes.get_size()) {
          try {
            target.shutdown(Gio.SocketShutdown.SEND, null)
          } catch {
            // o outro lado já saiu
          }
          onEnd?.()
          return
        }

        try {
          output.write_bytes(bytes, null)
        } catch (error) {
          this._close(link)
          return
        }

        read()
      })
    }

    read()
  }

  _close(link) {
    if (!link || link.closed) return
    link.closed = true
    this._links.delete(link)

    for (const connection of [link.inbound, link.outbound]) {
      try {
        connection?.close(null)
      } catch {
        // já fechado
      }
    }
  }
}

/* ---------------------------------------------------------- instalação */

/** Última linha útil de um comando, para caber no popover. */
function lastLine(text) {
  const lines = String(text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  return (lines[lines.length - 1] ?? '').slice(0, 140)
}

/**
 * Falha de caminho: o endereço do PC que a ponte escolheu não alcança o
 * celular. Erro de código, de pareamento ou de porta fechada não é caminho —
 * e aí a ponte não pode ser descartada (o próximo endereço seria pior).
 */
function routeFailure(message) {
  return /no route|unreachable|timed out|network is down/i.test(String(message ?? ''))
}

/** URL do build x86_64 no JSON da release mais recente. */
export function assetUrl(json) {
  const match = String(json ?? '').match(
    /"browser_download_url"\s*:\s*"(https:\/\/[^"]*scrcpy-linux-x86_64-v[\d.]+\.tar\.gz)"/,
  )
  return match?.[1] ?? ''
}

/**
 * Baixa o build estático oficial do scrcpy para `~/.local/share/modudock`.
 *
 * Não usa root nem senha: o scrcpy não pede privilégio — o Fedora é que não
 * empacota mais o programa (a receita do próprio projeto é o COPR ou este
 * tar.gz). O arquivo traz `scrcpy`, `adb` e `scrcpy-server`, então o módulo
 * fica completo sem depender de mais nada. `curl` e `tar` vêm do sistema e a
 * conferência final é a releitura do PATH pelo `ScrcpyRunner`.
 */
export class ScrcpyInstaller {
  constructor({
    root = SCRCPY_HOME,
    apiUrl = RELEASE_API,
    curl = GLib.find_program_in_path('curl'),
    tar = GLib.find_program_in_path('tar'),
  } = {}) {
    this.root = root
    this.apiUrl = apiUrl
    this.curl = curl
    this.tar = tar
    this._process = null
  }

  get installing() {
    return Boolean(this._process)
  }

  /** O download precisa de curl e tar; sem eles o botão avisa em vez de sumir. */
  get ready() {
    return Boolean(this.curl && this.tar)
  }

  install(onProgress = null, onDone = null) {
    if (this._process) return false

    if (!this.ready) {
      onDone?.({ ok: false, message: 'faltam curl e tar no sistema' })
      return false
    }

    const archive = GLib.build_filenamev([
      GLib.get_tmp_dir(),
      `modudock-scrcpy-${GLib.get_real_time()}.tar.gz`,
    ])

    const finish = (result) => {
      try {
        GLib.unlink(archive)
      } catch {
        // já saiu do tmp
      }
      this._process = null
      onDone?.(result)
    }

    onProgress?.('Procurando a versão mais recente do scrcpy…')

    return this._run([this.curl, '-fsSL', '--max-time', '25', this.apiUrl], (api) => {
      if (!api.ok) return finish({ ok: false, message: `GitHub não respondeu (${api.message})` })

      const url = assetUrl(api.stdout)
      if (!url) return finish({ ok: false, message: 'a release não tem build x86_64' })

      onProgress?.('Baixando o scrcpy do GitHub (18 MB)…')

      this._run([this.curl, '-fL', '--retry', '2', '--create-dirs', '-o', archive, url], (down) => {
        if (!down.ok) return finish({ ok: false, message: `download falhou (${down.message})` })

        onProgress?.('Extraindo o scrcpy…')

        try {
          GLib.mkdir_with_parents(this.root, 0o755)
        } catch (error) {
          return finish({ ok: false, message: `sem permissão em ${this.root}` })
        }

        this._run([this.tar, '-xzf', archive, '-C', this.root], (extract) => {
          finish({
            ok: extract.ok,
            url,
            message: extract.ok ? '' : `extração falhou (${extract.message})`,
          })
        })
      })
    })
  }

  /** Um comando por vez, com a saída capturada para o popover. */
  _run(argv, onDone) {
    let process
    try {
      process = Gio.Subprocess.new(
        argv,
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
      )
    } catch (error) {
      onDone({ ok: false, status: -1, stdout: '', message: String(error.message ?? error) })
      return true
    }

    this._process = process
    process.communicate_utf8_async(null, null, (source, result) => {
      let ok = false
      let stdout = ''
      let stderr = ''

      try {
        ;[ok, stdout, stderr] = source.communicate_utf8_finish(result)
      } catch (error) {
        stderr = String(error.message ?? error)
      }

      let status = -1
      try {
        status = source.get_exit_status()
      } catch {
        // processo encerrado por sinal
      }

      if (this._process === process) this._process = null

      const success = Boolean(ok) && status === 0
      onDone({
        ok: success,
        status,
        stdout: String(stdout ?? ''),
        message: success ? '' : lastLine(stderr) || lastLine(stdout) || `código ${status}`,
      })
    })

    return true
  }
}

/* -------------------------------------------------------------- serviço */

/**
 * Espelhamento da tela pelo scrcpy.
 *
 * `runner` é o lançador; nos testes entra um falso e nada é executado.
 */
export class PhoneScreenMirrorService {
  constructor(core, settings, { runner = null, installer = null } = {}) {
    this._core = core
    this._settings = settings ?? null
    this._runner = runner
    this._installer = installer ?? new ScrcpyInstaller()

    this._hooks = []
    this._enabled = false

    this._offer = null
    this._mirroring = false
    this._status = ''
    this._missing = []

    this._adbDevices = []
    this._pairedHost = ''
    this._bridges = new Map()
    this._tried = new Map()
  }

  /* ------------------------------------------------------------- ciclo */

  enable() {
    if (!this._core || this._enabled) return
    this._enabled = true

    this._hooks.push(this._core.addSessionHandler((record, packet) => this._onPacket(record, packet)))

    this._missing = this._runner?.missing ?? []
    this._publishMirrors()

    if (this._offer) this._status = this._describeOffer()

    // Os aparelhos no adb (cabo ou Wi‑Fi pareado) valem mesmo sem o app do
    // celular conectado: o espelhamento é do adb, não do Connect.
    this.refreshDevices()
  }

  disable() {
    for (const off of this._hooks) {
      try {
        off()
      } catch {
        // o núcleo já pode ter sido desligado
      }
    }
    this._hooks = []
    this._enabled = false

    try {
      this._runner?.stop?.()
    } catch {
      // a janela já pode ter fechado
    }
    this._mirroring = false

    for (const bridge of this._bridges.values()) bridge.stop()
    this._bridges.clear()
    this._tried.clear()
  }

  /* ------------------------------------------------------------ estado */

  get enabled() {
    return Boolean(this._core) && this._enabled
  }

  get isPhoneConnected() {
    return Boolean(this._core?.isDeviceConnected)
  }

  get offer() {
    return this._offer ? { ...this._offer } : null
  }

  get mirroring() {
    return this._mirroring
  }

  get status() {
    return this._status
  }

  get available() {
    return Boolean(this._runner?.available)
  }

  /** O que falta no sistema (scrcpy/adb), para mostrar na interface. */
  get missing() {
    return [...(this._missing ?? [])]
  }

  get installHint() {
    return INSTALL_HINT
  }

  /** Aparelhos que o adb está vendo (cabo e Wi‑Fi pareados). */
  get adbDevices() {
    return [...this._adbDevices]
  }

  /** Falha do `adb devices` (servidor incompatível, permissão…), se houver. */
  get adbError() {
    return this._runner?.lastDevicesError ?? ''
  }

  /** IP do celular que acabou de parear (o popover já deixa o campo pronto). */
  get pairedHost() {
    return this._pairedHost
  }

  /** Instalação em andamento (o popover mostra "Instalando…"). */
  get installing() {
    return Boolean(this._installer?.installing)
  }

  /** Pasta onde o build estático fica guardado (o popover mostra o caminho). */
  get installHome() {
    return this._installer?.root ?? SCRCPY_HOME
  }

  get maxSize() {
    return this._read('connect-screen-max-size', (s, k) => s.get_int(k), 1280)
  }

  get bitrate() {
    return this._read('connect-screen-bitrate', (s, k) => s.get_int(k), 4)
  }

  /* ------------------------------------------------------------ ações */

  /** Pede o endereço de espelhamento ao celular. */
  requestOffer() {
    return this._send(SCREEN_MESSAGE.START, {})
  }

  /**
   * Instala o scrcpy sem sair da barra: baixa o build estático oficial do
   * GitHub (traz `scrcpy`, `adb` e `scrcpy-server`) e extrai na pasta do
   * usuário. Sem root e sem senha; no fim o runner relê o PATH e o módulo já
   * fica pronto para abrir a tela.
   */
  installTools() {
    if (this._installer?.installing) return false

    this._status = 'Instalando o scrcpy…'
    this._publishMirrors()

    const started = this._installer?.install?.(
      (text) => {
        this._status = text
        this._publishMirrors()
      },
      (result) => this._onInstalled(result),
    ) ?? false

    if (!started) {
      this._status = 'Não foi possível instalar agora (sem curl/tar ou já instalando)'
      this._publishMirrors()
    }

    return started
  }

  _onInstalled(result) {
    this._runner?.refresh?.()
    this._missing = this._runner?.missing ?? (result?.ok ? [] : ['scrcpy'])

    if (result?.ok && this.available) {
      this._status = 'scrcpy e adb instalados'
      this.refreshDevices()
    } else if (result?.ok) {
      this._status = `Baixou, mas o scrcpy não apareceu em ${this.installHome}`
    } else {
      this._status = `Não instalou: ${result?.message || 'tente de novo'}`
    }

    this._publishMirrors()
  }

  /** Abre a janela do scrcpy no aparelho que o adb está vendo. */
  start() {
    if (!this.available) {
      this._missing = this._runner?.missing ?? ['scrcpy']
      this._status = `Falta o ${this._missing.join(' e ')} — ${INSTALL_HINT}`
      this._publishMirrors()
      this._click(SCREEN_EVENT.ERROR, { reason: 'missing', missing: this._missing })
      return false
    }

    const serial = this._serialToMirror()
    if (!serial) {
      this._status = 'Nenhum aparelho no adb — use o cabo USB ou pareie por Wi‑Fi.'
      this._publishMirrors()
      this._click(SCREEN_EVENT.ERROR, { reason: 'no-device' })
      return false
    }

    const name = this._nameFor(serial)

    const argv = scrcpyArgs({ serial }, {
      maxSize: this.maxSize,
      bitrate: this.bitrate,
      title: `ModuDock — ${name}`,
      binary: this._runner?.scrcpy || 'scrcpy',
    })

    const started = this._runner?.spawn?.(argv, () => this._onExit()) ?? false

    if (!started) {
      this._status = 'Não foi possível abrir o scrcpy'
      this._publishMirrors()
      this._click(SCREEN_EVENT.ERROR, { reason: 'spawn' })
      return false
    }

    this._mirroring = true
    this._status = `Espelhando ${name}`
    this._publishMirrors()
    this._announce()
    this._click(SCREEN_EVENT.CHANGED, { mirroring: true, serial })
    return true
  }

  /** Relê o `adb devices -l` sem travar o desenho do popover. */
  refreshDevices() {
    if (!this._enabled) return
    if (!this._runner?.devices) return

    this._runner.devices((devices) => {
      if (!this._enabled) return

      this._adbDevices = devices
      this._publishMirrors()
      this._click(SCREEN_EVENT.CHANGED, { devices: devices.length })
    })
  }

  /**
   * Pareia a Depuração sem fio: o celular mostra o código de 6 dígitos e o
   * IP:porta em Opções do desenvolvedor. Quem pareia é o adb, não o Connect
   * — o app do celular não entra no meio.
   */
  pairWireless(address, code) {
    const target = parseAddress(address)
    const pin = String(code ?? '').replace(/\D/g, '').slice(0, 6)

    if (!target?.port) {
      this._status = 'Informe o IP:porta do pareamento (ex.: 192.168.1.8:40483).'
      this._publishMirrors()
      return false
    }

    if (pin.length !== 6) {
      this._status = 'O código de pareamento tem 6 dígitos.'
      this._publishMirrors()
      return false
    }

    if (!this._runner?.pair) {
      this._status = `Falta o ${this._missing?.join(' e ') || 'adb'} — ${INSTALL_HINT}`
      this._publishMirrors()
      return false
    }

    const bridge = this._bridgeTo(target.host, target.port)
    if (!bridge) {
      this._status = `Nenhum endereço deste PC alcança ${target.host}.`
      this._publishMirrors()
      return false
    }

    this._status = `Pareando com ${target.host}…`
    this._publishMirrors()

    this._runner.pair(bridge.address, pin, (result) => {
      if (!result.ok) {
        // Só falha de rede troca o endereço do PC; código errado mantém a
        // ponte, senão a próxima tentativa sairia pela placa errada.
        if (routeFailure(result.message)) this._dropBridge(target.host, target.port)
        this._status = `Não pareou: ${lastLine(result.message) || 'confira o código'}`
      } else {
        this._pairedHost = target.host
        this._status = 'Pareado — informe a porta da Depuração sem fio.'
      }

      this._publishMirrors()
      this._click(SCREEN_EVENT.CHANGED, { paired: Boolean(result.ok) })
    })

    return true
  }

  /** Conecta no IP:porta que a Depuração sem fio mostra, pela ponte. */
  connectWireless(address) {
    const target = parseAddress(address)

    if (!target?.port) {
      this._status = 'Informe o IP:porta da Depuração sem fio (ex.: 192.168.1.8:39757).'
      this._publishMirrors()
      return false
    }

    if (!this._runner?.connect) {
      this._status = `Falta o ${this._missing?.join(' e ') || 'adb'} — ${INSTALL_HINT}`
      this._publishMirrors()
      return false
    }

    const bridge = this._bridgeTo(target.host, target.port)
    if (!bridge) {
      this._status = `Nenhum endereço deste PC alcança ${target.host}.`
      this._publishMirrors()
      return false
    }

    this._status = `Conectando em ${target.host}:${target.port}…`
    this._publishMirrors()

    this._runner.connect(bridge.address, (result) => {
      if (!result.ok) {
        if (routeFailure(result.message)) this._dropBridge(target.host, target.port)
        this._status = `Não conectou: ${lastLine(result.message) || 'sem resposta'}`
      } else {
        this._status = 'ADB por Wi‑Fi conectado'
        this.refreshDevices()
      }

      this._publishMirrors()
      this._click(SCREEN_EVENT.CHANGED, { connected: Boolean(result.ok) })
    })

    return true
  }

  /* -------------------------------------------------------------- ponte */

  _bridgeKey(host, port) {
    return `${host}:${port}`
  }

  /**
   * Abre (ou reaproveita) a ponte para o celular pelo endereço deste PC que
   * o alcança. Cada endereço é tentado uma vez, Wi‑Fi primeiro; quando a
   * tentativa falha, `_dropBridge` faz a seguinte começar no próximo.
   */
  _bridgeTo(host, port) {
    const key = this._bridgeKey(host, port)
    const existing = this._bridges.get(key)
    if (existing?.listening) return existing

    const tried = this._tried.get(key) ?? new Set()

    for (const iface of localIPv4Interfaces()) {
      if (tried.has(iface.address)) continue

      const bridge = new AdbBridge({
        localAddress: iface.address,
        host,
        port,
      })
      if (!bridge.start()) continue

      tried.add(iface.address)
      this._tried.set(key, tried)
      this._bridges.set(key, bridge)

      console.log(
        `ModuDock: ponte do adb ${iface.name || iface.address} ` +
          `(${iface.address}) → ${host}:${port} em ${bridge.address}`,
      )
      return bridge
    }

    return null
  }

  _dropBridge(host, port) {
    const key = this._bridgeKey(host, port)
    const bridge = this._bridges.get(key)
    if (!bridge) return

    bridge.stop()
    this._bridges.delete(key)
  }

  /* ----------------------------------------------------------- aparelhos */

  /** USB primeiro (não precisa de rede); depois o `ip:porta` já conectado. */
  _serialToMirror() {
    const ready = (this._adbDevices ?? []).filter((device) => device.state === 'device')
    const usb = ready.find((device) => !device.serial.includes(':'))

    return usb?.serial ?? ready[0]?.serial ?? this._offer?.serial ?? null
  }

  _nameFor(serial) {
    const device = (this._adbDevices ?? []).find((item) => item.serial === serial)
    return device?.model || this._offer?.name || serial
  }

  stop() {
    const stopped = this._runner?.stop?.() ?? false
    this._mirroring = false
    this._status = stopped ? 'Espelhamento encerrado' : 'Nada espelhando'
    this._publishMirrors()
    this._announce()
    this._click(SCREEN_EVENT.CHANGED, { mirroring: false })
    return stopped
  }

  toggle() {
    return this._mirroring ? this.stop() : this.start()
  }

  syncPhoneState(connected) {
    if (!connected) {
      if (this._mirroring) this.stop()
      this._offer = null
      this._status = ''
      this._publishMirrors()
    }
  }

  /* --------------------------------------------------------- protocolo */

  _onPacket(record, packet) {
    if (packet?.t === SCREEN_MESSAGE.OFFER) {
      const offer = normalizeOffer(packet)
      if (!offer) return

      this._offer = offer
      this._status = this._describeOffer()
      this._publishMirrors()
      this._click(SCREEN_EVENT.OFFER, offer)
      return
    }

    if (packet?.t === SCREEN_MESSAGE.STOP) {
      this.stop()
    }
  }

  _onExit() {
    if (!this._mirroring) return

    this._mirroring = false
    this._status = 'Espelhamento encerrado'
    this._publishMirrors()
    this._announce()
    this._click(SCREEN_EVENT.CHANGED, { mirroring: false })
  }

  /* ------------------------------------------------------------- várias */

  _describeOffer() {
    if (!this._offer) return ''
    const size = this._offer.width && this._offer.height
      ? `${this._offer.width}×${this._offer.height}`
      : 'tamanho do celular'
    return `ADB em ${this._offer.serial} · ${size}`
  }

  _announce() {
    this._send(SCREEN_MESSAGE.STATE, {
      mirroring: this._mirroring,
      serial: this._offer?.serial ?? null,
      name: this._offer?.name ?? null,
    })
  }

  _publishMirrors() {
    this._write('connect-screen-active', (s, k) => s.set_boolean(k, this._mirroring))

    const status = this._status || (this.available
      ? (this._offer ? this._describeOffer() : 'Esperando o celular')
      : `Falta o ${(this._missing?.length ? this._missing : ['scrcpy']).join(' e ')}`)

    this._write('connect-screen-status', (s, k) => s.set_string(k, status))
  }

  _send(type, data) {
    const ids = this._core?.connectedDeviceIds ?? []
    let sent = false

    for (const id of ids) {
      try {
        if (this._core.sendToDevice(id, { t: type, ...data })) sent = true
      } catch (error) {
        console.error(`ModuDock: ${type} não enviado — ${error}`)
      }
    }

    return sent
  }

  _click(type, data = {}) {
    try {
      this._core?.publish?.(type, data)
    } catch (error) {
      console.error(`ModuDock: evento de tela falhou — ${error}`)
    }
  }

  _read(key, getter, fallback) {
    try {
      if (!this._settings) return fallback
      return getter(this._settings, key)
    } catch {
      return fallback
    }
  }

  _write(key, setter) {
    try {
      if (!this._settings) return false
      setter(this._settings, key)
      return true
    } catch {
      return false
    }
  }
}
