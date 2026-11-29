# Pad2PS Dock Beta Zorin

> Terceiro canal do Pad2PS Dock: mesma base da **Beta**, em repositório, UUID
> (`pad2ps-dock-beta-zorin@rbtswift`) e schemas próprios, para experimentos ligados ao
> desktop do Zorin OS sem mexer na beta principal. Nasce do código da Beta
> `4.2.0-beta.5`; daqui em diante os dois evoluem separadamente.
>
> Só um dos três canais roda por sessão — `Pad2PS Dock` (`pad2ps-dock@rbtswift`),
> `Pad2PS Dock Beta` (`pad2ps-dock-beta@rbtswift`) e este —, porque todos registram os
> mesmos tipos GObject. O `scripts/install-local.sh` desabilita os outros dois ao
> instalar esta versão.

Fork unificado das duas extensões oficiais que compõem o desktop do **Zorin OS**, para
**GNOME Shell 46–51** (Fedora 45 / Wayland):

| Projeto | O que fornece | Código |
| --- | --- | --- |
| [Dash to Panel](https://github.com/home-sweet-gnome/dash-to-panel) | Barra de tarefas: monitores, ícones agrupados/separados, bandeja, relógio, Mostrar Área de Trabalho, ocultação inteligente | `extension/src/panel/` |
| [ArcMenu](https://gitlab.com/arcmenu/ArcMenu) | Menu Iniciar: layouts nativos, `GMenu.Tree`, busca, favoritos, pastas, botões de energia | `extension/src/menu/` |

Não é uma reimplementação visual: os arquivos reais dos dois projetos foram portados e
passaram a rodar sob **um único ciclo de vida** (`extension.js` / `prefs.js`), com o botão
do menu inserido **dentro da barra do Dash to Panel** — não existem dois painéis.

## Arquitetura

```
extension/
├── extension.js              ciclo de vida único (painel + menu)
├── prefs.js                  janela única de preferências (barra lateral)
├── stylesheet.css            CSS real do Dash to Panel + ArcMenu
├── metadata.json             UUID pad2ps-dock-beta-zorin@rbtswift, schema raiz
├── assets/                   logos oficiais do Pad2PS Dock
├── ui/                       diálogos .ui reais das preferências do Dash to Panel
├── data/                     ícones do ArcMenu + resources.gresource
├── schemas/
│   └── org.gnome.shell.extensions.pad2ps-dock-beta-zorin.gschema.xml
├── locale/pt_BR/             catálogo compilado (pad2ps-dock-beta-zorin.mo)
└── src/
    ├── core/schemas.js       ids dos três schemas unificados
    ├── core/prefsHost.js     janela de preferências com barra lateral de categorias
    ├── panel/                Dash to Panel (panel, taskbar, appIcons, intellihide, ...)
    └── menu/                 ArcMenu (menuButton, menulayouts/, settings/, searchProviders/)
po/                           fontes de tradução (pad2ps-dock-beta-zorin.pot, pt_BR.po)
```

### Integração barra ↔ menu

- `extension.js` cria o `PanelManager` do Dash to Panel e publica `global.pad2psDock`
  (`panelSettings`, `menuSettings`, `panels`).
- `src/menu/menuSubsystem.js` é o antigo `extension.js` do ArcMenu adaptado: pega os painéis
  de `global.pad2psDock.panels` e cria um `MenuController` por painel.
- O botão do ArcMenu entra na barra via `panel.addToStatusArea('ArcMenu', ...)`, no centro por
  padrão (`position-in-panel = Center`). A caixa central do painel também fica em
  `centerMonitor` (`src/panel/panelPositions.js`), então o botão aparece no meio do painel,
  colado aos ícones dos apps abertos.
- `src/panel/extension.js` é uma ponte que reexporta as bindings vivas do ciclo de vida
  unificado para o código do Dash to Panel, que continua importando `./extension.js`.

### Schemas unificados

| Schema | Conteúdo |
| --- | --- |
| `org.gnome.shell.extensions.pad2ps-dock-beta-zorin` | identidade/versão da extensão |
| `org.gnome.shell.extensions.pad2ps-dock-beta-zorin.panel` | todas as chaves do Dash to Panel (247) |
| `org.gnome.shell.extensions.pad2ps-dock-beta-zorin.menu` | todas as chaves do ArcMenu (148) |

## Padrões iniciais (estilo Zorin OS)

- Barra **inferior de 48px**, ícones de aplicativos com indicadores limpos de janela aberta.
- Ícones dos apps abertos **centralizados**, com o botão do menu de aplicativos no meio
  deles (`centerMonitor` para a barra e para a caixa central do painel).
- Um botão do menu em **cada monitor** (`multi-monitor`), junto com um painel por monitor.
- Ícone do botão do menu com **40 px**, o mesmo tamanho dos ícones dos apps (`menu-button-icon-size`), com a arte da logo ocupando todo o quadro do ícone.
- Bandeja do sistema, relógio `HH:mm` + data e botão fino de **Mostrar Área de Trabalho**
  no canto direito extremo.
- Menu no preset **Redmond** (duas colunas, categorias e busca à esquerda, pastas do usuário,
  Configurações e energia à direita). Nas preferências é possível trocar para **Eleven**
  (Windows 11), **Windows** (Windows 10) ou qualquer outro layout nativo do ArcMenu.
- Ícone do botão Iniciar: logo oficial do Pad2PS Dock
  (`resource:///org/gnome/shell/extensions/pad2ps-dock-beta-zorin/icons/pad2ps-dock-beta-zorin.svg`), trocável
  na aba do botão.

## Preferências

```bash
gnome-extensions prefs pad2ps-dock-beta-zorin@rbtswift
```

Uma única `Adw.PreferencesWindow` (`src/core/prefsHost.js`) com **barra lateral esquerda**
(`Adw.NavigationSplitView` + `Gtk.ListBox`) e ícones simbólicos, no estilo das
Configurações do GNOME. Cada página existente dos dois projetos é exatamente uma entrada
da barra lateral, na mesma ordem e com o mesmo título — nada é fundido nem renomeado:

| Entrada | Origem |
| --- | --- |
| **Geral** | ArcMenu `GeneralPage` |
| **Menu** | ArcMenu `MenuPage` (layouts Redmond/Eleven/Windows, grade, busca) |
| **Botão do Menu** | ArcMenu `MenuButtonPage` (ícone oficial, tamanho, aparência) |
| **Barra de Tarefas — Posição** | Dash to Panel (borda, monitores, altura, ocultação) |
| **Barra de Tarefas — Estilo** | Dash to Panel (ícones, indicadores, transparência, fonte) |
| **Barra de Tarefas — Comportamento** | Dash to Panel (clique, scroll, pré-visualizações, agrupamento) |
| **Barra de Tarefas — Ações** | Dash to Panel (atalhos, mostrar área de trabalho, relógio) |
| **Barra de Tarefas — Ajustes Finos** | Dash to Panel (bandeja, paddings, animações) |
| **Sobre & Créditos** | Pad2PS Dock (logo oficial, versão e créditos) |

As subpáginas do ArcMenu (Layouts, Tema, Ajustes do layout) e as do Dash to Panel
continuam empilhando dentro da mesma janela.

## Instalação

```bash
./scripts/install-local.sh     # compila schemas + resources e instala em ~/.local/share
```

Wayland: saia e entre na sessão (o Shell não recarrega extensões em tempo de execução).

### VM de testes

Dentro da VM, sem checkout nenhum, um comando cria o clone, baixa o `main` e instala:

```bash
curl -fsSL https://raw.githubusercontent.com/RbtSwift/Pad2PS-Dock-Beta-Zorin/main/scripts/vm-update.sh | bash
```

Depois disso o checkout fica em `~/Pad2PS-Dock-Beta-Zorin` e as próximas rodadas são:

```bash
~/Pad2PS-Dock-Beta-Zorin/scripts/vm-update.sh          # atualiza e instala
~/Pad2PS-Dock-Beta-Zorin/scripts/vm-update.sh --check  # só relata as versões
```

Ele mostra o commit do código, a versão instalada e se o conteúdo do diretório
instalado coincide com o checkout. Depois de atualizar, saia e entre na sessão:
nenhum script consegue trocar o JavaScript de um `gnome-shell` já em execução.

## Aparência do Zorin OS 18

`zorin/` guarda os arquivos de aparência extraídos da ISO oficial **Zorin OS 18.1 Core**
(`Zorin-OS-18.1-Core-64-bit.iso`) e o `scripts/install-local.sh` instala e aplica todos:

| Origem (pacote da ISO) | Conteúdo | Licença |
| --- | --- | --- |
| `zorin-desktop-themes` | 16 temas GTK 2/3/4 + tema do Shell (`ZorinBlue-Light` e demais acentos, claro/escuro) | GPL-2+ |
| `zorin-icon-themes` | 17 temas de ícones (`Zorin`, `ZorinBlue-Light`, …) | CC-BY-SA-4.0 |
| `fonts-inter-zorin-os`, `fonts-jetbrains-mono-zorin-os` | Inter e JetBrains Mono | OFL-1.1 |

O script copia `zorin/themes` para `~/.local/share/themes`, `zorin/icons` para
`~/.local/share/icons` e `zorin/fonts` para `~/.local/share/fonts`, e então aplica os
mesmos valores que o Zorin OS usa por padrão (`50_zorin-desktop-session.gschema.override`):
`gtk-theme` e `icon-theme` `ZorinBlue-Light`, Inter 10, JetBrains Mono 10, título de
janela `Inter Bold 10`, `color-scheme default`, cursor Adwaita, `button-layout
appmenu:minimize,maximize,close` e o tema do Shell pela extensão User Themes.

Os defaults do painel também seguem o layout padrão da Zorin ("Windows Icons"): barra
flutuante (margens de 4 px em `panel-side-margins`/`panel-top-bottom-margins`), raio de
3 px (`global-border-radius`), indicadores `CILIORA`/`DOTS`, prévia de janela em 200 px e
botão do menu à esquerda.

```bash
PAD2PS_SKIP_THEME=1 ./scripts/install-local.sh              # só a extensão, sem tocar no tema
PAD2PS_THEME_NAME=ZorinGrey-Dark ./scripts/install-local.sh # outro acento do Zorin
```

Limites conhecidos: o CSS do tema do Shell é o do GNOME 46 do Zorin, então no GNOME 51
do Fedora os seletores que mudaram de nome não se aplicam (o resto vale). O tema do Shell
depende da extensão **User Themes** instalada; sem ela a barra fica com o tema do sistema.
`.zip`, `.rpm` e `.deb` continuam levando só a extensão — `zorin/` é usado pelo instalador
local.

### O menu oficial do Zorin (`zorin/extensions/zorin-menu@zorinos.com`)

O menu do Zorin não é uma cópia visual: é o **código oficial** do pacote
`zorin-menu` da ISO (`/usr/share/gnome-shell/extensions/zorin-menu@zorinos.com`,
6.394 linhas, GPL-2+, © Zorin OS Technologies), copiado para
`zorin/extensions/` e instalado por `scripts/install-local.sh` como uma extensão
companheira. Ele é o menu da primeira imagem: categorias à esquerda, locais do
usuário à direita, "Todos os aplicativos", busca e os botões de sessão.

O menu procura a barra por UUID. O Zorin Menu conhece `zorin-taskbar`,
`dash-to-panel` e `aztaskbar`; o nosso dock entra como um quarto caso em
`constants.js`/`utils.js`/`extension.js`, usando a mesma API que o Dash to Panel
publica (`global.dashToPanel.panels`, `panel.addToStatusArea`) — por isso ele
encaixa sem alterar o motor do menu. O layout padrão é `ALL`, o mesmo do
`50_zorin-desktop-session.gschema.override`, e o botão usa o logo do Zorin
(`zorin-icon-symbolic.svg`). A tradução pt-BR é a `zorinmenu.mo` do próprio ISO.

Também vai junto o **Modo Gelatina** (`zorin-magic-lamp-effect`, GPL-2+), que é
a extensão de efeito de janelas do Zorin.

### Aparência do Zorin (preferências)

`extension/src/zorin/appearancePage.js` reproduz a janela do **Zorin Appearance**
do Zorin OS 18, com a mesma barra lateral de sete seções e as mesmas chaves
gsettings do app oficial:

| Seção | O que controla |
| --- | --- |
| Layout | quatro layouts da barra (Zorin, Windows, GNOME, Compacta) escrevendo `panel-position`, `panel-size`, margens e `group-apps` |
| Tema | as oito cores de realce do Zorin e Claro/Escuro/Automático, aplicando `Zorin<Cor>-<Claro\|Escuro>` em `gtk-theme`, `icon-theme` e no tema do Shell |
| Efeitos | animações, Modo Gelatina e, se estiverem instalados, Cubo da Área de Trabalho e Alternador de Janela Espacial |
| Área de trabalho | ajustamento do fundo (`picture-options`) e os ícones do desktop |
| Janelas | centralizar novas janelas, anexar diálogos modais, lado dos botões da barra de título, clique duplo e clique do meio |
| Interface | cantos quentes, escala do texto, tema do cursor, sons de eventos e de digitação |
| Fontes | fonte da interface, de documentos, monoespaçada e da barra de título |

Créditos dos arquivos copiados da ISO estão em `zorin/doc/`; o menu e o Modo
Gelatina mantêm o cabeçalho GPL-2+ original em cada arquivo.

## Pacotes

```bash
make packages                  # dist/*.zip, .rpm e .deb (com locale/pt_BR)
make check                     # schemas, imports ESM e sintaxe dos 85 módulos
```

## Tradução (pt-BR)

A interface toda é traduzida pelo domínio Gettext `pad2ps-dock-beta-zorin`, inicializado em
`extension.js` e `prefs.js` (`this.initTranslations('pad2ps-dock-beta-zorin')`). O catálogo fica em
`po/pt_BR.po` (1322 mensagens) e é compilado para
`extension/locale/pt_BR/LC_MESSAGES/pad2ps-dock-beta-zorin.mo` por `make locale`,
`scripts/install-local.sh` e `scripts/build-packages.sh`, de modo que o `.mo` sempre vai
para o `.zip`, o `.rpm` e o `.deb`.

```bash
make pot                       # regenera po/pad2ps-dock-beta-zorin.pot a partir do código
msgfmt --check -o /dev/null po/pt_BR.po
```

## Créditos e licença

- **Dash to Panel** — © 2016 Jason DeRose (jderose9) e Charles Gagnon (charlesg99),
  GPL-2.0-or-later.
- **ArcMenu** — © ArcMenu contributors, GPL-2.0-or-later.
- **Zorin Menu** (`zorin/extensions/zorin-menu@zorinos.com`) — © 2016-2025 Zorin OS
  Technologies Ltd., GPL-2.0-or-later; código oficial do pacote `zorin-menu` da ISO.
- **Zorin Magic Lamp Effect** (`zorin/extensions/zorin-magic-lamp-effect@zorinos.com`) —
  © Zorin OS Technologies Ltd., GPL-2.0-or-later.
- **Zorin Appearance** — a janela de sete seções é uma reimplementação em
  `extension/src/zorin/appearancePage.js` sobre as mesmas chaves gsettings; a interface
  do app oficial do Zorin OS serviu de referência visual.
- **gnome-shell-extension-rss-feed** — © todevelopers, GPL-3.0-or-later: base do
  leitor RSS (parsers por tipo de feed, cache por assinatura, OPML).
- **gfeeds** — © gfeeds contributors, GPL-3.0-or-later: base do modelo de artigo
  e da descoberta do feed a partir do site.
- **tXml** — © 2015 Tobias Nickel, MIT: parser XML vendorizado em `rssXml.js`.
- **ai-assistant-gnome-extension** — © nichsedge, MIT: base do fluxo SSE
  (leitura de `data: {...}` linha a linha, `[DONE]` e cancelamento) do Assistente de IA.
- **gnomellm** — © luishg, GPL-3.0-or-later: base da descoberta de modelos, do
  teste de conexão e do seletor de modelo no cabeçalho do chat.
- **gnome-shell-extension-aime** — © 2nv2u, GPL-3.0-or-later: base do envio do
  texto selecionado (seleção PRIMARY, com o clipboard como reserva) por ações de
  resumir/traduzir/explicar.
- **Zorin OS 18.1** — © Zorin OS Technologies Ltd.: `zorin-desktop-themes` (GPL-2+) e os
  temas do Shell usados em `zorin/`, além do `zorin-taskbar`/`zorin-menu` (GPL-2+), que
  serviram de referência para os defaults de painel, barra e menu.
- **Zorin icon themes** — © Sam Hewitt, CC-BY-SA-4.0: ícones em `zorin/icons/`.
- **Inter** — © Rasmus Andersson, OFL-1.1; **JetBrains Mono** — © JetBrains, OFL-1.1.
- **Pad2PS Dock** — modificações e integração © Pad2PS (Ravi Rosa),
  GPL-3.0-or-later (ver `LICENSE`).
