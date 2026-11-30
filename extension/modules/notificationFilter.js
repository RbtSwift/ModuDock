/*
 * Pad2PS Dock Beta Zorin — sem aviso de outros projetos.
 *
 * O menu e a barra do Zorin ocupam o lugar de ArcMenu, Dash to Panel, Dash to
 * Dock e dos docks Pad2PS anteriores. Quando algum deles (ou um parente) ainda
 * está instalado, ele aparece na lista de notificações e como banner no meio da
 * tela. Aqui a entrega de notificações dessas fontes é descartada antes de
 * virar banner, e as que já estavam na lista saem junto quando a extensão liga.
 *
 * A filtragem acontece em MessageTray.Source.prototype.showNotification /
 * addNotification — o mesmo caminho de Main.notify() e de qualquer extensão,
 * por isso a correção vale para avisos que já existem hoje. Ao desabilitar, os
 * métodos originais voltam ao lugar e nada fica alterado na Shell.
 *
 * Os nomes vêm da chave pad2ps-silenced-projects (texto livre, comparação sem
 * diferenciar maiúsculas: "Pad2PS" cobre "Pad2PS Dock Beta" e "Pad2PS Dock").
 */

import * as Main from 'resource:///org/gnome/shell/ui/main.js'
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js'

const METHODS = ['showNotification', 'addNotification']

let mutedNames = new Set()
let patch = null

function isMuted(source) {
  if (!mutedNames.size) return false

  const title = String(source?.title ?? '').toLowerCase()
  if (!title) return false

  for (const name of mutedNames) {
    if (title.includes(name)) return true
  }
  return false
}

function installPatch() {
  if (patch) return true

  const prototype = MessageTray.Source?.prototype
  if (!prototype) return false

  const originals = new Map()
  for (const method of METHODS) {
    const original = prototype[method]
    if (typeof original !== 'function') continue

    originals.set(method, original)
    prototype[method] = function (...args) {
      if (isMuted(this)) {
        try {
          args[0]?.destroy?.()
        } catch {
          // notificação de outra versão da Shell: só descarta
        }
        return
      }
      return original.apply(this, args)
    }
  }

  patch = { prototype, originals }
  return true
}

function removePatch() {
  if (!patch) return

  for (const [method, original] of patch.originals)
    patch.prototype[method] = original

  patch = null
}

/** Tira da lista as fontes silenciadas que já estavam lá. */
function purgeExisting() {
  let sources = null
  try {
    sources = Main.messageTray?._sources ?? null
  } catch {
    sources = null
  }
  if (!sources) return

  const list = sources instanceof Map
    ? [...sources.values()]
    : typeof sources.values === 'function'
      ? [...sources.values()]
      : Array.isArray(sources)
        ? sources
        : []

  for (const source of list) {
    if (!isMuted(source)) continue
    try {
      source.destroy()
    } catch {
      // fonte de outra extensão já destruída
    }
  }
}

export class Pad2psNotificationFilter {
  /** @param {Gio.Settings} settings schema org.gnome.shell.extensions.zorin-modules */
  constructor(settings) {
    this._settings = settings
  }

  enable() {
    this._settings.connectObject(
      'changed::pad2ps-silence-enabled', () => this._refresh(), this)
    this._settings.connectObject(
      'changed::pad2ps-silenced-projects', () => this._refresh(), this)

    this._refresh()
  }

  disable() {
    try {
      this._settings.disconnectObject(this)
    } catch {
      // teardown da Shell
    }

    mutedNames = new Set()
    removePatch()
  }

  _refresh() {
    mutedNames = new Set(
      this._settings
        .get_strv('pad2ps-silenced-projects')
        .map((name) => name.trim().toLowerCase())
        .filter((name) => name.length > 0),
    )

    if (!this._settings.get_boolean('pad2ps-silence-enabled')) {
      removePatch()
      return
    }

    if (!installPatch()) {
      console.error('Pad2PS Dock (Beta): não foi possível filtrar notificações')
      return
    }

    purgeExisting()
  }
}
