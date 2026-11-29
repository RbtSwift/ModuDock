/*
 * Pad2PS Dock (Beta) — Módulo 3: seletor rápido de emojis.
 *
 * Busca por palavras em pt-BR, abas por categoria e grade de 8 colunas. O botão
 * da barra é um `.panel-button`; cada emoji é um St.Button com `.button` (alvo
 * de clique nativo, com hover do tema) e o popover é um PopupMenu normal.
 */

import Clutter from 'gi://Clutter'
import Pango from 'gi://Pango'
import St from 'gi://St'

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { BaseModule, makeTextLabel,
  layout,
} from './baseModule.js'

const COLUMNS = 8
const MAX_RECENT = 24

/* [emoji, palavras-chave em pt-BR] */
const CATEGORIES = [
  {
    id: 'faces',
    label: 'Carinhas',
    items: [
      ['😀', 'feliz sorriso alegre'],
      ['😃', 'feliz animado'],
      ['😄', 'feliz rindo'],
      ['😁', 'sorriso dentes'],
      ['😆', 'rindo muito'],
      ['😅', 'nervoso suor'],
      ['😂', 'chorando de rir'],
      ['🤣', 'rindo demais'],
      ['🙂', 'sorriso leve'],
      ['😉', 'piscada'],
      ['😊', 'feliz tímido'],
      ['😍', 'amor apaixonado'],
      ['😘', 'beijo'],
      ['😎', 'óculos estiloso'],
      ['🤔', 'pensando dúvida'],
      ['😴', 'dormindo sono'],
      ['😢', 'triste choro'],
      ['😭', 'chorando muito'],
      ['😡', 'raiva bravo'],
      ['🤯', 'mente explodindo'],
      ['🥳', 'festa comemorar'],
      ['🤗', 'abraço'],
      ['😬', 'constrangido'],
      ['🤒', 'doente febre'],
      ['🥺', 'pidão'],
      ['😇', 'anjo inocente'],
      ['🤩', 'estrelas impressionado'],
      ['😱', 'grito susto'],
    ],
  },
  {
    id: 'people',
    label: 'Gestos & Pessoas',
    items: [
      ['👍', 'joinha curtir positivo'],
      ['👎', 'negativo não'],
      ['👏', 'palmas aplauso'],
      ['🙌', 'mãos para cima'],
      ['🙏', 'obrigado por favor'],
      ['🤝', 'aperto de mão acordo'],
      ['✌️', 'paz vitória'],
      ['🤞', 'dedos cruzados sorte'],
      ['👌', 'ok perfeito'],
      ['🤙', 'ligar'],
      ['💪', 'força músculo'],
      ['👋', 'tchau oi'],
      ['🫡', 'continência'],
      ['🤷', 'não sei'],
      ['🧑‍💻', 'programador trabalho'],
      ['👨‍🍳', 'cozinheiro'],
      ['🧠', 'cérebro ideia'],
      ['👀', 'olhos olhando'],
    ],
  },
  {
    id: 'nature',
    label: 'Animais & Natureza',
    items: [
      ['🔥', 'fogo quente'],
      ['💧', 'água gota'],
      ['🌊', 'onda mar'],
      ['☀️', 'sol dia'],
      ['🌙', 'lua noite'],
      ['⭐', 'estrela'],
      ['🌈', 'arco-íris'],
      ['❄️', 'frio neve'],
      ['🌱', 'planta broto'],
      ['🌳', 'árvore'],
      ['🌸', 'flor'],
      ['🌻', 'girassol'],
      ['🐶', 'cachorro'],
      ['🐱', 'gato'],
      ['🐺', 'lobo'],
      ['🦊', 'raposa'],
      ['🐸', 'sapo'],
      ['🦋', 'borboleta'],
      ['🐧', 'pinguim'],
      ['🦅', 'água'],
      ['🐟', 'peixe'],
    ],
  },
  {
    id: 'food',
    label: 'Comidas',
    items: [
      ['☕', 'café xícara'],
      ['🍵', 'chá'],
      ['🍺', 'cerveja'],
      ['🍷', 'vinho'],
      ['🍕', 'pizza'],
      ['🍔', 'hambúrguer'],
      ['🍟', 'batata frita'],
      ['🌮', 'taco'],
      ['🍣', 'sushi'],
      ['🍫', 'chocolate'],
      ['🍰', 'bolo doce'],
      ['🍎', 'maçã fruta'],
      ['🍌', 'banana'],
      ['🥑', 'abacate'],
      ['🥦', 'brócolis saudável'],
      ['🍞', 'pão'],
    ],
  },
  {
    id: 'objects',
    label: 'Objetos & Símbolos',
    items: [
      ['💡', 'ideia lâmpada'],
      ['📌', 'fixar alfinete'],
      ['📎', 'clipe anexo'],
      ['🔗', 'link corrente'],
      ['📝', 'nota escrever'],
      ['📅', 'calendário data'],
      ['⏰', 'alarme relógio'],
      ['🔔', 'sino notificação'],
      ['🔒', 'cadeado seguro'],
      ['🔑', 'chave'],
      ['💻', 'computador laptop'],
      ['📱', 'celular'],
      ['🖥️', 'monitor'],
      ['⌨️', 'teclado'],
      ['🖱️', 'mouse'],
      ['🎧', 'fone música'],
      ['🎵', 'música nota'],
      ['📷', 'câmera foto'],
      ['🗑️', 'lixeira apagar'],
      ['✅', 'certo check'],
      ['❌', 'errado xis'],
      ['⚠️', 'atenção aviso'],
      ['❤️', 'coração amor'],
      ['💙', 'coração azul'],
      ['💚', 'coração verde'],
      ['💜', 'coração roxo'],
      ['🖤', 'coração preto'],
      ['✨', 'brilho mágica'],
      ['🎉', 'festa comemoração'],
      ['🚀', 'foguete lançar'],
      ['🐧', 'linux'],
      ['⚙️', 'engrenagem configuração'],
    ],
  },
  {
    id: 'flags',
    label: 'Bandeiras',
    items: [
      ['🇧🇷', 'brasil'],
      ['🇺🇸', 'estados unidos eua'],
      ['🇵🇹', 'portugal'],
      ['🇦🇷', 'argentina'],
      ['🇪🇸', 'espanha'],
      ['🇫🇷', 'frança'],
      ['🇩🇪', 'alemanha'],
      ['🇮🇹', 'itália'],
      ['🇯🇵', 'japão'],
      ['🇬🇧', 'reino unido inglaterra'],
      ['🇨🇦', 'canadá'],
      ['🇲🇽', 'méxico'],
    ],
  },
]

const ALL_EMOJIS = CATEGORIES.flatMap((category) =>
  category.items.map(([emoji, keywords]) => ({ emoji, keywords, category: category.id })),
)

export class EmojiPickerModule extends BaseModule {
  static get moduleId() {
    return 'emoji'
  }

  enable() {
    this._activeCategory = 'recent'
    this._query = ''

    this._buildButton()
    this._buildMenu()
    this.attachButton(this._button)
  }

  /* --------------------------------------------------------------- barra */

  _buildButton() {
    const label = makeTextLabel({ text: '😊' })
    this._button = this.makePanelButton(label)
    this._button.connect('clicked', () => this._menu.toggle())
  }

  _buildMenu() {
    const { menu, manager } = this.makeMenu(this._button, { width: 340 })
    this._menu = menu
    this._menuManager = manager

    const searchItem = new PopupMenu.PopupBaseMenuItem({ reactive: true, can_focus: false })
    this._searchEntry = new St.Entry({
      hint_text: 'Buscar emoji (feliz, fogo, coração…)',
      style_class: 'pad2ps-module-entry',
      can_focus: true,
      x_expand: true,
    })
    this._searchEntry.clutter_text.connect('text-changed', () => {
      this._query = this._searchEntry.get_text().trim().toLowerCase()
      this._render()
    })
    searchItem.add_child(this._searchEntry)
    menu.addMenuItem(searchItem)

    this._tabsBox = layout({
      spacing: 4,
      x_expand: true,
      style: 'padding: 2px 4px;',
    })
    const tabsItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    tabsItem.add_child(this._tabsBox)
    menu.addMenuItem(tabsItem)

    this._gridScroll = new St.ScrollView({
      hscrollbar_policy: St.PolicyType.NEVER,
      vscrollbar_policy: St.PolicyType.AUTOMATIC,
    })
    this._gridScroll.set_style('max-height: 300px;')

    this._grid = layout({ vertical: true, x_expand: true, spacing: 2 })
    this._gridScroll.set_child(this._grid)
    this._gridItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    this._gridItem.add_child(this._gridScroll)
    menu.addMenuItem(this._gridItem)

    this._feedback = makeTextLabel({ text: '', dim: true })
    this._feedback.visible = false
    this._feedbackItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    this._feedbackItem.add_child(this._feedback)
    menu.addMenuItem(this._feedbackItem)

    this._buildTabs()
  }

  _buildTabs() {
    this._tabsBox.destroy_all_children()
    this._tabButtons = new Map()

    const tabs = [{ id: 'recent', label: 'Recentes' }, ...CATEGORIES]

    for (const tab of tabs) {
      const button = new St.Button({
        style_class: 'button',
        child: makeTextLabel({ text: tab.label }),
        can_focus: true,
      })
      button.connect('clicked', () => {
        this._activeCategory = tab.id
        this._render()
      })
      this._tabButtons.set(tab.id, button)
      this._tabsBox.add_child(button)
    }
  }

  _updateTabs() {
    for (const [id, button] of this._tabButtons) {
      const active = id === this._activeCategory
      button.set_style(active ? 'font-weight: bold;' : null)
      button.opacity = active ? 255 : 170
    }
  }

  /* -------------------------------------------------------------- grade */

  _currentEmojis() {
    if (this._query) {
      return ALL_EMOJIS.filter(
        (item) =>
          item.keywords.includes(this._query) ||
          item.emoji === this._query ||
          item.keywords.split(' ').some((word) => word.startsWith(this._query)),
      )
    }

    if (this._activeCategory === 'recent') {
      const recent = this._settings.get_strv('emoji-recent')
      return recent
        .map((emoji) => ALL_EMOJIS.find((item) => item.emoji === emoji))
        .filter(Boolean)
    }

    const category = CATEGORIES.find((entry) => entry.id === this._activeCategory)
    return (category?.items ?? []).map(([emoji, keywords]) => ({ emoji, keywords }))
  }

  _render() {
    this._updateTabs()
    this._grid.destroy_all_children()

    const items = this._currentEmojis()

    if (items.length === 0) {
      this._grid.add_child(
        makeTextLabel({ text: 'Nenhum emoji encontrado.', dim: true, wrap: true }),
      )
      return
    }

    // 8 colunas fixas: uma linha (BoxLayout) por grupo de 8 emojis.
    for (let start = 0; start < items.length; start += COLUMNS) {
      const row = layout({ x_expand: true, spacing: 2 })
      row.x_align = Clutter.ActorAlign.FILL

      for (const item of items.slice(start, start + COLUMNS)) {
        const button = new St.Button({
          style_class: 'button',
          child: makeTextLabel({ text: item.emoji }),
          can_focus: true,
          x_expand: true,
        })
        button.connect('clicked', () => this._choose(item.emoji))
        row.add_child(button)
      }

      this._grid.add_child(row)
    }
  }

  _choose(emoji) {
    this.copyToClipboard(emoji)

    const recent = this._settings.get_strv('emoji-recent').filter((value) => value !== emoji)
    recent.unshift(emoji)
    this._settings.set_strv('emoji-recent', recent.slice(0, MAX_RECENT))

    this._feedback.text = 'Copiado!'
    this._feedback.visible = true
    this.runOnce(900, () => {
      this._feedback.visible = false
      this._menu.close()
    })
  }

  onMenuOpen() {
    this._feedback.visible = false
    this._render()
  }
}
