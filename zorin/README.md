# Base do Zorin OS 18.1

Tudo aqui saiu da ISO oficial `Zorin-OS-18.1-Core-64-bit.iso`
(3.909.091.328 bytes, `casper/filesystem.squashfs`), extraída com
`unsquashfs`. Os arquivos são cópias fiéis, com duas exceções documentadas:

1. o app Aparência, que precisou de patches de portabilidade — todos em
   [`appearance/PATCHES.md`](appearance/PATCHES.md);
2. um diretório `locale/` dentro de `zorin-menu@zorinos.com` e de
   `zorin-taskbar@zorinos.com`, com os `.mo` que a ISO instala em
   `/usr/share/locale`. O GNOME procura as traduções de uma extensão primeiro
   em `<extensão>/locale/`; sem essa pasta o menu e a barra só apareceriam em
   inglês fora do Zorin OS (no Zorin eles acham o `.mo` do sistema).

Estas duas pastas são também a **matéria-prima** de `../extension/` (a extensão
única que o instalador usa), montada por `scripts/build-extension.py` — que lê
os arquivos daqui sem modificá-los, com uma exceção: o `menu/extension.js`
gerado é este arquivo com seis substituições (deixa de ser uma `Extension` e o
painel passa a ser sempre o `zorinTaskbar`). Nenhum outro arquivo da ISO é
alterado.

## Proveniência

| Pasta | Caminho na ISO | Pacote | Versão | Licença |
| --- | --- | --- | --- | --- |
| `extensions/` | `usr/share/gnome-shell/extensions/*` | zorin-shell / gnome-shell-extensions | ver `metadata.json` de cada uma | GPL-2.0+ |
| `appearance/zorin_appearance/` | `usr/lib/python3/dist-packages/zorin_appearance` | zorin-appearance | 5.3 | GPL-2.0+ |
| `appearance/data/` | `usr/share/zorin-appearance` | zorin-appearance | 5.3 | GPL-2.0+ |
| `appearance/hicolor/` | `usr/share/icons/hicolor/*/apps/zorin-appearance*` | zorin-appearance | 5.3 | GPL-2.0+ |
| `appearance/zorin-appearance.desktop` | `usr/share/applications/zorin-appearance.desktop` | zorin-appearance | 5.3 | GPL-2.0+ |
| `schemas/` | `usr/share/glib-2.0/schemas/*zorin*` + `user-theme` + `x11gestures` | vários | — | GPL-2.0+ |
| `themes/` | `usr/share/themes/Zorin*` | zorin-desktop-themes | 18.1 | GPL-2.0+ |
| `icons/` | `usr/share/icons/Zorin*` | zorin-icon-themes | 18.1 | CC-BY-SA-4.0 (© Sam Hewitt) |
| `fonts/Inter` | `usr/share/fonts/truetype/inter` | fonts-inter | 4.0 | SIL OFL 1.1 |
| `fonts/JetBrainsMono` | `usr/share/fonts/truetype/jetbrains-mono` | fonts-jetbrains-mono | 2.304 | SIL OFL 1.1 |
| `wallpapers/` | `usr/share/backgrounds/Zorin*` | zorin-os-artwork | 18.1 | CC-BY-SA-4.0 |
| `sounds/` | `usr/share/sounds/zorin` | zorin-os-artwork | 18.1 | CC-BY-SA-4.0 |
| `locale/` | `usr/share/locale/*/LC_MESSAGES/zorin-appearance.mo` | zorin-appearance | 5.3 | GPL-2.0+ |
| `doc/` | `usr/share/doc/*/copyright` | — | — | textos de licença |
| `extensions/*/locale/` | `usr/share/locale/*/LC_MESSAGES/{zorinmenu,zorin-taskbar}.mo` | zorin-menu, zorin-taskbar | — | GPL-2.0+ |

## Extensões incluídas (16)

Do Zorin:

- `zorin-taskbar@zorinos.com` — a barra de tarefas (fork do Dash to Panel, v70)
- `zorin-menu@zorinos.com` — o menu de aplicativos oficial
- `zorin-appindicator@zorinos.com` — ícones de bandeja
- `zorin-desktop-icons@zorinos.com` — ícones na área de trabalho
- `zorin-tiling-shell@zorinos.com` — janelas lado a lado
- `zorin-connect@zorinos.com` — integração com celular
- `zorin-printers@zorinos.com` — fila de impressão
- `zorin-desktop-cube@zorinos.com` — cubo de áreas de trabalho
- `zorin-magic-lamp-effect@zorinos.com` — Modo Gelatina
- `zorin-spatial-window-switcher@zorinos.com` — alternador espacial
- `zorin-window-move-effect@zorinos.com` — efeito ao mover janelas
- `zorin-screen-keyboard-panel-button@zorinos.com` — botão do teclado virtual

Do conjunto padrão do GNOME que a ISO instala e a sessão do Zorin habilita:

- `add-to-desktop@tommimon.github.com` (usada pelo layout Zorin Touch)
- `drive-menu@gnome-shell-extensions.gcampax.github.com`
- `user-theme@gnome-shell-extensions.gcampax.github.com` (aplica o tema do Shell)
- `x11gestures@joseexposito.github.io`

## O que ficou de fora de propósito

- Wallpapers fotográficos do GNOME que a ISO também traz (`Beach-by-Troy-T.jpg`
  e cia.): não são a identidade do Zorin e somam ~34 MB.
- Extensões do GNOME cujo papel é substituído pelas do Zorin (`apps-menu`,
  `places-menu`, `light-style`, `window-list`, `workspace-indicator`…).
- Apps do Zorin que dependem de serviços do sistema (`zorin-auto-theme`,
  `zorin-os-upgrader`, `zorin-connect` do lado do telefone, `zorin-exec-guard`).
- `com.zorin.desktop.auto-theme.gschema.xml` é copiado (vem junto dos schemas),
  mas o daemon `zorin-auto-theme` não: a opção "Auto" de tema fica inerte.
