# Pad2PS Dock Beta Zorin

Canal de testes do Pad2PS que instala **o desktop do Zorin OS 18.1** nesta
máquina, usando o código oficial que está dentro da ISO
`Zorin-OS-18.1-Core-64-bit.iso` — não uma reimplementação.

Este repositório foi **reconstruído do zero**: a versão anterior era um fork
próprio do Dash to Panel + ArcMenu com a aparência do Zorin copiada por cima.
Agora não existe código próprio de barra, menu ou aparência. O que roda na tela
é o `zorin-taskbar`, o `zorin-menu` e o `zorin-appearance` da Zorin OS
Technologies, sem tradução intermediária.

## O que o canal instala

| Componente | Origem | Versão |
| --- | --- | --- |
| 16 extensões do GNOME Shell | `/usr/share/gnome-shell/extensions/` da ISO | taskbar 70, menu GNOME 46, tiling 99, etc. |
| Zorin Appearance (app GTK3) | `/usr/lib/python3/dist-packages/zorin_appearance` | 5.3 |
| 4 layouts pré-criados | idem (`Layouts/*.py`) | Windows Icons, Windows List, Zorin Touch, GNOME |
| 17 schemas | `/usr/share/glib-2.0/schemas/` da ISO | inclui os 2 overrides de sessão |
| 16 temas | `zorin-desktop-themes` | ZorinBlue/Green/Yellow/Orange/Red/Purple/Brown/Grey × Light/Dark |
| 17 temas de ícones | `zorin-icon-themes` | os mesmos 16 + o base `Zorin` |
| Fontes | `fonts-inter`, `fonts-jetbrains-mono` | Inter, JetBrains Mono |
| Wallpapers | `/usr/share/backgrounds/` | Zorin.jpg, Zorin-Dark.jpg, 17 variantes SVG |
| Tema de sons | `/usr/share/sounds/zorin` | 24 arquivos |
| 240 traduções do app | `/usr/share/locale/*/LC_MESSAGES/zorin-appearance.mo` | pt_BR incluso |

## Instalar

Dentro da VM de testes, se ainda não existe checkout (primeira vez, ou a pasta
foi apagada junto com o canal antigo):

```bash
git clone --depth 1 https://github.com/RbtSwift/Pad2PS-Dock-Beta-Zorin.git ~/Pad2PS-Dock-Beta-Zorin
cd ~/Pad2PS-Dock-Beta-Zorin
bash scripts/purge-legacy-zorin.sh   # se o canal antigo já esteve instalado aqui
bash scripts/install-local.sh
```

Com o checkout no lugar, as próximas rodadas são só:

```bash
~/Pad2PS-Dock-Beta-Zorin/scripts/vm-update.sh
```

Ou, num checkout já atualizado:

```bash
bash scripts/install-local.sh          # lista completa do Zorin
bash scripts/install-local.sh --lite   # sem ícones na área de trabalho e tiling
bash scripts/install-local.sh --no-settings   # só arquivos, sem tocar em gsettings
```

Depois **saia da sessão e entre de novo** (Wayland) ou `Alt+F2`, `r`, `Enter`
(X11): o GNOME Shell só carrega extensões na inicialização.

Para conferir o estado:

```bash
make status          # extensões instaladas e habilitadas
make check           # a base do Zorin está completa e coerente?
```

## O que muda no sistema

Nada é escrito fora do prefixo do usuário (`~/.local`):

```
~/.local/share/gnome-shell/extensions/<uuid>/   16 extensões
~/.local/share/glib-2.0/schemas/               17 schemas compilados
~/.local/share/themes/Zorin*                   16 temas
~/.local/share/icons/Zorin*                    17 temas de ícones
~/.local/share/fonts/{Inter,JetBrainsMono}
~/.local/share/backgrounds/Zorin*
~/.local/share/sounds/zorin
~/.local/share/zorin-appearance/               app + dados
~/.local/share/locale/*/LC_MESSAGES/           traduções do app
~/.local/bin/zorin-appearance                  launcher
~/.local/share/applications/zorin-appearance.desktop
```

As chaves de gsettings são as da ISO (transcritas de
`50_zorin-desktop-session.gschema.override` e
`25_zorin-os-default-settings.gschema.override`), aplicadas na sessão do usuário
com **backup prévio** em `~/.config/pad2ps-zorin/`. Ficam de fora, de propósito:
o nome da sessão `zorin`, greeter/plymouth, favoritos e pastas de aplicativos
(que listam apps que o Fedora não tem) e as preferências de apps opcionais.

Extensões que criam uma segunda barra ou um segundo menu (Dash to Panel,
ArcMenu, Dash to Dock, Ubuntu Dock e os docks Pad2PS antigos) são desativadas
para o desktop não terminar com duas barras.

## Desfazer

```bash
bash scripts/uninstall-local.sh
```

Remove só o que o instalador criou e devolve as chaves e as listas de extensões
do estado anterior.

### Canal antigo (4.2.0-zorin.x)

A versão anterior deste canal tinha extensão própria
(`pad2ps-dock-beta-zorin@rbtswift`) e duas cópias vendorizadas do menu e do Modo
Gelatina. O `uninstall-local.sh` acima não conhece esses diretórios — quem já
tinha o canal antigo instalado roda:

```bash
bash scripts/purge-legacy-zorin.sh --dry-run   # mostra o que sairia
bash scripts/purge-legacy-zorin.sh             # remove
```

Ele apaga a extensão antiga, o ícone, o catálogo pt_BR, as chaves dconf e o UUID
das listas de extensões. O menu só é removido se for a cópia antiga (a que tem
`PAD2PS_DOCK_UUID` no `constants.js`): a cópia da base oficial fica. Temas,
ícones e fontes não são tocados — são a base compartilhada com o canal novo.

## Requisitos

- GNOME Shell 46 ou mais novo (testado no 51.1 do Fedora)
- `python3` com PyGObject/GTK 3 (o app Aparência é GTK3), `glib2`
  (`glib-compile-schemas`), `gnome-extensions`
- `fc-cache`/`gtk-update-icon-cache` (opcionais, só para atualizar caches)

## Sobre o GNOME 51

O Zorin OS 18 é GNOME 46, e as extensões da ISO declaram `shell-version` até
46–50. O instalador **libera a versão do Shell apenas na cópia instalada**
(`~/.local/share/...`), sem editar o que está no repositório, e diz na saída
quais extensões foram liberadas. Extensão liberada não é extensão testada: as
peças centrais (taskbar, menu, appindicator, app Aparência) são as mesmas que já
apareciam nas rodadas anteriores; `zorin-desktop-icons` e `zorin-tiling-shell`
mexem em `Main`/overview e são as candidatas naturais a erro no 51 — use
`--lite` se a sessão ficar estranha.

## Estrutura

```
zorin/extensions/   16 extensões oficiais (cópia fiel da ISO)
zorin/appearance/   app Zorin Appearance 5.3 + launcher + patches de portabilidade
zorin/schemas/      schemas e os 2 overrides de sessão da ISO
zorin/themes/       16 temas
zorin/icons/        16 temas de ícones
zorin/fonts/        Inter, JetBrains Mono
zorin/wallpapers/   wallpapers do Zorin
zorin/sounds/       tema de sons
zorin/locale/       traduções do app
scripts/            instalador, desinstalador, gsettings, extensões, checks
```

Proveniência detalhada (caminho exato na ISO, pacote, licença) em
[`zorin/README.md`](zorin/README.md); as únicas mudanças no código oficial estão
em [`zorin/appearance/PATCHES.md`](zorin/appearance/PATCHES.md).

## Licenças

- Scripts e documentação deste repositório: MIT (`LICENSE`).
- Extensões, temas e o app Zorin Appearance: GPL-2.0-or-later,
  © Zorin OS Technologies Ltd. — ver os cabeçalhos e
  `zorin/doc/*.copyright`.
- Temas de ícones: CC-BY-SA-4.0, © Sam Hewitt — `zorin/doc/zorin-icon-themes.copyright`.
- Fontes: SIL OFL 1.1 — `zorin/doc/fonts-*.copyright`.

Este projeto não é afiliado ao Zorin OS; é uma instalação de teste do software
oficial deles numa distro diferente, para desenvolvimento do Pad2PS.
