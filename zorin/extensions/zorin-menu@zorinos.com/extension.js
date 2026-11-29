/*
 * Zorin Menu: The official applications menu for Zorin OS.
 *
 * Copyright (C) 2016-2025 Zorin OS Technologies Ltd.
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
 */

// Import Libraries
import Gio from 'gi://Gio';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import {InputSourceManager} from 'resource:///org/gnome/shell/ui/status/keyboard.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import * as Constants from './constants.js';
import * as Keybinder from './keybinder.js';
import * as Menu from './menu.js';
import {SearchProviderEmitter} from './searchProviderEmitter.js';
import * as Utils from './utils.js';

export let EXTENSION_PATH = null;
export let SETTINGS = null;
export let SEARCH_EMITTER = null;

export default class ZorinMenuExtension extends Extension {
    enable() {
        EXTENSION_PATH = this.path;
        // Traduções do domínio "zorinmenu", que este repositório instala em
        // ~/.local/share/locale (o mesmo .mo que o Zorin OS usa).
        this.initTranslations?.('zorinmenu');
        SETTINGS = this.getSettings();
        SEARCH_EMITTER = new SearchProviderEmitter();

        this.menuButtons = [];

        this._getActivePanelExtension();
        this._enableButtons();

        this._injectionManager = new InjectionManager();
        this._inputSourceManagerOverride();

        this._menuKeybinder = new Keybinder.MenuKeybinder( () => {
            this._toggleMenu();
        });
        SETTINGS.connectObject('changed::super-hotkey', () => this._updateKeybinding(), this);
        this._updateKeybinding();

        Main.extensionManager.connectObject('extension-state-changed', (data, extension) => {
            if (Utils.isPanelExtension(extension.uuid)) {
                this._getActivePanelExtension();
                this._disconnectExtensionSignals();
                this._connectExtensionSignals();
                this._reload();
            }
        }, this);

        this._connectExtensionSignals();
    }

    disable() {
        this._injectionManager.clear();
        this._injectionManager = null;

        if (this._perWindowChangedId) {
            this._inputSourcesSettings?.disconnect(this._perWindowChangedId);
            this._perWindowChangedId = null;
        }
        this._inputSourcesSettings = null;

        SETTINGS?.disconnectObject(this);
        this._menuKeybinder.destroy();
        this._menuKeybinder = null;

        this._disconnectExtensionSignals();
        Main.extensionManager.disconnectObject(this);

        this._disableButtons();
        this.menuButtons = null;

        SEARCH_EMITTER?.destroy();
        SEARCH_EMITTER = null;

        Utils.clearCommandsCache();

        EXTENSION_PATH = null;
        SETTINGS = null;
    }

    _getActivePanelExtension() {
        this._panelExtension = null;

        let zorinTaskbar = Main.extensionManager.lookup(Constants.ZORIN_TASKBAR_UUID);
        let dtp = Main.extensionManager.lookup(Constants.DASH_TO_PANEL_UUID);
        let azTaskbar = Main.extensionManager.lookup(Constants.AZTASKBAR_UUID);
        let pad2psDock = Main.extensionManager.lookup(Constants.PAD2PS_DOCK_UUID);

        if (Utils.isExtensionEnabled(zorinTaskbar) && global.zorinTaskbar) {
            this._panelExtension = "zorinTaskbar";
        } else if (Utils.isExtensionEnabled(dtp) && global.dashToPanel) {
            this._panelExtension = "dashToPanel";
        } else if (Utils.isExtensionEnabled(pad2psDock) && global.dashToPanel) {
            // Pad2PS Dock publica a mesma API do Dash to Panel (panels,
            // panel/painelBox, addToStatusArea), então o menu oficial encaixa.
            this._panelExtension = "dashToPanel";
        } else if (Utils.isExtensionEnabled(azTaskbar) && global.azTaskbar) {
            this._panelExtension = "azTaskbar";
        }
    }

    _connectExtensionSignals() {
        if (this._panelExtension && global[this._panelExtension]) {
            global[this._panelExtension].connectObject('panels-created', () => this._reload(), this);
        }
    }

    _disconnectExtensionSignals() {
        if (global.zorinTaskbar)
            global.zorinTaskbar.disconnectObject(this);

        if (global.dashToPanel)
            global.dashToPanel.disconnectObject(this);

        if (global.azTaskbar)
            global.azTaskbar.disconnectObject(this);
    }

    _reload() {
        this._disableButtons();
        this._enableButtons();
    }

    _enableButtons() {
        let panelExtensionEnabled = false;
        let panels;

        if (this._panelExtension && global[this._panelExtension]?.panels) {
            panels = global[this._panelExtension].panels.filter(p => p);
            panelExtensionEnabled = true;
        } else {
            panels = [Main.panel];
        }

        const primaryPanelIndex = Main.layoutManager.primaryMonitor?.index;

        for (var i = 0; i < panels.length; i++) {
            if (!panels[i]) {
                console.log(`Zorin Menu Error: panel ${i} not found. Skipping...`);
                continue;
            }

            let panel, panelBox, panelParent;
            if (panelExtensionEnabled) {
                panel = panels[i].panel;
                if (this._panelExtension === "zorinTaskbar" || this._panelExtension === "dashToPanel") {
                    panelBox = panels[i].panelBox;
                } else {
                    panelBox = panels[i];
                }
                panelParent = panels[i];
            } else {
                panel = panels[i];
                panelBox = Main.layoutManager.panelBox;
                panelParent = Main.panel;
            }

            let monitorIndex = 0;
            if (panelParent.monitor) // azTaskbar 'panelParent' may be Main.panel, which doesn't have a 'monitor' property.
                monitorIndex = panelParent.monitor.index;
            else if (panel === Main.panel)
                monitorIndex = primaryPanelIndex ?? 0;

            const panelExtension = this._panelExtension;
            const panelInfo = {panel, panelBox, panelParent, monitorIndex, panelExtension};

            const menuButton = new Menu.ApplicationsButton(panelInfo);
            this._enableButton(menuButton)
        }
    }

    _enableButton(menuButton) {
        const panel = menuButton.panel;

        panel?.addToStatusArea(
            'zorin-menu', menuButton, 0, 'left'
        );
        panel?.connectObject('destroy', () => this._disableButton(menuButton, panel), this);

        this.menuButtons.push(menuButton);
    }

    _disableButtons() {
        for (let i = this.menuButtons.length - 1; i >= 0; --i) {
            const mb = this.menuButtons[i];
            this._disableButton(mb, mb.panel);
        }
    }

    _disableButton(menuButton, panel) {
        if (panel) {
            panel.disconnectObject(this);
            panel.statusArea['zorin-menu'] = null;
        }

        const index = this.menuButtons.indexOf(menuButton);
        if (index !== -1)
            this.menuButtons.splice(index, 1);

        menuButton?.destroy();
    }

    _getOpenedMenu() {
        const menus = this._getAllMenus();
        for (let i = 0; i < menus.length; i++) {
            if (menus[i].isOpen)
                return menus[i];
        }
        return null;
    }

    _getAllMenus() {
        const menus = [];
        for (let i = 0; i < this.menuButtons.length; i++) {
            menus.push(this.menuButtons[i]._menu);
        }
        return menus;
    }

    _toggleMenu() {
        if (this.menuButtons.length < 1) {
            Main.overview.toggle();
        } else if (this.menuButtons.length === 1) {
            this.menuButtons[0].toggleMenu();
        } else {
            this._toggleMenuOnMonitor();
        }
    }

    _toggleMenuOnMonitor() {
        const monitor = Main.layoutManager.currentMonitor;
        if (!monitor) {
            this.menuButtons[0]?.toggleMenu();
            return;
        }

        const primaryMonitorIndex = Main.layoutManager.primaryMonitor?.index ?? 0;
        let targetButton = null;
        let primaryButton = null;

        for (let i = 0; i < this.menuButtons.length; i++) {
            const menuButton = this.menuButtons[i];
            const {monitorIndex} = menuButton;

            if (monitor.index === monitorIndex) {
                targetButton = menuButton;
            } else {
                menuButton.maybeCloseMenus();
            }

            if (monitorIndex === primaryMonitorIndex)
                primaryButton = menuButton;
        }

        // Open the menu on the current monitor, or fall back to the
        // primary monitor's menu if none is found on the current one.
        const buttonToToggle = targetButton ?? primaryButton ?? this.menuButtons[0];
        buttonToToggle?.toggleMenu();
    }

    _updateKeybinding() {
        let enableHotkey = SETTINGS.get_boolean('super-hotkey');
        if (enableHotkey) {
            this._menuKeybinder.enableHotKey();
        } else {
            this._menuKeybinder.disableHotKey();
        }
    }

    _inputSourceManagerOverride() {
        // Add Zorin Menu as a valid option for "per window" input source switching.
        this._inputSourcesSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.input-sources'});
        this._perWindowChangedId = this._inputSourcesSettings.connect('changed::per-window', () => {
            if (this._inputSourcesSettings.get_boolean('per-window'))
                return;

            const menus = this._getAllMenus();
            menus.forEach(menu => {
                delete menu._inputSources;
                delete menu._currentSource;
            });
        });

        this._injectionManager.overrideMethod(InputSourceManager.prototype, '_getCurrentWindow', originalMethod => {
            const zorinMenu = this;
            return function () {
                const openedZorinMenu = zorinMenu._getOpenedMenu();
                if (openedZorinMenu)
                    return openedZorinMenu;

                /* eslint-disable-next-line no-invalid-this */
                return originalMethod.call(this);
            };
        });
    }
}
