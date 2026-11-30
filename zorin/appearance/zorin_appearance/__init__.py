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

# O Zorin OS instala o app em /usr/share. Aqui ele vive no prefixo do usuário
# (~/.local/share) e o launcher exporta estas duas variáveis. Sem elas o app
# continua funcionando nas distros onde os caminhos de sistema existem.
LOCALE_PATH = os.environ.get('ZORIN_APPEARANCE_LOCALE', '/usr/share/locale')
APP_DATA_PATH = os.environ.get('ZORIN_APPEARANCE_DATA', '/usr/share/zorin-appearance/')
if not APP_DATA_PATH.endswith('/'):
    APP_DATA_PATH += '/'
