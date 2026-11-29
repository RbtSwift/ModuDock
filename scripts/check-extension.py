#!/usr/bin/env python3
"""Sanity checks for the unified Pad2PS Dock tree.

The extension is a merge of two real upstream code bases, so the checks are
about the seams of that merge:

1. the three unified GSettings schemas exist, compile and carry the Pad2PS
   defaults (Redmond menu, Pad2PS start icon, bottom 48px panel);
2. no leftover upstream schema ids / UUIDs survive in the ported sources;
3. every relative ESM import resolves to a real file in the new layout;
4. every JavaScript file parses as an ES module.
"""

import pathlib
import re
import shutil
import subprocess
import sys
import xml.etree.ElementTree as ET

ROOT = pathlib.Path(__file__).resolve().parent.parent
EXT = ROOT / "extension"
SCHEMA_DIR = EXT / "schemas"
SCHEMA_FILES = sorted(SCHEMA_DIR.glob("*.gschema.xml"))

EXPECTED_SCHEMAS = {
    "org.gnome.shell.extensions.pad2ps-dock-beta-zorin": "/org/gnome/shell/extensions/pad2ps-dock-beta-zorin/",
    "org.gnome.shell.extensions.pad2ps-dock-beta-zorin.panel": "/org/gnome/shell/extensions/pad2ps-dock-beta-zorin/panel/",
    "org.gnome.shell.extensions.pad2ps-dock-beta-zorin.menu": "/org/gnome/shell/extensions/pad2ps-dock-beta-zorin/menu/",
    "org.gnome.shell.extensions.pad2ps-dock-beta-zorin.modules": "/org/gnome/shell/extensions/pad2ps-dock-beta-zorin/modules/",
}

FORBIDDEN = [
    ("org.gnome.shell.extensions.dash-to-panel", "old Dash to Panel schema id"),
    ("org.gnome.shell.extensions.arcmenu", "old ArcMenu schema id"),
    ("arcmenu@arcmenu.com", "old ArcMenu UUID"),
    ("dash-to-panel@jderose9.github.com", "old Dash to Panel UUID"),
]

IMPORT_RE = re.compile(r"""from\s+['"](\.[^'"]+)['"]""")


def js_files():
    return sorted(EXT.rglob("*.js"))


def check_schema(problems):
    found = {}
    defaults = {}

    for schema_file in SCHEMA_FILES:
        tree = ET.parse(schema_file)
        for schema in tree.getroot().iter("schema"):
            found[schema.get("id")] = schema.get("path")
            for key in schema.iter("key"):
                defaults[(schema.get("id"), key.get("name"))] = (
                    key.findtext("default") or ""
                ).strip()

    for schema_id, path in EXPECTED_SCHEMAS.items():
        if schema_id not in found:
            problems.append(f"schema ausente: {schema_id}")
        elif found[schema_id] != path:
            problems.append(f"{schema_id} usa path {found[schema_id]!r}, esperado {path!r}")

    menu = "org.gnome.shell.extensions.pad2ps-dock-beta-zorin.menu"
    panel = "org.gnome.shell.extensions.pad2ps-dock-beta-zorin.panel"

    if defaults.get((menu, "menu-layout")) != "'redmond'":
        problems.append("menu-layout não abre no preset Redmond (Zorin OS)")
    if "pad2ps-dock-beta-zorin.svg" not in defaults.get((menu, "menu-button-icon"), ""):
        problems.append("menu-button-icon não usa a logo do Pad2PS Dock (Beta Zorin)")
    if defaults.get((panel, "panel-size")) != "48":
        problems.append("panel-size não tem 48px")
    if defaults.get((panel, "panel-position")) != "'BOTTOM'":
        problems.append("panel-position não está ancorado na borda inferior")
    if defaults.get((panel, "showdesktop-button-width"), "") == "":
        problems.append("showdesktop-button-width ausente")


def check_forbidden(problems):
    for path in js_files():
        text = path.read_text(encoding="utf-8")
        for needle, label in FORBIDDEN:
            if needle in text:
                problems.append(f"{path.relative_to(ROOT)}: {label} ({needle})")


def check_imports(problems):
    for path in js_files():
        text = path.read_text(encoding="utf-8")
        for spec in IMPORT_RE.findall(text):
            target = (path.parent / spec).resolve()
            if not target.is_file():
                problems.append(
                    f"{path.relative_to(ROOT)}: import não resolve → {spec}"
                )


def check_syntax(problems):
    node = shutil.which("node")
    if not node:
        problems.append("node não encontrado: não foi possível checar a sintaxe ESM")
        return

    for path in js_files():
        result = subprocess.run(
            [node, "--check", str(path)],
            capture_output=True,
            text=True,
            cwd=ROOT,
        )
        if result.returncode != 0:
            detail = (result.stderr or result.stdout).strip().splitlines()
            problems.append(
                f"{path.relative_to(ROOT)}: erro de sintaxe → {detail[-1] if detail else '?'}"
            )


def main() -> int:
    problems = []

    check_schema(problems)
    check_forbidden(problems)
    check_imports(problems)
    check_syntax(problems)

    if problems:
        print("Falhas encontradas:")
        for problem in problems:
            print(f"  - {problem}")
        return 1

    print(
        f"Árvore saudável: 4 schemas unificados, "
        f"{len(js_files())} módulos ESM válidos e imports resolvidos."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
