/*
 * Pad2PS Dock — unified preferences window.
 *
 * One window with a left sidebar (src/core/prefsHost.js): every existing page
 * of both projects becomes exactly one sidebar entry, in the same order and
 * with the same title — the ArcMenu pages (General, Menu, Menu Button), the
 * five taskbar pages of Dash to Panel and the Pad2PS Dock "About & Credits"
 * page with the official logo. No page is merged or renamed.
 */

import GLib from 'gi://GLib'

import {
  GETTEXT_DOMAIN,
  MENU_SCHEMA,
  MODULES_SCHEMA,
  PANEL_SCHEMA,
} from './src/core/schemas.js'
import { AboutPage } from './src/aboutPage.js'
import { PreferencesHost } from './src/core/prefsHost.js'
import * as Constants from './src/menu/constants.js'
import ArcMenuPrefs from './src/menu/prefs.js'
import { GeneralPage } from './src/menu/settings/generalPage.js'
import { MenuButtonPage } from './src/menu/settings/menuButtonPage.js'
import { MenuPage } from './src/menu/settings/menuPage.js'
import { Preferences as PanelPreferences } from './src/panel/prefs.js'
import { buildModulesPage } from './src/modules/settingsPage.js'
import { ZorinAppearancePage } from './src/zorin/appearancePage.js'

export default class Pad2PSDockPreferences extends ArcMenuPrefs {
  constructor(metadata) {
    super(metadata)

    // metadata already declares the domain; this keeps it explicit and binds
    // locale/ in the preferences process as well.
    this.initTranslations(GETTEXT_DOMAIN)
  }

  fillPreferencesWindow(window) {
    const menuSettings = this.getSettings(MENU_SCHEMA)
    const panelSettings = this.getSettings(PANEL_SCHEMA)

    window.title = 'Pad2PS Dock (Beta Zorin)'
    window.set_default_size(1120, 860)
    window.set_search_enabled(false)

    const host = new PreferencesHost(window)
    this._prefsHost = host

    // --- Zorin OS: a janela "Aparência do Zorin" ----------------------
    // Layout, Tema, Efeitos, Área de trabalho, Janelas, Interface e Fontes,
    // as mesmas sete seções do app oficial do Zorin OS 18.
    host.add(new ZorinAppearancePage(panelSettings))

    // --- ArcMenu: the application menu and the start button ------------
    // One sidebar entry per existing page, with its own title.
    host.add(new GeneralPage(this, menuSettings, host))
    host.add(new MenuPage(this, menuSettings, host))
    host.add(new MenuButtonPage(this, menuSettings))

    // --- Dash to Panel: the taskbar ------------------------------------
    // Its pages are named position/style/behavior/action/finetune, one
    // sidebar entry for each.
    new PanelPreferences(host, panelSettings, this.path)

    // --- Pad2PS Dock: módulos extras opcionais -------------------------
    host.add(buildModulesPage(this.getSettings(MODULES_SCHEMA)))

    // --- Pad2PS Dock: about and credits --------------------------------
    host.add(new AboutPage(this.metadata, this.path))

    // Deep links from the menu button page ("Customize menu", "Button
    // appearance", ...) request a page through this key.
    let pageChangedId = menuSettings.connect('changed::prefs-visible-page', () =>
      this._setVisiblePage(host, menuSettings),
    )

    window.connect('close-request', () => {
      if (pageChangedId) {
        menuSettings.disconnect(pageChangedId)
        pageChangedId = 0
      }
    })

    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
      this._setVisiblePage(host, menuSettings)
      return GLib.SOURCE_REMOVE
    })
  }

  /** Routes a Constants.SettingsPage request to the sidebar category. */
  _setVisiblePage(host, settings) {
    const target = settings.get_int('prefs-visible-page')
    const page = Constants.SettingsPage

    const subpage = (name, subpageId) => {
      host.set_visible_page_name(name)
      host.get_visible_page()?.presentSubpage?.(subpageId)
    }

    if (target === page.GENERAL || target === page.MAIN)
      host.set_visible_page_name('GeneralPage')
    else if (target === page.CUSTOMIZE_MENU) host.set_visible_page_name('MenuPage')
    else if (target === page.MENU_LAYOUT) subpage('MenuPage', page.MENU_LAYOUT)
    else if (target === page.MENU_THEME) subpage('MenuPage', page.MENU_THEME)
    else if (target === page.RUNNER_TWEAKS) subpage('MenuPage', page.RUNNER_TWEAKS)
    else if (target === page.BUTTON_APPEARANCE)
      host.set_visible_page_name('MenuButtonPage')
    else if (target === page.ABOUT || target === page.WHATS_NEW || target === page.DONATE)
      host.set_visible_page_name('Pad2PSAboutPage')

    settings.set_int('prefs-visible-page', page.MAIN)
  }
}
