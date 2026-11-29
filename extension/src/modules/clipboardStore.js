/*
 * Pad2PS Dock (Beta Zorin) — Módulo 2: modelo e cache da área de transferência.
 *
 * Porte reduzido do motor do Clipboard Indicator
 * (https://github.com/Tudmotu/gnome-shell-extension-clipboard-indicator),
 * MIT, Copyright (c) 2014 Yotam Bar-On e contribuidores. A ideia que veio de
 * lá e que resolve o módulo: uma entrada é `mimetype + bytes` (texto ou
 * imagem), o histórico vive em disco e as imagens têm um arquivo próprio —
 * nada de recapturar o conteúdo do popover a cada leitura.
 *
 * O restante da extensão segue GPL-2.0-or-later; este arquivo mantém a nota
 * MIT acima por ser derivado do original.
 */

import Gio from 'gi://Gio'
import GLib from 'gi://GLib'

/** Uma entrada do histórico: o mimetype decide se são texto ou imagem. */
export class ClipboardEntry {
  #hash = null
  #text = null

  static isTextMimetype(mimetype) {
    return mimetype.startsWith('text/') ||
      mimetype === 'STRING' ||
      mimetype === 'UTF8_STRING'
  }

  constructor(mimetype, bytes, pinned = false) {
    this._mimetype = mimetype
    this._bytes = bytes
    this.pinned = pinned
  }

  mimetype() {
    return this._mimetype
  }

  isText() {
    return ClipboardEntry.isTextMimetype(this._mimetype)
  }

  isImage() {
    return this._mimetype.startsWith('image/')
  }

  getStringValue() {
    if (!this.isText()) return 'Imagem copiada'
    this.#text ??= new TextDecoder().decode(this._bytes)
    return this.#text
  }

  setText(text) {
    if (!this.isText()) return
    this._bytes = new TextEncoder().encode(text)
    this.#text = null
    this.#hash = null
  }

  asBytes() {
    return GLib.Bytes.new(this._bytes)
  }

  /** Hash do conteúdo: identifica a entrada e nomeia o arquivo da imagem. */
  hash() {
    this.#hash ??= GLib.Bytes.new(this._bytes).hash()
    return this.#hash
  }

  equals(other) {
    return other instanceof ClipboardEntry &&
      other.mimetype() === this._mimetype &&
      other.hash() === this.hash()
  }
}

/**
 * Histórico em disco: `registry.txt` com o JSON das entradas e um arquivo por
 * imagem, ambos em ~/.cache/pad2ps-dock-beta-zorin@rbtswift/clipboard.
 */
export class ClipboardStore {
  #writing = false
  #pending = null

  constructor() {
    this._dir = GLib.build_filenamev([
      GLib.get_user_cache_dir(),
      'pad2ps-dock-beta-zorin@rbtswift',
      'clipboard',
    ])
    this._path = GLib.build_filenamev([this._dir, 'registry.txt'])
  }

  /**
   * Caminho do arquivo da imagem, com extensão.
   *
   * Sem extensão o GdkPixbuf até fareja o formato, mas ícone de arquivo do St
   * depende do nome para escolher o carregador — foi por isso que a miniatura
   * ficava no ícone genérico.
   */
  imagePath(entry) {
    const extensions = {
      'image/png': '.png',
      'image/jpeg': '.jpg',
      'image/webp': '.webp',
      'image/gif': '.gif',
    }
    const extension = extensions[entry.mimetype()] ?? '.png'
    return GLib.build_filenamev([this._dir, `${entry.hash()}${extension}`])
  }

  hasImage(entry) {
    return GLib.file_test(this.imagePath(entry), GLib.FileTest.EXISTS)
  }

  /** Lê o histórico salvo; qualquer problema vira histórico vazio. */
  read() {
    return new Promise((resolve) => {
      GLib.mkdir_with_parents(this._dir, 0o700)

      if (!GLib.file_test(this._path, GLib.FileTest.EXISTS)) {
        resolve([])
        return
      }

      Gio.File.new_for_path(this._path).load_contents_async(null, (file, result) => {
        let contents = null
        try {
          [, contents] = file.load_contents_finish(result)
        } catch (error) {
          console.error(`Pad2PS Dock (Beta Zorin): não foi possível ler o histórico — ${error}`)
          resolve([])
          return
        }

        let raw = []
        try {
          const parsed = JSON.parse(new TextDecoder().decode(contents))
          raw = Array.isArray(parsed) ? parsed : []
        } catch (error) {
          console.error(`Pad2PS Dock (Beta Zorin): histórico ilegível, começando vazio — ${error}`)
        }

        resolve(raw
          .map((item) => this._fromJSON(item))
          .filter((entry) => entry !== null))
      })
    })
  }

  _fromJSON(item) {
    if (typeof item?.contents !== 'string') return null

    const mimetype = item.mimetype || 'text/plain;charset=utf-8'
    const pinned = item.pinned === true

    if (ClipboardEntry.isTextMimetype(mimetype))
      return new ClipboardEntry(mimetype, new TextEncoder().encode(item.contents), pinned)

    // Imagem: o JSON guarda o nome do arquivo; sem o arquivo a entrada morre.
    const path = GLib.build_filenamev([this._dir, GLib.path_get_basename(item.contents)])
    if (!GLib.file_test(path, GLib.FileTest.EXISTS)) return null

    try {
      const [, bytes] = Gio.File.new_for_path(path).load_contents(null)
      return new ClipboardEntry(mimetype, bytes, pinned)
    } catch (error) {
      console.error(`Pad2PS Dock (Beta Zorin): imagem do histórico indisponível — ${error}`)
      return null
    }
  }

  /** Grava o histórico; as imagens são salvas antes do JSON que as cita. */
  write(entries) {
    const pending = entries
      .filter((entry) => entry.isImage())
      .map((entry) => this.saveImage(entry))

    Promise.all(pending)
      .catch((error) => console.error(`Pad2PS Dock (Beta Zorin): falha ao salvar imagem — ${error}`))
      .then(() => this._writeRegistry(entries))
  }

  _writeRegistry(entries) {
    const registry = entries.map((entry) => ({
      mimetype: entry.mimetype(),
      pinned: entry.pinned,
      contents: entry.isImage()
        ? GLib.path_get_basename(this.imagePath(entry))
        : entry.getStringValue(),
    }))

    this.#pending = JSON.stringify(registry)
    if (!this.#writing) this._flush()
  }

  _flush() {
    const contents = new GLib.Bytes(this.#pending)
    this.#pending = null
    this.#writing = true

    GLib.mkdir_with_parents(this._dir, 0o700)

    // REPLACE_DESTINATION sempre grava um temporário e renomeia por cima: duas
    // gravações encavaladas não deixam o rabo da maior atrás da menor.
    Gio.File.new_for_path(this._path).replace_contents_bytes_async(
      contents, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null,
      (file, result) => {
        try {
          file.replace_contents_finish(result)
        } catch (error) {
          console.error(`Pad2PS Dock (Beta Zorin): falha ao gravar o histórico — ${error}`)
        }

        this.#writing = false
        if (this.#pending !== null) this._flush()
      })
  }

  saveImage(entry) {
    if (this.hasImage(entry)) return Promise.resolve()

    GLib.mkdir_with_parents(this._dir, 0o700)

    return new Promise((resolve) => {
      Gio.File.new_for_path(this.imagePath(entry)).replace_contents_bytes_async(
        entry.asBytes(), null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null,
        (file, result) => {
          try {
            file.replace_contents_finish(result)
          } catch (error) {
            console.error(`Pad2PS Dock (Beta Zorin): falha ao gravar a imagem — ${error}`)
          }
          resolve()
        })
    })
  }

  removeImage(entry) {
    if (!entry.isImage() || !this.hasImage(entry)) return

    Gio.File.new_for_path(this.imagePath(entry)).delete_async(
      GLib.PRIORITY_DEFAULT, null, (file, result) => {
        try {
          file.delete_finish(result)
        } catch (error) {
          console.error(`Pad2PS Dock (Beta Zorin): falha ao apagar a imagem — ${error}`)
        }
      })
  }
}
