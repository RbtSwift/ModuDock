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
  "version": 72,
  "version-name": "5.2.0-zorin.2",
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
