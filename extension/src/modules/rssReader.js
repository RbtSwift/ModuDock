/*
 * Pad2PS Dock (Beta Zorin) — Módulo 12: leitor de feeds RSS/Atom.
 *
 * Reescrito sobre duas bases maduras (ambas GPL-3.0-or-later, a mesma licença
 * deste projeto):
 *
 *  - gnome-shell-extension-rss-feed, de todevelopers
 *    (https://github.com/todevelopers/gnome-shell-extension-rss-feed): parsers
 *    por tipo de feed, cache em disco por assinatura com estado de leitura
 *    preservado entre consultas, contador por feed e OPML;
 *  - gfeeds (https://gitlab.gnome.org/World/gfeeds): modelo de artigo
 *    normalizado, favoritos e descoberta do feed a partir do site.
 *
 * O que mudou na prática, em relação à versão anterior:
 *  - XML de verdade (tXml, MIT) no lugar de regex: RSS 2.0, RSS 1.0 (RDF),
 *    Atom e FeedBurner, com CDATA e namespaces;
 *  - charset lido dos bytes, não só do cabeçalho;
 *  - manchetes guardadas em cache: o popover abre preenchido e continua útil
 *    sem rede;
 *  - lidos e favoritos persistem por artigo, por feed;
 *  - pastas e nomes vindos de OPML, importação/exportação pela área de
 *    transferência (o Shell não tem seletor de arquivos);
 *  - gerenciamento das assinaturas no próprio popover.
 */

import Clutter from 'gi://Clutter'
import Gio from 'gi://Gio'
import St from 'gi://St'

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { BaseModule, makeTextLabel, layout } from './baseModule.js'
import { formatError, http } from './httpClient.js'
import {
  buildOpml,
  decodeFeedBytes,
  describeParseFailure,
  discoverFeedUrl,
  feedDisplayTitle,
  normalizeUrl,
  parseFeed,
  parseOpml,
} from './rssParsers.js'
import { RssStore, mergeArticles } from './rssStore.js'

const MAX_ROWS = 60
const MAX_TITLE = 44
const MAX_BADGE = 99

function shorten(text, limit = MAX_TITLE) {
  const value = String(text ?? '')
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value
}

function relativeTime(ts) {
  if (!ts) return ''

  const diff = Date.now() - ts
  if (diff < 60_000) return 'agora'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} min`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} h`
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} d`

  return new Date(ts).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
}

function clockTime(ts) {
  if (!ts) return ''
  return new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
}

export class RssReaderModule extends BaseModule {
  static get moduleId() {
    return 'rss'
  }

  enable() {
    this._store = new RssStore()
    this._state = { feeds: {}, items: {} }
    this._stateLoaded = false
    this._refreshing = false
    this._destroyed = false
    this._errors = []
    this._lastUpdated = 0
    this._query = ''
    this._filter = { kind: 'all', value: '' }
    this._filterLabel = 'Todas as manchetes'
    this._status = { text: 'Carregando o cache…', icon: 'view-refresh-symbolic' }
    this._legacyRead = new Set(this._settings.get_strv('rss-read'))
    this._legacyPending = this._legacyRead.size > 0

    this._sources = this._readSources()

    this._buildButton()
    this._buildMenu()
    this.attachButton(this._button)

    this._restartTimer()

    this._settings.connectObject(
      'changed::rss-refresh-minutes', () => this._restartTimer(),
      'changed::rss-feeds', () => {
        this._sources = this._readSources()
        this._pruneState()
        this._render()
        this._refresh({ force: true })
      },
      this,
    )

    this._network = Gio.NetworkMonitor.get_default()
    this._network.connectObject('network-changed', (_monitor, available) => {
      if (available) this._refresh()
    }, this)

    this._store.read().then((state) => {
      if (this._destroyed) return

      this._state = state
      this._stateLoaded = true
      this._lastUpdated = Math.max(0, ...Object.values(state.feeds).map((record) => record.lastFetch || 0))
      this._render()
      this._refresh()
    })
  }

  destroy() {
    this._destroyed = true
    this._network?.disconnectObject(this)
    this._settings.disconnectObject(this)
    this._store?.flush(this._state)
    super.destroy()
  }

  onMenuOpen() {
    this._render()
  }

  /* --------------------------------------------------------------- barra */

  _buildButton() {
    const box = this.makePanelBox({ spacing: 4 })
    this._icon = this.makeIcon('application-rss+xml-symbolic')
    this._badge = makeTextLabel({ text: '' })
    this._badge.visible = false

    box.add_child(this._icon)
    box.add_child(this._badge)

    this._button = this.makePanelButton(box)
    this._button.connect('clicked', () => this._menu.toggle())
  }

  _buildMenu() {
    const { menu, manager } = this.makeMenu(this._button, { width: 380 })
    this._menu = menu
    this._menuManager = manager

    const searchItem = new PopupMenu.PopupBaseMenuItem({ reactive: true, can_focus: false })
    this._searchEntry = new St.Entry({
      hint_text: 'Buscar manchetes…',
      can_focus: true,
      x_expand: true,
    })
    this._searchEntry.clutter_text.connect('text-changed', () => {
      this._query = this._searchEntry.get_text().trim().toLowerCase()
      this._renderList()
    })
    searchItem.add_child(this._searchEntry)
    menu.addMenuItem(searchItem)

    this._filterItem = new PopupMenu.PopupSubMenuMenuItem(this._filterLabel, true)
    this._filterItem.icon.icon_name = 'view-list-symbolic'
    menu.addMenuItem(this._filterItem)

    this._scroll = new St.ScrollView({
      hscrollbar_policy: St.PolicyType.NEVER,
      vscrollbar_policy: St.PolicyType.AUTOMATIC,
      style_class: 'vfade',
    })
    this._scroll.set_style('max-height: 340px;')

    this._listBox = layout({ vertical: true, x_expand: true })
    this._scroll.set_child(this._listBox)

    const scrollItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    scrollItem.add_child(this._scroll)
    menu.addMenuItem(scrollItem)

    menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem())

    menu.addMenuItem(this._buildAddRow())

    const actions = layout({ x_expand: true, spacing: 6 })

    const refreshButton = new St.Button({
      style_class: 'button',
      child: makeTextLabel({ text: 'Atualizar' }),
      x_expand: true,
      can_focus: true,
    })
    refreshButton.connect('clicked', () => this._refresh({ force: true }))
    actions.add_child(refreshButton)

    const readButton = new St.Button({
      style_class: 'button',
      child: makeTextLabel({ text: 'Marcar tudo como lido' }),
      x_expand: true,
      can_focus: true,
    })
    readButton.connect('clicked', () => this._markAllRead())
    actions.add_child(readButton)

    const actionsItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    actionsItem.add_child(actions)
    menu.addMenuItem(actionsItem)

    this._opmlItem = new PopupMenu.PopupSubMenuMenuItem('OPML', true)
    this._opmlItem.icon.icon_name = 'document-save-symbolic'

    const importItem = new PopupMenu.PopupImageMenuItem('Importar da área de transferência', 'edit-paste-symbolic')
    importItem.connect('activate', () => this._importOpml())
    this._opmlItem.menu.addMenuItem(importItem)

    const exportItem = new PopupMenu.PopupImageMenuItem('Copiar assinaturas (OPML)', 'edit-copy-symbolic')
    exportItem.connect('activate', () => this._exportOpml())
    this._opmlItem.menu.addMenuItem(exportItem)
    menu.addMenuItem(this._opmlItem)

    this._manageItem = new PopupMenu.PopupSubMenuMenuItem('Assinaturas', true)
    this._manageItem.icon.icon_name = 'emblem-system-symbolic'
    menu.addMenuItem(this._manageItem)

    const statusItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    const statusRow = layout({ x_expand: true, spacing: 6 })
    this._statusIcon = new St.Icon({
      icon_name: this._status.icon,
      icon_size: 12,
      y_align: Clutter.ActorAlign.CENTER,
    })
    this._statusLabel = makeTextLabel({ text: this._status.text, dim: true, wrap: true })
    this._statusLabel.x_expand = true
    this._statusLabel.style = 'font-size: 0.85em;'
    statusRow.add_child(this._statusIcon)
    statusRow.add_child(this._statusLabel)
    statusItem.add_child(statusRow)
    menu.addMenuItem(statusItem)
  }

  _buildAddRow() {
    const row = layout({ x_expand: true, spacing: 6 })

    this._addEntry = new St.Entry({
      hint_text: 'URL do feed ou do site',
      style_class: 'pad2ps-module-entry',
      x_expand: true,
      can_focus: true,
    })
    this._addEntry.clutter_text.connect('activate', () => this._addFeed())
    row.add_child(this._addEntry)

    const button = new St.Button({
      style_class: 'icon-button',
      child: this.makeIcon('list-add-symbolic', { size: 16 }),
      can_focus: true,
    })
    button.connect('clicked', () => this._addFeed())
    row.add_child(button)

    const item = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    item.add_child(row)
    return item
  }

  /* -------------------------------------------------------------- fontes */

  /** Linha de `rss-feeds`: `URL`, `URL|Nome` ou `URL|Nome|Pasta`. */
  _parseSourceLine(line) {
    const parts = String(line ?? '').split('|').map((part) => part.trim())
    const url = normalizeUrl(parts[0])
    if (!url || !/^https?:\/\//i.test(url)) return null

    return { url, title: parts[1] ?? '', folder: parts[2] ?? '' }
  }

  _readSources() {
    const sources = []
    const seen = new Set()

    for (const line of this._settings.get_strv('rss-feeds')) {
      const source = this._parseSourceLine(line)
      if (!source || seen.has(source.url)) continue
      seen.add(source.url)
      sources.push(source)
    }

    return sources
  }

  /** Assinaturas removidas não podem continuar ocupando o cache. */
  _pruneState() {
    const urls = new Set(this._sources.map((source) => source.url))
    let changed = false

    for (const url of Object.keys(this._state.items)) {
      if (urls.has(url)) continue
      delete this._state.items[url]
      delete this._state.feeds[url]
      changed = true
    }

    if (changed) this._writeState()
    if (this._filter.kind === 'feed' && !urls.has(this._filter.value)) this._resetFilter()
  }

  _feedTitle(source) {
    return feedDisplayTitle(source, this._state.feeds[source.url]?.title ?? '')
  }

  _unreadOf(url) {
    return (this._state.items[url] ?? []).filter((item) => !item.read).length
  }

  _unreadTotal() {
    return this._sources.reduce((total, source) => total + this._unreadOf(source.url), 0)
  }

  _writeState() {
    if (!this._stateLoaded || this._destroyed) return
    this._store.write(this._state)
  }

  /* ------------------------------------------------------------ consulta */

  async _refresh({ force = false } = {}) {
    if (!this._stateLoaded || this._refreshing || this._destroyed) return

    this._sources = this._readSources()

    if (this._sources.length === 0) {
      this._status = { text: 'Nenhum feed assinado ainda.', icon: 'application-rss+xml-symbolic' }
      this._render()
      return
    }

    if (!this._network.network_available) {
      this._status = {
        text: 'Sem conexão — mostrando o que já está no cache.',
        icon: 'network-offline-symbolic',
      }
      this._render()
      return
    }

    this._refreshing = true
    this._status = { text: 'Atualizando feeds…', icon: 'view-refresh-symbolic' }
    this._renderStatus()

    const errors = []

    await Promise.all(this._sources.map(async (source) => {
      try {
        await this._fetchSource(source, { force })
      } catch (error) {
        const message = formatError(error)
        errors.push(`${shorten(this._feedTitle(source), 28)}: ${message}`)
        this._state.feeds[source.url] = {
          ...(this._state.feeds[source.url] ?? {}),
          error: message,
        }
      }
    }))

    if (this._destroyed) return

    this._refreshing = false
    this._errors = errors
    this._lastUpdated = Date.now()
    this._writeState()
    this._clearLegacyRead(errors.length === 0)
    this._render()
  }

  async _fetchSource(source, { force = false } = {}) {
    const record = this._state.feeds[source.url] ?? {}

    // O feed muda pouco entre consultas: ETag/Last-Modified evitam baixar de
    // novo o mesmo corpo; o botão Atualizar ignora os dois.
    const headers = {}
    if (!force && record.etag) headers['If-None-Match'] = record.etag
    if (!force && record.lastModified) headers['If-Modified-Since'] = record.lastModified
    if (force) headers['Cache-Control'] = 'no-cache'

    const response = await http.fetchDocument(source.url, {
      headers,
      cancellable: this.cancellable,
    })

    if (response.status === 304) {
      this._state.feeds[source.url] = { ...record, error: null, lastFetch: Date.now() }
      return
    }

    if (response.status < 200 || response.status >= 300)
      throw new Error(this._httpError(response.status))

    const text = decodeFeedBytes(response.bytes ?? new Uint8Array(), response.header('content-type') ?? '')

    if (/^\s*(<!doctype html|<html)/i.test(text)) {
      const discovered = discoverFeedUrl(text, source.url)
      throw new Error(discovered
        ? `é uma página; o feed fica em ${discovered}`
        : 'o endereço devolveu uma página, não um feed')
    }

    let parsed
    try {
      parsed = parseFeed(text, source.url)
    } catch (error) {
      throw new Error(describeParseFailure(text) || error.message)
    }

    const maxItems = this._settings.get_int('rss-max-items')
    const items = mergeArticles(this._state.items[source.url] ?? [], parsed.items, maxItems)
    this._applyLegacyRead(items)

    this._state.items[source.url] = items
    this._state.feeds[source.url] = {
      title: parsed.title || record.title || '',
      etag: response.header('etag') ?? '',
      lastModified: response.header('last-modified') ?? '',
      lastFetch: Date.now(),
      error: null,
    }
  }

  _httpError(status) {
    if (status === 401 || status === 403) return `acesso negado (HTTP ${status})`
    if (status === 404 || status === 410) return `feed não encontrado (HTTP ${status})`
    if (status === 429) return 'muitas consultas ao servidor (HTTP 429)'
    if (status >= 500) return `servidor indisponível (HTTP ${status})`
    return `resposta inesperada do servidor (HTTP ${status})`
  }

  /* --------------------------------------------------- estado de leitura */

  /**
   * O mesmo artigo pode aparecer em dois feeds: marcar um marca os dois.
   */
  _setRead(item, read) {
    for (const url of Object.keys(this._state.items)) {
      for (const candidate of this._state.items[url]) {
        if (candidate.id === item.id) candidate.read = read
      }
    }
  }

  _toggleStar(item) {
    const value = !item.starred
    for (const url of Object.keys(this._state.items)) {
      for (const candidate of this._state.items[url]) {
        if (candidate.id === item.id) candidate.starred = value
      }
    }

    this._writeState()
    this._redrawSoon()
  }

  _markAllRead() {
    for (const url of Object.keys(this._state.items)) {
      for (const item of this._state.items[url]) item.read = true
    }

    this._writeState()
    this._render()
  }

  _applyLegacyRead(items) {
    if (this._legacyRead.size === 0) return

    for (const item of items) {
      if (!this._legacyRead.has(item.id)) continue
      item.read = true
      this._legacyRead.delete(item.id)
    }
  }

  /**
   * `rss-read` era a lista de ids lidos da versão anterior; depois da primeira
   * consulta o estado vive no cache e a chave pode ser esvaziada.
   */
  _clearLegacyRead(refreshSucceeded) {
    if (!this._legacyPending) return
    if (this._legacyRead.size > 0 && !refreshSucceeded) return

    this._legacyPending = false
    this._settings.set_strv('rss-read', [])
  }

  /* ------------------------------------------------------- assinaturas */

  async _addFeed() {
    const input = this._addEntry.get_text().trim()
    if (!input) return

    const url = normalizeUrl(input)
    if (!/^https?:\/\//i.test(url)) {
      this.notify('Pad2PS Dock (Beta Zorin)', 'Endereço inválido: use http:// ou https://.')
      return
    }

    if (this._sources.some((source) => source.url === url)) {
      this.notify('Pad2PS Dock (Beta Zorin)', 'Esse feed já está assinado.')
      this._addEntry.set_text('')
      return
    }

    this._status = { text: 'Verificando o endereço…', icon: 'view-refresh-symbolic' }
    this._renderStatus()

    const result = await this.attempt(async () => {
      const response = await http.fetchDocument(url, { cancellable: this.cancellable })
      if (response.status < 200 || response.status >= 300) throw new Error(this._httpError(response.status))

      const text = decodeFeedBytes(response.bytes ?? new Uint8Array(), response.header('content-type') ?? '')

      if (/^\s*(<!doctype html|<html)/i.test(text)) {
        const discovered = discoverFeedUrl(text, url)
        if (!discovered) throw new Error('a página não anuncia nenhum feed RSS/Atom')
        return { url: discovered, discovered: true }
      }

      parseFeed(text, url)
      return { url, discovered: false }
    })

    if (this._destroyed) return

    if (!result.ok) {
      this.notify('Pad2PS Dock (Beta Zorin)', `Não foi possível assinar: ${formatError(result.error)}`)
      this._status = { text: 'Endereço não reconhecido como feed.', icon: 'dialog-warning-symbolic' }
      this._renderStatus()
      return
    }

    const { url: feedUrl, discovered } = result.value

    if (this._sources.some((source) => source.url === feedUrl)) {
      this.notify('Pad2PS Dock (Beta Zorin)', 'Esse feed já está assinado.')
      this._addEntry.set_text('')
      return
    }

    this._settings.set_strv('rss-feeds', [...this._settings.get_strv('rss-feeds'), feedUrl])
    this._addEntry.set_text('')
    this._sources = this._readSources()
    this._render()

    if (discovered) this.notify('Pad2PS Dock (Beta Zorin)', `Feed encontrado na página: ${feedUrl}`)

    this._refresh({ force: true })
  }

  _removeFeed(url) {
    const lines = this._settings.get_strv('rss-feeds').filter((line) => this._parseSourceLine(line)?.url !== url)

    this._settings.set_strv('rss-feeds', lines)
    delete this._state.items[url]
    delete this._state.feeds[url]
    this._sources = this._readSources()

    if (this._filter.kind === 'feed' && this._filter.value === url) this._resetFilter()

    this._writeState()
    this._render()
  }

  async _importOpml() {
    const text = await this.pasteFromClipboard()

    if (!text?.trim()) {
      this.notify('Pad2PS Dock (Beta Zorin)', 'A área de transferência está vazia.')
      return
    }

    const feeds = parseOpml(text)

    if (feeds.length === 0) {
      this.notify('Pad2PS Dock (Beta Zorin)', 'Nenhum feed encontrado no OPML copiado.')
      return
    }

    const existing = new Set(this._sources.map((source) => source.url))
    const lines = [...this._settings.get_strv('rss-feeds')]
    let added = 0

    for (const feed of feeds) {
      if (existing.has(feed.url)) continue
      existing.add(feed.url)

      const parts = [feed.url, feed.title.replaceAll('|', '·'), feed.folder.replaceAll('|', '·')]
      while (parts.length > 1 && !parts[parts.length - 1]) parts.pop()
      lines.push(parts.join('|'))
      added++
    }

    if (added === 0) {
      this.notify('Pad2PS Dock (Beta Zorin)', 'Todos os feeds desse OPML já estão assinados.')
      return
    }

    this._settings.set_strv('rss-feeds', lines)
    this._sources = this._readSources()
    this.notify('Pad2PS Dock (Beta Zorin)', `${added} feed(s) importado(s) do OPML.`)
    this._render()
    this._refresh({ force: true })
  }

  _exportOpml() {
    if (this._sources.length === 0) {
      this.notify('Pad2PS Dock (Beta Zorin)', 'Não há assinaturas para exportar.')
      return
    }

    const opml = buildOpml(this._sources.map((source) => ({
      url: source.url,
      title: this._feedTitle(source),
      folder: source.folder,
    })))

    if (this.copyToClipboard(opml))
      this.notify('Pad2PS Dock (Beta Zorin)', 'OPML das assinaturas copiado.')
  }

  /* -------------------------------------------------------------- filtros */

  _resetFilter() {
    this._filter = { kind: 'all', value: '' }
    this._filterLabel = 'Todas as manchetes'
    this._filterItem.label.text = this._filterLabel
  }

  _setFilter(kind, value, label) {
    this._filter = { kind, value }
    this._filterLabel = label
    this._filterItem.label.text = label
    this._buildFilterMenu()
    this._renderList()
  }

  _buildFilterMenu() {
    const menu = this._filterItem.menu
    menu.removeAll()

    const all = new PopupMenu.PopupMenuItem('Todas as manchetes')
    if (this._filter.kind === 'all') all.setOrnament(PopupMenu.Ornament.CHECK)
    all.connect('activate', () => this._setFilter('all', '', 'Todas as manchetes'))
    menu.addMenuItem(all)

    let starred = 0
    for (const url of Object.keys(this._state.items))
      starred += (this._state.items[url] ?? []).filter((item) => item.starred).length

    const favorites = new PopupMenu.PopupMenuItem(starred > 0 ? `Favoritas — ${starred}` : 'Favoritas')
    favorites.setOrnament(this._filter.kind === 'starred' ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE)
    favorites.connect('activate', () => this._setFilter('starred', '', 'Favoritas'))
    menu.addMenuItem(favorites)

    if (this._sources.length === 0) return

    menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem())

    const folders = [...new Set(this._sources.map((source) => source.folder).filter(Boolean))]
    for (const folder of folders) {
      const unread = this._sources
        .filter((source) => source.folder === folder)
        .reduce((total, source) => total + this._unreadOf(source.url), 0)

      const item = new PopupMenu.PopupMenuItem(`${shorten(folder, 30)}${unread ? ` — ${unread}` : ''}`)
      if (this._filter.kind === 'folder' && this._filter.value === folder)
        item.setOrnament(PopupMenu.Ornament.CHECK)
      item.connect('activate', () => this._setFilter('folder', folder, shorten(folder, 30)))
      menu.addMenuItem(item)
    }

    if (folders.length > 0) menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem())

    for (const source of this._sources) {
      const title = shorten(this._feedTitle(source), 32)
      const unread = this._unreadOf(source.url)
      const item = new PopupMenu.PopupMenuItem(`${title}${unread ? ` — ${unread}` : ''}`)

      if (this._filter.kind === 'feed' && this._filter.value === source.url)
        item.setOrnament(PopupMenu.Ornament.CHECK)

      item.connect('activate', () => this._setFilter('feed', source.url, title))
      menu.addMenuItem(item)
    }
  }

  _buildManageMenu() {
    const menu = this._manageItem.menu
    menu.removeAll()

    if (this._sources.length === 0) {
      const empty = new PopupMenu.PopupMenuItem('Nenhum feed assinado.', { reactive: false })
      menu.addMenuItem(empty)
      return
    }

    for (const source of this._sources) {
      const record = this._state.feeds[source.url] ?? {}
      const submenu = new PopupMenu.PopupSubMenuMenuItem(shorten(this._feedTitle(source), 34), true)
      submenu.icon.icon_name = 'application-rss+xml-symbolic'

      const urlLabel = makeTextLabel({ text: source.url, dim: true, wrap: true })
      urlLabel.style = 'max-width: 300px; font-size: 0.85em;'
      const urlItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
      urlItem.add_child(urlLabel)
      submenu.menu.addMenuItem(urlItem)

      if (record.error) {
        const errorLabel = makeTextLabel({ text: record.error, dim: true, wrap: true })
        errorLabel.style = 'max-width: 300px; font-size: 0.85em;'
        const errorItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
        errorItem.add_child(errorLabel)
        submenu.menu.addMenuItem(errorItem)
      }

      submenu.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem())

      const copyItem = new PopupMenu.PopupImageMenuItem('Copiar endereço do feed', 'edit-copy-symbolic')
      copyItem.connect('activate', () => {
        if (this.copyToClipboard(source.url))
          this.notify('Pad2PS Dock (Beta Zorin)', 'Endereço do feed copiado.')
      })
      submenu.menu.addMenuItem(copyItem)

      const removeItem = new PopupMenu.PopupImageMenuItem('Remover assinatura', 'user-trash-symbolic')
      removeItem.connect('activate', () => this._removeFeed(source.url))
      submenu.menu.addMenuItem(removeItem)

      menu.addMenuItem(submenu)
    }
  }

  /* ------------------------------------------------------------- render */

  _redrawSoon() {
    this.runOnce(0, () => {
      if (!this._destroyed) this._render()
    })
  }

  _render() {
    const unread = this._unreadTotal()

    this._badge.text = unread > 0 ? (unread > MAX_BADGE ? `${MAX_BADGE}+` : String(unread)) : ''
    this._badge.visible = unread > 0
    this._button.opacity = unread > 0 ? 255 : 190

    if (!this._filterItem.menu.isOpen) this._buildFilterMenu()
    if (!this._manageItem.menu.isOpen) this._buildManageMenu()

    this._renderStatus()
    if (this._menu?.isOpen) this._renderList()
  }

  _renderStatus() {
    let text = this._status?.text ?? ''
    let icon = this._status?.icon ?? 'view-refresh-symbolic'

    if (this._refreshing) {
      text = 'Atualizando feeds…'
    } else if (this._errors.length > 0) {
      text = `${this._errors.length} feed(s) com erro · ${this._errors[0]}`
      icon = 'dialog-warning-symbolic'
    } else if (this._sources.length > 0 && this._lastUpdated) {
      text = `Atualizado às ${clockTime(this._lastUpdated)}`
      icon = 'emblem-ok-symbolic'
    } else if (!text) {
      text = 'Sem atualização ainda'
    }

    if (this._statusLabel)
      this._statusLabel.text = text
    if (this._statusIcon)
      this._statusIcon.icon_name = icon
  }

  _visibleRows() {
    const rows = []

    for (const source of this._sources) {
      if (this._filter.kind === 'feed' && this._filter.value !== source.url) continue
      if (this._filter.kind === 'folder' && this._filter.value !== (source.folder || '')) continue

      for (const item of this._state.items[source.url] ?? []) {
        if (this._filter.kind === 'starred' && !item.starred) continue
        if (this._query && !`${item.title} ${item.summary}`.toLowerCase().includes(this._query)) continue
        rows.push({ item, source })
      }
    }

    return rows.sort((a, b) => (b.item.ts || 0) - (a.item.ts || 0))
  }

  _renderList() {
    if (!this._listBox) return

    this._listBox.destroy_all_children()

    if (!this._stateLoaded) {
      this._listBox.add_child(makeTextLabel({ text: 'Lendo o cache…', dim: true }))
      return
    }

    if (this._sources.length === 0) {
      this._listBox.add_child(makeTextLabel({
        text: 'Nenhum feed assinado. Cole um endereço abaixo ou importe um OPML.',
        dim: true,
        wrap: true,
      }))
      return
    }

    const rows = this._visibleRows()

    if (rows.length === 0) {
      this._listBox.add_child(makeTextLabel({
        text: this._query
          ? 'Nada encontrado para esta busca.'
          : this._filter.kind === 'starred'
            ? 'Nenhuma manchete favorita ainda.'
            : 'Nenhuma manchete por aqui ainda.',
        dim: true,
        wrap: true,
      }))
      return
    }

    for (const entry of rows.slice(0, MAX_ROWS))
      this._listBox.add_child(this._buildRow(entry))

    if (rows.length > MAX_ROWS) {
      this._listBox.add_child(makeTextLabel({
        text: `+${rows.length - MAX_ROWS} manchetes`,
        dim: true,
      }))
    }
  }

  _buildRow({ item, source }) {
    const row = new PopupMenu.PopupBaseMenuItem({ reactive: true })
    if (!item.read) row.setOrnament(PopupMenu.Ornament.DOT)

    const box = layout({ vertical: true, x_expand: true, spacing: 2 })
    box.style = 'max-width: 296px;'

    const title = makeTextLabel({ text: item.title, wrap: true, heading: !item.read })
    title.style = 'max-width: 292px;'
    box.add_child(title)

    const meta = makeTextLabel({
      text: [this._feedTitle(source), relativeTime(item.ts)].filter(Boolean).join(' · '),
      dim: true,
      ellipsize: true,
    })
    meta.style = 'max-width: 292px;'
    box.add_child(meta)

    if (item.summary) {
      const summary = makeTextLabel({ text: item.summary, dim: true, ellipsize: true })
      summary.style = 'max-width: 292px; font-size: 0.9em;'
      box.add_child(summary)
    }

    row.add_child(box)

    const actions = layout({ spacing: 2 })

    actions.add_child(this._iconButton(
      item.starred ? 'starred-symbolic' : 'non-starred-symbolic',
      () => this._toggleStar(item),
    ))

    actions.add_child(this._iconButton(
      item.read ? 'mail-unread-symbolic' : 'mail-read-symbolic',
      () => {
        this._setRead(item, !item.read)
        this._writeState()
        this._redrawSoon()
      },
    ))

    row.add_child(actions)

    row.connect('activate', () => {
      if (!item.link) return

      this._setRead(item, true)
      this._writeState()
      this._redrawSoon()

      try {
        Gio.AppInfo.launch_default_for_uri(item.link, null)
      } catch (error) {
        console.error(`Pad2PS Dock (Beta Zorin): não foi possível abrir ${item.link} — ${error}`)
        this.notify('Pad2PS Dock (Beta Zorin)', 'Não foi possível abrir a manchete no navegador.')
      }
    })

    return row
  }

  _iconButton(iconName, callback) {
    const button = new St.Button({
      style_class: 'icon-button',
      child: this.makeIcon(iconName, { size: 14 }),
      can_focus: true,
    })
    button.connect('clicked', () => callback())
    return button
  }

  /* -------------------------------------------------------------- timers */

  _restartTimer() {
    this.stopTimers()

    const minutes = this._settings.get_int('rss-refresh-minutes')
    this.runInterval(minutes * 60, () => this._refresh(), { immediate: false })
  }
}
