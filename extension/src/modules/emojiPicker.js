/*
 * Pad2PS Dock (Beta Zorin) — Módulo 3: seletor rápido de emojis.
 *
 * Catálogo em pt-BR vindo do Emojibase (emojibase-data, arquivo compact.json).
 * O download é assíncrono (Soup 3.0, pela sessão compartilhada de httpClient.js)
 * e o resultado fica em ~/.cache/pad2ps-dock-beta-zorin/emojis-pt.json: o popover abre
 * na hora com o cache e um download em segundo plano renova a lista quando ela
 * tem mais de sete dias (ou quando o botão de atualizar é clicado).
 *
 * Layout: a grade usa células de tamanho fixo em 8 colunas. Era esse o defeito
 * da versão anterior — St.Button com `x_expand` dentro de uma linha mais larga
 * que o popover encolhia os botões e cortava os glifos até sobrar um pontinho.
 * Nada de estilo próprio: `.button` do tema para as células e as abas, e
 * PopupMenu nativo para o popover.
 */

import Clutter from 'gi://Clutter'
import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import Pango from 'gi://Pango'
import St from 'gi://St'

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { BaseModule, makeTextLabel,
  layout,
} from './baseModule.js'
import { http, formatError } from './httpClient.js'

const SOURCE_URL = 'https://cdn.jsdelivr.net/npm/emojibase-data@latest/pt/compact.json'
const CACHE_DIR = GLib.build_filenamev([GLib.get_user_cache_dir(), 'pad2ps-dock-beta-zorin'])
const CACHE_PATH = GLib.build_filenamev([CACHE_DIR, 'emojis-pt.json'])

const MAX_CACHE_AGE_SECONDS = 7 * 24 * 60 * 60
const MIN_EMOJI_COUNT = 200

const MENU_WIDTH = 344
const COLUMNS = 8
const CELL_SIZE = 34
const CELL_GAP = 3
const MAX_RECENT = 24
const MAX_SEARCH_RESULTS = 400
const LONG_PRESS_MS = 550

/* Grupos oficiais do Unicode usados pelo Emojibase. O grupo 2 (componentes de
 * tom de pele) não é uma categoria e fica de fora. */
const GROUPS = [
  { id: 0, label: 'Carinhas e Emoção', tab: 'Carinhas' },
  { id: 1, label: 'Pessoas e Corpo', tab: 'Pessoas' },
  { id: 3, label: 'Animais e Natureza', tab: 'Animais' },
  { id: 4, label: 'Comidas e Bebidas', tab: 'Comidas' },
  { id: 5, label: 'Viagens e Lugares', tab: 'Viagens' },
  { id: 6, label: 'Atividades', tab: 'Atividades' },
  { id: 7, label: 'Objetos', tab: 'Objetos' },
  { id: 8, label: 'Símbolos', tab: 'Símbolos' },
  { id: 9, label: 'Bandeiras', tab: 'Bandeiras' },
]

/* Lista de emergência: só entra em cena quando o primeiro acesso acontece
 * totalmente offline (sem cache e sem rede). O formato é o do compact.json. */
const FALLBACK = [
  { group: 0, unicode: '😀', label: 'rosto risonho', tags: ['feliz', 'sorriso', 'alegre'] },
  { group: 0, unicode: '😂', label: 'rosto chorando de rir', tags: ['rindo', 'risada', 'lol'] },
  { group: 0, unicode: '😊', label: 'rosto sorridente com olhos sorridentes', tags: ['feliz', 'tímido'] },
  { group: 0, unicode: '😍', label: 'rosto com olhos de coração', tags: ['amor', 'apaixonado'] },
  { group: 0, unicode: '😎', label: 'rosto com óculos escuros', tags: ['estiloso', 'sol'] },
  { group: 0, unicode: '🤔', label: 'rosto pensativo', tags: ['pensando', 'dúvida'] },
  { group: 0, unicode: '😢', label: 'rosto chorando', tags: ['triste', 'choro'] },
  { group: 0, unicode: '😡', label: 'rosto furioso', tags: ['raiva', 'bravo'] },
  { group: 0, unicode: '🥳', label: 'rosto comemorando', tags: ['festa', 'aniversário'] },
  { group: 1, unicode: '👍', label: 'polegar para cima', tags: ['joinha', 'curtir', 'positivo'] },
  { group: 1, unicode: '👎', label: 'polegar para baixo', tags: ['negativo', 'não'] },
  { group: 1, unicode: '👏', label: 'mãos aplaudindo', tags: ['palmas', 'aplauso'] },
  { group: 1, unicode: '🙏', label: 'mãos juntas', tags: ['obrigado', 'por favor', 'oração'] },
  { group: 1, unicode: '🤝', label: 'aperto de mão', tags: ['acordo', 'parceria'] },
  { group: 1, unicode: '💪', label: 'bíceps flexionado', tags: ['força', 'músculo'] },
  { group: 1, unicode: '👋', label: 'mão acenando', tags: ['oi', 'olá', 'tchau'] },
  { group: 1, unicode: '👀', label: 'olhos', tags: ['olhando', 'ver'] },
  { group: 3, unicode: '🔥', label: 'fogo', tags: ['quente', 'chama'] },
  { group: 3, unicode: '💧', label: 'gota', tags: ['água'] },
  { group: 3, unicode: '🌊', label: 'onda', tags: ['mar', 'água'] },
  { group: 3, unicode: '☀️', label: 'sol', tags: ['dia', 'claro'] },
  { group: 3, unicode: '🌙', label: 'lua crescente', tags: ['noite'] },
  { group: 3, unicode: '🌈', label: 'arco-íris', tags: ['chuva', 'colorido'] },
  { group: 3, unicode: '🌱', label: 'muda de planta', tags: ['broto', 'natureza'] },
  { group: 3, unicode: '🌻', label: 'girassol', tags: ['flor'] },
  { group: 3, unicode: '🐶', label: 'rosto de cachorro', tags: ['cão', 'pet'] },
  { group: 3, unicode: '🐱', label: 'rosto de gato', tags: ['gato', 'pet'] },
  { group: 3, unicode: '🦊', label: 'rosto de raposa', tags: ['animal'] },
  { group: 4, unicode: '☕', label: 'bebida quente', tags: ['café', 'xícara'] },
  { group: 4, unicode: '🍺', label: 'caneca de cerveja', tags: ['cerveja', 'bar'] },
  { group: 4, unicode: '🍕', label: 'fatia de pizza', tags: ['pizza', 'comida'] },
  { group: 4, unicode: '🍔', label: 'hambúrguer', tags: ['lanche'] },
  { group: 4, unicode: '🍣', label: 'sushi', tags: ['japonês'] },
  { group: 4, unicode: '🍰', label: 'fatia de bolo', tags: ['doce', 'aniversário'] },
  { group: 4, unicode: '🍎', label: 'maçã vermelha', tags: ['fruta'] },
  { group: 5, unicode: '🚀', label: 'foguete', tags: ['lançar', 'espaço'] },
  { group: 5, unicode: '✈️', label: 'avião', tags: ['viagem', 'voo'] },
  { group: 5, unicode: '🚗', label: 'carro', tags: ['automóvel'] },
  { group: 5, unicode: '🏠', label: 'casa', tags: ['lar'] },
  { group: 6, unicode: '⚽', label: 'bola de futebol', tags: ['esporte', 'jogo'] },
  { group: 6, unicode: '🎮', label: 'controle de videogame', tags: ['jogo', 'games'] },
  { group: 6, unicode: '🎉', label: 'cone de festa', tags: ['comemoração', 'festa'] },
  { group: 7, unicode: '💡', label: 'lâmpada', tags: ['ideia'] },
  { group: 7, unicode: '📌', label: 'tachinha', tags: ['fixar', 'alfinete'] },
  { group: 7, unicode: '📝', label: 'memorando', tags: ['nota', 'escrever'] },
  { group: 7, unicode: '🔔', label: 'sino', tags: ['notificação'] },
  { group: 7, unicode: '🔒', label: 'cadeado', tags: ['seguro', 'bloqueado'] },
  { group: 7, unicode: '💻', label: 'notebook', tags: ['computador', 'laptop'] },
  { group: 7, unicode: '🎧', label: 'fone de ouvido', tags: ['música', 'áudio'] },
  { group: 7, unicode: '📷', label: 'câmera', tags: ['foto'] },
  { group: 8, unicode: '✅', label: 'marca de seleção', tags: ['certo', 'check', 'ok'] },
  { group: 8, unicode: '❌', label: 'marca de cruz', tags: ['errado', 'xis'] },
  { group: 8, unicode: '⚠️', label: 'aviso', tags: ['atenção'] },
  { group: 8, unicode: '❤️', label: 'coração vermelho', tags: ['amor'] },
  { group: 8, unicode: '✨', label: 'brilhos', tags: ['mágica', 'brilho'] },
  { group: 8, unicode: '⚙️', label: 'engrenagem', tags: ['configuração', 'ajustes'] },
  { group: 9, unicode: '🇧🇷', label: 'bandeira do Brasil', tags: ['brasil'] },
  { group: 9, unicode: '🇺🇸', label: 'bandeira dos Estados Unidos', tags: ['eua'] },
  { group: 9, unicode: '🇵🇹', label: 'bandeira de Portugal', tags: ['portugal'] },
  { group: 9, unicode: '🇦🇷', label: 'bandeira da Argentina', tags: ['argentina'] },
  { group: 9, unicode: '🇪🇸', label: 'bandeira da Espanha', tags: ['espanha'] },
  { group: 9, unicode: '🇫🇷', label: 'bandeira da França', tags: ['frança'] },
  { group: 9, unicode: '🇩🇪', label: 'bandeira da Alemanha', tags: ['alemanha'] },
  { group: 9, unicode: '🇮🇹', label: 'bandeira da Itália', tags: ['itália'] },
  { group: 9, unicode: '🇯🇵', label: 'bandeira do Japão', tags: ['japão'] },
  { group: 9, unicode: '🇬🇧', label: 'bandeira do Reino Unido', tags: ['inglaterra'] },
]

/* --------------------------------------------------------------- utilidades */

/** Minúsculas e sem acento: "coração" e "coracao" acham o mesmo emoji. */
function normalize(text) {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
}

/**
 * Converte o compact.json do Emojibase na lista usada pelo módulo.
 * Ignora itens sem `group` e o grupo 2 (componentes de tom de pele).
 */
function parseEmojis(raw) {
  if (!Array.isArray(raw)) throw new Error('Formato inesperado do Emojibase.')

  const known = new Set(GROUPS.map((group) => group.id))
  const items = []

  for (const entry of raw) {
    if (!entry || typeof entry.unicode !== 'string' || !entry.unicode) continue

    const group = Number(entry.group)
    if (!Number.isInteger(group) || group === 2 || !known.has(group)) continue

    const label = String(entry.label ?? '').trim()
    const tags = Array.isArray(entry.tags) ? entry.tags.map((tag) => String(tag)) : []
    const skins = Array.isArray(entry.skins)
      ? entry.skins
        .filter((skin) => typeof skin?.unicode === 'string' && skin.unicode)
        .map((skin) => ({ unicode: skin.unicode, label: String(skin.label ?? '') }))
      : []

    items.push({
      unicode: entry.unicode,
      label,
      group,
      skins,
      search: normalize(`${label} ${tags.join(' ')}`),
    })
  }

  if (items.length < MIN_EMOJI_COUNT)
    throw new Error('A lista recebida do Emojibase está incompleta.')

  return items
}

function makeSizedLabel(text, points, { dim = false, ellipsize = false } = {}) {
  const label = new St.Label({ text })

  const attributes = new Pango.AttrList()
  attributes.insert(Pango.attr_size_new(Math.round(points * Pango.SCALE)))
  label.clutter_text.attributes = attributes

  if (dim) label.opacity = 178
  if (ellipsize) label.clutter_text.ellipsize = Pango.EllipsizeMode.END

  return label
}

function relativeAge(seconds) {
  if (seconds === null || seconds === undefined) return null
  if (seconds < 3600) return 'atualizado agora'

  const days = Math.floor(seconds / 86400)
  if (days < 1) return 'atualizado hoje'
  if (days === 1) return 'atualizado ontem'
  if (days < 30) return `atualizado há ${days} dias`

  const months = Math.floor(days / 30)
  return `atualizado há ${months} ${months === 1 ? 'mês' : 'meses'}`
}

/* ------------------------------------------------------------------ módulo */

export class EmojiPickerModule extends BaseModule {
  static get moduleId() {
    return 'emoji'
  }

  enable() {
    this._alive = true
    this._activeCategory = 'recent'
    this._query = ''
    this._items = []
    this._byGroup = new Map()
    this._byUnicode = new Map()
    this._dataSource = ''
    this._cacheAge = null
    this._refreshing = false
    this._lastError = null
    this._lastCount = 0
    this._pressTimeout = 0
    this._suppressClick = false

    this._buildButton()
    this._buildMenu()
    this.attachButton(this._button)

    this._bootstrap()
  }

  destroy() {
    this._alive = false
    super.destroy()
  }

  /* --------------------------------------------------------------- barra */

  _buildButton() {
    const label = makeTextLabel({ text: '😊' })
    this._button = this.makePanelButton(label)
    this._button.connect('clicked', () => this._menu.toggle())
  }

  _buildMenu() {
    const { menu, manager } = this.makeMenu(this._button, { width: MENU_WIDTH })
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
      this._query = this._searchEntry.get_text().trim()
      this._hideTones()
      this._render()
    })
    searchItem.add_child(this._searchEntry)
    menu.addMenuItem(searchItem)

    this._tabsBox = layout({
      vertical: true,
      spacing: 3,
      x_expand: true,
    })
    const tabsItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    tabsItem.add_child(this._tabsBox)
    menu.addMenuItem(tabsItem)

    this._gridScroll = new St.ScrollView({
      hscrollbar_policy: St.PolicyType.NEVER,
      vscrollbar_policy: St.PolicyType.AUTOMATIC,
      x_expand: true,
      style: 'max-height: 272px;',
    })

    this._grid = layout({ vertical: true, spacing: CELL_GAP })
    this._grid.x_align = Clutter.ActorAlign.CENTER
    this._gridScroll.set_child(this._grid)

    this._gridItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    this._gridItem.add_child(this._gridScroll)
    menu.addMenuItem(this._gridItem)

    // Faixa de tons de pele: aparece só quando o emoji escolhido tem variações.
    this._toneBox = layout({ vertical: true, spacing: 6, style: 'padding: 2px 0;' })
    this._toneTitle = makeSizedLabel('Tom de pele', 9, { dim: true })
    this._toneRow = layout({ spacing: 4 })
    this._toneBox.add_child(this._toneTitle)
    this._toneBox.add_child(this._toneRow)

    this._toneItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    this._toneItem.add_child(this._toneBox)
    this._toneItem.visible = false
    menu.addMenuItem(this._toneItem)

    this._footerBox = layout({ spacing: 6, x_expand: true })
    this._footerLabel = makeSizedLabel('', 9, { dim: true, ellipsize: true })
    this._footerLabel.x_expand = true
    this._footerLabel.y_align = Clutter.ActorAlign.CENTER
    this._footerLabel.set_style('max-width: 244px;')

    this._refreshButton = new St.Button({
      style_class: 'icon-button',
      accessible_name: 'Atualizar lista de emojis',
      can_focus: true,
      y_align: Clutter.ActorAlign.CENTER,
      child: this.makeIcon('view-refresh-symbolic', { size: 13 }),
    })
    this._refreshButton.connect('clicked', () => this._refresh())

    this._footerBox.add_child(this._footerLabel)
    this._footerBox.add_child(this._refreshButton)

    this._footerItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    this._footerItem.add_child(this._footerBox)
    menu.addMenuItem(this._footerItem)

    this._buildTabs()
  }

  _buildTabs() {
    this._tabsBox.destroy_all_children()
    this._tabButtons = new Map()

    const tabs = [{ id: 'recent', label: 'Recentes' }]
      .concat(GROUPS.map((group) => ({ id: String(group.id), label: group.tab })))

    const perRow = 5
    let row = null

    tabs.forEach((tab, index) => {
      if (index % perRow === 0) {
        row = layout({ spacing: 2, x_align: Clutter.ActorAlign.CENTER })
        this._tabsBox.add_child(row)
      }

      // Largura natural: "Atividades" e "Bandeiras" não caberiam num botão
      // fixo de 59 px e sairiam cortadas.
      const label = makeSizedLabel(tab.label, 9)
      label.x_align = Clutter.ActorAlign.CENTER
      label.y_align = Clutter.ActorAlign.CENTER

      const button = new St.Button({
        style_class: 'button',
        child: label,
        can_focus: true,
        height: 26,
        style: 'padding: 0 2px; min-width: 0; min-height: 0; border-radius: 8px;',
      })
      button.connect('clicked', () => this._selectTab(tab.id))

      this._tabButtons.set(tab.id, { button, label })
      row.add_child(button)
    })
  }

  _selectTab(id) {
    this._activeCategory = id
    this._hideTones()

    if (this._searchEntry.get_text())
      this._searchEntry.set_text('')
    else
      this._render()
  }

  _updateTabs() {
    for (const [id, { button, label }] of this._tabButtons) {
      const active = id === this._activeCategory

      const attributes = new Pango.AttrList()
      attributes.insert(Pango.attr_size_new(9 * Pango.SCALE))
      if (active) attributes.insert(Pango.attr_weight_new(Pango.Weight.BOLD))
      label.clutter_text.attributes = attributes

      button.opacity = active ? 255 : 150
    }
  }

  /* -------------------------------------------------------------- grade */

  _currentEntries() {
    if (this._query) {
      const words = normalize(this._query).split(/\s+/).filter(Boolean)
      if (!words.length) return []

      const results = []
      for (const item of this._items) {
        if (!words.every((word) => item.search.includes(word))) continue
        results.push({ unicode: item.unicode, item })
        if (results.length >= MAX_SEARCH_RESULTS) break
      }
      return results
    }

    if (this._activeCategory === 'recent') {
      return this._settings.get_strv('emoji-recent')
        .map((unicode) => {
          const item = this._byUnicode.get(unicode)
          return item ? { unicode, item } : null
        })
        .filter(Boolean)
    }

    const items = this._byGroup.get(Number(this._activeCategory)) ?? []
    return items.map((item) => ({ unicode: item.unicode, item }))
  }

  _render() {
    this._updateTabs()
    this._hideTones()
    this._grid.destroy_all_children()

    let entries = this._currentEntries()
    if (this._query) entries = entries.slice(0, MAX_SEARCH_RESULTS)

    if (entries.length === 0) {
      const message = this._query
        ? 'Nenhum emoji encontrado.'
        : this._items.length
          ? 'Nenhum emoji nesta categoria.'
          : 'Carregando emojis em português…'
      const empty = layout({
        x_expand: true,
        x_align: Clutter.ActorAlign.CENTER,
        style: 'padding: 12px 0;',
      })
      empty.add_child(makeSizedLabel(message, 10, { dim: true }))
      this._grid.add_child(empty)

      this._lastCount = 0
      this._updateFooter(0)
      return
    }

    for (let start = 0; start < entries.length; start += COLUMNS) {
      const slice = entries.slice(start, start + COLUMNS)
      const row = layout({ spacing: CELL_GAP })
      row.x_align = Clutter.ActorAlign.CENTER

      for (const entry of slice) row.add_child(this._makeCell(entry))

      // Células vazias mantêm as colunas alinhadas na última linha.
      for (let pad = slice.length; pad < COLUMNS; pad++) {
        row.add_child(new St.Widget({ width: CELL_SIZE, height: CELL_SIZE }))
      }

      this._grid.add_child(row)
    }

    this._lastCount = entries.length
    this._updateFooter(entries.length)
  }

  _makeCell({ unicode, item }) {
    const label = makeSizedLabel(unicode, 18)
    label.x_align = Clutter.ActorAlign.CENTER
    label.y_align = Clutter.ActorAlign.CENTER

    const button = new St.Button({
      style_class: 'button',
      child: label,
      can_focus: true,
      reactive: true,
      width: CELL_SIZE,
      height: CELL_SIZE,
      style: 'padding: 0; min-width: 0; min-height: 0; border-radius: 8px;',
    })

    button.connect('clicked', () => {
      if (this._suppressClick) {
        this._suppressClick = false
        return
      }
      this._choose(unicode, item)
    })

    if (item.skins.length) {
      button.connect('button-press-event', (_actor, event) => {
        if (event.get_button() === 3) {
          this._cancelPress()
          this._showTones(item)
          return Clutter.EVENT_STOP
        }

        if (event.get_button() === 1) {
          this._cancelPress()
          this._suppressClick = false
          this._pressTimeout = this.runOnce(LONG_PRESS_MS, () => {
            this._pressTimeout = 0
            this._suppressClick = true
            this._showTones(item)
          })
        }

        return Clutter.EVENT_PROPAGATE
      })

      button.connect('button-release-event', () => {
        this._cancelPress()
        return Clutter.EVENT_PROPAGATE
      })
    }

    return button
  }

  /* ---------------------------------------------------------- tom de pele */

  _showTones(item) {
    this._toneTitle.text = `Tom de pele · ${item.label}`
    this._toneRow.destroy_all_children()

    const tones = [{ unicode: item.unicode, label: 'Tom padrão' }]
      .concat(item.skins.map((skin) => ({
        unicode: skin.unicode,
        label: skin.label.includes(': ') ? skin.label.split(': ').pop() : skin.label,
      })))

    for (const tone of tones) {
      const button = new St.Button({
        style_class: 'button',
        accessible_name: tone.label,
        child: makeSizedLabel(tone.unicode, 15),
        can_focus: true,
        width: 36,
        height: 30,
        style: 'padding: 0; min-width: 0; min-height: 0; border-radius: 8px;',
      })
      button.connect('clicked', () => this._choose(tone.unicode, item))
      this._toneRow.add_child(button)
    }

    this._toneItem.visible = true
  }

  _hideTones() {
    if (!this._toneItem) return
    this._toneItem.visible = false
    this._toneRow.destroy_all_children()
  }

  _cancelPress() {
    if (!this._pressTimeout) return
    GLib.source_remove(this._pressTimeout)
    this._timeouts.delete(this._pressTimeout)
    this._pressTimeout = 0
  }

  _choose(unicode, item) {
    this.copyToClipboard(unicode)

    const recent = this._settings.get_strv('emoji-recent').filter((value) => value !== unicode)
    recent.unshift(unicode)
    this._settings.set_strv('emoji-recent', recent.slice(0, MAX_RECENT))

    this._hideTones()
    this._suppressClick = false
    this._menu.close()
  }

  /* ------------------------------------------------------------- rodapé */

  _categoryLabel(id) {
    if (id === 'recent') return 'Recentes'
    return GROUPS.find((group) => String(group.id) === id)?.label ?? null
  }

  _updateFooter(count = 0) {
    if (!this._alive || !this._footerLabel) return

    const parts = []

    if (this._refreshing) {
      parts.push('Atualizando lista de emojis…')
    } else if (!this._items.length) {
      parts.push('Carregando emojis…')
    } else {
      const category = this._query ? 'Busca' : this._categoryLabel(this._activeCategory)
      if (category) parts.push(category)
      parts.push(count === 1 ? '1 emoji' : `${count} emojis`)

      const age = relativeAge(this._cacheAge)
      parts.push(age ?? 'lista de emergência')

      if (this._query && count >= MAX_SEARCH_RESULTS) parts.push('refine a busca')
      if (this._lastError) parts.push('offline')
    }

    this._footerLabel.text = parts.join(' · ')
    this._refreshButton.opacity = this._refreshing ? 110 : 255
    this._refreshButton.reactive = !this._refreshing
  }

  /* ------------------------------------------------------------- dados */

  async _bootstrap() {
    try {
      const text = await this._readCache()
      if (!this._alive) return
      const items = text ? this._parse(text) : null

      if (items) {
        this._applyData(items, 'cache')
        this._cacheAge = this._cacheAgeSeconds()
        this._renderIfOpen()

        if (this._cacheAge === null || this._cacheAge > MAX_CACHE_AGE_SECONDS)
          this._refresh()

        return
      }
    } catch (error) {
      this._lastError = error?.message ?? String(error)
    }

    this._applyData(this._parse(FALLBACK) ?? [], 'fallback')
    this._renderIfOpen()
    this._refresh()
  }

  _parse(raw) {
    let data = raw
    if (typeof raw === 'string') {
      try {
        data = JSON.parse(raw)
      } catch {
        return null
      }
    }

    try {
      return parseEmojis(data)
    } catch {
      return null
    }
  }

  _readCache() {
    return new Promise((resolve) => {
      const file = Gio.File.new_for_path(CACHE_PATH)
      file.load_contents_async(null, (source, result) => {
        try {
          const [, contents] = source.load_contents_finish(result)
          resolve(new TextDecoder().decode(contents))
        } catch {
          resolve(null)
        }
      })
    })
  }

  _cacheAgeSeconds() {
    try {
      const file = Gio.File.new_for_path(CACHE_PATH)
      const info = file.query_info(
        Gio.FILE_ATTRIBUTE_TIME_MODIFIED,
        Gio.FileQueryInfoFlags.NONE,
        null,
      )
      const modified = info.get_attribute_uint64(Gio.FILE_ATTRIBUTE_TIME_MODIFIED)
      return Math.max(0, Math.floor(Date.now() / 1000) - modified)
    } catch {
      return null
    }
  }

  _writeCache(text) {
    try {
      GLib.mkdir_with_parents(CACHE_DIR, 0o755)
      if (!GLib.file_set_contents(CACHE_PATH, text))
        this._lastError = 'Não foi possível gravar o cache de emojis.'
    } catch (error) {
      this._lastError = error?.message ?? String(error)
    }
  }

  _applyData(items, source) {
    this._items = items
    this._byGroup = new Map(GROUPS.map((group) => [group.id, []]))
    this._byUnicode = new Map()

    for (const item of items) {
      this._byGroup.get(item.group)?.push(item)
      this._byUnicode.set(item.unicode, item)
      for (const skin of item.skins) {
        if (!this._byUnicode.has(skin.unicode))
          this._byUnicode.set(skin.unicode, item)
      }
    }

    this._dataSource = source
  }

  async _refresh() {
    if (this._refreshing || !this._alive) return

    this._refreshing = true
    this._lastError = null
    this._updateFooter(this._lastCount)

    try {
      const text = await http.fetchText(SOURCE_URL, {
        ttl: 0,
        cancellable: this.cancellable,
        headers: { Accept: 'application/json' },
      })

      const items = this._parse(text)
      if (!items)
        throw new Error('A lista recebida do Emojibase está incompleta.')

      this._applyData(items, 'fresh')
      this._writeCache(text)
      this._cacheAge = 0
    } catch (error) {
      this._lastError = formatError(error)
      if (this._items.length === 0)
        this._applyData(this._parse(FALLBACK) ?? [], 'fallback')
    } finally {
      this._refreshing = false
      if (this._alive) {
        this._updateFooter(this._lastCount)
        this._renderIfOpen()
      }
    }
  }

  _renderIfOpen() {
    if (!this._alive || !this._menu?.isOpen) return
    this._render()
  }

  /* ------------------------------------------------------------- hooks */

  onMenuOpen() {
    this._cancelPress()
    this._suppressClick = false
    this._hideTones()

    // A busca não sobrevive ao fechamento: reabrir sempre mostra a categoria
    // atual (ou os recentes), nunca um filtro antigo.
    this._query = ''
    if (this._searchEntry.get_text()) this._searchEntry.set_text('')

    // Sem nenhum recente, abrir direto em Carinhas é mais útil que uma aba vazia.
    if (this._activeCategory === 'recent' &&
        !this._query &&
        this._items.length &&
        this._settings.get_strv('emoji-recent').length === 0)
      this._activeCategory = String(GROUPS[0].id)

    this._render()
  }

  onMenuClose() {
    this._cancelPress()
    this._suppressClick = false
    this._hideTones()
  }
}
