#!/usr/bin/env python3
"""Sanidade do canal: a base do Zorin está completa e coerente?

O que é checado:

1. cada extensão instalável tem metadata.json válido, uuid igual ao nome do
   diretório e o extension.js que o GNOME Shell carrega;
2. todo settings-schema declarado por uma extensão existe em zorin/schemas/
   (é de lá que o instalador compila o gschemas.compiled do usuário);
3. os 17 schemas compilam com glib-compile-schemas --strict;
4. o app Aparência tem todos os módulos, os 4 layouts pré-criados, o CSS, o
   launcher e o atalho; e todo .py compila;
5. os assets que os padrões do Zorin referenciam existem (tema, ícone, fontes,
   wallpapers, tema de sons, tradução pt_BR, ícone do app);
6. extension/ (a extensão única: barra + menu no mesmo UUID) está montada, sem
   nenhum import do ui/pointerWatcher.js removido na Shell 51, com os dois
   schemas e com a barra iniciando e destruindo o menu.
"""

import json
import pathlib
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET

ROOT = pathlib.Path(__file__).resolve().parent.parent
MERGED = ROOT / "extension"
ZORIN = ROOT / "zorin"
EXTENSIONS = ZORIN / "extensions"
SCHEMAS = ZORIN / "schemas"
APPEARANCE = ZORIN / "appearance"

REQUIRED_EXTENSIONS = {
    "add-to-desktop@tommimon.github.com",
    "drive-menu@gnome-shell-extensions.gcampax.github.com",
    "user-theme@gnome-shell-extensions.gcampax.github.com",
    "x11gestures@joseexposito.github.io",
    "zorin-appindicator@zorinos.com",
    "zorin-connect@zorinos.com",
    "zorin-desktop-cube@zorinos.com",
    "zorin-desktop-icons@zorinos.com",
    "zorin-magic-lamp-effect@zorinos.com",
    "zorin-menu@zorinos.com",
    "zorin-printers@zorinos.com",
    "zorin-screen-keyboard-panel-button@zorinos.com",
    "zorin-spatial-window-switcher@zorinos.com",
    "zorin-taskbar@zorinos.com",
    "zorin-tiling-shell@zorinos.com",
    "zorin-window-move-effect@zorinos.com",
}

# A ISO não traz o schema do drive-menu: o metadata do upstream o declara, mas a
# extensão nunca chama getSettings() e não guarda nada. Não é um buraco.
OPTIONAL_SCHEMAS = {"org.gnome.shell.extensions.drive-menu"}

REQUIRED_SCHEMAS = {
    "org.gnome.shell.extensions.zorin-taskbar",
    "org.gnome.shell.extensions.zorin-menu",
    "org.gnome.shell.extensions.zorin-appindicator",
    "org.gnome.shell.extensions.zorin-desktop-icons",
    "org.gnome.shell.extensions.zorin-tiling-shell",
    "org.gnome.shell.extensions.zorin-magic-lamp-effect",
    "org.gnome.shell.extensions.zorin-desktop-cube",
    "org.gnome.shell.extensions.zorin-spatial-window-switcher",
    "org.gnome.shell.extensions.zorin-window-move-effect",
    "org.gnome.shell.extensions.zorin-printers",
    "org.gnome.shell.extensions.user-theme",
    "org.gnome.shell.extensions.x11gestures",
    "com.zorin.desktop.appearance",
}

THEMES = [
    "ZorinBlue-Light", "ZorinBlue-Dark", "ZorinGreen-Light", "ZorinGreen-Dark",
    "ZorinYellow-Light", "ZorinYellow-Dark", "ZorinOrange-Light",
    "ZorinOrange-Dark", "ZorinRed-Light", "ZorinRed-Dark", "ZorinPurple-Light",
    "ZorinPurple-Dark", "ZorinBrown-Light", "ZorinBrown-Dark",
    "ZorinGrey-Light", "ZorinGrey-Dark",
]

PROBLEMS = []
NOTES = []


def problem(message):
    PROBLEMS.append(message)


def note(message):
    NOTES.append(message)


def check_extensions():
    if not EXTENSIONS.is_dir():
        problem("zorin/extensions não existe")
        return

    found = {p.name for p in EXTENSIONS.iterdir() if p.is_dir()}
    for missing in sorted(REQUIRED_EXTENSIONS - found):
        problem(f"extensão ausente: {missing}")
    for extra in sorted(found - REQUIRED_EXTENSIONS):
        note(f"extensão a mais (não é da lista oficial): {extra}")

    declared = set()
    for uuid in sorted(found):
        meta_path = EXTENSIONS / uuid / "metadata.json"
        if not meta_path.is_file():
            problem(f"{uuid}: sem metadata.json")
            continue
        try:
            meta = json.loads(meta_path.read_text())
        except json.JSONDecodeError as error:
            problem(f"{uuid}: metadata.json inválido ({error})")
            continue
        if meta.get("uuid") != uuid:
            problem(f"{uuid}: metadata.json declara uuid {meta.get('uuid')!r}")
        for field in ("name", "description", "shell-version"):
            if not meta.get(field):
                problem(f"{uuid}: metadata.json sem {field}")
        if not (EXTENSIONS / uuid / "extension.js").is_file():
            problem(f"{uuid}: sem extension.js")
        schema = meta.get("settings-schema")
        if schema:
            declared.add(schema)

    known = set()
    for xml in SCHEMAS.glob("*.gschema.xml"):
        try:
            for schema in ET.parse(xml).getroot().iter("schema"):
                known.add(schema.get("id"))
        except ET.ParseError as error:
            problem(f"{xml.name}: XML inválido ({error})")

    for schema in sorted(declared):
        if schema in known or schema in OPTIONAL_SCHEMAS:
            continue
        problem(f"schema {schema} declarado por extensão e ausente em zorin/schemas")
    for schema in sorted(OPTIONAL_SCHEMAS & declared):
        note(f"{schema} é declarado e não usado; a ISO não o traz")
    for schema in sorted(REQUIRED_SCHEMAS - known):
        problem(f"schema obrigatório ausente: {schema}")

    print(f"   {len(found)} extensões, {len(declared)} schemas declarados, "
          f"{len(known)} schemas conhecidos")


def check_schema_compilation():
    if not shutil.which("glib-compile-schemas"):
        note("glib-compile-schemas ausente: compilação de schemas não testada")
        return
    with tempfile.TemporaryDirectory() as tmp:
        target = pathlib.Path(tmp)
        for xml in SCHEMAS.glob("*.gschema.xml"):
            shutil.copy(xml, target)
        result = subprocess.run(
            ["glib-compile-schemas", "--strict", str(target)],
            capture_output=True, text=True,
        )
        if result.returncode != 0:
            problem(f"glib-compile-schemas falhou:\n{result.stderr.strip()}")
        else:
            print(f"   schemas compilam (--strict) em {target.name}")


def check_appearance():
    package = APPEARANCE / "zorin_appearance"
    if not package.is_dir():
        problem("zorin/appearance/zorin_appearance não existe")
        return

    modules = [
        "__init__.py", "__main__.py", "environment.py", "theme.py",
        "effects.py", "layout.py", "desktop.py", "interface.py", "windows.py",
        "fonts.py", "widgets.py", "listbox.py", "gsettings.py",
        "gshellwrapper.py", "utils.py",
    ]
    for module in modules:
        if not (package / module).is_file():
            problem(f"app Aparência sem {module}")

    layouts = {
        "10-windows-icons-shell.py", "20-windows-list-shell.py",
        "30-zorin-touch-shell.py", "40-gnome-shell.py",
    }
    found_layouts = {p.name for p in (package / "Layouts").glob("*.py")}
    for layout in sorted(layouts - found_layouts):
        problem(f"layout pré-criado ausente: {layout}")

    data = APPEARANCE / "data"
    for relative in ("css/application.css", "theme/light.svg",
                     "theme/dark.svg", "theme/auto.svg", "layout/shell-premium.svg"):
        if not (data / relative).is_file():
            problem(f"app Aparência sem data/{relative}")

    if not (APPEARANCE / "zorin-appearance").is_file():
        problem("launcher zorin/appearance/zorin-appearance ausente")
    if not (APPEARANCE / "zorin-appearance.desktop").is_file():
        problem("zorin-appearance.desktop ausente")

    icon_sizes = list((APPEARANCE / "hicolor").glob("*/apps/zorin-appearance.*"))
    if not icon_sizes:
        problem("ícone do app Aparência ausente em hicolor/")

    result = subprocess.run(
        [sys.executable, "-m", "compileall", "-q", str(package)],
        capture_output=True, text=True,
    )
    if result.returncode != 0:
        problem(f"app Aparência não compila:\n{result.stdout}{result.stderr}")
    for cache in package.rglob("__pycache__"):
        shutil.rmtree(cache, ignore_errors=True)
    print(f"   app Aparência: {len(found_layouts & layouts)} layouts pré-criados, "
          f"{len(icon_sizes)} ícones")


def check_merged_extension():
    """A extensão única: barra e menu no mesmo UUID."""
    if not MERGED.is_dir():
        problem("extension/ não existe: rode python3 scripts/build-extension.py")
        return

    try:
        meta = json.loads((MERGED / "metadata.json").read_text())
    except (OSError, json.JSONDecodeError) as error:
        problem(f"extension/metadata.json inválido ({error})")
        return

    if meta.get("uuid") != "zorin-taskbar@zorinos.com":
        problem(f"extension/metadata.json com uuid {meta.get('uuid')!r}: o menu "
                "detecta a barra por zorin-taskbar@zorinos.com")
    if not meta.get("shell-version"):
        problem("extension/metadata.json sem shell-version")

    required = [
        "extension.js", "intellihide.js", "pointerWatcher.js", "stylesheet.css",
        "panelManager.js", "taskbar.js", "prefs.js",
        "menu/extension.js", "menu/menu.js", "menu/search.js",
        "menu/constants.js", "menu/widgets/menuButton.js",
        "menu/zorin-icon-symbolic.svg", "menu/app-grid-symbolic.svg",
        "schemas/org.gnome.shell.extensions.zorin-taskbar.gschema.xml",
        "schemas/org.gnome.shell.extensions.zorin-menu.gschema.xml",
        "locale/pt_BR/LC_MESSAGES/zorin-taskbar.mo",
    ]
    for relative in required:
        if not (MERGED / relative).is_file():
            problem(f"extensão única sem {relative}")

    root_js = (MERGED / "extension.js").read_text()
    for needle, meaning in (
        ("import ZorinMenu from './menu/extension.js'", "importa o menu"),
        ("zorinMenu = new ZorinMenu(", "cria o menu"),
        ("zorinMenu.enable()", "habilita o menu"),
        ("zorinMenu?.disable()", "destrói o menu"),
        ("getMenuSettings(this)", "lê o schema do menu"),
    ):
        if needle not in root_js:
            problem(f"extension.js não {meaning}")

    menu_js = (MERGED / "menu" / "extension.js").read_text()
    if "extends Extension" in menu_js:
        problem("menu/extension.js ainda é uma extensão separada (extends Extension)")
    if "export let EXTENSION_PATH" not in menu_js:
        problem("menu/extension.js não exporta EXTENSION_PATH (usado por menuButton.js)")
    if "export let SETTINGS" not in menu_js:
        problem("menu/extension.js não exporta SETTINGS (usado por menu.js/search.js)")

    # O módulo ui/pointerWatcher.js não existe mais na Shell 51.
    offenders = [
        str(js.relative_to(MERGED)) for js in MERGED.rglob("*.js")
        if "resource:///org/gnome/shell/ui/pointerWatcher" in js.read_text()
    ]
    for offender in offenders:
        problem(f"{offender} importa ui/pointerWatcher.js, removido na Shell 51")

    watcher = (MERGED / "pointerWatcher.js").read_text()
    for needle in ("export function getPointerWatcher", "addWatch(", "_removeWatch("):
        if needle not in watcher:
            problem(f"pointerWatcher.js sem {needle}")

    if shutil.which("glib-compile-schemas"):
        with tempfile.TemporaryDirectory() as tmp:
            for xml in (MERGED / "schemas").glob("*.gschema.xml"):
                shutil.copy(xml, pathlib.Path(tmp))
            result = subprocess.run(
                ["glib-compile-schemas", "--strict", tmp],
                capture_output=True, text=True,
            )
            if result.returncode != 0:
                problem(f"schemas da extensão única não compilam:\n{result.stderr.strip()}")

    languages = len(list((MERGED / "locale").glob("*/LC_MESSAGES/zorin-taskbar.mo")))
    scripts = len(list(MERGED.rglob("*.js")))
    print(f"   extensão única: {scripts} módulos .js, {languages} traduções, "
          f"{len(list((MERGED / 'menu').glob('*.js')))} no menu/")


def check_assets():
    for name in THEMES:
        base = ZORIN / "themes" / name
        if not base.is_dir():
            problem(f"tema ausente: {name}")
            continue
        for part in ("gnome-shell", "gtk-3.0"):
            if not (base / part).is_dir():
                problem(f"tema {name}: falta {part}/")

    for name in THEMES:
        if not (ZORIN / "icons" / name).is_dir():
            problem(f"tema de ícones ausente: {name}")

    fonts = list((ZORIN / "fonts").rglob("*.ttf"))
    if len(fonts) < 10:
        problem(f"fontes de menos: {len(fonts)} .ttf")

    for wallpaper in ("Zorin.jpg", "Zorin-Dark.jpg", "ZorinBlack.svg"):
        if not (ZORIN / "wallpapers" / wallpaper).is_file():
            problem(f"wallpaper ausente: {wallpaper}")

    sound_dir = ZORIN / "sounds" / "zorin"
    if not (sound_dir / "index.theme").is_file():
        problem("tema de sons do Zorin incompleto (index.theme)")
    elif len(list(sound_dir.rglob("*.ogg"))) + len(list(sound_dir.rglob("*.oga"))) < 5:
        problem("tema de sons do Zorin com poucos arquivos")

    if not (ZORIN / "locale" / "pt_BR" / "LC_MESSAGES" / "zorin-appearance.mo").is_file():
        problem("tradução pt_BR do app Aparência ausente")

    for script in ("install-local.sh", "uninstall-local.sh", "vm-update.sh"):
        if not (ROOT / "scripts" / script).is_file():
            problem(f"script ausente: scripts/{script}")


def main():
    check_extensions()
    check_merged_extension()
    check_schema_compilation()
    check_appearance()
    check_assets()

    for message in NOTES:
        print(f"   nota: {message}")
    if PROBLEMS:
        print("\nFALHAS:")
        for message in PROBLEMS:
            print(f"  - {message}")
        return 1
    print("\nOK: base do Zorin completa e coerente")
    return 0


if __name__ == "__main__":
    sys.exit(main())
