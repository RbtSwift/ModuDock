/*
 * Pad2PS Dock Beta Zorin — menu de aplicativos no layout "Windows 11".
 *
 * O desenho é o do menu Iniciar do Windows 11 (o mesmo do Dhruva Dock): busca
 * no topo, "Fixados" em grade de seis colunas com o atalho para todos os
 * aplicativos, "Recomendados" logo abaixo e, no rodapé, o usuário e os botões
 * de sessão. O tema, a tipografia e as cores são os do Zorin/GNOME: os itens
 * são os mesmos AppMenuItem e PopupMenu do menu oficial, então claro/escuro, a
 * cor de destaque e a fonte do sistema continuam vindo do tema — nenhuma cor
 * é fixada aqui (o que muda é só o arranjo, em menuextras/stylesheet.css).
 *
 * Dados:
 *  - Fixados: a mesma lista de favoritos da barra
 *    (org.gnome.shell favorite-apps), então fixar no dock reflete no menu.
 *  - Recomendados: os últimos aplicativos abertos por este menu, guardados em
 *    win11-recent (schema zorin-modules) — o Shell não expõe "usados
 *    recentemente", e um histórico próprio não depende de telemetria.
 */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';

import * as AppMenuItem from '../widgets/appMenuItem.js';
import * as BaseLayout from './baseLayout.js';
import * as Constants from '../constants.js';
import * as SearchEntry from '../widgets/searchEntry.js';
import * as Sections from '../sections.js';
import * as SessionButtons from '../widgets/sessionButtons.js';
import * as UserWidgets from '../widgets/userWidgets.js';
import * as Utils from '../utils.js';
import * as Widgets from '../widgets/widgets.js';
import {getOrientationProp} from '../utils.js';

const PINNED_COLUMNS = 6;
const RECENT_COLUMNS = 2;
const RECENT_LIMIT = 6;

const MODULES_SCHEMA = 'org.gnome.shell.extensions.zorin-modules';

export const Win11Layout = GObject.registerClass({
}, class Win11Layout extends BaseLayout.BaseLayout {
    _init(appsBackend, panelInfo) {
        super._init(appsBackend, panelInfo);
        this.add_style_class_name('main-box');
        this.add_style_class_name('win11-layout-box');
    }

    _loadLayout() {
        this._settings = this._modulesSettings();
        this._shellSettings = new Gio.Settings({schema_id: 'org.gnome.shell'});
        this._appSystem = Shell.AppSystem.get_default();
        this._browsingAll = false;

        this._appsSection = new Sections.AppsListSection(this._appsBackend, true, this._monitorIndex);
        this._searchResults = this._appsSection.searchResults;
        this._searchEntry = new SearchEntry.SearchEntry(this._searchResults);

        // Cabeçalho: título da seção, "Todos os aplicativos" e "Voltar".
        this._headerTitle = new St.Label({
            text: 'Fixados',
            style_class: 'win11-section-title',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._allAppsButton = this._makeHeaderButton(
            'view-app-grid-symbolic', 'Todos os aplicativos', () => this._showAllApps());
        this._backButton = this._makeHeaderButton(
            'go-previous-symbolic', 'Voltar', () => this._showPinned());
        this._backButton.hide();

        const headerSpacer = new St.Widget({x_expand: true});
        this._header = new St.BoxLayout({
            ...getOrientationProp(false),
            x_expand: true,
            style_class: 'win11-header',
        });
        this._header.add_child(this._headerTitle);
        this._header.add_child(headerSpacer);
        this._header.add_child(this._allAppsButton);
        this._header.add_child(this._backButton);

        // Fixados: grade de seis colunas, o mesmo AppMenuItem da grade do Zorin.
        this._pinnedGrid = new Widgets.Grid(PINNED_COLUMNS, 8, 8);
        this._pinnedGrid.add_style_class_name('win11-pins');
        this._pinnedEmpty = new St.Label({
            text: 'Nenhum aplicativo fixado. Fixe os seus no menu de contexto do ícone, na barra.',
        });
        this._pinnedEmpty.add_style_class_name('win11-empty');
        this._pinnedEmpty.hide();

        // Recomendados: duas colunas de itens no formato de lista do Zorin.
        this._recentTitle = new St.Label({
            text: 'Recomendados',
            style_class: 'win11-section-title',
            x_align: Clutter.ActorAlign.START,
        });
        this._recentGrid = new Widgets.Grid(RECENT_COLUMNS, 8, 2);
        this._recentGrid.add_style_class_name('win11-recents');

        this._recentSection = new St.BoxLayout({
            ...getOrientationProp(true),
            x_expand: true,
            style_class: 'win11-section',
        });
        this._recentSection.add_child(this._recentTitle);
        this._recentSection.add_child(this._recentGrid);

        this._homeBox = new St.BoxLayout({
            ...getOrientationProp(true),
            x_expand: true,
            style_class: 'win11-home',
        });
        this._homeBox.add_child(this._pinnedGrid);
        this._homeBox.add_child(this._pinnedEmpty);
        this._homeBox.add_child(this._recentSection);

        this._homeScroll = new Widgets.ScrollView({
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.FILL,
            reactive: true,
        });
        this._homeScroll.set_child(this._homeBox);

        this._body = new St.BoxLayout({
            ...getOrientationProp(true),
            x_expand: true,
            y_expand: true,
        });
        this._body.add_child(this._homeScroll);
        this._body.add_child(this._appsSection);

        // Rodapé: usuário à esquerda, bloqueio, sair e energia à direita.
        this._systemActions = new SystemActions.getDefault();
        this._systemActions.forceUpdate();
        this._userButton = new UserWidgets.UserMenuButton(this._systemActions);
        this._userButton.x_align = Clutter.ActorAlign.START;
        this._lockButton = new SessionButtons.LockButton(this._systemActions);
        this._logoutButton = new SessionButtons.LogoutButton(this._systemActions);
        this._powerButton = new SessionButtons.PowerMenuButton(this._systemActions);

        this._footer = new St.BoxLayout({
            ...getOrientationProp(false),
            x_expand: true,
            style_class: 'win11-footer',
        });
        this._footer.add_child(this._userButton);
        this._footer.add_child(new St.Widget({x_expand: true}));
        this._footer.add_child(this._lockButton);
        this._footer.add_child(this._logoutButton);
        this._footer.add_child(this._powerButton);

        this._separator = new PopupMenu.PopupSeparatorMenuItem();

        this._box = new St.BoxLayout({
            ...getOrientationProp(true),
            style_class: 'win11-box',
        });
        this._box.add_child(this._searchEntry);
        this._box.add_child(this._header);
        this._box.add_child(this._body);
        this._box.add_child(this._separator);
        this._box.add_child(this._footer);

        this.add_child(this._box);

        this._favoritesId = this._shellSettings.connect(
            'changed::favorite-apps', () => this._reloadPinned());

        this._reloadPinned();
        this._reloadRecent();
        this._updateView();
    }

    _connectSignals() {
        this._appsSection.connectObject('activated', this._activated.bind(this), this);
        this._searchEntry.connectObject('notify::search-active', this._onSearchChanged.bind(this), this);
        this._searchEntry.connectObject('entry-key-press', this._onSearchEntryKeyPress.bind(this), this);
        this._searchResults.connectObject('screenshot-activated', this._onScreenshotActivated.bind(this), this);
        this._userButton.connectObject('activated', this._activated.bind(this), this);
        this._lockButton.connectObject('activated', this._activated.bind(this), this);
        this._logoutButton.connectObject('activated', this._activated.bind(this), this);
    }

    /* ------------------------------------------------------------- widgets */

    _makeHeaderButton(iconName, label, callback) {
        const content = new St.BoxLayout({...getOrientationProp(false)});
        content.add_child(new St.Icon({
            icon_name: iconName,
            icon_size: 14,
            style_class: 'popup-menu-icon',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        content.add_child(new St.Label({
            text: label,
            y_align: Clutter.ActorAlign.CENTER,
        }));

        const button = new St.Button({
            style_class: 'win11-header-button popup-menu-item',
            child: content,
            reactive: true,
            can_focus: true,
            track_hover: true,
        });
        button.connect('clicked', () => callback());
        return button;
    }

    _makeAppItem(app, isGrid) {
        const item = new AppMenuItem.AppMenuItem(app, isGrid);
        item.connectObject('activated', () => this._rememberApp(app.get_id()), this);
        return item;
    }

    /* ------------------------------------------------------------- conteúdo */

    _reloadPinned() {
        if (!this._pinnedGrid) return;

        this._pinnedGrid.clear();
        let count = 0;

        for (const id of this._shellSettings.get_strv('favorite-apps')) {
            const app = this._appSystem.lookup_app(id);
            if (!app) continue;
            this._pinnedGrid.add_item(this._makeAppItem(app, true));
            count++;
        }

        this._pinnedGrid.visible = count > 0;
        this._pinnedEmpty.visible = count === 0 && !this._browsingAll;
    }

    _reloadRecent() {
        if (!this._recentGrid) return;

        this._recentGrid.clear();
        let count = 0;

        const ids = this._settings ? this._settings.get_strv('win11-recent') : [];
        for (const id of ids) {
            const app = this._appSystem.lookup_app(id);
            if (!app) continue;
            const item = this._makeAppItem(app, false);
            item.add_style_class_name('win11-recent-item');
            this._recentGrid.add_item(item);
            count++;
        }

        this._recentSection.visible = count > 0;
    }

    _rememberApp(id) {
        if (id && this._settings) {
            const recent = this._settings.get_strv('win11-recent')
                .filter((entry) => entry !== id);
            recent.unshift(id);
            this._settings.set_strv('win11-recent', recent.slice(0, RECENT_LIMIT));
            this._reloadRecent();
        }

        // A ativação do item fecha o menu (o mesmo do menu oficial).
        this._activated();
    }

    _modulesSettings() {
        try {
            return new Gio.Settings({schema_id: MODULES_SCHEMA});
        } catch {
            return null;
        }
    }

    /* --------------------------------------------------------------- vistas */

    _showAllApps() {
        this._browsingAll = true;
        this._appsSection.displayAllApps();
        this._appsSection.show();
        this._updateView();
        this._appsSection.grab_key_focus();
    }

    _showPinned() {
        this._browsingAll = false;
        this._updateView();
        this._pinnedGrid.grab_key_focus();
    }

    _updateView() {
        const searching = this._searchEntry.searchActive;
        const browsing = this._browsingAll;

        this._appsSection.visible = searching || browsing;
        this._homeScroll.visible = !this._appsSection.visible;
        this._allAppsButton.visible = !searching && !browsing;
        this._backButton.visible = browsing && !searching;
        this._headerTitle.set_text(
            searching ? 'Resultados' : browsing ? 'Todos os aplicativos' : 'Fixados');

        this._pinnedEmpty.visible =
            !searching && !browsing && this._pinnedGrid.get_n_children() === 0;
        this._recentSection.visible =
            !searching && !browsing && this._recentGrid.get_n_children() > 0;
    }

    _onSearchChanged() {
        Utils.blockHover();

        if (this._searchEntry.searchActive) {
            this._appsSection.searchActive();
            this._updateView();
            this._searchEntry.grab_key_focus();
            return;
        }

        if (this._browsingAll) {
            this._appsSection.displayAllApps();
        } else {
            this._appsSection.hide();
            this._pinnedGrid.grab_key_focus();
        }
        this._updateView();
    }

    reset() {
        this._browsingAll = false;
        this._searchEntry.clear();
        this._reloadPinned();
        this._reloadRecent();
        this._updateView();
    }

    updateHeight() {
        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const availableHeight = this._availableHeight();
        const naturalHeight = Constants.GRID_MENU_HEIGHT * scaleFactor;
        this.set_height(naturalHeight > availableHeight ? availableHeight : naturalHeight);
    }

    _onDestroy() {
        if (this._favoritesId) {
            this._shellSettings?.disconnect(this._favoritesId);
            this._favoritesId = 0;
        }
        this._shellSettings = null;
        this._settings = null;
        this._appSystem = null;

        this._systemActions = null;

        this._searchEntry?.destroy();
        this._searchEntry = null;

        this._appsSection?.destroy();
        this._appsSection = null;
        this._searchResults = null;

        this._headerTitle?.destroy();
        this._headerTitle = null;

        this._allAppsButton?.destroy();
        this._allAppsButton = null;

        this._backButton?.destroy();
        this._backButton = null;

        this._header?.destroy();
        this._header = null;

        this._pinnedGrid?.destroy();
        this._pinnedGrid = null;

        this._pinnedEmpty?.destroy();
        this._pinnedEmpty = null;

        this._recentTitle?.destroy();
        this._recentTitle = null;

        this._recentGrid?.destroy();
        this._recentGrid = null;

        this._recentSection?.destroy();
        this._recentSection = null;

        this._homeBox?.destroy();
        this._homeBox = null;

        this._homeScroll?.destroy();
        this._homeScroll = null;

        this._body?.destroy();
        this._body = null;

        this._userButton?.destroy();
        this._userButton = null;

        this._lockButton?.destroy();
        this._lockButton = null;

        this._logoutButton?.destroy();
        this._logoutButton = null;

        this._powerButton?.destroy();
        this._powerButton = null;

        this._footer?.destroy();
        this._footer = null;

        this._separator?.destroy();
        this._separator = null;

        this._box?.destroy();
        this._box = null;

        super._onDestroy();
    }
});
