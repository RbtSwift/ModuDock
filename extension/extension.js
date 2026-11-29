/*
 * Pad2PS Dock — unified fork of Dash to Panel and ArcMenu.
 *
 * The taskbar is the real Dash to Panel code base (src/panel/), the application
 * menu is the real ArcMenu code base (src/menu/). Both run under this single
 * GNOME Shell extension lifecycle and share one panel: the ArcMenu button is
 * placed inside the Dash to Panel panel instead of GNOME's stock Main.panel.
 *
 * Dash to Panel: Copyright 2016 Jason DeRose (jderose9) and Charles Gagnon (charlesg99)
 * ArcMenu: Copyright 2017-2026 ArcMenu contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 2 of the License, or
 * (at your option) any later version.
 */

import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import Shell from 'gi://Shell'

import * as Config from 'resource:///org/gnome/shell/misc/config.js'
import * as Main from 'resource:///org/gnome/shell/ui/main.js'
import { EventEmitter } from 'resource:///org/gnome/shell/misc/signals.js'
import {
  Extension,
  gettext as _,
} from 'resource:///org/gnome/shell/extensions/extension.js'

/*
 * Estes módulos só são importados dentro de enable(): eles registram classes
 * GObject com o mesmo nome de tipo da instalação estável (Gjs_panel_panel_Panel
 * e cia.). Se os dois lados forem importados no mesmo processo o Shell aborta
 * com "Type name ... is already registered", então a Beta só carrega o dock
 * quando a estável está desligada.
 */
let AppIcons = null
let PanelManager = null
let PanelSettings = null
let Utils = null
let MenuSubsystem = null
let ModuleManager = null

async function loadSources() {
  if (PanelManager) return

  ;[AppIcons, PanelManager, PanelSettings, Utils, MenuSubsystem, ModuleManager] =
    await Promise.all([
      import('./src/panel/appIcons.js'),
      import('./src/panel/panelManager.js'),
      import('./src/panel/panelSettings.js'),
      import('./src/panel/utils.js'),
      import('./src/menu/menuSubsystem.js'),
      import('./src/modules/moduleManager.js'),
    ])
}

const UBUNTU_DOCK_UUID = 'ubuntu-dock@ubuntu.com'

/* A versão estável e a Beta são o mesmo dock: não podem rodar juntas. */
const STABLE_UUID = 'pad2ps-dock@rbtswift'

function isStableEnabled() {
  const enabled = global.settings.get_strv('enabled-extensions')
  const disabled = global.settings.get_strv('disabled-extensions')

  return enabled.includes(STABLE_UUID) && !disabled.includes(STABLE_UUID)
}

import {
  GETTEXT_DOMAIN,
  MENU_SCHEMA,
  MODULES_SCHEMA,
  PANEL_SCHEMA,
} from './src/core/schemas.js'

let panelManager = null
let startupCompleteHandler = 0
let ubuntuDockDelayId = 0

/*
 * These live bindings are the contract of the ported Dash to Panel sources:
 * src/panel/*.js import them from './extension.js', which re-exports this file.
 */
export let DTP_EXTENSION = null
export let SETTINGS = null
export let DESKTOPSETTINGS = null
export let TERMINALSETTINGS = null
export let NOTIFICATIONSSETTINGS = null
export let PERSISTENTSTORAGE = null
export let EXTENSION_PATH = null
export let tracker = null

/* The ArcMenu subsystem, exposed for the preferences and other extensions. */
export let MENU = null

export default class Pad2PSDockExtension extends Extension {
  constructor(metadata) {
    super(metadata)

    // metadata already declares the domain; this keeps it explicit and binds
    // locale/ for every module that imports gettext from extension.js.
    this.initTranslations(GETTEXT_DOMAIN)

    this._realHasOverview = Main.sessionMode.hasOverview

    // persists until gnome-shell is restarted, even if the extension is disabled
    PERSISTENTSTORAGE = {}
  }

  async enable() {
    if (this._running || this._starting) return

    if (isStableEnabled()) {
      this._warnConflict()
      return
    }

    this._starting = true
    await loadSources()
    this._running = true
    this._starting = false

    DTP_EXTENSION = this
    SETTINGS = this.getSettings(PANEL_SCHEMA)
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

    // global object the panel exposes to other extensions
    global.dashToPanel = new EventEmitter()

    // unified Pad2PS entry point: the menu needs the panel, the prefs need both
    global.pad2psDock = {
      extension: this,
      panelSettings: SETTINGS,
      menuSettings: this.getSettings(MENU_SCHEMA),
      panels: [],
    }

    this.getSettings().set_boolean('prefs-opened', false)

    await PanelSettings.init(SETTINGS)

    // map legacy monitor-index settings to monitor ids
    PanelSettings.adjustMonitorSettings(SETTINGS)

    // if new version, display a notification linking to release notes
    if (this.metadata.version != SETTINGS.get_int('extension-version')) {
      Utils.notify(
        _('Pad2PS Dock has been updated!'),
        _('You are now running version') + ` ${this.metadata['version-name']}.`,
        'software-update-available-symbolic',
        Gio.icon_new_for_string(`${this.path}/assets/pad2ps-dock-beta-zorin-symbolic.svg`),
        {
          text: _(`See what's new`),
          func: () =>
            Gio.app_info_launch_default_for_uri(
              `${this.metadata.url}/releases/tag/v${this.metadata['version-name']}`,
              global.create_app_launch_context(0, -1),
            ),
        },
      )

      SETTINGS.set_int('extension-version', this.metadata.version)
    }

    Main.layoutManager.startInOverview = !SETTINGS.get_boolean(
      'hide-overview-on-startup',
    )

    if (
      SETTINGS.get_boolean('hide-overview-on-startup') &&
      Main.layoutManager._startingUp
    ) {
      Main.sessionMode.hasOverview = false
      startupCompleteHandler = Main.layoutManager.connect(
        'startup-complete',
        () => {
          Main.sessionMode.hasOverview = this._realHasOverview

          if (Config.PACKAGE_VERSION >= '50') Main.overview.hide()
        },
      )
    }

    this.enableGlobalStyles()

    const completeEnable = () => {
      panelManager = new PanelManager.PanelManager()
      panelManager.enable()
      ubuntuDockDelayId = 0

      // global.pad2psDock.panels is published by PanelManager.enable()
      global.pad2psDock.panels = panelManager.allPanels ?? []

      this._startMenu()
      this._startModules()

      return GLib.SOURCE_REMOVE
    }

    // disable ubuntu dock if present
    if (Main.extensionManager._extensionOrder.indexOf(UBUNTU_DOCK_UUID) >= 0) {
      const disabled = global.settings.get_strv('disabled-extensions')

      if (disabled.indexOf(UBUNTU_DOCK_UUID) < 0) {
        disabled.push(UBUNTU_DOCK_UUID)
        global.settings.set_strv('disabled-extensions', disabled)

        // wait so ubuntu dock can disable itself and restore the showappsbutton
        ubuntuDockDelayId = GLib.timeout_add(
          GLib.PRIORITY_DEFAULT,
          200,
          completeEnable,
        )
      } else completeEnable()
    } else completeEnable()
  }

  _startMenu() {
    if (this._menu) return

    this._menu = new MenuSubsystem.MenuSubsystem(this)
    this._menu.enable()
    MENU = this._menu
  }

  _startModules() {
    if (this._modules) return

    this._modules = new ModuleManager.ModuleManager(
      this,
      this.getSettings(MODULES_SCHEMA),
    )
    this._modules.enable()

    if (global.pad2psDock) global.pad2psDock.modules = this._modules
  }

  /*
   * Avisa em vez de estourar: o Shell mostraria "Falha ao carregar" e as duas
   * cópias registrariam os mesmos tipos GObject no mesmo processo. Não dá para
   * retomar depois de desligar a estável na mesma sessão — o GJS não desregistra
   * tipos —, então o texto pede para entrar de novo na sessão.
   */
  _warnConflict() {
    Main.notify(
      _('Pad2PS Dock (Beta Zorin) não iniciou'),
      _(
        'A versão estável do Pad2PS Dock está ativa. As duas são o mesmo dock e registram as mesmas classes, então só uma pode rodar por sessão: desative a estável em Extensões e entre de novo na sessão.',
      ),
    )
  }

  disable() {
    if (!this._running) {
      this._starting = false
      return
    }

    this._running = false

    if (ubuntuDockDelayId) GLib.Source.remove(ubuntuDockDelayId)
    ubuntuDockDelayId = 0

    // os módulos também vivem na barra: saem antes do painel
    if (this._modules) {
      this._modules.disable()
      this._modules = null
    }

    // the menu lives inside the panel: remove it before the panel goes away
    if (this._menu) {
      this._menu.disable()
      this._menu = null
      MENU = null
    }

    PanelSettings.disable(SETTINGS)
    panelManager?.disable()
    panelManager = null
    PanelSettings.clearCache()

    DTP_EXTENSION = null
    SETTINGS = null
    DESKTOPSETTINGS = null
    TERMINALSETTINGS = null
    NOTIFICATIONSSETTINGS = null

    delete global.dashToPanel
    delete global.pad2psDock

    this.disableGlobalStyles()

    AppIcons.resetRecentlyClickedApp()

    if (startupCompleteHandler) {
      Main.layoutManager.disconnect(startupCompleteHandler)
      startupCompleteHandler = 0
    }

    Main.sessionMode.hasOverview = this._realHasOverview
  }

  openPreferences() {
    if (!Utils) {
      super.openPreferences()
      return
    }

    if (SETTINGS.get_boolean('prefs-opened')) {
      const prefsWindow = Utils.getAllMetaWindows().find(
        (w) =>
          w.title == 'Pad2PS Dock' &&
          w.wm_class == 'org.gnome.Shell.Extensions',
      )

      if (prefsWindow) Main.activateWindow(prefsWindow)

      return
    }

    super.openPreferences()
  }

  resetGlobalStyles() {
    this.disableGlobalStyles()
    this.enableGlobalStyles()
  }

  enableGlobalStyles() {
    const globalBorderRadius = SETTINGS.get_int('global-border-radius')

    if (globalBorderRadius)
      Main.layoutManager.uiGroup.add_style_class_name(
        `br${globalBorderRadius * 4}`,
      )
  }

  disableGlobalStyles() {
    ;['br4', 'br8', 'br12', 'br16', 'br20'].forEach((c) =>
      Main.layoutManager.uiGroup.remove_style_class_name(c),
    )
  }
}
