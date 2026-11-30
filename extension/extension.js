/*
 * This file is part of the Zorin Taskbar extension for Zorin OS.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 2 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 *
 */

import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import Shell from 'gi://Shell'

import * as Main from 'resource:///org/gnome/shell/ui/main.js'
import { EventEmitter } from 'resource:///org/gnome/shell/misc/signals.js'
import {
  Extension,
  gettext as _,
} from 'resource:///org/gnome/shell/extensions/extension.js'
import * as PanelSettings from './panelSettings.js'

import * as PanelManager from './panelManager.js'
import * as AppIcons from './appIcons.js'
import * as Utils from './utils.js'
import ZorinMenu from './menu/extension.js'
import * as Pad2psTheme from './pad2psTheme.js'
import { ZorinModules } from './modules/manager.js'
import { Pad2psIconTheme } from './modules/iconTheme.js'
import { Pad2psNotificationFilter } from './modules/notificationFilter.js'

const ZORIN_DASH_UUID = 'zorin-dash@zorinos.com'

// O schema do menu é o segundo schema desta extensão: metadata.json declara um
// só, então ele é lido direto do schemas/ da extensão (getSettings() faz isso
// por dentro; o catch cobre versões em que isso mudou).
function getMenuSettings(extension) {
  const schemaId = 'org.gnome.shell.extensions.zorin-menu'
  try {
    return extension.getSettings(schemaId)
  } catch (e) {
    const source = Gio.SettingsSchemaSource.new_from_directory(
      `${extension.path}/schemas`,
      Gio.SettingsSchemaSource.get_default(),
      false,
    )
    return new Gio.Settings({ settings_schema: source.lookup(schemaId, true) })
  }
}
function getModulesSettings(extension) {
  const schemaId = 'org.gnome.shell.extensions.zorin-modules'
  try {
    return extension.getSettings(schemaId)
  } catch (e) {
    const source = Gio.SettingsSchemaSource.new_from_directory(
      `${extension.path}/schemas`,
      Gio.SettingsSchemaSource.get_default(),
      false,
    )
    return new Gio.Settings({ settings_schema: source.lookup(schemaId, true) })
  }
}

export const ZORIN_TILING_SHELL_UUID = 'zorin-tiling-shell@zorinos.com'

let panelManager
let zorinMenu
let zorinModules
let pad2psIconTheme
let pad2psNotificationFilter
let zorinDashDelayId = 0

export let DTP_EXTENSION = null
export let SETTINGS = null
export let TILINGSETTINGS = null
export let SHELLSETTINGS = null
export let DESKTOPSETTINGS = null
export let TERMINALSETTINGS = null
export let NOTIFICATIONSSETTINGS = null
export let PERSISTENTSTORAGE = null
export let EXTENSION_PATH = null
export let tracker = null

export default class ZorinTaskbarExtension extends Extension {
  constructor(metadata) {
    super(metadata)

    //create an object that persists until gnome-shell is restarted, even if the extension is disabled
    PERSISTENTSTORAGE = {}
  }

  async enable() {
    // Workaround for race condition in GNOME Shell where enable() may be called multiple times
    if (this._alreadyEnabled) {
      return
    }
    this._alreadyEnabled = true

    DTP_EXTENSION = this
    SETTINGS = this.getSettings('org.gnome.shell.extensions.zorin-taskbar')
    const tilingSchema = Gio.SettingsSchemaSource.get_default()?.lookup(
      'org.gnome.shell.extensions.zorin-tiling-shell',
      true,
    )
    if (tilingSchema)
      TILINGSETTINGS = new Gio.Settings({ settings_schema: tilingSchema })
    SHELLSETTINGS = new Gio.Settings({
      schema_id: 'org.gnome.shell',
    })
    DESKTOPSETTINGS = new Gio.Settings({
      schema_id: 'org.gnome.desktop.interface',
    })
    TERMINALSETTINGS = new Gio.Settings({
      schema_id: 'org.gnome.desktop.default-applications.terminal',
    })
    NOTIFICATIONSSETTINGS = new Gio.Settings({
      schema_id: 'org.gnome.desktop.notifications',
    })
    EXTENSION_PATH = this.path

    tracker = Shell.WindowTracker.get_default()

    //create a global object that can emit signals and conveniently expose functionalities to other extensions
    global.zorinTaskbar = new EventEmitter()

    await PanelSettings.init(SETTINGS)

    // To remove later, try to map settings using monitor indexes to monitor ids
    PanelSettings.adjustMonitorSettings(SETTINGS)

    this.enableGlobalStyles()

    this._pad2psSchemeChangedId = Pad2psTheme.connectPad2psColorScheme(
      () => {
        this._applyPad2psTheme()
        global.zorinTaskbar?.emit('pad2ps-theme-changed')
      },
    )
    this._applyPad2psTheme()

    let completeEnable = () => {
      panelManager = new PanelManager.PanelManager()
      panelManager.enable()
      zorinDashDelayId = 0

      // O menu do Zorin está dentro desta extensão. Ele entra depois da barra
      // porque se prende aos panelBox criados por PanelManager.enable(), que
      // publica global.zorinTaskbar.panels e emite 'panels-created' no fim.
      zorinMenu = new ZorinMenu(
        getMenuSettings(this),
        `${this.path}/menu`,
      )
      zorinMenu.enable()

      zorinModules = new ZorinModules(getModulesSettings(this))
      zorinModules.enable()

      // Tema de ícones (Reversal) e silenciamento dos avisos de outros
      // menus/docks: valem para a sessão inteira, não são módulo da barra.
      const pad2psSettings = getModulesSettings(this)
      pad2psIconTheme = new Pad2psIconTheme(pad2psSettings)
      pad2psIconTheme.enable()
      pad2psNotificationFilter = new Pad2psNotificationFilter(pad2psSettings)
      pad2psNotificationFilter.enable()

      return GLib.SOURCE_REMOVE
    }

    // disable Zorin Dash if present
    if (Main.extensionManager._extensionOrder.indexOf(ZORIN_DASH_UUID) >= 0) {
      let disabled = global.settings.get_strv('disabled-extensions')

      if (disabled.indexOf(ZORIN_DASH_UUID) < 0) {
        disabled.push(ZORIN_DASH_UUID)
        global.settings.set_strv('disabled-extensions', disabled)

        // wait a bit so Zorin Dash can disable itself and restore the showappsbutton
        zorinDashDelayId = GLib.timeout_add(
          GLib.PRIORITY_DEFAULT,
          200,
          completeEnable,
        )
      } else {
        // Zorin Dash is already disabled, proceed immediately
        completeEnable()
      }
    } else completeEnable()
  }

  disable() {
    if (zorinDashDelayId) GLib.Source.remove(zorinDashDelayId)
    zorinDashDelayId = 0

    zorinMenu?.disable()
    zorinMenu = null

    zorinModules?.disable()
    zorinModules = null

    pad2psNotificationFilter?.disable()
    pad2psNotificationFilter = null
    pad2psIconTheme?.disable()
    pad2psIconTheme = null

    panelManager?.disable()
    PanelSettings.clearCache()

    DTP_EXTENSION = null
    SETTINGS = null
    TILINGSETTINGS = null
    SHELLSETTINGS = null
    DESKTOPSETTINGS = null
    TERMINALSETTINGS = null
    NOTIFICATIONSSETTINGS = null
    panelManager = null
    tracker = null

    delete global.zorinTaskbar

    Pad2psTheme.disconnectPad2psColorScheme(this._pad2psSchemeChangedId)
    this._pad2psSchemeChangedId = 0
    this._clearPad2psTheme()

    this.disableGlobalStyles()

    AppIcons.resetRecentlyClickedApp()

    this._alreadyEnabled = false
  }

  resetGlobalStyles() {
    this.disableGlobalStyles()
    this.enableGlobalStyles()
  }

  _applyPad2psTheme() {
    const uiGroup = Main.layoutManager.uiGroup
    const schemeClass = Pad2psTheme.isPad2psDark()
      ? 'pad2ps-dark'
      : 'pad2ps-light'

    uiGroup.remove_style_class_name('pad2ps-light')
    uiGroup.remove_style_class_name('pad2ps-dark')
    uiGroup.add_style_class_name(schemeClass)
  }

  _clearPad2psTheme() {
    const uiGroup = Main.layoutManager.uiGroup

    uiGroup.remove_style_class_name('pad2ps-light')
    uiGroup.remove_style_class_name('pad2ps-dark')
  }

  enableGlobalStyles() {
    let globalBorderRadius = SETTINGS.get_int('global-border-radius')

    if (globalBorderRadius)
      Main.layoutManager.uiGroup.add_style_class_name(
        `br${globalBorderRadius * 5}`,
      )
  }

  disableGlobalStyles() {
    ;['br5', 'br10', 'br15', 'br20', 'br25'].forEach((c) =>
      Main.layoutManager.uiGroup.remove_style_class_name(c),
    )
  }
}
