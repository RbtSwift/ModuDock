/*
 * Pad2PS Dock (Beta) — Módulo 12: leitor de feeds RSS/Atom.
 *
 * Baixa os feeds assinados, extrai manchetes com um parser leve de RSS/Atom e
 * lista no popover com contador de não lidos. O clique abre a matéria no
 * navegador padrão.
 */

import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import St from 'gi://St'

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { BaseModule, makeTextLabel,
  layout,
} from './baseModule.js'
import { formatError, http } from './httpClient.js'

const MAX_ITEMS_PER_FEED = 15

/** Parser de RSS 2.0 e Atom com regex: sem dependências, tolerante a lixo. */
function parseFeed(xml) {
  const items = []
  const blocks = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? xml.match(/<entry\b[\s\S]*?<\/entry>/gi) ?? []

  const pick = (block, tag) => {
    const match = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i'))
    if (!match) return ''
    return decodeEntities(match[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' ').trim())
  }

  for (const block of blocks) {
    const linkMatch = block.match(/<link[^>]*href="([^"]+)"/i)
    const link = linkMatch ? linkMatch[1] : pick(block, 'link')
    const title = pick(block, 'title')
    if (!title) continue

    items.push({
      title,
      link,
      date: pick(block, 'pubDate') || pick(block, 'updated') || pick(block, 'published'),
      summary: (pick(block, 'description') || pick(block, 'summary') || '').slice(0, 220),
    })
  }

  const feedTitle =
    xml.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/<[^>]+>/g, '').trim() ?? ''

  return { items, feedTitle }
}

function decodeEntities(text) {
  return text
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&apos;', "'")
    .replaceAll('&nbsp;', ' ')
}

function shortDate(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export class RssReaderModule extends BaseModule {
  static get moduleId() {
    return 'rss'
  }

  enable() {
    this._items = []
    this._feedFilter = ''

    this._buildButton()
    this._buildMenu()
    this.attachButton(this._button)

    this._restartTimer()
    this._settings.connectObject(
      'changed::rss-refresh-minutes',
      () => this._restartTimer(),
      'changed::rss-feeds',
      () => this._restartTimer(),
      this,
    )
  }

  _restartTimer() {
    this.stopTimers()
    const minutes = this._settings.get_int('rss-refresh-minutes')
    this.runInterval(minutes * 60, () => this._refresh())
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

    this._filterItem = new PopupMenu.PopupSubMenuMenuItem('Todos os feeds', true)
    this._filterItem.icon.icon_name = 'view-list-symbolic'
    menu.addMenuItem(this._filterItem)

    this._scroll = new St.ScrollView({
      hscrollbar_policy: St.PolicyType.NEVER,
      vscrollbar_policy: St.PolicyType.AUTOMATIC,
    })
    this._scroll.set_style('max-height: 320px;')

    this._listBox = layout({ vertical: true, x_expand: true })
    this._scroll.set_child(this._listBox)

    const scrollItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    scrollItem.add_child(this._scroll)
    menu.addMenuItem(scrollItem)

    menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem())

    const actions = layout({ x_expand: true, spacing: 6 })

    const refreshButton = new St.Button({
      style_class: 'button',
      child: makeTextLabel({ text: 'Atualizar' }),
      x_expand: true,
      can_focus: true,
    })
    refreshButton.connect('clicked', () => this._refresh())
    actions.add_child(refreshButton)

    const readButton = new St.Button({
      style_class: 'button',
      child: makeTextLabel({ text: 'Marcar tudo como lido' }),
      x_expand: true,
      can_focus: true,
    })
    readButton.connect('clicked', () => {
      this._settings.set_strv('rss-read', this._items.map((item) => item.id))
      this._render()
    })
    actions.add_child(readButton)

    const actionsItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    actionsItem.add_child(actions)
    menu.addMenuItem(actionsItem)
  }

  /* -------------------------------------------------------------- dados */

  get _feeds() {
    return this._settings.get_strv('rss-feeds').filter((url) => /^https?:\/\//.test(url))
  }

  async _refresh() {
    const feeds = this._feeds
    if (feeds.length === 0) {
      this._items = []
      this._render()
      return
    }

    const items = []
    const errors = []

    for (const url of feeds) {
      const result = await this.attempt(async () => {
        const text = await http.fetchText(url, { ttl: 600 })
        return parseFeed(text)
      })

      if (!result.ok) {
        errors.push(`${new URL(url).host}: ${formatError(result.error)}`)
        continue
      }

      const { items: feedItems, feedTitle } = result.value
      const host = feedTitle || new URL(url).host

      for (const item of feedItems.slice(0, MAX_ITEMS_PER_FEED)) {
        items.push({
          ...item,
          feed: host,
          feedUrl: url,
          id: GLib.compute_checksum_for_string(GLib.ChecksumType.SHA1, item.link || item.title),
        })
      }
    }

    this._items = items
    this._errors = errors
    this._buildFilterMenu()
    this._render()
  }

  _buildFilterMenu() {
    this._filterItem.menu.removeAll()

    const feeds = [...new Set(this._items.map((item) => item.feed))]

    const allItem = new PopupMenu.PopupMenuItem('Todos os feeds')
    if (!this._feedFilter) allItem.setOrnament(PopupMenu.Ornament.CHECK)
    allItem.connect('activate', () => {
      this._feedFilter = ''
      this._filterItem.label.text = 'Todos os feeds'
      this._buildFilterMenu()
      this._render()
    })
    this._filterItem.menu.addMenuItem(allItem)

    for (const feed of feeds) {
      const item = new PopupMenu.PopupMenuItem(feed)
      if (this._feedFilter === feed) item.setOrnament(PopupMenu.Ornament.CHECK)
      item.connect('activate', () => {
        this._feedFilter = feed
        this._filterItem.label.text = feed
        this._buildFilterMenu()
        this._render()
      })
      this._filterItem.menu.addMenuItem(item)
    }
  }

  /* ------------------------------------------------------------- render */

  _render() {
    const read = new Set(this._settings.get_strv('rss-read'))
    const visible = this._items.filter(
      (item) => !this._feedFilter || item.feed === this._feedFilter,
    )
    const unread = visible.filter((item) => !read.has(item.id)).length

    this._badge.text = unread > 0 ? String(unread) : ''
    this._badge.visible = unread > 0
    this._button.opacity = unread > 0 ? 255 : 190

    this._listBox.destroy_all_children()

    if (visible.length === 0) {
      this._listBox.add_child(
        makeTextLabel({
          text:
            this._errors?.length > 0
              ? `Erro: ${this._errors.join(' · ')}`
              : 'Nenhuma manchete. Adicione feeds em Preferências → Módulos Extras → RSS.',
          dim: true,
          wrap: true,
        }),
      )
      return
    }

    for (const item of visible.slice(0, 40)) {
      this._listBox.add_child(this._buildRow(item, read.has(item.id)))
    }
  }

  _buildRow(item, isRead) {
    const row = new PopupMenu.PopupBaseMenuItem({ reactive: true })
    const box = layout({ vertical: true, x_expand: true, spacing: 2 })
    box.style = 'max-width: 330px;'

    const title = makeTextLabel({ text: item.title, wrap: true, heading: !isRead })
    title.style = 'max-width: 320px;'
    box.add_child(title)

    const meta = makeTextLabel({
      text: `${item.feed}${item.date ? ` · ${shortDate(item.date)}` : ''}`,
      dim: true,
    })
    box.add_child(meta)

    if (item.summary) {
      const summary = makeTextLabel({ text: item.summary, dim: true, wrap: true })
      summary.style = 'max-width: 320px;'
      box.add_child(summary)
    }

    row.add_child(box)
    row.opacity = isRead ? 165 : 255

    row.connect('activate', () => {
      if (!item.link) return
      const read = new Set(this._settings.get_strv('rss-read'))
      read.add(item.id)
      this._settings.set_strv('rss-read', [...read])
      Gio.AppInfo.launch_default_for_uri(item.link, null)
      this._render()
    })

    return row
  }

  onMenuOpen() {
    if (this._items.length === 0) this._refresh()
    else this._render()
  }
}
