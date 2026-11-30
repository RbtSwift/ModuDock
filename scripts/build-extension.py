#!/usr/bin/env python3
"""Monta a extensão única (barra + menu do Zorin) a partir das cópias da ISO.

Lê zorin/extensions/zorin-taskbar@zorinos.com e zorin/extensions/zorin-menu@zorinos.com
e escreve extension/, que é o que o instalador copia para o GNOME.

Por que o UUID continua zorin-taskbar@zorinos.com: o código do menu localiza a
barra por Main.extensionManager.lookup('zorin-taskbar@zorinos.com') e pelo
global.zorinTaskbar (constants.js, _getActivePanelExtension). Mantendo o UUID,
nada dessa detecção muda — e o usuário passa a ver uma extensão só.

O menu/extension.js NÃO é reescrito à mão: ele é o arquivo oficial com seis
substituições (classe deixa de ser Extension, painel fixo em zorinTaskbar). É o
que garante que nenhum método do Zorin se perca numa edição futura.
"""

import pathlib
import shutil
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / "zorin" / "extensions"
TASKBAR = SRC / "zorin-taskbar@zorinos.com"
MENU = SRC / "zorin-menu@zorinos.com"
OUT = ROOT / "extension"

METADATA = """{
  "uuid": "zorin-taskbar@zorinos.com",
  "name": "Zorin Taskbar e Menu",
  "description": "Barra de tarefas e menu de aplicativos do Zorin OS 18 numa extensão só: zorin-taskbar v70 e zorin-menu da ISO oficial, fundidos por Pad2PS.",
  "shell-version": ["46", "47", "48", "49", "50", "51"],
  "gettext-domain": "zorin-taskbar",
  "settings-schema": "org.gnome.shell.extensions.zorin-taskbar",
  "version": 76,
  "version-name": "5.2.0-zorin.6",
  "url": "https://github.com/RbtSwift/Pad2PS-Dock-Beta-Zorin"
}
"""

TASKBAR_GLUE = ("""import * as Utils from './utils.js'
""", """import * as Utils from './utils.js'
import ZorinMenu from './menu/extension.js'
""")

ENABLE_GLUE = ("""let panelManager
let zorinDashDelayId = 0
""", """let panelManager
let zorinMenu
let zorinDashDelayId = 0
""")

HELPER_GLUE = ("""const ZORIN_DASH_UUID = 'zorin-dash@zorinos.com'
""", """const ZORIN_DASH_UUID = 'zorin-dash@zorinos.com'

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
""")

COMPLETE_GLUE = ("""    let completeEnable = () => {
      panelManager = new PanelManager.PanelManager()
      panelManager.enable()
      zorinDashDelayId = 0

      return GLib.SOURCE_REMOVE
    }
""", """    let completeEnable = () => {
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

      return GLib.SOURCE_REMOVE
    }
""")

DISABLE_GLUE = ("""    panelManager?.disable()
    PanelSettings.clearCache()
""", """    zorinMenu?.disable()
    zorinMenu = null

    panelManager?.disable()
    PanelSettings.clearCache()
""")

# O schema é da extensão zorin-tiling-shell, que esta instalação não traz (só os
# dois da barra e do menu). O original imprimia o erro no journal a cada start;
# aqui ele é procurado antes, e panel.js já trata TILINGSETTINGS == null.
TILING_GLUE = ("""    try {
      TILINGSETTINGS = new Gio.Settings({
        schema_id: 'org.gnome.shell.extensions.zorin-tiling-shell',
      })
    } catch (e) {
      console.log(e)
    }
""", """    const tilingSchema = Gio.SettingsSchemaSource.get_default()?.lookup(
      'org.gnome.shell.extensions.zorin-tiling-shell',
      true,
    )
    if (tilingSchema)
      TILINGSETTINGS = new Gio.Settings({ settings_schema: tilingSchema })
""")

INTELLIHIDE_IMPORT = (
    "import * as PointerWatcher from 'resource:///org/gnome/shell/ui/pointerWatcher.js'\n",
    "import * as PointerWatcher from './pointerWatcher.js'\n",
)

POINTER_WATCHER = """/*
 * Monitor de posição do ponteiro para a barra (substitui o módulo
 * ui/pointerWatcher.js, removido do GNOME Shell na versão 51).
 *
 * A API é a mesma que o intellihide.js espera: getPointerWatcher().addWatch() e
 * ._removeWatch(), síncronos. O sinal position-invalidated do Meta.CursorTracker
 * é usado quando existe; se não existir, cai num timer de 100 ms.
 */

import GLib from 'gi://GLib'

let watcher

class CursorPointerWatcher {
  constructor() {
    this._watches = new Map()
    this._nextId = 0
    this._tracker = global.backend.get_cursor_tracker()
    this._signalId = 0
    this._timerId = 0
    this._running = false
  }

  _start() {
    if (this._running)
      return

    this._running = true

    try {
      this._signalId = this._tracker.connect('position-invalidated', () =>
        this._dispatch(),
      )
    } catch (e) {
      this._signalId = 0
    }

    if (!this._signalId)
      this._timerId = GLib.timeout_add(
        GLib.PRIORITY_DEFAULT,
        100,
        () => {
          this._dispatch()
          return GLib.SOURCE_CONTINUE
        },
      )
  }

  _stop() {
    this._running = false

    if (this._signalId) {
      try {
        this._tracker.disconnect(this._signalId)
      } catch (e) {
        /* o tracker pode ter ido embora com a sessão */
      }
      this._signalId = 0
    }

    if (this._timerId) {
      GLib.Source.remove(this._timerId)
      this._timerId = 0
    }
  }

  _dispatch() {
    const now = Date.now()

    for (const watch of this._watches.values()) {
      if (now - watch.last < watch.delay)
        continue

      const [position] = this._tracker.get_pointer()
      watch.last = now
      watch.callback(position.x, position.y)
    }
  }

  addWatch(delay, callback) {
    const id = ++this._nextId
    this._watches.set(id, { delay, callback, last: Date.now() })
    this._start()
    return id
  }

  _removeWatch(id) {
    this._watches.delete(id)

    if (!this._watches.size)
      this._stop()
  }
}

export function getPointerWatcher() {
  if (!watcher)
    watcher = new CursorPointerWatcher()
  return watcher
}
"""

# --- menu/extension.js: o arquivo oficial com estas substituições ---

MENU_HEADER = """export default class ZorinMenuExtension extends Extension {"""

MENU_HEADER_NEW = """/**
 * O menu do Zorin como parte da extensão da barra.
 *
 * No Zorin OS ele é uma extensão separada; aqui ele é criado pela extensão da
 * barra. A única mudança de lógica é que o painel é sempre o zorinTaskbar desta
 * mesma extensão: a detecção antiga exige state === ACTIVE, e durante o nosso
 * próprio enable() a extensão ainda está ACTIVATING — era isso que fazia o menu
 * cair no painel padrão do GNOME.
 */
export default class ZorinMenu {
    constructor(settings, path) {
        SETTINGS = settings;
        EXTENSION_PATH = path;
    }
"""

MENU_PANEL_OLD = """    _getActivePanelExtension() {
        this._panelExtension = null;

        let zorinTaskbar = Main.extensionManager.lookup(Constants.ZORIN_TASKBAR_UUID);
        let dtp = Main.extensionManager.lookup(Constants.DASH_TO_PANEL_UUID);
        let azTaskbar = Main.extensionManager.lookup(Constants.AZTASKBAR_UUID);

        if (Utils.isExtensionEnabled(zorinTaskbar) && global.zorinTaskbar) {
            this._panelExtension = "zorinTaskbar";
        } else if (Utils.isExtensionEnabled(dtp) && global.dashToPanel) {
            this._panelExtension = "dashToPanel";
        } else if (Utils.isExtensionEnabled(azTaskbar) && global.azTaskbar) {
            this._panelExtension = "azTaskbar";
        }
    }"""

MENU_PANEL_NEW = """    // A barra é esta extensão: não há o que procurar.
    _setPanelExtension() {
        this._panelExtension = "zorinTaskbar";
    }"""

# --- compatibilidade do menu com o Clutter/Shell 51 ---

MENU_GESTURES = """/*
 * Compatibilidade dos gestos de rolagem entre gerações do Clutter.
 *
 * Até o Clutter 48 existiam as ClutterActions (PanAction, ClickAction). Da 49
 * em diante viraram ClutterGestures e PanAction deixou de existir: na 51
 * Clutter.PanAction é undefined, e o menu morria ao construir a lista de
 * categorias (TypeError: (intermediate value).PanAction is not a constructor).
 *
 * A escolha é por detecção de recurso, não por versão, e o callback recebe só
 * o deslocamento vertical em pixels — o que os dois modelos têm em comum depois
 * de normalizados. Mesmo padrão usado no Pad2PS Dock Beta (createAction).
 */

import Clutter from 'gi://Clutter';

/**
 * O enum de pressionar-longo (Clutter.LongPressState) saiu junto com as
 * ClutterActions. Com o LongPressGesture só existe o reconhecimento, que
 * equivale ao ACTIVATE; QUERY fica null e nunca casa.
 */
export const LongPressState = {
    QUERY: Clutter.LongPressState?.QUERY ?? null,
    ACTIVATE: Clutter.LongPressState?.ACTIVATE ?? 'activate',
};

/**
 * Substitui o Clutter.ClickAction (clique, pressionar-longo e 'pressed').
 *
 * Na Clutter 49+ o clique virou Clutter.ClickGesture, que emite 'recognize' em
 * vez de 'clicked' e não tem release(); o pressionar-longo virou um
 * Clutter.LongPressGesture separado. O objeto devolvido mantém a superfície que
 * o menu usa: release(), pressed e get_button().
 */
export function createClick(actor, {enabled = true, onClick, onLongPress, onPressed} = {}) {
    if (Clutter.ClickAction) {
        const action = new Clutter.ClickAction({enabled});

        if (onClick)
            action.connect('clicked', onClick);
        if (onLongPress)
            action.connect('long-press', onLongPress);
        if (onPressed)
            action.connect('notify::pressed', onPressed);

        actor.add_action(action);

        return action;
    }

    const gesture = new Clutter.ClickGesture();

    if (enabled) {
        if (onClick)
            gesture.connect('recognize', () => onClick(gesture));
        if (onPressed)
            gesture.connect('notify::pressed', () => onPressed());

        if (onLongPress) {
            const longPress = new Clutter.LongPressGesture();
            longPress.connect('recognize', () =>
                onLongPress(gesture, actor, LongPressState.ACTIVATE));
            actor.add_action(longPress);
        }
    }

    actor.add_action(gesture);

    return {
        gesture,
        get pressed() {
            return gesture.get_pressed();
        },
        get_button() {
            return gesture.get_button();
        },
        // ClickAction.release() cancelava o clique em curso; no gesto não há
        // equivalente necessário (o Pad2PS Dock Beta também o dispensa na 49+).
        release() {},
    };
}

/**
 * Liga a rolagem por arrasto num ator.
 *
 * @param {Clutter.Actor} actor ator que recebe o gesto
 * @param {(dy: number) => void} onPan deslocamento vertical, em pixels
 * @returns {Clutter.Action} a ação ou gesto adicionado ao ator
 */
export function createPanScroll(actor, onPan) {
    const isAction = !!Clutter.PanAction;
    const action = isAction
        ? new Clutter.PanAction({interpolate: true})
        : new Clutter.PanGesture();

    const onPanSignal = () => {
        const dy = action.get_delta
            ? action.get_delta().get_y()
            : action.get_motion_delta(0)[2];
        onPan(dy);
    };

    // PanAction emite 'pan'; PanGesture emite 'pan-update'.
    action.connect(isAction ? 'pan' : 'pan-update', onPanSignal);

    actor.add_action(action);

    return action;
}
"""

# O ícone do botão do menu era o logo do Zorin (menu/zorin-icon-symbolic.svg,
# da ISO). No Pad2PS ele é o logo do Pad2PS Dock, desenhado com currentColor
# para o St recolorir como ícone simbólico.
PAD2PS_ICON = """<svg xmlns="http://www.w3.org/2000/svg" height="16" width="16" viewBox="0 0 512 512" fill="#333"><g color="currentColor">
<path d="M137 249 256 149l119 100v105q0 20-20 20H157q-20 0-20-20z" fill="currentColor" opacity=".3" transform="translate(0 11)"/>
<path d="m137 239 119-100 119 100v105q0 20-20 20H157q-20 0-20-20z" fill="currentColor"/>
<path d="m119 241 137-116 137 116" fill="none" stroke="currentColor" stroke-width="23" stroke-linecap="round" stroke-linejoin="round"/>
<path d="M211 364v-81q0-18 18-18h54q18 0 18 18v81z" fill="currentColor"/>
<path d="M221 364v-78q0-12 12-12h46q12 0 12 12v78" fill="none" stroke="currentColor" stroke-opacity=".55" stroke-width="7"/>
<rect x="178" y="385" width="156" height="23" rx="11.5" fill="currentColor"/>
<path d="M201 389h110" stroke="currentColor" stroke-opacity=".78" stroke-width="5" stroke-linecap="round"/>
<path d="M376 162c3 13 7 17 20 20-13 3-17 7-20 20-3-13-7-17-20-20 13-3 17-7 20-20z" fill="currentColor"/>
</g></svg>
"""

MENU_FILE_PAIRS = {
    "menu/widgets/menuButton.js": [
        # O botão do menu usa o logo do Pad2PS Dock, não o do Zorin.
        ("            '/zorin-icon-symbolic.svg' :\n",
         "            '/pad2ps-icon-symbolic.svg' :\n"),
    ],
    "menu/widgets/widgets.js": [
        ("import Clutter from 'gi://Clutter';\n",
         "import Clutter from 'gi://Clutter';\n"
         "\nimport {createPanScroll} from '../gestures.js';\n"),
        ("""        let panAction = new Clutter.PanAction({ interpolate: true });
        panAction.connect('pan', (action) => {
            this.onPan(action);
        });
        this.add_action(panAction);
""",
         """        // Clutter 49+ não tem mais PanAction (ver gestures.js).
        createPanScroll(this, dy => this.onPan(dy));
"""),
        ("""    onPan(action) {
        Utils.blockHover();
        let [dist_, dx_, dy] = action.get_motion_delta(0);
        this.vadjustment.value -=  dy;
        return false;
    }
""",
         """    onPan(dy) {
        Utils.blockHover();
        this.vadjustment.value -= dy;
        return false;
    }
"""),
    ],
    "menu/widgets/baseMenuItem.js": [
        ("import {ScrollView} from './widgets.js';\n",
         "import {ScrollView} from './widgets.js';\n"
         "import {createClick, createPanScroll, LongPressState} from "
         "'../gestures.js';\n"),
        ("""        this._panAction = new Clutter.PanAction({interpolate: true});
        this._panAction.connectObject('pan', this._onPan.bind(this), this);
        this.add_action(this._panAction);
""",
         """        // Clutter 49+ não tem mais PanAction (ver gestures.js).
        this._panAction = createPanScroll(this, dy => this._onPan(dy));
"""),
        ("""    _onPan(action) {
        let parent = this.get_parent();
""",
         """    _onPan(dy) {
        let parent = this.get_parent();
"""),
        ("        return scrollview.onPan(action);\n",
         "        return scrollview.onPan(dy);\n"),
        ("""        this._clickAction = new Clutter.ClickAction({
            enabled: this._activatable,
        });
        this._clickAction.connectObject('clicked', this._onClicked.bind(this), this);
        this._clickAction.connectObject('long-press', this._onLongPress.bind(this), this);
        this._clickAction.connectObject('notify::pressed', this._onPressed.bind(this), this);
        this.add_action(this._clickAction);
""",
         """        // Clutter 49+ trocou ClickAction por ClickGesture (ver gestures.js).
        this._clickAction = createClick(this, {
            enabled: this._activatable,
            onClick: this._onClicked.bind(this),
            onLongPress: this._onLongPress.bind(this),
            onPressed: this._onPressed.bind(this),
        });
"""),
        ("        if (state === Clutter.LongPressState.QUERY)\n",
         "        if (state === LongPressState.QUERY)\n"),
        ("        if (state === Clutter.LongPressState.ACTIVATE && isPrimaryOrTouch) {\n",
         "        if (state === LongPressState.ACTIVATE && isPrimaryOrTouch) {\n"),
    ],
    "menu/widgets/searchEntry.js": [
        # Clutter 51 passou a lançar TypeError em contains(null); no fechamento
        # do menu o key focus fica nulo.
        ("        let focus = global.stage.get_key_focus();\n"
         "        let appearFocused = this.contains(focus) || "
         "this._searchResults.contains(focus);\n",
         "        let focus = global.stage.get_key_focus();\n"
         "        // Clutter 51 lança TypeError em contains(null): no fechamento o\n"
         "        // key focus é nulo.\n"
         "        let appearFocused = !!focus &&\n"
         "            (this.contains(focus) || "
         "this._searchResults.contains(focus));\n"),
    ],
    "menu/menu.js": [
        # A Shell 51 removeu Main.keyboard.maybeHandleEvent; o PopupMenu do
        # próprio Shell passou a tratar as teclas.
        ("        this.actor.connectObject('captured-event', "
         "this._onCapturedEvent.bind(this), this);\n",
         "        if (Main.keyboard?.maybeHandleEvent)\n"
         "            this.actor.connectObject('captured-event', "
         "this._onCapturedEvent.bind(this), this);\n"),
        # Na Shell 51 o keyboardBox pode já não estar em uiGroup, e aí o
        # set_child_below_sibling dispara asserção na Clutter.
        ("        Main.uiGroup.set_child_below_sibling(this.actor, "
         "Main.layoutManager.keyboardBox);\n",
         "        if (Main.layoutManager.keyboardBox?.get_parent() === "
         "Main.uiGroup)\n"
         "            Main.uiGroup.set_child_below_sibling(this.actor, "
         "Main.layoutManager.keyboardBox);\n"),
    ],
}

MENU_EXT_PAIRS = [
    ("import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';\n", ""),
    ("import * as Constants from './constants.js';\n", ""),
    (MENU_HEADER, MENU_HEADER_NEW),
    ("""    enable() {
        EXTENSION_PATH = this.path;
        SETTINGS = this.getSettings();
        SEARCH_EMITTER = new SearchProviderEmitter();
""", """    enable() {
        SEARCH_EMITTER = new SearchProviderEmitter();
"""),
    ("""        this._getActivePanelExtension();
        this._enableButtons();""", """        this._setPanelExtension();
        this._enableButtons();"""),
    ("""                this._getActivePanelExtension();
                this._disconnectExtensionSignals();""", """                this._setPanelExtension();
                this._disconnectExtensionSignals();"""),
    (MENU_PANEL_OLD, MENU_PANEL_NEW),
]

# O menu de apps é uma extensão separada no Zorin OS e não traz tela de
# configuração: no Zorin quem mexe nele é o app Zorin Appearance. Aqui as três
# chaves do schema dele ganham uma página dentro da janela da extensão única.
MENU_PREFS_PAGE = """
const MENU_LAYOUTS = ['ALL', 'APPS_ONLY', 'SYSTEM_ONLY', 'APP_GRID', 'MINT']

function buildMenuPage(settings) {
  const layoutTitles = [
    _('Complete'),
    _('Applications only'),
    _('System shortcuts'),
    _('Application grid'),
    _('Classic (Mint)'),
  ]

  const page = new Adw.PreferencesPage({
    name: 'menu',
    title: _('Menu'),
    icon_name: 'view-app-grid-symbolic',
  })

  const layoutGroup = new Adw.PreferencesGroup({ title: _('Popup layout') })
  const layoutRow = new Adw.ComboRow({
    title: _('Layout'),
    model: Gtk.StringList.new(layoutTitles),
  })
  const current = MENU_LAYOUTS.indexOf(settings.get_string('layout'))
  layoutRow.selected = current < 0 ? 0 : current
  layoutRow.connect('notify::selected', () => {
    settings.set_string('layout', MENU_LAYOUTS[layoutRow.selected])
  })
  layoutGroup.add(layoutRow)
  page.add(layoutGroup)

  const buttonGroup = new Adw.PreferencesGroup({ title: _('Menu button') })

  const logoRow = new Adw.SwitchRow({
    title: _('Use the Pad2PS Dock logo as the menu icon'),
  })
  settings.bind('logo-icon', logoRow, 'active', Gio.SettingsBindFlags.DEFAULT)
  buttonGroup.add(logoRow)

  const superRow = new Adw.SwitchRow({
    title: _('Open the menu with the Super key'),
    subtitle: _('Takes the Super key from the Activities overview'),
  })
  settings.bind('super-hotkey', superRow, 'active', Gio.SettingsBindFlags.DEFAULT)
  buttonGroup.add(superRow)

  page.add(buttonGroup)

  return page
}

"""

# A Shell entrega um AdwPreferencesWindow, que mostra as páginas como abas no
# cabeçalho (a barra lateral dele não existe). Para as categorias ficarem à
# esquerda, como no Pad2PS Dock Beta, a janela recebe um conteúdo próprio:
# lista lateral + pilha de páginas. As páginas continuam sendo as mesmas
# AdwPreferencesPage dos .ui.
PREFS_SIDEBAR = """
function installSidebar(window) {
  const title = window.get_title?.() || _('Settings')

  const stack = new Adw.ViewStack({ vhomogeneous: false })
  const list = new Gtk.ListBox({
    selection_mode: Gtk.SelectionMode.SINGLE,
    css_classes: ['navigation-sidebar'],
  })
  const rows = []

  const splitView = new Adw.NavigationSplitView({
    min_sidebar_width: 220,
    max_sidebar_width: 260,
    sidebar: new Adw.NavigationPage({ child: list, title }),
    content: new Adw.NavigationPage({ child: stack, title }),
  })

  const toolbar = new Adw.ToolbarView()
  toolbar.add_top_bar(new Adw.HeaderBar())
  toolbar.set_content(splitView)
  window.set_content(toolbar)
  window.set_search_enabled(false)

  const selectRow = row => {
    if (row)
      stack.set_visible_child_name(row.pageName)
  }
  list.connect('row-selected', (_list, row) => selectRow(row))

  window._pad2psAddPage = page => {
    const name = page.name || page.title.toLowerCase()
    const scrolled = new Gtk.ScrolledWindow({
      hscrollbar_policy: Gtk.PolicyType.NEVER,
      hexpand: true,
      vexpand: true,
    })
    scrolled.set_child(page)
    stack.add_titled(scrolled, name, page.title)

    const box = new Gtk.Box({
      spacing: 12,
      margin_top: 8,
      margin_bottom: 8,
      margin_start: 12,
      margin_end: 12,
    })
    box.append(new Gtk.Image({
      icon_name: page.icon_name || 'emblem-system-symbolic',
      pixel_size: 16,
    }))
    box.append(new Gtk.Label({ label: page.title, xalign: 0, hexpand: true }))

    const row = new Gtk.ListBoxRow({ child: box })
    row.pageName = name
    list.append(row)
    rows.push(row)
    if (rows.length === 1)
      selectRow(row)
    return page
  }

  window._pad2psShowPage = name => {
    const row = rows.find(r => r.pageName === name)
    if (row)
      list.select_row(row)
  }

  // A Shell só mantém a janela aberta se houver uma página registrada nela
  // (visible-page não nulo), senão fecha com "Extension did not provide any
  // UI". Esta fica registrada mas não aparece: o conteúdo da janela é o acima.
  window.add(new Adw.PreferencesPage({ name: 'pad2ps' }))
}

"""

PREFS_PAIRS = [
    ("const Preferences = class {\n",
     MENU_PREFS_PAGE + PREFS_SIDEBAR + "const Preferences = class {\n"),
    # As páginas vão para a lista lateral, não para as abas do cabeçalho.
    ("    window.add(pageStyle)\n", "    window._pad2psAddPage(pageStyle)\n"),
    ("    window.add(pagePosition)\n", "    window._pad2psAddPage(pagePosition)\n"),
    ("    window.add(pageBehavior)\n", "    window._pad2psAddPage(pageBehavior)\n"),
    ("    window.add(pageAction)\n", "    window._pad2psAddPage(pageAction)\n"),
    ("          window.set_visible_page_name(targetPageName)\n",
     "          window._pad2psShowPage?.(targetPageName)\n"),
    # Janela mais larga para a lista lateral e a coluna de conteúdo caberem.
    ("    window.set_default_size(600, 625)\n",
     "    window.set_default_size(900, 640)\n"),
    ("    // use default width or window\n"
     "    window.set_default_size(900, 640)\n",
     "    // use default width or window\n"
     "    window.set_default_size(900, 640)\n\n"
     "    installSidebar(window)\n"),
    ("    new Preferences(window, window._settings, "
     "window._gnomeInterfaceSettings, this.path)\n",
     "    new Preferences(window, window._settings, "
     "window._gnomeInterfaceSettings, this.path)\n\n"
     "    window._pad2psAddPage(\n"
     "      buildMenuPage(\n"
     "        this.getSettings('org.gnome.shell.extensions.zorin-menu'),\n"
     "      ),\n"
     "    )\n"),
]


def patch(path, pairs):
    text = path.read_text()
    for old, new in pairs:
        if old not in text:
            sys.exit(f"NAO ENCONTRADO em {path}: {old[:70]!r}")
        text = text.replace(old, new, 1)
    path.write_text(text)
    return text


def copy_tree(src, dst, skip=()):
    dst.mkdir(parents=True, exist_ok=True)
    for item in src.iterdir():
        if item.name in skip:
            continue
        target = dst / item.name
        if item.is_dir():
            shutil.copytree(item, target, dirs_exist_ok=True)
        else:
            shutil.copy2(item, target)


def merge_locales(target):
    mo_files = {}
    for source, domain in ((TASKBAR, "zorin-taskbar"), (MENU, "zorinmenu")):
        for mo in (source / "locale").glob(f"*/LC_MESSAGES/{domain}.mo"):
            mo_files.setdefault(mo.parent.parent.name, []).append(mo)

    merged, copied, skipped = 0, 0, []
    for language, sources in sorted(mo_files.items()):
        work = pathlib.Path("/tmp/pz-locale")
        shutil.rmtree(work, ignore_errors=True)
        work.mkdir(parents=True)

        # msgunfmt às vezes devolve 0 sem escrever o .po (catálogo vazio, como
        # em 'bo'), então a validade é o arquivo existir.
        pairs = []
        for index, mo in enumerate(sources):
            po = work / f"{index}.po"
            subprocess.run(["msgunfmt", "-o", str(po), str(mo)], capture_output=True)
            if po.exists() and po.stat().st_size:
                pairs.append((str(po), mo))

        out = target / language / "LC_MESSAGES" / "zorin-taskbar.mo"
        out.parent.mkdir(parents=True, exist_ok=True)

        if len(pairs) < 2:
            if not pairs:
                skipped.append(language)
                continue
            # Só um dos catálogos existe neste idioma: não há o que fundir.
            shutil.copy2(pairs[0][1], out)
            copied += 1
            continue

        combined = work / "merged.po"
        result = subprocess.run(
            ["msgcat", "--use-first", "--no-location", "-o", str(combined)]
            + [po for po, _ in pairs],
            capture_output=True, text=True,
        )
        if result.returncode != 0:
            sys.exit(f"msgcat falhou em {language}: {result.stderr}")
        result = subprocess.run(["msgfmt", "-o", str(out), str(combined)],
                                capture_output=True, text=True)
        if result.returncode != 0:
            sys.exit(f"msgfmt falhou em {language}: {result.stderr}")
        merged += 1

    print(f"   traduções fundidas: {merged} idiomas, {copied} copiadas, "
          f"{len(skipped)} vazias ({' '.join(skipped[:5])}" +
          (" ..." if len(skipped) > 5 else "") + ")")


def main():
    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir()

    # Barra: tudo, menos o que é fundido/gerado aqui.
    copy_tree(TASKBAR, OUT, skip=("metadata.json", "stylesheet.css", "locale"))

    # Menu: subárvore própria (os imports relativos entre os módulos do menu
    # continuam válidos dentro de extension/menu/).
    copy_tree(MENU, OUT / "menu",
              skip=("metadata.json", "stylesheet.css", "locale"))

    (OUT / "metadata.json").write_text(METADATA)
    (OUT / "pointerWatcher.js").write_text(POINTER_WATCHER)

    patch(OUT / "extension.js",
          [TASKBAR_GLUE, ENABLE_GLUE, HELPER_GLUE, TILING_GLUE, COMPLETE_GLUE,
           DISABLE_GLUE])
    patch(OUT / "intellihide.js", [INTELLIHIDE_IMPORT])
    patch(OUT / "menu" / "extension.js", MENU_EXT_PAIRS)
    patch(OUT / "prefs.js", PREFS_PAIRS)
    (OUT / "menu" / "gestures.js").write_text(MENU_GESTURES)
    (OUT / "menu" / "pad2ps-icon-symbolic.svg").write_text(PAD2PS_ICON)
    for name, pairs in MENU_FILE_PAIRS.items():
        patch(OUT / name, pairs)

    # CSS: a Shell carrega só o stylesheet.css da raiz da extensão.
    css = (TASKBAR / "stylesheet.css").read_text()
    css += "\n\n/* ---- Zorin Menu (zorin-menu@zorinos.com/stylesheet.css) ---- */\n\n"
    css += (MENU / "stylesheet.css").read_text()
    (OUT / "stylesheet.css").write_text(css)

    # Schemas: os dois, no diretório da extensão (o de menu é lido por
    # getSettings() a partir daqui).
    schemas = OUT / "schemas"
    schemas.mkdir()
    for name in ("org.gnome.shell.extensions.zorin-taskbar.gschema.xml",
                 "org.gnome.shell.extensions.zorin-menu.gschema.xml"):
        shutil.copy2(ROOT / "zorin" / "schemas" / name, schemas / name)
    subprocess.run(["glib-compile-schemas", "--strict", str(schemas)], check=True)
    # Só validação: o gschemas.compiled é gerado no install, não versionado.
    (schemas / "gschemas.compiled").unlink(missing_ok=True)

    merge_locales(OUT / "locale")

    print(f"   {len(list(OUT.rglob('*.js')))} arquivos .js")
    print(f"   {sum(1 for _ in OUT.rglob('*'))} entradas no total")


if __name__ == "__main__":
    main()
