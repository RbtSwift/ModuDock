# This file is part of the Zorin Appearance program.
#
# Copyright 2016-2019 Zorin OS Technologies Ltd.
#
# This program is free software; you can redistribute it and/or modify it
# under the terms and conditions of the GNU General Public License,
# version 2, as published by the Free Software Foundation.
#
# This program is distributed in the hope it will be useful, but WITHOUT ANY
# WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS
# FOR A PARTICULAR PURPOSE.  See the GNU General Public License for more
# details.

import os
from zorin_appearance.gshellwrapper import GnomeShell, GnomeShellFactory

_shell = GnomeShellFactory().get_shell()
_shell_loaded = _shell is not None

_desktop_environment = os.environ.get('XDG_CURRENT_DESKTOP', '')

# O Zorin OS nomeia a sessão "zorin:GNOME". Em outra distro com GNOME o valor é
# "GNOME" (ou "ubuntu:GNOME"), e os layouts do Zorin ficariam invisíveis porque
# cada layout declara environment = 'zorin:GNOME'. Normaliza a detecção.
if 'GNOME' in _desktop_environment.upper().split(':') and _desktop_environment != 'zorin:GNOME':
    _desktop_environment = 'zorin:GNOME'

def _get_shell_extension(
    extension_uuid
    ):
    extensions = _shell.list_extensions().values()
    ext = None

    for extension in extensions:
        if extension.get("uuid") == extension_uuid:
            ext = extension

    return ext
