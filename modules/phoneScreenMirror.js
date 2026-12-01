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

/** Laçador de verdade: `scrcpy`/`adb` do sistema, sem shell no meio. */
export class ScrcpyRunner {
  constructor({ root = SCRCPY_HOME } = {}) {
    this.root = root
    this.scrcpy = null
    this.adb = null
    this._process = null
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

/* ---------------------------------------------------------- instalação */

/** Última linha útil de um comando, para caber no popover. */
function lastLine(text) {
  const lines = String(text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  return (lines[lines.length - 1] ?? '').slice(0, 140)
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
  }

  /* ------------------------------------------------------------- ciclo */

  enable() {
    if (!this._core || this._enabled) return
    this._enabled = true

    this._hooks.push(this._core.addSessionHandler((record, packet) => this._onPacket(record, packet)))

    this._missing = this._runner?.missing ?? []
    this._publishMirrors()

    if (this._offer) this._status = this._describeOffer()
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
      this.requestOffer()
    } else if (result?.ok) {
      this._status = `Baixou, mas o scrcpy não apareceu em ${this.installHome}`
    } else {
      this._status = `Não instalou: ${result?.message || 'tente de novo'}`
    }

    this._publishMirrors()
  }

  /** Abre a janela do scrcpy. */
  start() {
    if (!this.available) {
      this._missing = this._runner?.missing ?? ['scrcpy']
      this._status = `Falta o ${this._missing.join(' e ')} — ${INSTALL_HINT}`
      this._publishMirrors()
      this._click(SCREEN_EVENT.ERROR, { reason: 'missing', missing: this._missing })
      return false
    }

    if (!this._offer) {
      this.requestOffer()
      this._status = 'Esperando o celular liberar o ADB por Wi‑Fi'
      this._publishMirrors()
      return false
    }

    // `adb connect` primeiro: o scrcpy precisa do aparelho já na lista.
    if (this._runner?.adb && this._offer.host) {
      try {
        this._runner.run([this._runner.adb, 'connect', `${this._offer.host}:${this._offer.port}`])
      } catch {
        // o scrcpy ainda pode achar o aparelho sozinho
      }
    }

    const argv = scrcpyArgs(this._offer, {
      maxSize: this.maxSize,
      bitrate: this.bitrate,
      title: `ModuDock — ${this._offer.name}`,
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
    this._status = `Espelhando ${this._offer.name}`
    this._publishMirrors()
    this._announce()
    this._click(SCREEN_EVENT.CHANGED, { mirroring: true, serial: this._offer.serial })
    return true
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
