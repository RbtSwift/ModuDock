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
# Módulos Extras: código próprio (o do ModuDock), não vem da ISO.
MODULES = ROOT / "modules"
OUT = ROOT / "extension"

METADATA = """{
  "uuid": "zorin-taskbar@zorinos.com",
  "name": "ModuDock",
  "description": "Barra de tarefas e menu de aplicativos numa extensão só, com base no Zorin OS 18 (zorin-taskbar + zorin-menu da ISO oficial) e os Módulos Extras do ModuDock.",
  "shell-version": ["46", "47", "48", "49", "50", "51"],
  "gettext-domain": "zorin-taskbar",
  "settings-schema": "org.gnome.shell.extensions.zorin-taskbar",
  "version": 98,
  "version-name": "5.6.1",
  "url": "https://github.com/RbtSwift/ModuDock"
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
 * de normalizados. Mesmo padrão usado no ModuDock (createAction).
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
        // equivalente necessário (o ModuDock também o dispensa na 49+).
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
# da ISO). No ModuDock ele é o logo do ModuDock, desenhado com currentColor
# para o St recolorir como ícone simbólico.
# O ícone do botão do menu era o logo do Zorin (menu/zorin-icon-symbolic.svg,
# da ISO). No ModuDock ele é o logo colorido do ModuDock, o mesmo do ícone do
# app: ladrilho com gradiente índigo/rosa e a casinha branca. O nome do arquivo
# NÃO termina em "-symbolic" e o St.Icon leva a classe pad2ps-logo-icon, senão
# o St recolhe o SVG com a cor do tema e o colorido some.
PAD2PS_LOGO = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="32 32 448 448" width="512" height="512"><defs>
<linearGradient id="bg" x1="256" y1="32" x2="256" y2="480" gradientUnits="userSpaceOnUse"><stop stop-color="#6366f1"/><stop offset="1" stop-color="#ec4899"/></linearGradient>
<linearGradient id="white" x1="150" y1="140" x2="360" y2="400" gradientUnits="userSpaceOnUse"><stop stop-color="#fff"/><stop offset="1" stop-color="#eeeaff"/></linearGradient>
<linearGradient id="sub" x1="180" y1="380" x2="320" y2="405" gradientUnits="userSpaceOnUse"><stop stop-color="#fff" stop-opacity=".75"/><stop offset="1" stop-color="#fff" stop-opacity=".38"/></linearGradient>
<linearGradient id="accent" x1="210" y1="260" x2="300" y2="370" gradientUnits="userSpaceOnUse"><stop stop-color="#ec4899"/><stop offset="1" stop-color="#a855f7"/></linearGradient>
<linearGradient id="glass" x1="0" y1="32" x2="0" y2="480" gradientUnits="userSpaceOnUse"><stop stop-color="#fff" stop-opacity=".17"/><stop offset=".38" stop-color="#fff" stop-opacity="0"/></linearGradient>
<clipPath id="tile"><rect x="32" y="32" width="448" height="448" rx="112"/></clipPath></defs>
<g clip-path="url(#tile)"><rect x="32" y="32" width="448" height="448" rx="112" fill="url(#bg)"/>
<path d="M137 249 256 149l119 100v105q0 20-20 20H157q-20 0-20-20z" fill="#382078" opacity=".3" transform="translate(0 11)"/>
<path d="m137 239 119-100 119 100v105q0 20-20 20H157q-20 0-20-20z" fill="url(#white)"/>
<path d="m119 241 137-116 137 116" fill="none" stroke="#fff" stroke-width="23" stroke-linecap="round" stroke-linejoin="round"/>
<path d="M211 364v-81q0-18 18-18h54q18 0 18 18v81z" fill="url(#accent)"/>
<path d="M221 364v-78q0-12 12-12h46q12 0 12 12v78" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="7"/>
<rect x="178" y="385" width="156" height="23" rx="11.5" fill="url(#sub)"/>
<path d="M201 389h110" stroke="#fff" stroke-opacity=".78" stroke-width="5" stroke-linecap="round"/>
<path d="M376 162c3 13 7 17 20 20-13 3-17 7-20 20-3-13-7-17-20-20 13-3 17-7 20-20z" fill="#fff"/>
<rect x="32" y="32" width="448" height="448" fill="url(#glass)"/><rect x="33.5" y="33.5" width="445" height="445" rx="110.5" fill="none" stroke="#fff" stroke-opacity=".18" stroke-width="3"/></g></svg>
"""

# A Shell 51 não acompanha sozinha org.gnome.desktop.interface color-scheme:
# com o sistema no claro a barra e os menus continuam escuros. Este módulo lê
# a escolha do sistema, expõe a paleta do ModuDock (a mesma superfície do menu
# de apps do tema, nos dois tons) e avisa quando o usuário troca claro/escuro.
PAD2PS_THEME = """/*
 * ModuDock: paleta única da barra e do menu.
 *
 * A Shell 51 não acompanha sozinha org.gnome.desktop.interface color-scheme:
 * com o sistema no claro a barra e os menus continuam escuros. A paleta repete
 * os tons de superfície do tema do Shell (os mesmos do menu de apps) para a
 * barra e o menu do ModuDock ficarem com a mesma cor, e o vigia abaixo refaz a
 * escolha quando o usuário troca claro/escuro nas configurações do sistema.
 */

import Gio from 'gi://Gio'

const INTERFACE_SETTINGS = new Gio.Settings({
  schema_id: 'org.gnome.desktop.interface',
})

export const PAD2PS_PALETTES = {
  dark: {
    surface: [0x36, 0x36, 0x3a],
    border: '#424247',
    foreground: '#ffffff',
  },
  light: {
    surface: [0xfa, 0xfa, 0xfb],
    border: '#e6e6eb',
    foreground: '#222226',
  },
}

export function isPad2psDark() {
  return INTERFACE_SETTINGS.get_string('color-scheme') === 'prefer-dark'
}

export function pad2psPalette() {
  return isPad2psDark() ? PAD2PS_PALETTES.dark : PAD2PS_PALETTES.light
}

export function connectPad2psColorScheme(callback) {
  return INTERFACE_SETTINGS.connect('changed::color-scheme', callback)
}

export function disconnectPad2psColorScheme(id) {
  if (id) INTERFACE_SETTINGS.disconnect(id)
}
"""

# 100% pt-BR. O catálogo da ISO tem traduções erradas ("compoartamento",
# "exbide", "destacatar", "ícon"...) e não cobre as páginas de preferências.
# Estas entradas entram na frente do catálogo fundido (ver apply_pt_br).
PT_BR = {
    "Account Settings": "Configurações da conta",
    "Action": "Ação",
    "Activate panel menu buttons on click only": "Ativar os botões do menu do painel apenas com clique",
    "Activities button": "Botão de atividades",
    "Add to Desktop": "Adicionar à área de trabalho",
    "Advanced hotkeys options": "Opções avançadas das teclas de atalho",
    "All Apps": "Todos os aplicativos",
    "Allow the panel to be revealed while in fullscreen mode": "Permitir revelar o painel no modo de tela cheia",
    "All windows": "Todas as janelas",
    "Always visible": "Sempre visível",
    "Anchor": "Âncora",
    "App Icons Taskbar Settings": "Configurações da barra de ícones de aplicativos",
    "Application grid": "Grade de aplicativos",
    "Applications": "Aplicativos",
    "Applications only": "Somente aplicativos",
    "Apply changes to all monitors": "Aplicar as alterações em todos os monitores",
    "Back": "Voltar",
    "Behavior": "Comportamento",
    "Border radius": "Raio da borda",
    "Border thickness": "Espessura da borda",
    "Both": "Ambos",
    "Bottom": "Inferior",
    "Categories": "Categorias",
    "Center": "Centro",
    "Center box": "Caixa central",
    "Centered": "Centralizado",
    "Change opacity to (%)": "Alterar a opacidade para (%)",
    "Classic (Mint)": "Clássico (Mint)",
    "Click action": "Ação do clique",
    "Complete": "Completo",
    "Copy": "Copiar",
    "Customize middle-click behavior": "Personalizar o comportamento do clique do meio",
    "Cycle through windows": "Alternar entre as janelas",
    "Cycle windows": "Alternar janelas",
    "Cycle windows + minimize": "Alternar janelas + minimizar",
    "Dash to Panel Settings": "Configurações do Dash to Panel",
    "Date": "Data",
    "Date menu": "Menu de data",
    "Date Menu options": "Opções do menu de data",
    "Desktop button": "Botão da área de trabalho",
    "Display panels on all monitors": "Exibir o painel em todos os monitores",
    "Do nothing": "Não fazer nada",
    "Dynamic": "Dinâmico",
    "Dynamic background opacity": "Opacidade dinâmica do fundo",
    "Dynamic opacity options": "Opções de opacidade dinâmica",
    "Edit Menu": "Editar menu",
    "Enable window peeking": "Ativar a pré-visualização de janelas",
    "End": "Fim",
    "Files": "Arquivos",
    "Focused windows": "Janelas em foco",
    "Gnome functionality": "Funcionalidade do GNOME",
    "Hide Text": "Ocultar texto",
    "Home": "Pasta pessoal",
    "Hotkey overlay": "Sobreposição por tecla de atalho",
    "Hotkeys are activated with": "As teclas de atalho são ativadas com",
    "Hotkeys prefix": "Prefixo das teclas de atalho",
    "Hover": "Passar o mouse",
    "Hovering the panel area keeps the panel revealed": "Passar o mouse sobre a área do painel mantém o painel visível",
    "Intellihide options": "Opções de ocultação inteligente",
    "Interface Settings": "Configurações de interface",
    "Isolate": "Isolar",
    "Isolate Workspaces and Monitors in Application Switching settings": "Isolar áreas de trabalho e monitores nas configurações de troca de aplicativos",
    "Keep original gnome-shell dash": "Manter o dash original do GNOME Shell",
    "Keep original gnome-shell top panel": "Manter o painel superior original do GNOME Shell",
    "Keyboard shortcut to reveal and hold the panel": "Atalho de teclado para revelar e manter o painel",
    "Launch new instance": "Abrir nova instância",
    "Layout": "Disposição",
    "Left": "Esquerda",
    "Left box": "Caixa esquerda",
    "Limit to panel length": "Limitar ao comprimento do painel",
    "List of open windows across all workspaces": "Lista de janelas abertas em todas as áreas de trabalho",
    "Lock": "Bloquear",
    "Lock taskbar": "Bloquear a barra de tarefas",
    "Log Out": "Encerrar sessão",
    "Log Out…": "Encerrar sessão…",
    "Margin": "Margem",
    "Maximized windows": "Janelas maximizadas",
    "Maximum width (px) of the application titles": "Largura máxima (px) dos títulos dos aplicativos",
    "Menu": "Menu",
    "Menu button": "Botão do menu",
    "Middle": "Meio",
    "Middle-Click action": "Ação do clique do meio",
    "Middle click on the preview to close the window": "Clique do meio na pré-visualização fecha a janela",
    "Minimize window": "Minimizar janela",
    "Monitor": "Monitor",
    "Monitor ": "Monitor ",
    "Monitor Center": "Centro do monitor",
    "More options": "Mais opções",
    "Move down": "Mover para baixo",
    "Move to current Workspace": "Mover para a área de trabalho atual",
    "Move up": "Mover para cima",
    "Never": "Nunca",
    "No results.": "Nenhum resultado.",
    "Number overlay": "Sobreposição de números",
    "Number row": "Fileira de números",
    "Numeric keypad": "Teclado numérico",
    "Only hide secondary panels": "Ocultar apenas os painéis secundários",
    "Only hide the panel from windows": "Ocultar o painel apenas por causa das janelas",
    "On same monitor": "No mesmo monitor",
    "Open the menu with the Super key": "Abrir o menu com a tecla Super",
    "Open Windows": "Janelas abertas",
    "Order and Position on monitors": "Ordem e posição nos monitores",
    "Overlapping": "Sobreposto",
    "Override border color": "Substituir a cor da borda",
    "Override panel theme background opacity": "Substituir a opacidade do fundo do painel do tema",
    "Panel": "Painel",
    "Panel background opacity (%)": "Opacidade do fundo do painel (%)",
    "Panel border": "Borda do painel",
    "Panel Intellihide": "Ocultação inteligente do painel",
    "Panel length": "Comprimento do painel",
    "Panel monitor position": "Posição do painel no monitor",
    "Panel style": "Estilo do painel",
    "Panel thickness": "Espessura do painel",
    "Paste": "Colar",
    "Persist state across restarts": "Manter o estado entre reinicializações",
    "Popup layout": "Disposição do menu",
    "Position": "Posição",
    "Power": "Energia",
    "Power Off": "Desligar",
    "Power Off…": "Desligar…",
    "Power Off / Log Out": "Desligar / Encerrar sessão",
    "Primary monitor": "Monitor principal",
    "Quit": "Sair",
    "Raise windows": "Levantar janelas",
    "Remove from Desktop": "Remover da área de trabalho",
    "Require pressure at the edge of the monitor to reveal the panel": "Exigir pressão na borda do monitor para revelar o painel",
    "Reset to defaults": "Restaurar os padrões",
    "Restart": "Reiniciar",
    "Restart…": "Reiniciar…",
    "Restore Windows": "Restaurar janelas",
    "Reveal and hold the panel on notification": "Revelar e manter o painel ao receber uma notificação",
    "Reveal the desktop when hovering the Show Desktop button": "Mostrar a área de trabalho ao passar o mouse no botão Mostrar área de trabalho",
    "Right": "Direita",
    "Right box": "Caixa direita",
    "Scroll action": "Ação da rolagem",
    "Scroll icon action": "Ação da rolagem sobre o ícone",
    "Searching…": "Pesquisando…",
    "Search Settings": "Pesquisar configurações",
    "Seconds": "Segundos",
    "Select element position": "Selecionar a posição do elemento",
    "Settings": "Configurações",
    "Shift+Click action": "Ação do Shift+clique",
    "Shift+Middle-Click action": "Ação do Shift+clique do meio",
    "Shortcuts": "Atalhos",
    "Shortcut to show the overlay for 2 seconds": "Atalho para mostrar a sobreposição por 2 segundos",
    "Show Applications button": "Botão Mostrar aplicativos",
    "Show Desktop": "Mostrar área de trabalho",
    "Show Desktop button padding (px)": "Espaçamento do botão Mostrar área de trabalho (px)",
    "Show Desktop icon": "Ícone Mostrar área de trabalho",
    "Show Desktop options": "Opções de Mostrar área de trabalho",
    "Show favorite applications": "Mostrar aplicativos favoritos",
    "Show favorite applications on secondary panels": "Mostrar aplicativos favoritos nos painéis secundários",
    "Show notification counter badge": "Mostrar o contador de notificações",
    "Show running applications": "Mostrar aplicativos em execução",
    "Show temporarily": "Mostrar temporariamente",
    "Show Text": "Mostrar texto",
    "Show tooltip on hover": "Mostrar dica ao passar o mouse",
    "Show window previews on hotkey": "Mostrar pré-visualização das janelas com tecla de atalho",
    "Show window previews on hover": "Mostrar pré-visualização das janelas ao passar o mouse",
    "Software": "Programas",
    "'%s' on Workspace %d": "'%s' na área de trabalho %d",
    "Stacked to bottom": "Empilhado embaixo",
    "Stacked to left": "Empilhado à esquerda",
    "Stacked to right": "Empilhado à direita",
    "Stacked to top": "Empilhado em cima",
    "Start": "Início",
    "Style": "Estilo",
    "Super": "Super",
    "Super + Alt": "Super + Alt",
    "Suspend": "Suspender",
    "Switch User…": "Alternar usuário…",
    "System menu": "Menu do sistema",
    "System Monitor": "Monitor do sistema",
    "System shortcuts": "Atalhos do sistema",
    "Takes the Super key from the Activities overview": "Usa a tecla Super do Panorama de atividades",
    "Taskbar": "Barra de tarefas",
    "Taskbar Display": "Exibição da barra de tarefas",
    "Taskbar Settings": "Configurações da barra de tarefas",
    "The panel background opacity is affected by": "A opacidade do fundo do painel é afetada por",
    "The panel hides from": "O painel se oculta de",
    "Toggle single / Cycle multiple": "Alternar uma / Ciclar várias",
    "Toggle single / Preview multiple": "Alternar uma / Pré-visualizar várias",
    "Toggle single / Spread multiple": "Alternar uma / Espalhar várias",
    "Toggle windows": "Alternar janelas",
    "Top": "Superior",
    "Top Bar": "Barra superior",
    "Touching the monitor's edge with the pointer reveals the panel": "Tocar a borda do monitor com o ponteiro revela o painel",
    "Type to search": "Digite para pesquisar",
    "Ungroup applications": "Desagrupar aplicativos",
    "Ungrouped application options": "Opções de aplicativos desagrupados",
    "Unlock taskbar": "Desbloquear a barra de tarefas",
    "Use a fixed width for the application titles": "Usar largura fixa para os títulos dos aplicativos",
    "Use hotkeys to activate apps": "Usar teclas de atalho para ativar aplicativos",
    "Use the favorite icons as application launchers": "Usar os ícones favoritos como lançadores de aplicativos",
    "Use the ModuDock logo as the menu icon": "Usar o logo do ModuDock como ícone do menu",
    "Visible": "Visível",
    "Weekday": "Dia da semana",
    "Window preview options": "Opções de pré-visualização de janelas",
    "Window previews preferred size (px)": "Tamanho preferido das pré-visualizações (px)",
    "Zorin Appearance": "Aparência do Zorin",
    "Zorin Menu": "Menu Zorin",
    "(default is 100)": "(padrão é 100)",
    "(default is 160)": "(padrão é 160)",
    "(default is 48)": "(padrão é 48)",
    "(e.g. date menu)": "(ex.: menu de data)",
    "(overview)": "(panorama)",
    "(requires multi-monitors option)": "(requer a opção de vários monitores)",
    '(respects "Do Not Disturb" and requires show notification counter badge option)':
        '(respeita o "Não perturbe" e requer a opção de mostrar o contador de notificações)',
    "Behavior for Middle-Click.": "Comportamento do clique do meio.",
    "Behavior for Shift+Middle-Click.": "Comportamento do Shift+clique do meio.",
    "Behavior when mouse scrolling over an application icon.": "Comportamento ao rolar o mouse sobre o ícone de um aplicativo.",
    "Behaviour when clicking on the icon of a running application.": "Comportamento ao clicar no ícone de um aplicativo em execução.",
    "Change opacity when a window gets close to the panel": "Altera a opacidade quando uma janela se aproxima do painel",
    "Enable Super+(0-9) as shortcuts to activate apps. It can also be used together with Shift and Ctrl.":
        "Habilita Super+(0-9) como atalhos para ativar aplicativos. Também pode ser usado junto com Shift e Ctrl.",
    "Hide and reveal the panel according to preferences": "Oculta e revela o painel conforme as preferências",
    "Hotkeys will either be Super+Number or Super+Alt+Num": "As teclas de atalho serão Super+Número ou Super+Alt+Número",
    "Select which keyboard number keys are used to activate the hotkeys": "Selecione quais teclas numéricas do teclado ativam as teclas de atalho",
    "Show previews when the application have multiple instances": "Mostra pré-visualizações quando o aplicativo tem várias instâncias",
    "Syntax: &lt;Shift&gt;, &lt;Ctrl&gt;, &lt;Alt&gt;, &lt;Super&gt;": "Sintaxe: &lt;Shift&gt;, &lt;Ctrl&gt;, &lt;Alt&gt;, &lt;Super&gt;",
    "Temporarily show the application numbers over the icons when using the hotkeys.": "Mostra temporariamente os números dos aplicativos sobre os ícones ao usar as teclas de atalho.",
    "The application titles all have the same width, even if their texts are shorter than the maximum width. The maximum width value is used as the fixed width.":
        "Os títulos dos aplicativos têm todos a mesma largura, mesmo que o texto seja menor que a largura máxima. O valor da largura máxima é usado como largura fixa.",
    "When hovering over a window preview for some time, the window gets distinguished.": "Ao passar o mouse sobre a pré-visualização por algum tempo, a janela é destacada.",
    "When set to minimize, double clicking minimizes all the windows of the application.": "Quando definido como minimizar, o clique duplo minimiza todas as janelas do aplicativo.",
    "e.g. <Super>i": "ex.: <Super>i",
    "e.g. <Super>q": "ex.: <Super>q",
}

# O Shell carrega só este stylesheet.css. A barra recebe a cor da superfície do
# menu por style inline (transparency.js); aqui ficam o logo colorido e as
# regras do modo claro, ligadas pela classe pad2ps-light na uiGroup.
PAD2PS_CSS = """/* ---- ModuDock: logo colorido e modo claro da barra e do menu ---- */

/* O logo do ModuDock é colorido: sem isto o St o recolore como simbólico. */
.pad2ps-logo-icon {
  -st-icon-style: regular;
}

/* Ícones das categorias do menu: SVG coloridos, um por categoria. */
.pad2ps-category-icon {
  -st-icon-style: regular;
}

/* O sistema está no claro (color-scheme): barra e menu usam a superfície
   clara do tema (fafafb / borda e6e6eb / texto 222226), como o menu de apps. */
.pad2ps-light #panel .panel-button {
  color: #222226;
}

.pad2ps-light #panel .panel-button:hover,
.pad2ps-light #panel .panel-button:focus {
  box-shadow: inset 0 0 0 100px rgba(34, 34, 38, 0.09);
}

.pad2ps-light #panel .panel-button:active,
.pad2ps-light #panel .panel-button:checked {
  box-shadow: inset 0 0 0 100px rgba(34, 34, 38, 0.16);
}

.pad2ps-light #panel .panel-button .system-status-icon,
.pad2ps-light #panel .panel-button .popup-menu-arrow {
  color: #222226;
}

.pad2ps-light .zorin-menu.popup-menu {
  color: #222226;
}

.pad2ps-light .zorin-menu .popup-menu-content {
  background-color: #fafafb;
  border-color: #e6e6eb;
  color: #222226;
  box-shadow: 0 2px 4px 0 rgba(0, 0, 0, 0.12);
}

.pad2ps-light .zorin-menu .popup-menu-item:hover,
.pad2ps-light .zorin-menu .popup-menu-item:focus,
.pad2ps-light .zorin-menu .popup-menu-item:selected,
.pad2ps-light .zorin-menu .popup-menu-item:checked {
  background-color: rgba(34, 34, 38, 0.07);
  color: #222226;
}

.pad2ps-light .zorin-menu .popup-menu-item:active {
  background-color: rgba(34, 34, 38, 0.13);
  color: #222226;
}

.pad2ps-light .zorin-menu .popup-menu-item:insensitive {
  color: rgba(34, 34, 38, 0.5);
}

.pad2ps-light .zorin-menu .popup-separator-menu-item-separator {
  background-color: rgba(34, 34, 38, 0.12);
}

.pad2ps-light .zorin-menu .popup-sub-menu {
  background-color: #f2f2f4;
}

.pad2ps-light .zorin-menu .popup-sub-menu .popup-menu-item:hover,
.pad2ps-light .zorin-menu .popup-sub-menu .popup-menu-item:selected,
.pad2ps-light .zorin-menu .popup-sub-menu .popup-menu-item:checked {
  background-color: rgba(34, 34, 38, 0.07);
}

.pad2ps-light .zorin-menu .search-entry {
  background-color: #ececf0;
  color: #222226;
}

.pad2ps-light .zorin-menu .search-entry:hover,
.pad2ps-light .zorin-menu .search-entry:focus {
  background-color: #e4e4e9;
  color: #222226;
}

.pad2ps-light .zorin-menu .search-entry StLabel.hint-text,
.pad2ps-light .zorin-menu .search-entry-icon {
  color: rgba(34, 34, 38, 0.65);
}

.pad2ps-light .zorin-menu .search-statusbox .search-statustext {
  color: rgba(34, 34, 38, 0.8);
}

.pad2ps-light .zorin-menu .list-search-result,
.pad2ps-light .zorin-menu .list-search-result-title {
  color: #222226;
}

.pad2ps-light .zorin-menu .list-search-result .list-search-result-description {
  color: rgba(34, 34, 38, 0.65);
}

.pad2ps-light .zorin-menu .list-search-result:hover,
.pad2ps-light .zorin-menu .list-search-result:selected,
.pad2ps-light .zorin-menu .list-search-result:focus {
  background-color: rgba(34, 34, 38, 0.07);
}

.pad2ps-light .zorin-menu .session-buttons-section .system-menu-action,
.pad2ps-light .zorin-menu .grid-layout-box .session-box .system-menu-action {
  color: #222226;
}

.pad2ps-light .zorin-menu .session-buttons-section .system-menu-action:hover,
.pad2ps-light .zorin-menu .grid-layout-box .session-box .system-menu-action:hover {
  background-color: rgba(34, 34, 38, 0.08);
}

.pad2ps-light .zorin-menu-tooltip {
  background-color: #fafafb;
  border-color: #e6e6eb;
  color: #222226;
}
"""

TRANSPARENCY_PAIRS = [
    ("import { SETTINGS } from './extension.js'\n",
     "import { SETTINGS } from './extension.js'\n"
     "import { pad2psPalette } from './pad2psTheme.js'\n"),
    # A barra passa a usar a superfície do menu de apps (e o tom claro ou escuro
    # que o sistema escolheu), não o #panel do tema.
    ("      this._themeBackground =\n"
     "        this._getBackgroundImageColor(fakeTheme) ||\n"
     "        fakeTheme.get_background_color()\n",
     "      const [red, green, blue] = pad2psPalette().surface\n"
     "      this._themeBackground = {red, green, blue, alpha: 255}\n"),
    ("      [Utils.getStageTheme(), 'changed', () => this._updateAllAndSet()],\n",
     "      [Utils.getStageTheme(), 'changed', () => this._updateAllAndSet()],\n"
     "      [global.zorinTaskbar, 'pad2ps-theme-changed', () => this._updateAllAndSet()],\n"),
]

PAD2PS_SCHEME_PAIRS = [
    ("import ZorinMenu from './menu/extension.js'\n",
     "import ZorinMenu from './menu/extension.js'\n"
     "import * as Pad2psTheme from './pad2psTheme.js'\n"),
    # Liga o claro/escuro do sistema: a Shell 51 não segue color-scheme sozinha.
    ("    this.enableGlobalStyles()\n",
     "    this.enableGlobalStyles()\n"
     "\n"
     "    this._pad2psSchemeChangedId = Pad2psTheme.connectPad2psColorScheme(\n"
     "      () => {\n"
     "        this._applyPad2psTheme()\n"
     "        global.zorinTaskbar?.emit('pad2ps-theme-changed')\n"
     "      },\n"
     "    )\n"
     "    this._applyPad2psTheme()\n"),
    ("    this.disableGlobalStyles()\n",
     "    Pad2psTheme.disconnectPad2psColorScheme(this._pad2psSchemeChangedId)\n"
     "    this._pad2psSchemeChangedId = 0\n"
     "    this._clearPad2psTheme()\n"
     "\n"
     "    this.disableGlobalStyles()\n"),
    ("  enableGlobalStyles() {\n",
     "  _applyPad2psTheme() {\n"
     "    const uiGroup = Main.layoutManager.uiGroup\n"
     "    const schemeClass = Pad2psTheme.isPad2psDark()\n"
     "      ? 'pad2ps-dark'\n"
     "      : 'pad2ps-light'\n"
     "\n"
     "    uiGroup.remove_style_class_name('pad2ps-light')\n"
     "    uiGroup.remove_style_class_name('pad2ps-dark')\n"
     "    uiGroup.add_style_class_name(schemeClass)\n"
     "  }\n"
     "\n"
     "  _clearPad2psTheme() {\n"
     "    const uiGroup = Main.layoutManager.uiGroup\n"
     "\n"
     "    uiGroup.remove_style_class_name('pad2ps-light')\n"
     "    uiGroup.remove_style_class_name('pad2ps-dark')\n"
     "  }\n"
     "\n"
     "  enableGlobalStyles() {\n"),
]

MODULES_EXT_PAIRS = [
    ("import * as Pad2psTheme from './pad2psTheme.js'\n",
     "import * as Pad2psTheme from './pad2psTheme.js'\n"
     "import { ZorinModules } from './modules/manager.js'\n"
     "import { Pad2psIconTheme } from './modules/iconTheme.js'\n"
     "import { Pad2psNotificationFilter } from './modules/notificationFilter.js'\n"),
    ("let panelManager\nlet zorinMenu\nlet zorinDashDelayId = 0\n",
     "let panelManager\nlet zorinMenu\nlet zorinModules\n"
     "let pad2psIconTheme\nlet pad2psNotificationFilter\n"
     "let zorinDashDelayId = 0\n"),
    # O schema dos Módulos Extras é um terceiro schema desta extensão, lido do
    # schemas/ dela (metadata.json declara um só).
    ("export const ZORIN_TILING_SHELL_UUID",
     "function getModulesSettings(extension) {\n"
     "  const schemaId = 'org.gnome.shell.extensions.zorin-modules'\n"
     "  try {\n"
     "    return extension.getSettings(schemaId)\n"
     "  } catch (e) {\n"
     "    const source = Gio.SettingsSchemaSource.new_from_directory(\n"
     "      `${extension.path}/schemas`,\n"
     "      Gio.SettingsSchemaSource.get_default(),\n"
     "      false,\n"
     "    )\n"
     "    return new Gio.Settings({ settings_schema: source.lookup(schemaId, true) })\n"
     "  }\n"
     "}\n"
     "\n"
     "export const ZORIN_TILING_SHELL_UUID"),
    # Os módulos entram depois da barra e do menu: eles se penduram nas caixas
    # dos painéis que PanelManager.enable() publica em global.zorinTaskbar.
    ("      zorinMenu.enable()\n\n      return GLib.SOURCE_REMOVE",
     "      zorinMenu.enable()\n"
     "\n"
     "      zorinModules = new ZorinModules(getModulesSettings(this))\n"
     "      zorinModules.enable()\n"
     "\n"
     "      // Tema de ícones (Reversal) e silenciamento dos avisos de outros\n"
     "      // menus/docks: valem para a sessão inteira, não são módulo da barra.\n"
     "      const pad2psSettings = getModulesSettings(this)\n"
     "      pad2psIconTheme = new Pad2psIconTheme(pad2psSettings)\n"
     "      pad2psIconTheme.enable()\n"
     "      pad2psNotificationFilter = new Pad2psNotificationFilter(pad2psSettings)\n"
     "      pad2psNotificationFilter.enable()\n"
     "\n"
     "      return GLib.SOURCE_REMOVE"),
    ("    zorinMenu?.disable()\n    zorinMenu = null\n",
     "    zorinMenu?.disable()\n"
     "    zorinMenu = null\n"
     "\n"
     "    zorinModules?.disable()\n"
     "    zorinModules = null\n"
     "\n"
     "    pad2psNotificationFilter?.disable()\n"
     "    pad2psNotificationFilter = null\n"
     "    pad2psIconTheme?.disable()\n"
     "    pad2psIconTheme = null\n"),
]

MODULES_PREFS_PAIRS = [
    ("import * as Pos from './panelPositions.js'\n",
     "import * as Pos from './panelPositions.js'\n"
     "import { buildConnectPage, buildModulesPage } from './modules/settingsPage.js'\n"
     "import { buildPad2psPage, buildPad2psIconsGroup } from './modules/pad2psPage.js'\n"),
    # Tema de ícones e pastas (Reversal): é aparência, então mora em Estilo.
    ("""    let pageStyle = this._builder.get_object('style')
    window._pad2psAddPage(pageStyle)
""",
     """    let pageStyle = this._builder.get_object('style')
    window._pad2psAddPage(pageStyle)

    // O construtor de Preferences não tem getSettings (quem tem é a classe da
    // extensão): as chaves dos módulos chegam pelo window.
    pageStyle.add(
      buildPad2psIconsGroup(window._pad2psModulesSettings),
    )
"""),
    ("    new Preferences(window, window._settings, window._gnomeInterfaceSettings, this.path)\n",
     "    window._pad2psModulesSettings = this.getSettings(\n"
     "      'org.gnome.shell.extensions.zorin-modules',\n"
     "    )\n"
     "\n"
     "    new Preferences(window, window._settings, window._gnomeInterfaceSettings, this.path)\n"),
    ("""    window._pad2psAddPage(
      buildMenuPage(
        this.getSettings('org.gnome.shell.extensions.zorin-menu'),
      ),
    )
""",
     """    window._pad2psAddPage(
      buildMenuPage(
        this.getSettings('org.gnome.shell.extensions.zorin-menu'),
      ),
    )

    window._pad2psAddPage(
      buildModulesPage(
        this.getSettings('org.gnome.shell.extensions.zorin-modules'),
      ),
    )

    // Connect: conexão com o celular. O botão é fixo na barra, então aqui só
    // ficam a rede local e o pareamento — os módulos do celular entram aqui.
    window._pad2psAddPage(
      buildConnectPage(
        this.getSettings('org.gnome.shell.extensions.zorin-modules'),
      ),
    )

    window._pad2psAddPage(
      buildPad2psPage(
        this.getSettings('org.gnome.shell.extensions.zorin-modules'),
      ),
    )
"""),
]

MODULES_PANEL_PAIRS = [
    # As posições das caixas dos módulos entram aqui, na única porta de entrada
    # do layout: assim valem já na primeira montagem da barra, e não só quando
    # as posições dos elementos do Zorin mudam.
    ("""    _updateGroupedElements(panelPositions) {
      let previousPosition = 0
""",
     """    _updateGroupedElements(panelPositions) {
      panelPositions = this._withPad2psModulePositions(panelPositions)

      let previousPosition = 0
"""),
    # Cada lado da barra ganha uma caixa própria dos módulos. As caixas do
    # Zorin (leftBox, centerBox, rightBox) mudam de lugar conforme o layout
    # escolhido em panel-element-positions (com o menu e as janelas
    # centralizados, a caixa "esquerda" fica no meio e a "central" colada na
    # bandeja), então "esquerda", "meio" e "direita" não podem depender delas.
    # As três caixas são criadas depois do if/else do painel: no modo padrão
    # (Main.panel) as caixas do Zorin vêm por empréstimo e também precisam das
    # caixas dos módulos.
    ("""      this._setAllocationMap()
""",
     """      // Caixas dos módulos do ModuDock: são elementos próprios da barra, com
      // posição fixa (canto esquerdo, centro e antes da bandeja).
      this._pad2psModuleBoxes = {
        left: Utils.createBoxLayout({ name: 'pad2psModulesLeft' }),
        center: Utils.createBoxLayout({ name: 'pad2psModulesCenter' }),
        // Celular: caixa própria, encostada nos indicadores do sistema. O
        // painel do Zorin aloca elementos conhecidos e ignora filhos soltos,
        // então o botão fixo precisa de uma caixa no mapa de alocação.
        phone: Utils.createBoxLayout({ name: 'pad2psPhoneBox' }),
      }

      for (const box of Object.values(this._pad2psModuleBoxes))
        this.panel.add_child(box)

      this.panel.pad2psModuleBoxes = this._pad2psModuleBoxes

      this._setAllocationMap()
"""),
    ("""      setMap(Pos.RIGHT_BOX, this._rightBox)
      setMap(Pos.DESKTOP_BTN, this._showDesktopButton)
""",
     """      setMap(Pos.RIGHT_BOX, this._rightBox)
      setMap(Pos.DESKTOP_BTN, this._showDesktopButton)
      setMap('pad2psLeftBox', this._pad2psModuleBoxes.left)
      setMap('pad2psCenterBox', this._pad2psModuleBoxes.center)
      setMap('pad2psPhoneBox', this._pad2psModuleBoxes.phone)
"""),
    ("""    updateElementPositions() {
""",
     """    /**
     * Posições das caixas dos módulos, encaixadas na lista da barra: a da
     * esquerda abre a lista, a do meio entra entre o menu e os apps (no mesmo
     * grupo deles) e a da direita entra no grupo da bandeja, antes dela. Assim
     * os três lados não dependem do layout escolhido para os elementos do
     * Zorin.
     */
    _withPad2psModulePositions(positions) {
      if (!this._pad2psModuleBoxes) return positions

      const own = ['pad2psLeftBox', 'pad2psCenterBox', 'pad2psPhoneBox']
      const result = positions.filter((pos) => !own.includes(pos.element))

      const insertAt = (element, position, index) => {
        const entry = { element, visible: true, position }
        if (index < 0) result.push(entry)
        else result.splice(index, 0, entry)
      }

      // Esquerda: abre a barra, no canto, antes do menu.
      insertAt('pad2psLeftBox', Pos.STACKED_TL, 0)

      // Meio: entre o botão Aplicativos e os apps (favoritos/janelas), no mesmo
      // grupo deles. No layout centralizado o grupo inteiro (menu + módulo +
      // apps) é que fica no centro, então o meio continua no meio.
      const taskbarIndex = result.findIndex(
        (pos) => pos.element === Pos.TASKBAR,
      )
      const taskbarPosition =
        taskbarIndex < 0 ? null : result[taskbarIndex].position
      insertAt(
        'pad2psCenterBox',
        taskbarPosition ?? Pos.CENTERED,
        taskbarIndex < 0 ? -1 : taskbarIndex,
      )

      // Celular: logo à esquerda dos indicadores do sistema (rede, Wi-Fi,
      // energia), no mesmo grupo deles. Sem o elemento do menu do sistema,
      // entra no fim, que é onde a barra termina.
      const systemIndex = result.findIndex(
        (pos) => pos.element === Pos.SYSTEM_MENU,
      )
      insertAt(
        'pad2psPhoneBox',
        systemIndex < 0 ? Pos.STACKED_BR : result[systemIndex].position,
        systemIndex < 0 ? -1 : systemIndex,
      )

      return result
    }

    updateElementPositions() {
"""),
    # Com a barra na vertical o painel reorienta todo St.BoxLayout da árvore.
    # Os módulos desenham o próprio conteúdo e marcam o botão com
    # _pad2psOwnLayout: essa subárvore fica fora da reorientação.
    ("""      let _set = (actor, isVertical) => {
        if (
          !actor ||
          actor instanceof Dash.DashItemContainer ||
          actor instanceof TaskbarItemContainer.TaskbarItemContainer
        ) {
          return
        }
""",
     """      let _set = (actor, isVertical) => {
        if (
          !actor ||
          actor._pad2psOwnLayout ||
          actor instanceof Dash.DashItemContainer ||
          actor instanceof TaskbarItemContainer.TaskbarItemContainer
        ) {
          return
        }
"""),
]

# O sinal MetaDisplay::grab-op-begin mudou de assinatura no GNOME Shell 51.
APPICONS_PAIRS = [
    ("""      global.display.emit('grab-op-begin', null, null)
      Main.overview.hide()
""",
     """      // O emit de grab-op-begin existia para o painel se recolher, mas no
      // Shell 51 o sinal MetaDisplay::grab-op-begin mudou de assinatura (passou
      // a exigir um ClutterSprite além da janela e da operação). Com os dois
      // argumentos antigos o emit lançava erro e o hide() abaixo nunca rodava:
      // o app abria e o overview continuava na tela. O que importa é esconder
      // o overview, e é só isso que fica.
      Main.overview.hide()
"""),
]

# Ícones das categorias do menu: SVG do ModuDock no lugar da arte do XDG.
MENU_CATEGORY_ICONS = {
    "menu/widgets/miscMenuItems.js": [
        ("""import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';
""",
         """import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
"""),
        ("import * as Utils from '../utils.js';\n",
         "import * as Utils from '../utils.js';\n"
         "\n"
         "/* ---- ModuDock: ícones das categorias do menu de aplicativos ----\n"
         " *\n"
         " * Cada <Menu> do XDG chega com um id do gnome-menus — 'Accessories',\n"
         " * 'Games', 'wine-wine'… — e um ícone próprio. Aqui o id vira a arte do\n"
         " * ModuDock que veio do projeto de logos (SVG colorido, na pasta\n"
         " * category-icons/ desta extensão). O id é comparado sem caixa e sem o\n"
         " * caminho do menu; o que não estiver na lista continua com o ícone do\n"
         " * sistema.\n"
         " */\n"
         "const CATEGORY_ICON_DIR = GLib.build_filenamev([\n"
         "    GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]),\n"
         "    '..', 'category-icons',\n"
         "]);\n"
         "const CATEGORY_ICONS = {\n"
         "    accessories: 'acessorios',\n"
         "    utilities: 'utilitarios',\n"
         "    development: 'desenvolvimento',\n"
         "    office: 'escritorio',\n"
         "    graphics: 'graficos',\n"
         "    internet: 'internet',\n"
         "    multimedia: 'multimidia',\n"
         "    system: 'ferramentas-de-sistema',\n"
         "    education: 'educacao',\n"
         "    educacao: 'educacao',\n"
         "    game: 'jogos',\n"
         "    games: 'jogos',\n"
         "    jogos: 'jogos',\n"
         "    wine: 'wine',\n"
         "    'wine-wine': 'wine',\n"
         "    other: 'outros',\n"
         "};\n"
         "// Menus de outras distros e menus traduzidos: procura pela palavra.\n"
         "const CATEGORY_ICON_KEYWORDS = [\n"
         "    ['educa', 'educacao'],\n"
         "    ['jogo', 'jogos'],\n"
         "    ['game', 'jogos'],\n"
         "    ['wine', 'wine'],\n"
         "    ['windows', 'wine'],\n"
         "];\n"
         "\n"
         "function pad2psCategorySlug(menuId, menuName) {\n"
         "    const id = `${menuId ?? ''}`.split('/').pop().toLowerCase();\n"
         "    if (CATEGORY_ICONS[id])\n"
         "        return CATEGORY_ICONS[id];\n"
         "\n"
         "    const name = `${menuName ?? ''}`.toLowerCase();\n"
         "    for (const [word, slug] of CATEGORY_ICON_KEYWORDS) {\n"
         "        if (id.includes(word) || name.includes(word))\n"
         "            return slug;\n"
         "    }\n"
         "    return null;\n"
         "}\n"
         "\n"
         "function pad2psCategoryIcon(menuId, menuName) {\n"
         "    const slug = pad2psCategorySlug(menuId, menuName);\n"
         "    if (!slug) return null;\n"
         "    return Gio.icon_new_for_string(`${CATEGORY_ICON_DIR}/${slug}.svg`);\n"
         "}\n"),
        ("""        this._icon = new St.Icon({
            gicon: this._category?.get_icon(),
            style_class: 'popup-menu-icon',
            icon_size: Constants.APP_LIST_ICON_SIZE
        });
""",
         """        const categoryIcon = pad2psCategoryIcon(
            this._category?.get_menu_id(), this._category?.get_name());
        this._icon = new St.Icon({
            gicon: categoryIcon ?? this._category?.get_icon(),
            style_class: categoryIcon
                ? 'popup-menu-icon pad2ps-category-icon'
                : 'popup-menu-icon',
            icon_size: Constants.APP_LIST_ICON_SIZE
        });
"""),
    ],
}

MENU_FILE_PAIRS = {
    "menu/widgets/menuButton.js": [
        # O botão do menu usa o logo colorido do ModuDock, não o do Zorin.
        ("    _setIcon() {\n        const menu_icon = EXTENSION_PATH + (\n            SETTINGS.get_boolean('logo-icon') ?\n            '/zorin-icon-symbolic.svg' :\n            '/app-grid-symbolic.svg'\n        );\n        this._icon.set_gicon(Gio.icon_new_for_string(menu_icon));\n    }\n",
         "    _setIcon() {\n        const useLogo = SETTINGS.get_boolean('logo-icon');\n        const menu_icon = EXTENSION_PATH + (\n            useLogo ? '/pad2ps-logo.svg' : '/app-grid-symbolic.svg'\n        );\n\n        // O logo do ModuDock é colorido: a classe tira o estilo simbólico do St,\n        // que recolore SVGs com a cor do tema. A grade do Zorin segue simbólica.\n        this._icon.set_style_class_name(\n            useLogo ? 'popup-menu-icon pad2ps-logo-icon' : 'popup-menu-icon',\n        );\n        this._icon.set_gicon(Gio.icon_new_for_string(menu_icon));\n    }\n"),
    ],
    "menu/layouts/layouts.js": [
        ("import * as StandardLayout from './standardLayout.js'\n",
         "import * as StandardLayout from './standardLayout.js'\n"
         "import * as Win11Layout from './win11Layout.js'\n"),
        ("""        case Constants.LAYOUTS.MINT:
            return new MintLayout.MintLayout(appsBackend, panelInfo);
""",
         """        case Constants.LAYOUTS.MINT:
            return new MintLayout.MintLayout(appsBackend, panelInfo);
        case Constants.LAYOUTS.WIN11:
            return new Win11Layout.Win11Layout(appsBackend, panelInfo);
"""),
    ],
    "menu/constants.js": [
        ("""    APP_GRID: 3,
    MINT: 4
};""",
         """    APP_GRID: 3,
    MINT: 4,
    WIN11: 5
};"""),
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
const MENU_LAYOUTS = ['ALL', 'APPS_ONLY', 'SYSTEM_ONLY', 'APP_GRID', 'MINT', 'WIN11']

function buildMenuPage(settings) {
  const layoutTitles = [
    _('Complete'),
    _('Applications only'),
    _('System shortcuts'),
    _('Application grid'),
    _('Classic (Mint)'),
    _('Windows 11 (Dhruva)'),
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
    title: _('Use the ModuDock logo as the menu icon'),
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
# esquerda, como no ModuDock, a janela recebe um conteúdo próprio:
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


def po_quote(message):
    escaped = (message.replace("\\", "\\\\").replace('"', '\\"')
               .replace("\t", "\\t").replace("\n", "\\n"))
    return f'"{escaped}"'


def apply_pt_br(target):
    """Deixa a extensão 100% em pt-BR.

    O catálogo da ISO já vem fundido em locale/pt_BR; as entradas de PT_BR
    entram na frente (msgcat --use-first), corrigindo traduções erradas da ISO
    ("compoartamento", "exbide", "destacatar"...) e traduzindo o que faltava.
    """
    mo = target / "pt_BR" / "LC_MESSAGES" / "zorin-taskbar.mo"
    if not mo.exists():
        sys.exit(f"catálogo pt_BR não encontrado: {mo}")

    work = pathlib.Path("/tmp/pz-pt-br")
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir(parents=True)

    override = work / "override.po"
    lines = [
        'msgid ""',
        'msgstr ""',
        '"Project-Id-Version: ModuDock\\n"',
        '"Language: pt_BR\\n"',
        '"MIME-Version: 1.0\\n"',
        '"Content-Type: text/plain; charset=UTF-8\\n"',
        '"Content-Transfer-Encoding: 8bit\\n"',
        '',
    ]
    for msgid, msgstr in sorted(PT_BR.items()):
        lines.append(f"msgid {po_quote(msgid)}")
        lines.append(f"msgstr {po_quote(msgstr)}")
        lines.append("")
    override.write_text("\n".join(lines) + "\n", encoding="utf-8")

    original = work / "original.po"
    subprocess.run(["msgunfmt", "-o", str(original), str(mo)], check=True)

    merged = work / "merged.po"
    result = subprocess.run(
        ["msgcat", "--use-first", "--no-location", "-o", str(merged),
         str(override), str(original)],
        capture_output=True, text=True,
    )
    if result.returncode != 0:
        sys.exit(f"msgcat falhou no pt_BR: {result.stderr}")

    result = subprocess.run(["msgfmt", "-o", str(mo), str(merged)],
                            capture_output=True, text=True)
    if result.returncode != 0:
        sys.exit(f"msgfmt falhou no pt_BR: {result.stderr}")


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

    # Ícones das categorias do menu: SVG coloridos do ModuDock (assets/categories).
    category_target = OUT / "menu" / "category-icons"
    category_target.mkdir()
    for svg in sorted((ROOT / "assets" / "categories").glob("*.svg")):
        shutil.copy2(svg, category_target / svg.name)

    # Módulos Extras: código próprio dentro de extension/modules/ (o schema e o
    # CSS ficam fora dessa pasta e entram nos lugares que a Shell carrega).
    copy_tree(MODULES, OUT / "modules", skip=("schemas", "stylesheet.css"))

    (OUT / "metadata.json").write_text(METADATA)
    (OUT / "pointerWatcher.js").write_text(POINTER_WATCHER)

    patch(OUT / "extension.js",
          [TASKBAR_GLUE, ENABLE_GLUE, HELPER_GLUE, TILING_GLUE, COMPLETE_GLUE,
           DISABLE_GLUE] + PAD2PS_SCHEME_PAIRS + MODULES_EXT_PAIRS)
    patch(OUT / "intellihide.js", [INTELLIHIDE_IMPORT])
    patch(OUT / "panel.js", MODULES_PANEL_PAIRS)
    patch(OUT / "transparency.js", TRANSPARENCY_PAIRS)
    patch(OUT / "menu" / "extension.js", MENU_EXT_PAIRS)
    patch(OUT / "prefs.js", PREFS_PAIRS + MODULES_PREFS_PAIRS)
    (OUT / "menu" / "gestures.js").write_text(MENU_GESTURES)
    (OUT / "menu" / "pad2ps-logo.svg").write_text(PAD2PS_LOGO)
    (OUT / "pad2psTheme.js").write_text(PAD2PS_THEME)
    for name, pairs in MENU_FILE_PAIRS.items():
        patch(OUT / name, pairs)
    for name, pairs in MENU_CATEGORY_ICONS.items():
        patch(OUT / name, pairs)
    patch(OUT / "appIcons.js", APPICONS_PAIRS)
    (OUT / "menu" / "layouts" / "win11Layout.js").write_text(
        (ROOT / "menuextras" / "win11Layout.js").read_text())

    # CSS: a Shell carrega só o stylesheet.css da raiz da extensão.
    css = (TASKBAR / "stylesheet.css").read_text()
    css += "\n\n/* ---- Zorin Menu (zorin-menu@zorinos.com/stylesheet.css) ---- */\n\n"
    css += (MENU / "stylesheet.css").read_text()
    css += "\n\n/* ---- Layout Windows 11 do menu (menuextras/stylesheet.css) ---- */\n\n"
    css += (ROOT / "menuextras" / "stylesheet.css").read_text()
    css += PAD2PS_CSS
    css += "\n\n" + (MODULES / "stylesheet.css").read_text()
    (OUT / "stylesheet.css").write_text(css)

    # Schemas: os dois, no diretório da extensão (o de menu é lido por
    # getSettings() a partir daqui).
    schemas = OUT / "schemas"
    schemas.mkdir()
    for name in ("org.gnome.shell.extensions.zorin-taskbar.gschema.xml",
                 "org.gnome.shell.extensions.zorin-menu.gschema.xml"):
        shutil.copy2(ROOT / "zorin" / "schemas" / name, schemas / name)

    # O layout Windows 11 é um valor a mais no enum do menu (5 = WIN11).
    menu_schema = schemas / "org.gnome.shell.extensions.zorin-menu.gschema.xml"
    schema_text = menu_schema.read_text()
    mint_value = "    <value value='4' nick='MINT'/>\n"
    if "nick='WIN11'" not in schema_text:
        if mint_value not in schema_text:
            sys.exit("enum de layouts do menu sem o valor MINT")
        schema_text = schema_text.replace(
            mint_value,
            mint_value + "    <value value='5' nick='WIN11'/>\n",
        )
        menu_schema.write_text(schema_text)
    shutil.copy2(
        MODULES / "schemas" / "org.gnome.shell.extensions.zorin-modules.gschema.xml",
        schemas / "org.gnome.shell.extensions.zorin-modules.gschema.xml",
    )
    subprocess.run(["glib-compile-schemas", "--strict", str(schemas)], check=True)
    # Só validação: o gschemas.compiled é gerado no install, não versionado.
    (schemas / "gschemas.compiled").unlink(missing_ok=True)

    merge_locales(OUT / "locale")
    apply_pt_br(OUT / "locale")

    print(f"   {len(list(OUT.rglob('*.js')))} arquivos .js")
    print(f"   {sum(1 for _ in OUT.rglob('*'))} entradas no total")


if __name__ == "__main__":
    main()
