# Pad2PS Dock Beta Zorin

Barra de tarefas e menu de aplicativos do **Zorin OS 18**, tirados da ISO
oficial — nada além disso.

O instalador padrão instala **duas extensões** e três chaves de configuração.
Ele **não** troca o seu tema, os ícones, as fontes, o papel de parede, os sons,
os atalhos nem as preferências de mouse/touchpad: o resto do desktop continua
exatamente como está.

## O que é instalado (padrão)

| O quê | Extensão/UUID | Origem |
| --- | --- | --- |
| Barra de tarefas | `zorin-taskbar@zorinos.com` (v70) | `/usr/share/gnome-shell/extensions/` da ISO |
| Menu de aplicativos | `zorin-menu@zorinos.com` | idem |
| Schemas dos dois | `org.gnome.shell.extensions.zorin-{taskbar,menu}` | `/usr/share/glib-2.0/schemas/` da ISO |

Mais três chaves, para a barra e o menu ficarem como no Zorin:

```
org.gnome.shell.extensions.zorin-menu      layout = 'ALL'
org.gnome.shell.extensions.zorin-taskbar   panel-margin = 4
org.gnome.shell.extensions.zorin-taskbar   global-border-radius = 3
```

`layout = 'ALL'` é o menu com as 7 categorias, locais e botões de energia;
`panel-margin`/`global-border-radius` são o que dão o visual flutuante da barra
(no schema os dois nascem `0`, ou seja, barra colada na borda).

## Instalar (na VM)

```bash
git clone --depth 1 https://github.com/RbtSwift/Pad2PS-Dock-Beta-Zorin.git ~/Pad2PS-Dock-Beta-Zorin
cd ~/Pad2PS-Dock-Beta-Zorin
bash scripts/install-local.sh
```

Depois **saia da sessão e entre de novo** (Wayland) ou `Alt+F2`, `r`, `Enter`
(X11): o GNOME Shell só carrega extensões na inicialização.

Com o checkout no lugar, as próximas rodadas são só:

```bash
~/Pad2PS-Dock-Beta-Zorin/scripts/vm-update.sh
```

### Opções

| Opção | Efeito |
| --- | --- |
| *(nada)* | barra + menu, nada mais |
| `--appearance` | o acima + 16 temas, 17 temas de ícones, fontes Inter/JetBrains Mono, wallpapers, tema de sons e o app **Zorin Appearance** (para escolher tema e layout). Não aplica nada disso sozinho. |
| `--full` | o desktop inteiro do Zorin: as 16 extensões da ISO e os padrões de gsettings da sessão (tema, fontes, atalhos, wallpaper, Nautilus, mouse) |
| `--no-settings` | copia os arquivos e não escreve em gsettings |

## O que muda no sistema

```
~/.local/share/gnome-shell/extensions/zorin-taskbar@zorinos.com
~/.local/share/gnome-shell/extensions/zorin-menu@zorinos.com
~/.local/share/glib-2.0/schemas/      2 schemas compilados (gschemas.compiled)
~/.config/pad2ps-zorin/               backup das chaves e das listas de extensões
```

Extensões que criam uma segunda barra ou um segundo menu (ArcMenu, Dash to Panel,
Dash to Dock, Ubuntu Dock, docks Pad2PS antigos) são desativadas para não ficar
com duas barras.

## Desfazer

```bash
bash scripts/uninstall-local.sh
```

Remove as duas extensões do Zorin, os schemas que o instalador copiou e devolve
as chaves e as listas de extensões do estado anterior.

### Se você instalou uma versão anterior (desktop inteiro)

Uma versão anterior deste canal instalava o desktop completo e aplicava tema,
fontes, wallpaper e atalhos do Zorin. Para voltar atrás e ficar só com a barra e
o menu:

```bash
cd ~/Pad2PS-Dock-Beta-Zorin && git pull
bash scripts/uninstall-local.sh   # devolve gsettings e remove temas/fontes/app
bash scripts/install-local.sh     # instala só barra + menu
```

### Canal antigo (4.2.0-zorin.x)

Aquele canal tinha extensão própria (`pad2ps-dock-beta-zorin@rbtswift`) e cópias
vendorizadas do menu e do Modo Gelatina. Para limpar restos dele:

```bash
bash scripts/purge-legacy-zorin.sh --dry-run
bash scripts/purge-legacy-zorin.sh
```

## Requisitos e GNOME 51

- GNOME Shell 46 ou mais novo (a VM de testes roda 51)
- `glib2` (`glib-compile-schemas`), `python3`, `gnome-extensions`

O Zorin OS 18 é GNOME 46 e as extensões da ISO declaram `shell-version` até
46–50. O instalador **libera a versão do Shell só na cópia instalada**
(`~/.local/share/...`), sem editar o que está no repositório, e diz na saída o
que liberou. Extensão liberada não é extensão testada: se a barra ou o menu não
aparecerem, veja `journalctl --user -b -g zorin` e
`gnome-extensions info zorin-taskbar@zorinos.com`.

## Estrutura

```
zorin/extensions/   16 extensões oficiais (cópia fiel da ISO; o padrão usa 2)
zorin/schemas/      schemas e os 2 overrides de sessão da ISO
zorin/appearance/   app Zorin Appearance 5.3 (só com --appearance)
zorin/themes/       16 temas                          (só com --appearance)
zorin/icons/        17 temas de ícones                (só com --appearance)
zorin/fonts/        Inter, JetBrains Mono             (só com --appearance)
zorin/wallpapers/   wallpapers do Zorin               (só com --appearance)
zorin/sounds/       tema de sons                      (só com --appearance)
zorin/locale/       traduções do app Aparência
scripts/            instalador, desinstalador, gsettings, extensões, checks
```

Proveniência detalhada (caminho exato na ISO, pacote, licença) em
[`zorin/README.md`](zorin/README.md); as únicas mudanças no código oficial estão
em [`zorin/appearance/PATCHES.md`](zorin/appearance/PATCHES.md).

## Licenças

- Scripts e documentação deste repositório: MIT (`LICENSE`).
- Extensões, temas e o app Zorin Appearance: GPL-2.0-or-later,
  © Zorin OS Technologies Ltd. — ver cabeçalhos e `zorin/doc/*.copyright`.
- Temas de ícones: CC-BY-SA-4.0, © Sam Hewitt.
- Fontes: SIL OFL 1.1.

Este projeto não é afiliado ao Zorin OS; é uma instalação de teste do software
oficial deles numa distro diferente.
