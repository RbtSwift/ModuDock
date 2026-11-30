#!/usr/bin/env python3
"""Habilita as extensões do Zorin OS 18 e desativa as que disputam a barra.

A lista padrão é a da própria ISO (50_zorin-desktop-session.gschema.override,
em [org.gnome.shell:zorin] enabled-extensions). Ela é aplicada na sessão do
usuário, preservando o que já estava habilitado, e desativando antes as
extensões que criam uma segunda barra ou um segundo menu — Dash to Panel,
ArcMenu, Dash to Dock, Ubuntu Dock e os docks do Pad2PS. Sem isso o desktop
termina com duas barras e dois botões de iniciar.

Uso:
    zorin-extensions.py enable [--lite]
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
BACKUP_DIR = CONFIG_HOME / "pad2ps-zorin"
BACKUP_FILE = BACKUP_DIR / "extensions.json"

# Lista de enabled-extensions do perfil zorin da ISO.
DEFAULT_ENABLED = [
    "drive-menu@gnome-shell-extensions.gcampax.github.com",
    "user-theme@gnome-shell-extensions.gcampax.github.com",
    "x11gestures@joseexposito.github.io",
    "zorin-appindicator@zorinos.com",
    "zorin-desktop-icons@zorinos.com",
    "zorin-menu@zorinos.com",
    "zorin-printers@zorinos.com",
    "zorin-taskbar@zorinos.com",
    "zorin-tiling-shell@zorinos.com",
]

# --lite: as duas mais invasivas no GNOME 51 (mexem em Main/overview).
LITE_SKIP = [
    "zorin-desktop-icons@zorinos.com",
    "zorin-tiling-shell@zorinos.com",
]

CONFLICTS = [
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


def enable(lite=False):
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

    wanted = [u for u in DEFAULT_ENABLED if not (lite and u in LITE_SKIP)]
    missing = [u for u in wanted if not installed(u)]
    for uuid in wanted:
        if uuid in missing:
            continue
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
            if uuid in missing:
                continue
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

    print(f"   {len(wanted) - len(missing)} extensões na lista, "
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
    for path in sorted(p for p in EXT_DIR.iterdir() if p.is_dir()) if EXT_DIR.is_dir() else []:
        uuid = path.name
        print(f"{uuid:58} {'sim':10} {'sim' if uuid in enabled else 'não'}")
    if settings:
        print(f"\ndisable-user-extensions = {settings.get_boolean('disable-user-extensions')}")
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
    if args[0] == "enable":
        return enable(lite="--lite" in args[1:])
    return {"status": status, "restore": restore}[args[0]]()


if __name__ == "__main__":
    sys.exit(main(sys.argv))
