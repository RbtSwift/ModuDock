#!/usr/bin/env python3
"""Habilita as extensões do Zorin conforme o modo de instalação.

  bar         zorin-taskbar@zorinos.com — a barra E o menu do Zorin na mesma
              extensão (padrão)
  appearance  o acima + user-theme (o app Aparência troca o tema do Shell)
  full        a lista de enabled-extensions da ISO inteira, com o menu dentro
              da barra em vez de uma extensão separada

Em todos os modos as extensões que criam uma segunda barra ou um segundo menu
(Dash to Panel, ArcMenu, Dash to Dock, Ubuntu Dock, docks Pad2PS antigos) vão
para disabled-extensions — senão o desktop fica com duas barras.

Uso:
    zorin-extensions.py enable [--mode bar|appearance|full]
    zorin-extensions.py status
    zorin-extensions.py restore
"""

import json
import os
import pathlib
import shutil
import subprocess
import sys

import gi

gi.require_version("Gio", "2.0")
from gi.repository import Gio

DATA_HOME = pathlib.Path(
    os.environ.get("XDG_DATA_HOME") or pathlib.Path.home() / ".local/share"
)
CONFIG_HOME = pathlib.Path(
    os.environ.get("XDG_CONFIG_HOME") or pathlib.Path.home() / ".config"
)
EXT_DIR = DATA_HOME / "gnome-shell/extensions"
BACKUP_DIR = CONFIG_HOME / "modudock"
BACKUP_FILE = BACKUP_DIR / "extensions.json"
# Backups do nome anterior continuam valendo para desfazer uma instalação antiga.
LEGACY_BACKUP_DIR = CONFIG_HOME / "pad2ps-zorin"
if not BACKUP_FILE.exists() and (LEGACY_BACKUP_DIR / "extensions.json").exists():
    BACKUP_DIR = LEGACY_BACKUP_DIR
    BACKUP_FILE = BACKUP_DIR / "extensions.json"

TASKBAR = "zorin-taskbar@zorinos.com"
MENU = "zorin-menu@zorinos.com"
USER_THEME = "user-theme@gnome-shell-extensions.gcampax.github.com"

# Lista de enabled-extensions do perfil zorin da ISO
# (50_zorin-desktop-session.gschema.override).
FULL_ENABLED = [
    "drive-menu@gnome-shell-extensions.gcampax.github.com",
    USER_THEME,
    "x11gestures@joseexposito.github.io",
    "zorin-appindicator@zorinos.com",
    "zorin-desktop-icons@zorinos.com",
    MENU,
    "zorin-printers@zorinos.com",
    TASKBAR,
    "zorin-tiling-shell@zorinos.com",
]

MODES = {
    "bar": [TASKBAR],
    "appearance": [TASKBAR, USER_THEME],
    "full": [uuid for uuid in FULL_ENABLED if uuid != MENU],
}

CONFLICTS = [
    # O menu agora é parte da barra; uma cópia separada (instalações antigas)
    # abriria um segundo botão no painel.
    MENU,
    "dash-to-panel@jderose9.github.com",
    "arcmenu@arcmenu.com",
    "dash-to-dock@micxgx.gmail.com",
    "ubuntu-dock@ubuntu.com",
    "pad2ps-dock@rbtswift",
    "pad2ps-dock-beta@rbtswift",
    "pad2ps-dock-beta-zorin@rbtswift",
]

SHELL_SCHEMA = "org.gnome.shell"


def shell_settings():
    source = Gio.SettingsSchemaSource.get_default()
    if source.lookup(SHELL_SCHEMA, True) is None:
        return None
    return Gio.Settings.new(SHELL_SCHEMA)


def installed(uuid):
    return (EXT_DIR / uuid).is_dir()


def enable(mode):
    settings = shell_settings()
    if settings is None:
        print("   schema org.gnome.shell não encontrado", file=sys.stderr)
        return 1

    enabled = list(settings.get_strv("enabled-extensions"))
    disabled = list(settings.get_strv("disabled-extensions"))
    original = {
        "enabled-extensions": enabled,
        "disabled-extensions": disabled,
        "disable-user-extensions": settings.get_boolean("disable-user-extensions"),
    }

    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    if not BACKUP_FILE.exists():
        BACKUP_FILE.write_text(json.dumps(original, indent=2) + "\n")
        print(f"   backup das listas de extensões: {BACKUP_FILE}")

    for uuid in CONFLICTS:
        enabled = [u for u in enabled if u != uuid]
        if installed(uuid) and uuid not in disabled:
            disabled.append(uuid)

    wanted = [u for u in MODES[mode] if installed(u)]
    missing = [u for u in MODES[mode] if not installed(u)]
    for uuid in wanted:
        if uuid not in enabled:
            enabled.append(uuid)
        disabled = [u for u in disabled if u != uuid]

    settings.set_strv("enabled-extensions", enabled)
    settings.set_strv("disabled-extensions", disabled)
    settings.set_boolean("disable-user-extensions", False)
    settings.apply()

    conflicts_off = [u for u in CONFLICTS if u in disabled]
    if conflicts_off:
        print(f"   desativadas por conflito: {', '.join(conflicts_off)}")

    activated, failed = 0, []
    # PAD2PS_NO_ACTIVATE evita falar com o Shell em teste de instalação (o
    # gnome-extensions escreveria na sessão real, não no prefixo de teste).
    if os.environ.get("PAD2PS_NO_ACTIVATE"):
        print("   PAD2PS_NO_ACTIVATE: ativação adiada para o próximo login")
    elif shutil.which("gnome-extensions"):
        for uuid in wanted:
            result = subprocess.run(
                ["gnome-extensions", "enable", uuid],
                capture_output=True,
                text=True,
            )
            if result.returncode == 0:
                activated += 1
            else:
                failed.append(uuid)
    else:
        print("   gnome-extensions não encontrado: as extensões entram no próximo login")

    print(f"   modo {mode}: {len(wanted)} extensões na lista, "
          f"{activated} ativadas agora")
    if missing:
        print(f"   não instaladas (puladas): {', '.join(missing)}")
    for uuid in failed:
        print(f"   não ativou agora (entra no próximo login): {uuid}")
    return 0


def status():
    settings = shell_settings()
    enabled = settings.get_strv("enabled-extensions") if settings else []
    print(f"{'extensão':58} {'instalada':10} {'habilitada'}")
    if EXT_DIR.is_dir():
        for path in sorted(p for p in EXT_DIR.iterdir() if p.is_dir()):
            uuid = path.name
            if not uuid.startswith(("zorin-", "user-theme", "add-to-desktop",
                                    "drive-menu", "x11gestures")):
                continue
            print(f"{uuid:58} {'sim':10} {'sim' if uuid in enabled else 'não'}")
    if settings:
        print(f"\ndisable-user-extensions = "
              f"{settings.get_boolean('disable-user-extensions')}")
    return 0


def restore():
    if not BACKUP_FILE.exists():
        print(f"   nada para restaurar: {BACKUP_FILE} não existe")
        return 0
    data = json.loads(BACKUP_FILE.read_text())
    settings = shell_settings()
    if settings is None:
        print("   schema org.gnome.shell não encontrado", file=sys.stderr)
        return 1
    settings.set_strv("enabled-extensions", data.get("enabled-extensions", []))
    settings.set_strv("disabled-extensions", data.get("disabled-extensions", []))
    settings.set_boolean(
        "disable-user-extensions", bool(data.get("disable-user-extensions", False))
    )
    settings.apply()
    print("   listas de extensões restauradas")
    return 0


def main(argv):
    args = argv[1:]
    if not args or args[0] not in {"enable", "status", "restore"}:
        print(__doc__, file=sys.stderr)
        return 2

    mode = "bar"
    if "--mode" in args:
        index = args.index("--mode")
        try:
            mode = args[index + 1]
        except IndexError:
            print("--mode precisa de um valor: bar, appearance ou full", file=sys.stderr)
            return 2
        if mode not in MODES:
            print(f"modo desconhecido: {mode}", file=sys.stderr)
            return 2

    if args[0] == "enable":
        return enable(mode)
    return {"status": status, "restore": restore}[args[0]]()


if __name__ == "__main__":
    sys.exit(main(sys.argv))
