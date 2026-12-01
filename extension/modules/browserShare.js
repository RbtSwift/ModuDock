/*
 * ModuDock — Connect, Módulo 2: envio via navegador (link + QR Code).
 *
 * O desktop sobe um servidor HTTP temporário só na rede local, com um token
 * aleatório no caminho, e mostra o endereço e o QR Code. Quem estiver na mesma
 * rede abre no navegador — sem app, sem conta e sem instalar nada — e pode
 * baixar os arquivos escolhidos no PC ou enviar arquivos para ele (que caem na
 * mesma pasta do módulo de arquivos).
 *
 * A ideia vem do LocalSend (servidor local que recebe e entrega arquivos com
 * um endereço que o outro lado descobre na rede), mas aqui a porta é só do
 * navegador: o celular com o app ModuDock usa a sessão autenticada e não passa
 * por aqui.
 *
 *   GET  /s/<token>/            página com a lista (HTML, pt-BR)
 *   GET  /s/<token>/f/<indice>  baixa o arquivo
 *   PUT  /s/<token>/u?name=...  recebe um arquivo do navegador
 *
 * O link morre sozinho no tempo escolhido (15 min por padrão em
 * `connect-browser-ttl`) ou quando o popover pede para parar. Nada é
 * comprimido: o arquivo vai byte a byte como está no disco.
 *
 * Este arquivo não importa St nem o Shell.
 */

import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import Soup from 'gi://Soup?version=3.0'

import { localIPv4 } from './phoneLinkProtocol.js'
import {
  formatBytes,
  resolveDownloadFolder,
  shortPath,
} from './phoneFiles.js'

export const SHARE_EVENT = {
  STARTED: 'connect.share.started',
  STOPPED: 'connect.share.stopped',
  ERROR: 'connect.share.error',
}

/* O navegador não é convidado a mandar arquivos gigantes: o corpo do upload
 * fica em memória, então 512 MB é o teto deste primeiro módulo. */
const MAX_UPLOAD_BYTES = 512 * 1024 * 1024
const MAX_SHARE_FILES = 200
const TOKEN_BYTES = 16

const MIME_TYPES = {
  apk: 'application/vnd.android.package-archive',
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  mp4: 'video/mp4',
  mkv: 'video/x-matroska',
  webm: 'video/webm',
  txt: 'text/plain; charset=utf-8',
  md: 'text/plain; charset=utf-8',
  json: 'application/json',
  zip: 'application/zip',
  tar: 'application/x-tar',
  gz: 'application/gzip',
  '7z': 'application/x-7z-compressed',
  iso: 'application/x-iso9660-image',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}

function mimeFor(name) {
  const extension = String(name ?? '').split('.').pop().toLowerCase()
  return MIME_TYPES[extension] ?? 'application/octet-stream'
}

function escapeHtml(text) {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function makeToken() {
  const parts = []
  for (let index = 0; index < TOKEN_BYTES; index++)
    parts.push(GLib.random_int_range(0, 0x100).toString(16).padStart(2, '0'))
  return parts.join('')
}

function fileNameOf(path) {
  const text = String(path ?? '').replaceAll('\\', '/')
  return text.split('/').filter(Boolean).pop() ?? 'arquivo'
}

function sanitizeName(value) {
  const name = String(value ?? '').replaceAll('/', '-').replaceAll('\\', '-').trim()
  return name.slice(0, 180) || 'arquivo'
}

export class BrowserShareService {
  /**
   * @param {object} core núcleo do celular (só para publicar eventos e para o
   *   histórico); o compartilhamento funciona sem celular nenhum
   * @param {Gio.Settings} settings schema dos módulos
   * @param {object} [options] `{files}`: serviço de arquivos, para o upload
   *   entrar no mesmo histórico
   */
  constructor(core, settings, options = {}) {
    this._core = core ?? null
    this._settings = settings ?? null
    this._files = options.files ?? null

    this._settingsIds = []
    this._server = null
    this._token = ''
    this._url = ''
    this._port = 0
    this._host = '127.0.0.1'
    this._filesList = []
    this._expiresAt = 0
    this._timerId = 0
  }

  /* ------------------------------------------------------------- ciclo */

  enable() {
    if (!this._settings) return

    this._settingsIds = [
      this._settings.connect('changed::connect-browser-request', () => this.start()),
      this._settings.connect('changed::connect-browser-files', () => {
        if (this.active) this.start()
      }),
      this._settings.connect('changed::connect-browser-port', () => {
        if (this.active) this.start()
      }),
    ]

    this._mirror()
  }

  disable() {
    for (const id of this._settingsIds) this._settings?.disconnect(id)
    this._settingsIds = []
    this.stop('desligado')
  }

  /* O gerenciador liga os dois módulos depois: o upload do navegador passa a
   * entrar no histórico do módulo de arquivos quando ele existe. */
  setFilesService(files) {
    this._files = files ?? null
  }

  /* ------------------------------------------------------------ estado */

  get active() {
    return Boolean(this._server)
  }

  get url() {
    return this._url
  }

  get port() {
    return this._port
  }

  get expiresAt() {
    return this._expiresAt
  }

  get files() {
    return this._filesList.map((file) => ({ ...file }))
  }

  get total() {
    return this._filesList.reduce((sum, file) => sum + file.size, 0)
  }

  /* --------------------------------------------------------- ciclo HTTP */

  /**
   * Sobe (ou reinicia) o link com os arquivos escolhidos.
   * @param {string[]|null} paths vazio = usa `connect-browser-files`
   */
  start(paths = null) {
    this.stop('reiniciado')

    const selected = paths ?? this._settings?.get_strv('connect-browser-files') ?? []
    this._filesList = this._collect(selected)

    if (!this._filesList.length) {
      this._publish(SHARE_EVENT.ERROR, {
        message: 'Escolha arquivos ou pastas em Preferências → Connect → Envio via Navegador.',
      })
      this._mirror()
      return { ok: false, error: 'Nenhum arquivo para compartilhar.' }
    }

    this._host = localIPv4()
    this._token = makeToken()

    const server = new Soup.Server()
    server.add_handler('/s', (_server, message) => this._handle(message))

    const preferred = Math.trunc(Number(this._settings?.get_int('connect-browser-port'))) || 53321

    try {
      server.listen_all(preferred, Soup.ServerListenOptions.IPV4_ONLY)
      this._port = preferred
    } catch {
      try {
        // Porta ocupada: o sistema escolhe uma livre e o link mostra qual é.
        server.listen_all(0, Soup.ServerListenOptions.IPV4_ONLY)
        this._port = this._portFromServer(server) || preferred
      } catch (error) {
        this._publish(SHARE_EVENT.ERROR, {
          message: 'Não foi possível abrir o link para o navegador.',
          detail: String(error?.message ?? error),
        })
        this._mirror()
        return { ok: false, error: 'Não foi possível abrir a porta.' }
      }
    }

    this._server = server
    this._url = `http://${this._host}:${this._port}/s/${this._token}/`

    const minutes = Math.max(1, Math.trunc(Number(this._settings?.get_int('connect-browser-ttl'))) || 15)
    this._expiresAt = Date.now() + minutes * 60 * 1000
    this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, minutes * 60, () => {
      this._timerId = 0
      this.stop('expirou')
      return GLib.SOURCE_REMOVE
    })

    this._mirror()
    this._publish(SHARE_EVENT.STARTED, this.state())
    return { ok: true, url: this._url, port: this._port }
  }

  stop(reason = 'parado') {
    if (this._timerId) {
      GLib.source_remove(this._timerId)
      this._timerId = 0
    }

    const wasActive = Boolean(this._server)
    if (this._server) {
      try {
        this._server.disconnect()
      } catch {
        // já parado
      }
    }

    this._server = null
    this._url = ''
    this._port = 0
    this._expiresAt = 0
    this._token = ''
    this._filesList = []

    this._mirror()

    if (wasActive) this._publish(SHARE_EVENT.STOPPED, { reason })
    return wasActive
  }

  state() {
    return {
      active: this.active,
      url: this._url,
      port: this._port,
      expiresAt: this._expiresAt,
      files: this._filesList.length,
      total: this.total,
      names: this._filesList.slice(0, 3).map((file) => file.name),
    }
  }

  _portFromServer(server) {
    try {
      const uris = server.get_uris()
      if (!uris?.length) return 0
      return Number(GLib.Uri.parse(uris[0], GLib.UriFlags.NONE).get_port()) || 0
    } catch {
      return 0
    }
  }

  _collect(paths) {
    const files = []

    for (const path of paths ?? []) {
      if (files.length >= MAX_SHARE_FILES) break

      const file = Gio.File.new_for_path(String(path))
      let info
      try {
        info = file.query_info(
          'standard::type,standard::size,standard::name,standard::display-name',
          Gio.FileQueryInfoFlags.NONE,
          null,
        )
      } catch {
        continue
      }

      if (info.get_file_type() === Gio.FileType.DIRECTORY) {
        this._walk(file, info.get_display_name() ?? info.get_name(), files)
        continue
      }

      if (info.get_file_type() !== Gio.FileType.REGULAR) continue
      files.push({
        path: file.get_path(),
        name: info.get_display_name() ?? info.get_name(),
        size: Number(info.get_size()) || 0,
      })
    }

    return files
  }

  _walk(directory, prefix, files) {
    let children
    try {
      children = directory.enumerate_children(
        'standard::type,standard::size,standard::name,standard::display-name',
        Gio.FileQueryInfoFlags.NONE,
        null,
      )
    } catch {
      return
    }

    for (let info = children.next_file(null); info; info = children.next_file(null)) {
      if (files.length >= MAX_SHARE_FILES) break
      const child = children.get_child(info)
      const name = info.get_display_name() ?? info.get_name()

      if (info.get_file_type() === Gio.FileType.DIRECTORY) {
        this._walk(child, `${prefix}/${name}`, files)
        continue
      }

      if (info.get_file_type() !== Gio.FileType.REGULAR) continue
      files.push({ path: child.get_path(), name: `${prefix}/${name}`, size: Number(info.get_size()) || 0 })
    }

    children.close(null)
  }

  /* ----------------------------------------------------------- rotas */

  _handle(message) {
    const path = message.get_uri().get_path() ?? ''
    const prefix = `/s/${this._token}`

    if (!this._token || !path.startsWith(prefix)) {
      this._text(message, 404, 'Link inválido ou expirado.');
      return
    }

    const rest = path.slice(prefix.length) || '/'

    if (rest === '/' || rest === '') {
      this._page(message)
      return
    }

    if (rest.startsWith('/f/')) {
      this._download(message, rest.slice(3))
      return
    }

    if (rest === '/u') {
      this._upload(message)
      return
    }

    this._text(message, 404, 'Caminho desconhecido.');
  }

  _page(message) {
    const rows = this._filesList
      .map((file, index) => `
        <li>
          <span class="name">${escapeHtml(file.name)}</span>
          <span class="meta">${escapeHtml(formatBytes(file.size))}</span>
          <a class="button" href="/s/${this._token}/f/${index}" download>Baixar</a>
        </li>`)
      .join('')

    const remaining = Math.max(0, Math.ceil((this._expiresAt - Date.now()) / 60000))

    const html = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ModuDock — arquivos</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: system-ui, sans-serif; margin: 0; padding: 24px; background: Canvas; color: CanvasText; }
  main { max-width: 640px; margin: 0 auto; }
  h1 { font-size: 1.4rem; margin: 0 0 4px; }
  p.note { opacity: .7; margin: 0 0 20px; font-size: .9rem; }
  ul { list-style: none; padding: 0; margin: 0 0 24px; }
  li { display: flex; align-items: center; gap: 12px; padding: 10px 12px; border-radius: 10px; background: color-mix(in srgb, CanvasText 6%, transparent); margin-bottom: 8px; }
  li .name { flex: 1; word-break: break-all; }
  li .meta { opacity: .65; font-size: .85rem; }
  a.button, button { border: 0; border-radius: 999px; padding: 8px 16px; background: AccentColor; color: AccentColorText; text-decoration: none; font-size: .9rem; cursor: pointer; }
  .upload { border-radius: 12px; padding: 16px; background: color-mix(in srgb, CanvasText 6%, transparent); }
  .upload h2 { font-size: 1rem; margin: 0 0 12px; }
  #status { min-height: 1.2em; font-size: .9rem; opacity: .8; margin-top: 10px; }
</style>
</head>
<body>
<main>
  <h1>ModuDock</h1>
  <p class="note">${this._filesList.length} arquivo(s) · ${escapeHtml(formatBytes(this.total))} · link válido por ~${remaining} min</p>
  <ul>${rows}</ul>
  <div class="upload">
    <h2>Enviar arquivo para o computador</h2>
    <input type="file" id="file" multiple>
    <button id="send">Enviar</button>
    <div id="status"></div>
  </div>
</main>
<script>
  const status = document.getElementById('status');
  document.getElementById('send').addEventListener('click', async () => {
    const input = document.getElementById('file');
    if (!input.files.length) { status.textContent = 'Escolha um arquivo primeiro.'; return; }
    for (const file of input.files) {
      status.textContent = 'Enviando ' + file.name + '…';
      const response = await fetch('/s/${this._token}/u?name=' + encodeURIComponent(file.name), {
        method: 'PUT',
        body: file,
      });
      if (!response.ok) { status.textContent = 'Falhou: ' + file.name; return; }
    }
    status.textContent = 'Pronto! Os arquivos chegaram na pasta do ModuDock.';
    input.value = '';
    setTimeout(() => location.reload(), 1200);
  });
</script>
</body>
</html>`

    this._respond(message, 200, 'text/html; charset=utf-8', html)
  }

  _download(message, rawIndex) {
    const index = Math.trunc(Number(rawIndex))
    const file = this._filesList[index]

    if (!file) {
      this._text(message, 404, 'Arquivo não encontrado.');
      return
    }

    if (file.size > MAX_UPLOAD_BYTES) {
      this._text(message, 413, 'Arquivo grande demais para este link.')
      return
    }

    try {
      const [, contents] = GLib.file_get_contents(file.path)
      const name = fileNameOf(file.name)
      message.get_response_headers().append(
        'Content-Disposition',
        `attachment; filename="${encodeURIComponent(name)}"`,
      )
      message.get_response_headers().append('Cache-Control', 'no-store')
      this._respond(message, 200, mimeFor(name), contents)
    } catch (error) {
      this._text(message, 500, `Não foi possível ler o arquivo: ${error?.message ?? error}`)
    }
  }

  _upload(message) {
    if (message.get_method() !== 'PUT') {
      this._text(message, 405, 'Use PUT.');
      return
    }

    if (!this._host) {
      this._text(message, 503, 'Link parado.');
      return
    }

    const name = sanitizeName(this._queryParam(message, 'name'))
    let data = null

    try {
      data = message.get_request_body?.()?.data ?? null
    } catch {
      data = null
    }

    if (!data || !data.length) {
      this._text(message, 400, 'Corpo vazio.');
      return
    }

    if (data.length > MAX_UPLOAD_BYTES) {
      this._text(message, 413, 'Arquivo grande demais para este módulo (512 MB).')
      return
    }

    try {
      const folder = resolveDownloadFolder(this._settings)
      GLib.mkdir_with_parents(folder.get_path(), 0o755)

      let destination = folder.get_child(name)
      if (destination.query_exists(null)) {
        const dot = name.lastIndexOf('.')
        const base = dot > 0 ? name.slice(0, dot) : name
        const extension = dot > 0 ? name.slice(dot) : ''
        for (let index = 1; index < 1000 && destination.query_exists(null); index++)
          destination = folder.get_child(`${base} (${index})${extension}`)
      }

      const stream = destination.create(Gio.FileCreateFlags.NONE, null)
      try {
        stream.write_all(data, null)
      } finally {
        stream.close(null)
      }

      this._files?.recordBrowserUpload(
        destination.get_basename(),
        data.length,
        destination.get_path(),
      )

      this._respond(message, 200, 'application/json', JSON.stringify({
        ok: true,
        name: destination.get_basename(),
        folder: shortPath(folder.get_path()),
      }))
    } catch (error) {
      this._text(message, 500, `Não foi possível gravar: ${error?.message ?? error}`)
    }
  }

  _queryParam(message, key) {
    try {
      const query = message.get_uri().get_query() ?? ''
      for (const part of query.split('&')) {
        const [name, value] = part.split('=')
        if (name === key) return decodeURIComponent(value ?? '')
      }
    } catch {
      // sem query
    }
    return ''
  }

  _text(message, status, body) {
    this._respond(message, status, 'text/plain; charset=utf-8', body)
  }

  _respond(message, status, contentType, body) {
    try {
      message.set_status(status, null)
      message.set_response(contentType, Soup.MemoryUse.COPY, body)
    } catch (error) {
      console.error(`ModuDock: resposta do link do navegador falhou — ${error}`)
    }
  }

  /* ---------------------------------------------------------- espelho */

  /* As Preferências leem estes dois campos para mostrar o link ativo. */
  _mirror() {
    if (!this._settings) return

    try {
      this._settings.set_string('connect-browser-url', this._url)
      this._settings.set_boolean('connect-browser-active', this.active)
    } catch {
      // schema antigo
    }
  }

  _publish(type, data) {
    try {
      this._core?.publish?.(type, data)
    } catch (error) {
      console.error(`ModuDock: evento ${type} do navegador falhou — ${error}`)
    }
  }
}
