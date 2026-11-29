# Pad2PS Dock 4.0.6

O botão do menu passa a ter o mesmo tamanho dos ícones dos apps abertos.

- `menu-button-icon-size` padrão de 36 para 40 px. Medido na sessão: os ícones dos apps
  abertos são criados com 40 px numa barra de 48 px (`taskbar.iconSize`), então 40 é o
  valor que faz o botão parecer do mesmo peso visual — com 36 ele ficava menor.
- A linha "Tamanho do Ícone" das preferências ganhou o subtítulo "Mesmo tamanho dos ícones
  dos apps: 40 px numa barra de 48 px", para não ser preciso adivinhar o número.
- A arte da 4.0.5 continua valendo: sem margem transparente, a logo ocupa 100% do quadro.

## Verificado

- `make check`: 3 schemas, 85 módulos ESM, imports resolvidos, `glib-compile-schemas --strict`.
- Sessão aninhada GNOME Shell 51 com o padrão novo: `iconSize=40`, área do ícone `40x48`,
  sem padding no pai, botão de `64x48` dentro da barra de 48 px.
- `make packages` gerando `.zip`, `.rpm` e `.deb` com `locale/pt_BR/LC_MESSAGES/pad2ps-dock-beta-zorin.mo`.

# Pad2PS Dock 4.0.5

Sincroniza a arte da logo com a identidade final do ecossistema (sem margem transparente).

- `extension/assets/pad2ps-dock-beta-zorin.svg` e `extension/data/icons/pad2ps-dock-beta-zorin.svg` recebem o
  arquivo novo, com `viewBox="32 32 448 448"`: a arte ocupa 100% do quadro do ícone em vez
  de 87,5%, então a mesma `menu-button-icon-size` desenha uma logo ~14% maior.
- Mesma arte aplicada aos ícones do site, do Launcher, do Controller e do Connect, com
  favicons e PNGs regerados a partir do SVG novo.

## Verificado

- `make check`: 3 schemas, 85 módulos ESM, imports resolvidos, `glib-compile-schemas --strict`.
- Sessão aninhada GNOME Shell 51: botão desenhado com 36 px dentro da barra de 48 px.
- `make packages` gerando `.zip`, `.rpm` e `.deb` com `locale/pt_BR/LC_MESSAGES/pad2ps-dock-beta-zorin.mo`.

# Pad2PS Dock 4.0.4

A logo do botão do menu fica maior e passa a ocupar todo o espaço do ícone.

- `assets/pad2ps-dock-beta-zorin.svg` e `data/icons/pad2ps-dock-beta-zorin.svg`: o `viewBox` foi recortado de
  `0 0 512 512` para `32 32 448 448`, removendo a margem transparente de 12,5% que o
  desenho tinha em volta do quadrado arredondado. O traço da borda e o brilho continuam
  inteiros.
- `menu-button-icon-size` passa de 30 para 36 px: a logo desenhada agora mede ~36 px, um
  pouco mais que os ícones dos apps abertos (~34 px), em vez dos ~22 px que apareciam na
  captura anterior.
- O valor também foi aplicado ao perfil atual, então a mudança aparece no próximo login.

## Verificado

- `make check`: 3 schemas, 85 módulos ESM, imports resolvidos, `glib-compile-schemas --strict`.
- SVG recortado renderizado localmente: a arte opaca cobre 100% da área do ícone (antes
  sobrava margem transparente em toda a volta).
- Sessão aninhada GNOME Shell 51: o ícone do botão é desenhado com 36 px de largura dentro
  da barra de 48 px, e o botão continua centrado (x=526 de 1400 px).
- `make packages` gerando `.zip`, `.rpm` e `.deb` com `locale/pt_BR/LC_MESSAGES/pad2ps-dock-beta-zorin.mo`.

# Pad2PS Dock 4.0.3

O botão do menu de aplicativos passa a ficar **no centro do painel, colado aos apps
abertos**, e a aparecer **em todos os monitores** já na instalação. O ícone do botão
também ficou maior, e as opções relacionadas nas preferências ganharam textos que
explicam o que cada uma faz.

## Padrões de instalação

- `src/panel/panelPositions.js`: a barra de tarefas e a caixa central do painel (onde o
  botão do menu é inserido) usam `centerMonitor`. Os ícones dos apps abertos e o botão do
  menu formam um único grupo centralizado no painel.
- Schema do menu: `position-in-panel` passa de `Left` para `Center` e `multi-monitor`
  passa de `false` para `true`, criando um botão do menu em cada painel (um por monitor).
- Schema do menu: `menu-button-icon-size` passa de 20 para 30 px — a logo deixa de
  aparecer minúscula dentro da barra de 48 px.

## Preferências mais claras

- A seção do menu Geral passa a se chamar **Botão do menu no painel**, com descrição
  "Onde o botão do menu de aplicativos aparece e em quais monitores".
- **Posição do botão** ganhou o subtítulo "Centro deixa o botão no meio do painel, junto
  aos apps abertos" e a opção de centro agora se chama **Centro (junto aos apps abertos)**.
- **Mostrar o botão em todos os monitores** ganhou o subtítulo apontando para
  "Barra de Tarefas — Posição → Painel", onde os painéis por monitor são ligados.
- A linha **Exibir painéis em todos os monitores** da página de posição agora avisa que
  ela também mostra o botão do menu em cada monitor.

## Verificado

- `make check`: 3 schemas, 85 módulos ESM, imports resolvidos, `glib-compile-schemas --strict`.
- Sessão aninhada GNOME Shell 51 com **dois monitores virtuais** (1400x900 e 1024x768),
  lendo os padrões do schema: 2 painéis, 2 controladores de menu, um botão visível por
  monitor, com o botão e a barra de tarefas no centro do painel.
- `make packages` gerando `.zip`, `.rpm` e `.deb` com `locale/pt_BR/LC_MESSAGES/pad2ps-dock-beta-zorin.mo`.

# Pad2PS Dock 4.0.2

As abas das preferências passam a ser uma **barra lateral esquerda**, no estilo das
Configurações do GNOME, sem mudar nenhuma categoria.

- `Adw.NavigationSplitView` com `Gtk.ListBox` (`src/core/prefsHost.js`) e ícones
  simbólicos; a página escolhida aparece à direita em uma `Adw.PreferencesPage` real.
- **Uma entrada por página existente**, na mesma ordem e com o mesmo título: Geral, Menu,
  Botão do Menu, Barra de Tarefas — Posição, — Estilo, — Comportamento, — Ações,
  — Ajustes Finos e Sobre & Créditos. Nada é fundido nem renomeado.
- As subpáginas do ArcMenu (Layouts, Tema, Ajustes do layout) e do Dash to Panel
  continuam empilhando na mesma janela: o host expõe `push_subpage`/`pop_subpage`/
  `set_visible_page_name`, que o GNOME 51 removeu da `Adw.PreferencesWindow`.

## Verificado

- `make check`: 3 schemas, 85 módulos ESM, imports resolvidos, `glib-compile-schemas --strict`.
- Sessão aninhada GNOME Shell 51 em `pt_BR.UTF-8`: a janela abre com a barra lateral e as
  nove entradas em português, com a página "Geral" ativa, sem erro JS no journal.
- `make packages` gerando `.zip`, `.rpm` e `.deb` com `locale/pt_BR/LC_MESSAGES/pad2ps-dock-beta-zorin.mo`.

# Pad2PS Dock 4.0.1

Acabamento e localização da 4.0.0: a interface inteira em **português do Brasil** e as
preferências navegáveis por uma **barra lateral de categorias**.

## Tradução completa para pt-BR

- Novo catálogo Gettext `po/pt_BR.po` com **1322 mensagens** no domínio `pad2ps-dock-beta-zorin`
  (menu de aplicativos, menus de contexto da barra, páginas de preferências, páginas
  `.ui` herdadas do Dash to Panel, resumos/descrições dos schemas e a página Sobre).
- Domínio inicializado explicitamente em `extension.js` e `prefs.js`
  (`this.initTranslations('pad2ps-dock-beta-zorin')`), então todo módulo que importa `gettext`
  — inclusive o código portado dos dois projetos — é traduzido.
- `pad2ps-dock-beta-zorin.mo` é compilado por `make locale`, por `scripts/install-local.sh` e por
  `scripts/build-packages.sh` para `locale/pt_BR/LC_MESSAGES/` e empacotado no `.zip`,
  no `.rpm` e no `.deb`.
- Termos revisados para o Brasil: *Todos os Programas*, *Mostrar Área de Trabalho*,
  *Desligar*, *Reiniciar*, *Suspender*, *Bloquear*, *Encerrar Sessão*, *Desafixar*,
  *Fixar na Barra de Tarefas*, *Nova Janela*, *Todas as Janelas*.

## Barra lateral de preferências

- `extension/src/core/prefsHost.js` substitui a lista de páginas padrão (que aparecia
  cortada em abas no topo/rodapé) por `Adw.NavigationSplitView` + `Gtk.ListBox` com
  ícones simbólicos, mantendo sempre uma `Adw.PreferencesPage` ativa.
- Sete categorias: **Menu de Aplicativos**, **Botão Iniciar**, **Barra de Tarefas —
  Posição**, **— Estilo**, **— Comportamento**, **— Ações & Ajustes Finos** e
  **Sobre & Créditos**.
- As subpáginas reais do ArcMenu (Layouts, Tema, Ajustes) e do Dash to Panel continuam
  funcionando: o host expõe `push_subpage`/`pop_subpage`/`set_visible_page_name`, que o
  GNOME 51 removeu da `Adw.PreferencesWindow`.
- A página "Menu de Aplicativos" agrupa as páginas Gerais e de Layouts com um
  `Adw.ViewSwitcher` interno; os deep links do botão do menu (
  "Personalizar menu", "Aparência do botão") continuam levando à categoria certa.

## Verificado

- `make check`: 3 schemas, 85 módulos ESM, imports resolvidos, `glib-compile-schemas --strict`.
- Sessão aninhada GNOME Shell 51 em `pt_BR.UTF-8`: `gettext` devolvendo *Desligar*,
  *Todos os Programas*, *Mostrar Área de Trabalho* e *Barra de Tarefas — Posição*.
- Preferências abrindo com a barra lateral, categorias em pt-BR e a página real de
  tarefas do Dash to Panel renderizada (sem erro JS no journal).
- `make packages` gerando `.zip`, `.rpm` e `.deb` com `locale/pt_BR/LC_MESSAGES/pad2ps-dock-beta-zorin.mo`.

# Pad2PS Dock 4.0.0

Reconstrução total como **fork unificado** das duas extensões oficiais que compõem o
desktop do Zorin OS. Todo o código, CSS e schema anteriores foram apagados; sobraram
apenas `.git/`, `metadata.json`, `LICENSE` e os scripts de build/release/CI.

## Código real, não uma imitação

- Clonados `home-sweet-gnome/dash-to-panel` e `arcmenu/ArcMenu` em `/tmp/zorin-fork-base`.
- O código real do Dash to Panel foi portado para `extension/src/panel/` (barra,
  `panelManager`, `taskbar`, `appIcons`, `intellihide`, bandeja, relógio, Mostrar Área de
  Trabalho, monitores) e o do ArcMenu para `extension/src/menu/` (menuButton,
  `menulayouts/redmond.js`, `eleven.js`, `windows.js`, busca, favoritos, energia).
- `src/panel/extension.js` é uma ponte que reexporta as bindings vivas do ciclo de vida
  unificado, então nenhum arquivo do Dash to Panel precisou ser reescrito.

## Um único ciclo de vida

- `extension.js` cria o `PanelManager` do Dash to Panel e publica `global.pad2psDock`.
- `src/menu/menuSubsystem.js` (antigo `extension.js` do ArcMenu) pega esses painéis e
  insere o botão do menu **dentro da barra**, via `addToStatusArea`, sem segundo painel.
- Schemas unificados: `org.gnome.shell.extensions.pad2ps-dock-beta-zorin`,
  `.panel` (247 chaves) e `.menu` (148 chaves), compilados em `schemas/gschemas.compiled`.

## Padrões Zorin OS

- Barra inferior de 48px, bandeja, relógio `HH:mm` + data e botão fino de Mostrar Área de
  Trabalho no canto direito extremo.
- Menu no preset `Redmond` (duas colunas), alternável para `Eleven`, `Windows` ou qualquer
  outro layout nativo nas preferências.
- Logo oficial do Pad2PS Dock como ícone do botão Iniciar
  (`resource:///org/gnome/shell/extensions/pad2ps-dock-beta-zorin/icons/pad2ps-dock-beta-zorin.svg`).

## Preferências unificadas

Uma `Adw.PreferencesWindow` com as páginas reais do ArcMenu (Menu, Menu Button), as páginas
reais do Dash to Panel (Taskbar · Position/Style/Behavior/Actions/Fine Tuning) e uma página
**About & Credits** com a logo oficial.

## Verificado

- `make check`: 3 schemas, 84 módulos ESM, imports resolvidos, `glib-compile-schemas --strict`.
- Sessão aninhada GNOME Shell 51: barra em `y=752` com 48px, bandeja, relógio, Mostrar Área
  de Trabalho, botão do menu em `x=64` com a logo Pad2PS, menu Redmond abrindo (646×614).
- `gnome-extensions prefs pad2ps-dock-beta-zorin@rbtswift`: janela "Pad2PS Dock" aberta sem erros JS.
# Pad2PS Dock 3.0.0

Reconstrução completa: porta fiel do Deepin Desktop Environment para o GNOME Shell 51.

## Reconstruído do zero

Todo o código-fonte, os estilos e o schema da série 2.x foram descartados. A árvore
`extension/` foi reescrita a partir dos repositórios oficiais do Deepin (clonados e
estudados em `/tmp/deepin-v3-refs` e removidos ao final): `dde-dock`, `dde-launcher`,
`dde-launchpad`, `deepin-system-monitor`, `dde-grand-search`, `dde-session-ui`,
`dde-clipboard`, `dde-file-manager`, `dde-calendar` e `dde-network-core`.
Mantidos apenas `.git/`, `metadata.json`, `LICENSE` e os scripts de build/release/CI.

## Dock ancorada na borda (dde-dock)

- Registro com `Main.layoutManager.addChrome(actor, {affectsStruts, trackFullscreen})`.
- Posição recalculada explicitamente em `notify::width`, `notify::height`,
  reconstrução dos módulos e `monitors-changed`.
- **Fashion**: cápsula com `border-radius: 18px`, margem de `10px` da borda.
- **Efficient**: barra contínua de `40px` encostada na borda, `border-radius: 0`.
- Quatro bordas (inferior, superior, esquerda, direita), nunca no centro da tela.
- Uma dock por monitor ou apenas no monitor principal, criadas/destruídas dinamicamente.
- Ocultação em três modos (sempre visível, inteligente, auto-ocultar).
- Barra superior do GNOME oculta por padrão e restaurada no `disable()`.

## Módulos DDE

- Launcher (ícone de grade) e botão de multitarefa.
- Aplicativos fixados e abertos, com arrastar para reordenar, separador e menu de
  contexto (fixar/desafixar, nova janela, encerrar).
- Monitor de sistema (CPU/RAM de `/proc`, popover com barras e processos encerráveis).
- Área de transferência com histórico, fixar, copiar de volta e limpar.
- Teclado (`mru-sources`), bateria (UPower), notificações, lixeira com contagem,
  toggles de rede/volume/energia, relógio 24h com calendário e botão de energia.
- Filete lateral *Mostrar Área de Trabalho* no canto extremo.

## Menu de aplicativos

- **Deepin Tela Cheia** (dde-launcher) e **Deepin Janela Compacta** (dde-launchpad,
  610×480), com o box do `PopupMenu` zerado (sem fundo, borda, sombra ou padding).
- Grade paginada (7×4 por padrão) com bolinhas, scroll e setas; categorias via
  `gi://GMenu` (`applications.menu`) + `gi://Shell`.
- Busca unificada (dde-grand-search) em Aplicativos, Arquivos recentes,
  Configurações, Cálculo e Web.
- Quick Look (dde-file-manager) com miniatura/trecho, metadados e *Abrir*/*Abrir Pasta*.
- Overlay de energia (dde-session-ui): desligar, reiniciar, suspender, bloquear e
  encerrar sessão.

## Aparência

Sem tema customizado: vidro `rgba(240, 242, 245, 0.80)` no claro,
`rgba(30, 32, 38, 0.80)` no escuro, borda `1px rgba(255, 255, 255, 0.22)`,
acento nativo `#0081ff`, acompanhando o esquema do sistema ou escolha manual.

## Preferências

`Adw.PreferencesWindow` com quatro páginas: **Dock**, **Menu de aplicativos**,
**Aparência** e **Módulos da dock** — 31 chaves GSettings, com `this.getSettings()`
nativo e schema compilado.

## Compatibilidade GNOME 51

- `orientation: Clutter.Orientation.VERTICAL|HORIZONTAL` em todos os widgets St.
- `add_child` / `remove_child` / `remove_all_children`.
- Nenhum `add_actor`, `remove_actor` ou `destroy_all_children`.

## Validação

- `node --check` em todos os `.js`; `glib-compile-schemas --strict` no schema.
- `make check`: 31 chaves, tipos conferidos e 100% de cobertura nas preferências.
- `gnome-extensions prefs pad2ps-dock-beta-zorin@rbtswift` abre sem erros.
- Sessão aninhada (`dbus-run-session -- gnome-shell --nested --wayland`) usada para
  comprovar a ancoragem inferior da dock; o log do Shell não registra exceções no
  `enable()`.
