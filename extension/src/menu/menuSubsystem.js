/*
 * ArcMenu subsystem for Pad2PS Dock.
 *
 * This is the real ArcMenu entry point (upstream src/extension.js) adapted to a
 * single unified lifecycle: instead of being its own GNOME extension and
 * hunting for Dash to Panel through the extension manager, it attaches its menu
 * buttons directly to the panels created by src/panel/panelManager.js.
 */

import Gio from 'gi://Gio'

import * as Main from 'resource:///org/gnome/shell/ui/main.js'

import { ArcMenuManager } from './arcmenuManager.js'
import { MENU_SCHEMA } from '../core/schemas.js'
import { MenuController } from './menuController.js'
import { SearchProviderEmitter } from './searchProviders/searchProviderEmitter.js'
import { CustomStylesheet } from './theming.js'
import { UpdateNotification } from './updateNotifier.js'

/* UUID do menu oficial do Zorin OS, instalado como extensão companheira. */
const ZORIN_MENU_UUID = 'zorin-menu@zorinos.com'

export class MenuSubsystem {
  constructor(extension) {
    this.extension = extension
    this.path = extension.path
    this.metadata = extension.metadata
    this.menuControllers = []
    this.settings = null
  }

  enable() {
    this.settings = this.extension.getSettings(MENU_SCHEMA)

    this._resource = Gio.Resource.load(`${this.path}/data/resources.gresource`)
    Gio.resources_register(this._resource)

    ArcMenuManager.init(this)

    this.searchProviderEmitter = new SearchProviderEmitter()
    this.menuControllers = []

    this._updateNotification = new UpdateNotification(this)
    this._customStylesheet = new CustomStylesheet(this.settings)

    this.settings.connectObject(
      'changed::multi-monitor',
      () => this._reload(),
      this,
    )

    this._enableButtons()

    global.connectObject('shutdown', () => this._customStylesheet.destroy(), this)
  }

  disable() {
    global.disconnectObject(this)
    this.settings.disconnectObject(this)

    this._updateNotification?.destroy()
    this._updateNotification = null

    this._customStylesheet?.destroy()
    this._customStylesheet = null

    this._disableButtons()
    this.menuControllers = []

    this.searchProviderEmitter?.destroy()
    this.searchProviderEmitter = null

    ArcMenuManager.destroy()

    Gio.resources_unregister(this._resource)
    this._resource = null
    this.settings = null
  }

  openPreferences() {
    this.extension.openPreferences()
  }

  /**
   * The panels this menu should attach to: every Dash to Panel panel created by
   * the unified extension (the menu is never placed on GNOME's stock panel).
   */
  _getValidPanels() {
    const multiMonitor = this.settings.get_boolean('multi-monitor')
    const panels = global.pad2psDock?.panels ?? []
    const panelInfo = []

    for (let i = 0; i < panels.length; i++) {
      const p = panels[i]

      if (!p?.panel) continue

      panelInfo.push({
        panel: p.panel,
        panelBox: p.panelBox,
        panelParent: p,
        isPrimaryStandalone: false,
        monitor: p.monitor ?? Main.layoutManager.primaryMonitor,
        index: i,
      })
    }

    if (!panelInfo.length) {
      panelInfo.push({
        panel: Main.panel,
        panelBox: Main.layoutManager.panelBox,
        panelParent: Main.panel,
        isPrimaryStandalone: false,
        monitor: Main.layoutManager.primaryMonitor,
        index: 0,
      })
    }

    return multiMonitor ? panelInfo : panelInfo.slice(0, 1)
  }

  _reload() {
    this._disableButtons()
    this._enableButtons()
  }

  /**
   * O menu oficial do Zorin (extensão zorin-menu@zorinos.com) também cria o seu
   * botão na barra. Com os dois ativos ficariam dois botões de iniciar lado a
   * lado, então o botão do ArcMenu só existe quando o menu do Zorin está
   * desligado — desativar aquela extensão devolve o menu do Pad2PS.
   */
  _zorinMenuActive() {
    return Main.extensionManager.lookup(ZORIN_MENU_UUID)?.state === 1
  }

  _enableButtons() {
    if (this._zorinMenuActive()) {
      this.menuControllers = []
      return
    }

    const panels = this._getValidPanels()
    let isFirstPanel = true

    for (const panelInfo of panels) {
      panelInfo.isFirstPanel = isFirstPanel

      if (isFirstPanel) isFirstPanel = false

      const menuController = new MenuController(panelInfo)

      // remove the controller when the panel is destroyed
      panelInfo.panel.connectObject(
        'destroy',
        () => this._disableButton(menuController, panelInfo.panel),
        this,
      )

      menuController.enableButton()
      menuController.connectSettingsEvents()
      this.menuControllers.push(menuController)
    }
  }

  _disableButtons() {
    for (let i = this.menuControllers.length - 1; i >= 0; --i)
      this._disableButton(this.menuControllers[i], this.menuControllers[i].panel)
  }

  _disableButton(controller, panel) {
    if (panel) panel.disconnectObject(this)

    const index = this.menuControllers.indexOf(controller)
    if (index !== -1) this.menuControllers.splice(index, 1)

    controller.destroy()
  }
}
