/*
 * Pad2PS Dock (Beta Zorin) — Preferências: "Aparência do Zorin".
 *
 * A mesma janela do Zorin Appearance do Zorin OS 18: uma barra lateral com
 * Layout, Tema, Efeitos, Área de trabalho, Janelas, Interface e Fontes, e a
 * seção escolhida à direita. Não é uma imitação: cada linha escreve a mesma
 * chave gsettings que o app oficial escreve (org.gnome.desktop.interface,
 * .wm.preferences, .background, org.gnome.mutter, org.gnome.shell) e o Tema
 * aplica os temas Zorin<Cor>-<Claro|Escuro> que este repositório instala em
 * ~/.local/share/themes — os mesmos 16 temas copiados da ISO.
 *
 * Os efeitos que o Zorin OS entrega como extensões separadas (Modo Gelatina,
 * Cubo da Área de Trabalho, Alternador de Janela Espacial) são ligados pelo
 * mesmo UUID que o Zorin usa: se a extensão estiver instalada, o interruptor
 * liga e desliga de verdade; se não estiver, a linha explica isso em vez de
 * fingir que ligou.
 */

import Adw from 'gi://Adw'
import Gdk from 'gi://Gdk'
import Gio from 'gi://Gio'
import GObject from 'gi://GObject'
import Gtk from 'gi://Gtk'
import Pango from 'gi://Pango'

import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js'

/* Cores de realce do Zorin OS 18, na ordem em que aparecem no app oficial. */
const ACCENTS = [
  { id: 'Blue', label: 'Azul', color: '#2f7dd1' },
  { id: 'Green', label: 'Verde', color: '#3cba54' },
  { id: 'Yellow', label: 'Amarelo', color: '#f4c20d' },
  { id: 'Orange', label: 'Laranja', color: '#f5821f' },
  { id: 'Red', label: 'Vermelho', color: '#e03a3a' },
  { id: 'Purple', label: 'Roxo', color: '#8e5bd8' },
  { id: 'Brown', label: 'Marrom', color: '#a06a4a' },
  { id: 'Grey', label: 'Cinza', color: '#8a8f98' },
]

const STYLES = [
  { id: 'Light', label: 'Claro' },
  { id: 'Auto', label: 'Automático' },
  { id: 'Dark', label: 'Escuro' },
]

/* Os quatro layouts da primeira página do Zorin Appearance, com as chaves da
 * nossa barra. "Zorin" é o padrão da distro: barra inferior flutuante com os
 * ícones agrupados. */
const LAYOUTS = [
  {
    id: 'zorin',
    title: 'Zorin',
    subtitle: 'Barra inferior flutuante, ícones centralizados',
    values: {
      'panel-position': 'BOTTOM',
      'panel-size': 48,
      'panel-side-margins': 4,
      'panel-top-bottom-margins': 4,
      'group-apps': true,
    },
  },
  {
    id: 'windows',
    title: 'Windows',
    subtitle: 'Barra inferior colada nas bordas, ícones agrupados',
    values: {
      'panel-position': 'BOTTOM',
      'panel-size': 44,
      'panel-side-margins': 0,
      'panel-top-bottom-margins': 0,
      'group-apps': true,
    },
  },
  {
    id: 'gnome',
    title: 'GNOME',
    subtitle: 'Barra superior colada, janelas em pilha',
    values: {
      'panel-position': 'TOP',
      'panel-size': 40,
      'panel-side-margins': 0,
      'panel-top-bottom-margins': 0,
      'group-apps': false,
    },
  },
  {
    id: 'compact',
    title: 'Compacta',
    subtitle: 'Barra superior fina e flutuante',
    values: {
      'panel-position': 'TOP',
      'panel-size': 36,
      'panel-side-margins': 4,
      'panel-top-bottom-margins': 4,
      'group-apps': true,
    },
  },
]

const SHELL_EXTENSIONS = {
  jelly: 'zorin-magic-lamp-effect@zorinos.com',
  cube: 'zorin-desktop-cube@zorinos.com',
  spatial: 'zorin-spatial-window-switcher@zorinos.com',
}

const PREVIEW_CSS = `
.zorin-ap-preview {
  border: 1px solid alpha(currentColor, 0.18);
  border-radius: 6px;
  padding: 8px;
  min-width: 128px;
  min-height: 64px;
}
.zorin-ap-bar {
  background: alpha(currentColor, 0.55);
  border-radius: 4px;
  min-height: 8px;
}
.zorin-ap-dots {
  background: alpha(currentColor, 0.35);
  border-radius: 2px;
  min-height: 6px;
  min-width: 6px;
}
.zorin-ap-swatch {
  min-width: 26px;
  min-height: 26px;
  border-radius: 13px;
  border: 1px solid alpha(currentColor, 0.25);
}
.zorin-ap-section {
  padding: 6px;
}
`

/* --------------------------------------------------------------- helpers */

function lookupSettings(schemaId) {
  try {
    return new Gio.Settings({ schema_id: schemaId })
  } catch {
    return null
  }
}

function hasSchema(schemaId) {
  return Gio.SettingsSchemaSource.get_default()?.lookup(schemaId, true) != null
}

function extensionInstalled(uuid) {
  const dataDir = GLib.get_user_data_dir()
  const candidates = [
    GLib.build_filenamev([dataDir, 'gnome-shell', 'extensions', uuid, 'metadata.json']),
    GLib.build_filenamev(['/usr/share/gnome-shell/extensions', uuid, 'metadata.json']),
    GLib.build_filenamev(['/usr/local/share/gnome-shell/extensions', uuid, 'metadata.json']),
  ]

  return candidates.some((path) => GLib.file_test(path, GLib.FileTest.EXISTS))
}

function extensionEnabled(uuid) {
  const shell = lookupSettings('org.gnome.shell')
  if (!shell) return false

  return shell.get_strv('enabled-extensions').includes(uuid)
}

function setExtensionEnabled(uuid, enabled) {
  const shell = lookupSettings('org.gnome.shell')
  if (!shell) return false

  const list = shell.get_strv('enabled-extensions').filter((item) => item !== uuid)
  if (enabled) list.push(uuid)

  shell.set_strv('enabled-extensions', list)

  return true
}

/* --------------------------------------------------------------- página */

/* Widget GObject de verdade: em GJS, subclasse de widget sem registerClass
 * falha na construção ("Tried to construct an object without a GType"). */
export const ZorinAppearancePage = GObject.registerClass({
  GTypeName: 'Pad2PSDockZorinAppearancePage',
}, class ZorinAppearancePage extends Gtk.Box {
  _init(panelSettings) {
    super._init({
      orientation: Gtk.Orientation.HORIZONTAL,
      hexpand: true,
      vexpand: true,
    })

    this.name = 'ZorinAppearancePage'
    this.title = 'Aparência do Zorin'
    this.icon_name = 'preferences-desktop-theme-symbolic'

    this._panelSettings = panelSettings
    this._sections = []
    this._themeRows = []

    this._installPreviewCss()
    this._build()
  }

  /* -------------------------------------------------------------- layout */

  _installPreviewCss() {
    const provider = new Gtk.CssProvider()
    provider.load_from_data(PREVIEW_CSS, -1)

    Gtk.StyleContext.add_provider_for_display(
      Gdk.Display.get_default(),
      provider,
      Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION,
    )
  }

  _build() {
    const list = new Gtk.ListBox({
      css_classes: ['navigation-sidebar'],
      selection_mode: Gtk.SelectionMode.SINGLE,
      activate_on_single_click: true,
      width_request: 190,
      margin_top: 12,
      margin_bottom: 12,
      margin_start: 12,
    })

    const scrolledList = new Gtk.ScrolledWindow({
      hscrollbar_policy: Gtk.PolicyType.NEVER,
      vexpand: true,
      width_request: 200,
    })
    scrolledList.set_child(list)

    this._stack = new Gtk.Stack({
      transition_type: Gtk.StackTransitionType.CROSSFADE,
      hexpand: true,
      vexpand: true,
    })

    const sections = [
      ['layout', 'Layout', () => this._buildLayoutPage()],
      ['theme', 'Tema', () => this._buildThemePage()],
      ['effects', 'Efeitos', () => this._buildEffectsPage()],
      ['desktop', 'Área de trabalho', () => this._buildDesktopPage()],
      ['windows', 'Janelas', () => this._buildWindowsPage()],
      ['interface', 'Interface', () => this._buildInterfacePage()],
      ['fonts', 'Fontes', () => this._buildFontsPage()],
    ]

    for (const [id, label, builder] of sections) {
      const page = builder()

      // Adw.PreferencesPage já tem o próprio ScrolledWindow.
      this._stack.add_named(page, id)

      const row = new Gtk.ListBoxRow({
        child: new Gtk.Label({ label, xalign: 0, margin_top: 8, margin_bottom: 8 }),
      })
      row.sectionId = id
      list.append(row)
    }

    list.connect('row-selected', (_list, row) => {
      if (row) this._stack.set_visible_child_name(row.sectionId)
    })
    list.select_row(list.get_row_at_index(0))

    this.append(scrolledList)
    this.append(new Gtk.Separator({ orientation: Gtk.Orientation.VERTICAL }))
    this.append(this._stack)
  }

  _newPage() {
    return new Adw.PreferencesPage()
  }

  /* -------------------------------------------------------------- Layout */

  _buildLayoutPage() {
    const page = this._newPage()
    const group = new Adw.PreferencesGroup({
      title: 'Layout da área de trabalho',
      description: 'Aplica um conjunto de posições na barra do Pad2PS Dock. O Zorin é o padrão do Zorin OS 18.',
    })

    const flow = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 12,
      homogeneous: true,
      margin_top: 6,
      margin_bottom: 6,
    })

    for (const layout of LAYOUTS) {
      flow.append(this._layoutCard(layout))
    }

    const row = new Adw.ActionRow({ title: '' })
    row.add_suffix(flow)
    row.activatable = false
    group.add(row)

    page.add(group)

    const note = new Adw.PreferencesGroup()
    note.add(
      new Adw.ActionRow({
        title: 'Obtém mais layouts de área de trabalho',
        subtitle: 'O Zorin OS oferece layouts extras no site oficial; aqui ficam os quatro que a barra implementa.',
        icon_name: 'web-browser-symbolic',
      }),
    )
    page.add(note)

    return page
  }

  _layoutCard(layout) {
    const preview = this._layoutPreview(layout)

    const button = new Gtk.Button({ hexpand: true })
    button.add_css_class('flat')

    const box = new Gtk.Box({
      orientation: Gtk.Orientation.VERTICAL,
      spacing: 6,
    })
    box.append(preview)
    box.append(
      new Gtk.Label({ label: layout.title, xalign: 0.5 }),
    )
    box.append(
      new Gtk.Label({
        label: layout.subtitle,
        xalign: 0.5,
        wrap: true,
        max_width_chars: 22,
        css_classes: ['caption', 'dim-label'],
      }),
    )

    button.set_child(box)
    button.connect('clicked', () => this._applyLayout(layout))

    return button
  }

  _layoutPreview(layout) {
    const frame = new Gtk.Box({
      orientation: Gtk.Orientation.VERTICAL,
      css_classes: ['zorin-ap-preview'],
      height_request: 74,
    })

    const bar = new Gtk.Box({
      css_classes: ['zorin-ap-bar'],
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 3,
      halign: layout.values['panel-position'] === 'TOP'
        ? Gtk.Align.FILL
        : Gtk.Align.FILL,
      valign: layout.values['panel-position'] === 'TOP'
        ? Gtk.Align.START
        : Gtk.Align.END,
      margin_top: layout.values['panel-side-margins'] > 0 ? 4 : 0,
      margin_bottom: layout.values['panel-side-margins'] > 0 ? 4 : 0,
      margin_start: layout.values['panel-side-margins'] > 0 ? 4 : 0,
      margin_end: layout.values['panel-side-margins'] > 0 ? 4 : 0,
      vexpand: true,
    })

    const dots = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 3,
      halign: layout.id === 'windows' ? Gtk.Align.START : Gtk.Align.CENTER,
      valign: Gtk.Align.CENTER,
      hexpand: true,
      margin_start: 4,
      margin_end: 4,
    })

    for (let i = 0; i < (layout.values['group-apps'] ? 5 : 4); i++)
      dots.append(new Gtk.Box({ css_classes: ['zorin-ap-dots'] }))

    bar.append(dots)
    frame.append(bar)

    return frame
  }

  _applyLayout(layout) {
    if (!this._panelSettings) return

    for (const [key, value] of Object.entries(layout.values)) {
      const variant = typeof value === 'boolean'
        ? GLib.Variant.new_boolean(value)
        : typeof value === 'number'
          ? GLib.Variant.new_int32(value)
          : GLib.Variant.new_string(value)

      this._panelSettings.set_value(key, variant)
    }

    this._toast(`Layout “${layout.title}” aplicado`)
  }

  /* --------------------------------------------------------------- Tema */

  _buildThemePage() {
    const page = this._newPage()

    const accentGroup = new Adw.PreferencesGroup({
      title: 'Cor de realce',
      description: 'A mesma paleta do Zorin OS 18: oito cores, cada uma com variante clara e escura.',
    })

    const swatches = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 10,
      margin_top: 10,
      margin_bottom: 10,
      margin_start: 6,
    })

    this._accentButtons = new Map()

    for (const accent of ACCENTS) {
      const button = new Gtk.Button({
        width_request: 34,
        height_request: 34,
        tooltip_text: accent.label,
        css_classes: ['flat', 'circular'],
      })

      const dot = new Gtk.Box({ css_classes: ['zorin-ap-swatch'] })
      const provider = new Gtk.CssProvider()
      provider.load_from_data(
        `.zorin-ap-swatch { background: ${accent.color}; }`,
        -1,
      )
      dot.get_style_context().add_provider(provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)

      button.set_child(dot)
      button.connect('clicked', () => this._applyTheme({ accent: accent.id }))

      this._accentButtons.set(accent.id, button)
      swatches.append(button)
    }

    const accentRow = new Adw.ActionRow({ title: 'Realce' })
    accentRow.add_suffix(swatches)
    accentRow.activatable = false
    accentGroup.add(accentRow)

    page.add(accentGroup)

    const styleGroup = new Adw.PreferencesGroup({
      title: 'Estilo',
      description: 'Claro, Escuro ou Automático (claro das 6h às 18h, escuro no resto do dia).',
    })

    const styleBox = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 8 })

    this._styleButtons = new Map()

    for (const style of STYLES) {
      const button = new Gtk.ToggleButton({ label: style.label })
      button.connect('toggled', (self) => {
        if (!self.active) return
        this._applyTheme({ style: style.id })
      })

      this._styleButtons.set(style.id, button)
      styleBox.append(button)
    }

    const styleRow = new Adw.ActionRow({ title: 'Aparência' })
    styleRow.add_suffix(styleBox)
    styleRow.activatable = false
    styleGroup.add(styleRow)

    page.add(styleGroup)

    const infoGroup = new Adw.PreferencesGroup({ title: 'Temas instalados' })

    for (const accent of ACCENTS) {
      const row = new Adw.ActionRow({
        title: `Zorin${accent.id}`,
        subtitle: 'Claro e escuro · GTK, ícones e Shell',
      })
      infoGroup.add(row)
      this._themeRows.push(row)
    }

    page.add(infoGroup)

    this._syncThemeButtons()

    return page
  }

  _currentTheme() {
    const iface = lookupSettings('org.gnome.desktop.interface')
    const name = iface?.get_string('gtk-theme') ?? ''

    for (const accent of ACCENTS) {
      if (name.startsWith(`Zorin${accent.id}-`))
        return { accent: accent.id, variant: name.endsWith('-Dark') ? 'dark' : 'light' }
    }

    return { accent: 'Blue', variant: 'light' }
  }

  _syncThemeButtons() {
    const { accent, variant } = this._currentTheme()

    for (const [id, button] of this._accentButtons ?? [])
      button.remove_css_class('suggested-action')

    this._accentButtons?.get(accent)?.add_css_class('suggested-action')

    const style = variant === 'dark' ? 'Dark' : 'Light'
    for (const [id, button] of this._styleButtons ?? []) {
      button.active = id === style
    }
  }

  _applyTheme({ accent, style } = {}) {
    const iface = lookupSettings('org.gnome.desktop.interface')
    if (!iface) return

    const current = this._currentTheme()
    const nextAccent = accent ?? current.accent
    let variant = current.variant

    if (style === 'Dark' || style === 'Light') {
      variant = style === 'Dark' ? 'dark' : 'light'
    } else if (style === 'Auto') {
      const hour = new Date().getHours()
      variant = hour >= 6 && hour < 18 ? 'light' : 'dark'
    }

    const themeName = `Zorin${nextAccent}-${variant === 'dark' ? 'Dark' : 'Light'}`

    iface.set_string('gtk-theme', themeName)
    iface.set_string('icon-theme', themeName)
    iface.set_string('color-scheme', variant === 'dark' ? 'prefer-dark' : 'default')

    const userTheme = lookupSettings('org.gnome.shell.extensions.user-theme')
    userTheme?.set_string('name', themeName)

    this._syncThemeButtons()
    this._toast(`Tema ${themeName} aplicado`)
  }

  /* ------------------------------------------------------------ Efeitos */

  _buildEffectsPage() {
    const page = this._newPage()
    const iface = lookupSettings('org.gnome.desktop.interface')

    const general = new Adw.PreferencesGroup({ title: 'Efeitos' })
    general.add(
      this._switchRow(iface, 'enable-animations', 'Habilitar animações',
        'Animações do GNOME Shell, das janelas e dos menus'),
    )
    page.add(general)

    const effects = new Adw.PreferencesGroup({
      title: 'Área de Trabalho Espacial',
      description: 'Extensões que o Zorin OS instala junto com o desktop.',
    })

    effects.add(
      this._extensionSwitchRow(
        SHELL_EXTENSIONS.jelly,
        'Modo Gelatina',
        'Efeito de encolher e esticar ao abrir e fechar janelas',
      ),
    )
    effects.add(
      this._extensionSwitchRow(
        SHELL_EXTENSIONS.cube,
        'Cubo da Área de Trabalho',
        'Alterna entre os espaços de trabalho em 3D',
      ),
    )
    effects.add(
      this._extensionSwitchRow(
        SHELL_EXTENSIONS.spatial,
        'Alternador de Janela Espacial',
        'Substitui Alt+Tab e Super+Tab por um alternador de janelas 3D',
      ),
    )

    page.add(effects)

    const note = new Adw.PreferencesGroup()
    note.add(
      new Adw.ActionRow({
        title: 'Modo Gelatina vem com este canal',
        subtitle: 'As outras duas extensões são do Zorin OS; se não estiverem instaladas, o interruptor fica desativado.',
        icon_name: 'dialog-information-symbolic',
      }),
    )
    page.add(note)

    return page
  }

  _extensionSwitchRow(uuid, title, subtitle) {
    const installed = extensionInstalled(uuid)
    const row = new Adw.SwitchRow({ title, subtitle })

    if (!installed) {
      row.subtitle = `${subtitle} — extensão não instalada`
      row.sensitive = false
      return row
    }

    row.active = extensionEnabled(uuid)
    row.connect('notify::active', () => {
      if (!setExtensionEnabled(uuid, row.active)) return
      this._toast(row.active ? `${title} ligado` : `${title} desligado`)
      if (row.active) {
        row.subtitle = `${subtitle} — ativo no próximo login`
      } else {
        row.subtitle = subtitle
      }
    })

    return row
  }

  /* ----------------------------------------------------- Área de trabalho */

  _buildDesktopPage() {
    const page = this._newPage()
    const background = lookupSettings('org.gnome.desktop.background')

    const backgroundGroup = new Adw.PreferencesGroup({ title: 'Fundo' })

    backgroundGroup.add(
      this._comboRow(
        background,
        'picture-options',
        'Ajustamento',
        'Como a imagem de fundo preenche a tela',
        ['zoom', 'centered', 'scaled', 'stretched', 'wallpaper', 'spanned'],
        ['Ampliado', 'Centralizado', 'Ajustado', 'Esticado', 'Lado a lado', 'Em todos os monitores'],
      ),
    )

    page.add(backgroundGroup)

    const iconsGroup = new Adw.PreferencesGroup({ title: 'Ícones' })
    const dingSchema = 'org.gnome.shell.extensions.ding'
    const ding = hasSchema(dingSchema) ? lookupSettings(dingSchema) : null

    if (!ding) {
      iconsGroup.add(
        new Adw.ActionRow({
          title: 'Ícones da área de trabalho',
          subtitle: 'Nenhuma extensão de ícones do desktop instalada neste sistema (o Zorin usa zorin-desktop-icons).',
          icon_name: 'dialog-information-symbolic',
        }),
      )
    } else {
      iconsGroup.add(
        this._switchRow(ding, 'show-home', 'Pasta pessoal', 'Mostra a pasta pessoal no desktop'),
      )
      iconsGroup.add(
        this._switchRow(ding, 'show-trash', 'Lixeira', 'Mostra a lixeira no desktop'),
      )
      iconsGroup.add(
        this._switchRow(ding, 'show-volumes', 'Volumes montados', 'Mostra discos e pen drives montados'),
      )
      iconsGroup.add(
        this._switchRow(ding, 'show-network-volumes', 'Servidores de rede', 'Mostra compartilhamentos de rede montados'),
      )
    }

    page.add(iconsGroup)

    return page
  }

  /* -------------------------------------------------------------- Janelas */

  _buildWindowsPage() {
    const page = this._newPage()
    const mutter = lookupSettings('org.gnome.mutter')
    const wm = lookupSettings('org.gnome.desktop.wm.preferences')

    const placement = new Adw.PreferencesGroup({ title: 'Posicionamento' })

    placement.add(
      this._switchRow(mutter, 'center-new-windows', 'Posicionamento de nova janela',
        'Centralizado — a janela abre no meio da tela em vez de no canto'),
    )

    placement.add(
      this._switchRow(mutter, 'attach-modal-dialogs', 'Anexar diálogos modais',
        'Diálogos modais ficam presos à janela pai e não podem ser movidos'),
    )

    page.add(placement)

    const titlebar = new Adw.PreferencesGroup({ title: 'Barras de título da janela' })

    titlebar.add(
      this._comboRow(
        wm,
        'button-layout',
        'Botões da barra de título',
        'Lado em que minimizar, maximizar e fechar aparecem',
        ['appmenu:minimize,maximize,close', 'close,minimize,maximize:appmenu'],
        ['Direita', 'Esquerda'],
      ),
    )

    titlebar.add(
      this._comboRow(
        wm,
        'action-double-click-titlebar',
        'Clique duplo',
        'O que um clique duplo na barra de título faz',
        ['toggle-maximize', 'maximize', 'minimize', 'menu', 'none'],
        ['Alternar maximizado', 'Maximizar', 'Minimizar', 'Abrir menu', 'Nada'],
      ),
    )

    titlebar.add(
      this._comboRow(
        wm,
        'action-middle-click-titlebar',
        'Clique do meio',
        'O que o clique do meio na barra de título faz',
        ['lower', 'minimize', 'none', 'menu'],
        ['Enviar para trás', 'Minimizar', 'Nada', 'Abrir menu'],
      ),
    )

    page.add(titlebar)

    return page
  }

  /* ------------------------------------------------------------ Interface */

  _buildInterfacePage() {
    const page = this._newPage()
    const iface = lookupSettings('org.gnome.desktop.interface')
    const sound = lookupSettings('org.gnome.desktop.sound')

    const general = new Adw.PreferencesGroup({ title: 'Interface' })

    general.add(
      this._switchRow(iface, 'enable-hot-corners', 'Cantos quentes',
        'Levar o mouse ao canto superior esquerdo abre a visão geral'),
    )

    general.add(
      this._spinRow(iface, 'text-scaling-factor', 'Escala do texto',
        'Multiplicador aplicado a todas as fontes (1.0 = 100%)', 0.75, 2.0, 0.05),
    )

    general.add(
      this._entryRow(iface, 'cursor-theme', 'Tema do cursor',
        'Nome de um tema de cursor instalado, ex.: Adwaita'),
    )

    page.add(general)

    const feedback = new Adw.PreferencesGroup({ title: 'Sons' })

    feedback.add(
      this._switchRow(sound, 'event-sounds', 'Sons de eventos',
        'Bipes de alerta, notificações e erros'),
    )
    feedback.add(
      this._switchRow(sound, 'input-feedback-sounds', 'Sons de digitação',
        'Cliques ao digitar em campos de texto'),
    )

    page.add(feedback)

    return page
  }

  /* --------------------------------------------------------------- Fontes */

  _buildFontsPage() {
    const page = this._newPage()
    const iface = lookupSettings('org.gnome.desktop.interface')
    const wm = lookupSettings('org.gnome.desktop.wm.preferences')

    const group = new Adw.PreferencesGroup({
      title: 'Fontes',
      description: 'Inter 10 e JetBrains Mono 10 são os padrões do Zorin OS 18.',
    })

    group.add(this._fontRow(iface, 'font-name', 'Interface', 'Texto de menus, botões e janelas'))
    group.add(this._fontRow(iface, 'document-font-name', 'Documentos', 'Texto padrão de documentos'))
    group.add(this._fontRow(iface, 'monospace-font-name', 'Monoespaçada', 'Terminal e editores de código'))
    group.add(this._fontRow(wm, 'titlebar-font', 'Barra de título', 'Título das janelas'))

    page.add(group)

    return page
  }

  _fontRow(settings, key, title, subtitle) {
    if (!settings) return new Adw.ActionRow({ title, subtitle, sensitive: false })

    const row = new Adw.ActionRow({ title, subtitle })
    const [family, size] = splitFont(settings.get_string(key))

    if (!Gtk.FontDialogButton) {
      // GTK < 4.10: entrada de texto com "Família Tamanho", aplicada ao sair.
      const entry = new Gtk.Entry({
        text: settings.get_string(key),
        valign: Gtk.Align.CENTER,
        width_chars: 18,
      })
      entry.connect('activate', () => settings.set_string(key, entry.text))
      entry.connect('focus-out-event', () => {
        settings.set_string(key, entry.text)
        return false
      })
      row.add_suffix(entry)
      row.activatable_widget = entry
      return row
    }

    const button = new Gtk.FontDialogButton({
      valign: Gtk.Align.CENTER,
      dialog: new Gtk.FontDialog(),
      font_desc: Pango.FontDescription.from_string(`${family} ${size}`),
    })

    button.connect('notify::font-desc', () => {
      const desc = button.font_desc
      const next = `${desc.get_family()} ${Math.round(desc.get_size() / Pango.SCALE)}`
      settings.set_string(key, next)
    })

    row.add_suffix(button)
    row.activatable_widget = button

    return row
  }

  /* ------------------------------------------------------------- widgets */

  _switchRow(settings, key, title, subtitle) {
    if (!settings) return new Adw.ActionRow({ title, subtitle, sensitive: false })

    const row = new Adw.SwitchRow({ title, subtitle })
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT)

    return row
  }

  _comboRow(settings, key, title, subtitle, values, labels) {
    if (!settings) return new Adw.ActionRow({ title, subtitle, sensitive: false })

    const row = new Adw.ComboRow({
      title,
      subtitle,
      model: Gtk.StringList.new(labels),
    })

    const current = settings.get_string(key)
    const index = values.indexOf(current)
    if (index >= 0) row.selected = index

    row.connect('notify::selected', () => {
      const value = values[row.selected]
      if (value !== undefined) settings.set_string(key, value)
    })

    return row
  }

  _spinRow(settings, key, title, subtitle, min, max, step) {
    if (!settings) return new Adw.ActionRow({ title, subtitle, sensitive: false })

    const row = new Adw.ActionRow({ title, subtitle })
    const spin = new Gtk.SpinButton({
      adjustment: new Gtk.Adjustment({
        lower: min,
        upper: max,
        step_increment: step,
        value: settings.get_double(key),
      }),
      digits: 2,
      valign: Gtk.Align.CENTER,
    })

    spin.connect('value-changed', () => settings.set_double(key, spin.get_value()))
    settings.connect(`changed::${key}`, () => {
      if (Math.abs(spin.get_value() - settings.get_double(key)) > 0.001)
        spin.set_value(settings.get_double(key))
    })

    row.add_suffix(spin)
    row.activatable_widget = spin

    return row
  }

  _entryRow(settings, key, title, subtitle) {
    if (!settings) return new Adw.ActionRow({ title, subtitle, sensitive: false })

    const row = new Adw.EntryRow({ title })
    row.text = settings.get_string(key)
    row.tooltip_text = subtitle
    row.connect('changed', () => settings.set_string(key, row.text))

    return row
  }

  _toast(message) {
    const root = this.get_root()
    if (root?.add_toast)
      root.add_toast(new Adw.Toast({ title: message, timeout: 2 }))
  }
  },
)

function splitFont(value) {
  const text = value?.trim() || 'Inter 10'
  const match = text.match(/^(.*?)\s+([\d.]+)$/)

  if (!match) return [text, 10]

  return [match[1], Number(match[2])]
}
