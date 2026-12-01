#!/usr/bin/env python3
"""Aplica, salva e restaura as chaves de gsettings do Zorin OS 18.

Dois conjuntos:

  bar   (padrão)  só o que é da barra e do menu: o layout do menu e o visual
                  flutuante da barra (margem 4, raio 3). É o que o instalador
                  padrão aplica — o resto do desktop fica intocado.
  full            os padrões da sessão do Zorin, transcritos de
                  50_zorin-desktop-session.gschema.override e
                  25_zorin-os-default-settings.gschema.override (tema, fontes,
                  atalhos, wallpaper, Nautilus, mouse...). Só com --full.

O Zorin aplica o override por perfil de sessão (`[org.gnome.shell:zorin]`), o
que só vale numa sessão chamada "zorin" — um perfil que o Fedora não usa. Por
isso os mesmos valores são gravados aqui na sessão do usuário.

O que fica de fora de propósito, nos dois modos:

  • org.gnome.desktop.session session-name = 'zorin'  (renomearia a sessão)
  • greeter, plymouth, dconf/profile                  (são da instalação do SO)
  • favorite-apps, app-folders, search-providers      (listam apps do Zorin)
  • org.gnome.eog / rhythmbox / evolution             (apps que podem não existir)

Toda chave é aplicada só se o schema e a chave existirem nesta instalação: o
Zorin tem chaves que o GNOME do Fedora não tem (por exemplo
zorin-display-overview-on-startup) e o script as ignora em vez de falhar.

Uso:
    zorin-settings.py apply [--mode bar|full]
    zorin-settings.py restore     # volta o estado salvo antes da instalação
    zorin-settings.py show [--mode bar|full]
"""

import json
import os
import pathlib
import sys

import gi

gi.require_version("Gio", "2.0")
from gi.repository import Gio, GLib

DATA_HOME = pathlib.Path(
    os.environ.get("XDG_DATA_HOME") or pathlib.Path.home() / ".local/share"
)
CONFIG_HOME = pathlib.Path(
    os.environ.get("XDG_CONFIG_HOME") or pathlib.Path.home() / ".config"
)
BACKUP_DIR = CONFIG_HOME / "modudock"
BACKUP_FILE = BACKUP_DIR / "gsettings.json"
# Backups do nome anterior continuam valendo para desfazer uma instalação antiga.
LEGACY_BACKUP_DIR = CONFIG_HOME / "pad2ps-zorin"
if not BACKUP_FILE.exists() and (LEGACY_BACKUP_DIR / "gsettings.json").exists():
    BACKUP_DIR = LEGACY_BACKUP_DIR
    BACKUP_FILE = BACKUP_DIR / "gsettings.json"

WALLPAPER_LIGHT = (DATA_HOME / "backgrounds/Zorin.jpg").as_uri()
WALLPAPER_DARK = (DATA_HOME / "backgrounds/Zorin-Dark.jpg").as_uri()

# --- modo bar: a barra e o menu, nada além disso ---------------------------
# O layout do menu já é 'ALL' no schema, mas o override da ISO o fixa em 'ALL'
# e é isso que o Zorin usa; a margem e o raio (4 e 3) são o que dão o visual
# flutuante da barra do Zorin — no schema os dois nascem 0.
BAR_SETTINGS = [
    ("org.gnome.shell.extensions.zorin-menu", "layout", "'ALL'"),
    ("org.gnome.shell.extensions.zorin-taskbar", "panel-margin", "4"),
    ("org.gnome.shell.extensions.zorin-taskbar", "global-border-radius", "3"),
]

# --- modo full: os padrões da sessão do Zorin ------------------------------
# (schema, chave, valor em texto GVariant)
FULL_SETTINGS = [
    # --- tema e fontes (50_zorin + 25_zorin) -----------------------------
    ("org.gnome.desktop.interface", "gtk-theme", "'ZorinBlue-Light'"),
    ("org.gnome.desktop.interface", "icon-theme", "'ZorinBlue-Light'"),
    ("org.gnome.desktop.interface", "cursor-theme", "'Adwaita'"),
    ("org.gnome.desktop.interface", "font-name", "'Inter 10'"),
    ("org.gnome.desktop.interface", "document-font-name", "'Sans 10'"),
    ("org.gnome.desktop.interface", "monospace-font-name", "'JetBrains Mono 10'"),
    ("org.gnome.desktop.interface", "color-scheme", "'default'"),
    ("org.gnome.desktop.interface", "enable-hot-corners", "false"),
    # --- papel de parede (25_zorin) --------------------------------------
    ("org.gnome.desktop.background", "show-desktop-icons", "true"),
    ("org.gnome.desktop.background", "picture-uri", "'%s'" % WALLPAPER_LIGHT),
    ("org.gnome.desktop.background", "picture-uri-dark", "'%s'" % WALLPAPER_DARK),
    # --- som (25_zorin + 50_zorin) ---------------------------------------
    ("org.gnome.desktop.sound", "theme-name", "'zorin'"),
    ("org.gnome.desktop.sound", "event-sounds", "true"),
    ("org.gnome.desktop.sound", "input-feedback-sounds", "true"),
    # --- janelas (50_zorin) ----------------------------------------------
    ("org.gnome.desktop.wm.preferences", "button-layout",
     "'appmenu:minimize,maximize,close'"),
    ("org.gnome.desktop.wm.preferences", "titlebar-font", "'Inter Bold 10'"),
    ("org.gnome.desktop.wm.preferences", "titlebar-uses-system-font", "true"),
    # --- atalhos (50_zorin) ----------------------------------------------
    ("org.gnome.desktop.wm.keybindings", "show-desktop",
     "['<Primary><Super>d', '<Primary><Alt>d', '<Super>d']"),
    ("org.gnome.desktop.wm.keybindings", "switch-applications", "['<Super>Tab']"),
    ("org.gnome.desktop.wm.keybindings", "switch-windows", "['<Alt>Tab']"),
    ("org.gnome.desktop.wm.keybindings", "switch-applications-backward",
     "['<Shift><Super>Tab']"),
    ("org.gnome.desktop.wm.keybindings", "switch-windows-backward",
     "['<Shift><Alt>Tab']"),
    ("org.gnome.mutter.keybindings", "toggle-tiled-left",
     "['<Primary><Super>Left', '<Super>Left']"),
    ("org.gnome.mutter.keybindings", "toggle-tiled-right",
     "['<Primary><Super>Right', '<Super>Right']"),
    ("org.gnome.settings-daemon.plugins.media-keys", "home", "['<Super>e']"),
    # --- comportamento das janelas (50_zorin) ----------------------------
    ("org.gnome.mutter", "attach-modal-dialogs", "true"),
    ("org.gnome.mutter", "center-new-windows", "true"),
    ("org.gnome.mutter", "edge-tiling", "true"),
    ("org.gnome.mutter", "dynamic-workspaces", "true"),
    ("org.gnome.mutter", "workspaces-only-on-primary", "true"),
    ("org.gnome.mutter", "focus-change-on-pointer-rest", "true"),
    # --- energia (50_zorin) ----------------------------------------------
    ("org.gnome.settings-daemon.plugins.power", "power-button-action", "'suspend'"),
    ("org.gnome.settings-daemon.plugins.power", "sleep-inactive-ac-timeout", "0"),
    # --- Nautilus (50_zorin) ---------------------------------------------
    ("org.gnome.nautilus.preferences", "click-policy", "'double'"),
    ("org.gnome.nautilus.preferences", "open-folder-on-dnd-hover", "true"),
    ("org.gnome.nautilus.preferences", "show-create-link", "true"),
    ("org.gnome.nautilus.icon-view", "default-zoom-level", "'small-plus'"),
    ("org.gnome.nautilus.list-view", "default-zoom-level", "'medium'"),
    # --- seletores de arquivo (50_zorin) ---------------------------------
    ("org.gtk.Settings.FileChooser", "sort-directories-first", "true"),
    ("org.gtk.Settings.FileChooser", "startup-mode", "'cwd'"),
    ("org.gtk.gtk4.Settings.FileChooser", "sort-directories-first", "true"),
    ("org.gtk.gtk4.Settings.FileChooser", "startup-mode", "'cwd'"),
    # --- mouse e touchpad (50_zorin) -------------------------------------
    ("org.gnome.desktop.peripherals.mouse", "natural-scroll", "false"),
    ("org.gnome.desktop.peripherals.touchpad", "tap-to-click", "true"),
    ("org.gnome.desktop.peripherals.touchpad", "natural-scroll", "true"),
    ("org.gnome.desktop.peripherals.touchpad", "click-method", "'fingers'"),
    # --- Zorin específico (50_zorin) -------------------------------------
    ("org.gnome.shell.extensions.user-theme", "name", "'ZorinBlue-Light'"),
    ("org.gnome.shell.extensions.zorin-menu", "layout", "'ALL'"),
    ("org.gnome.shell.extensions.zorin-taskbar", "panel-margin", "4"),
    ("org.gnome.shell.extensions.zorin-taskbar", "global-border-radius", "3"),
    ("org.gnome.shell.extensions.zorin-desktop-icons", "add-volumes-opposite",
     "false"),
    ("org.gnome.shell.extensions.zorin-desktop-icons", "show-home", "false"),
    ("org.gnome.shell.extensions.zorin-desktop-icons", "show-trash", "false"),
    ("org.gnome.shell.extensions.zorin-desktop-icons", "show-volumes", "false"),
]

MODES = {"bar": BAR_SETTINGS, "full": FULL_SETTINGS}

SOURCE = Gio.SettingsSchemaSource.get_default()


def schema_for(schema_id):
    """Schema do usuário/sistema ou None — não cria schema novo."""
    return SOURCE.lookup(schema_id, True)


def available(schema_id, key):
    schema = schema_for(schema_id)
    return schema is not None and schema.has_key(key)


def variant_for(schema_id, key, text):
    """Cria o valor com o tipo exato que o schema espera.

    Sem isso um "4" viraria int32 e a chave uint32 da taskbar recusaria o valor.
    """
    value_type = schema_for(schema_id).get_key(key).get_value_type()
    return GLib.Variant.parse(value_type, text, None, None)


def backup_current(entries):
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    # Só sobrescreve um backup anterior depois que o novo está completo: rodar
    # o instalador duas vezes não apaga o estado original do sistema.
    if BACKUP_FILE.exists():
        print(f"   backup existente mantido: {BACKUP_FILE}")
        return
    saved = {"version": 1, "values": []}
    for schema_id, key, _text in entries:
        if not available(schema_id, key):
            continue
        settings = Gio.Settings.new(schema_id)
        saved["values"].append({
            "schema": schema_id,
            "key": key,
            "value": settings.get_value(key).print_(True),
        })
    BACKUP_FILE.write_text(json.dumps(saved, indent=2, ensure_ascii=False) + "\n")
    print(f"   backup do estado atual: {BACKUP_FILE} "
          f"({len(saved['values'])} chaves)")


def apply(mode):
    entries = MODES[mode]
    backup_current(entries)
    touched, skipped, failed = 0, [], []
    for schema_id, key, text in entries:
        if not available(schema_id, key):
            skipped.append(f"{schema_id} {key}")
            continue
        settings = Gio.Settings.new(schema_id)
        try:
            settings.set_value(key, variant_for(schema_id, key, text))
            settings.apply()
            touched += 1
        except (GLib.Error, TypeError, ValueError) as error:
            failed.append(f"{schema_id} {key}: {error}")
    print(f"   {touched} chaves aplicadas")
    if skipped:
        print(f"   {len(skipped)} chaves não existem neste GNOME, ignoradas")
        for item in skipped:
            print(f"      - {item}")
    for item in failed:
        print(f"   falhou: {item}", file=sys.stderr)
    return 1 if failed else 0


def restore():
    if not BACKUP_FILE.exists():
        print(f"   nada para restaurar: {BACKUP_FILE} não existe")
        return 0
    data = json.loads(BACKUP_FILE.read_text())
    restored, skipped = 0, 0
    for entry in data.get("values", []):
        if not available(entry["schema"], entry["key"]):
            skipped += 1
            continue
        settings = Gio.Settings.new(entry["schema"])
        settings.set_value(
            entry["key"],
            variant_for(entry["schema"], entry["key"], entry["value"]),
        )
        settings.apply()
        restored += 1
    print(f"   {restored} chaves restauradas ({skipped} ignoradas)")
    return 0


def show(mode):
    for schema_id, key, text in MODES[mode]:
        if available(schema_id, key):
            current = Gio.Settings.new(schema_id).get_value(key).print_(True)
            marker = "=" if current == text else "→"
            print(f"{schema_id} {key} {marker} {text}   (atual: {current})")
        else:
            print(f"{schema_id} {key} — indisponível neste GNOME")
    return 0


def main(argv):
    args = argv[1:]
    if not args or args[0] not in {"apply", "restore", "show"}:
        print(__doc__, file=sys.stderr)
        return 2

    mode = "bar"
    if "--mode" in args:
        index = args.index("--mode")
        try:
            mode = args[index + 1]
        except IndexError:
            print("--mode precisa de bar ou full", file=sys.stderr)
            return 2
        if mode not in MODES:
            print(f"modo desconhecido: {mode}", file=sys.stderr)
            return 2

    return {"apply": apply, "restore": restore, "show": show}[args[0]](mode) \
        if args[0] != "restore" else restore()


if __name__ == "__main__":
    sys.exit(main(sys.argv))
