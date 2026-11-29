/*
 * Pad2PS Dock (Beta) — Módulo 11: rastreador de encomendas.
 *
 * 17TRACK API quando há chave; sem chave, cai no endpoint público compatível do
 * Linketrack. Lista com apelido, última movimentação, linha do tempo expansível
 * e exclusão. Tudo em popup nativo.
 */

import St from 'gi://St'

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { BaseModule, makeTextLabel,
  layout,
} from './baseModule.js'
import { formatError, http } from './httpClient.js'

const TRACK_URL = 'https://api.17track.net/track/v2.2/gettrackinfo'
const FALLBACK_URL = 'https://api.linketrack.com/track/json'

export class ParcelTrackerModule extends BaseModule {
  static get moduleId() {
    return 'parcels'
  }

  enable() {
    this._parcels = []
    this._updates = 0

    this._buildButton()
    this._buildMenu()
    this.attachButton(this._button)

    this._restartTimer()
    this._settings.connectObject(
      'changed::parcels-refresh-minutes',
      () => this._restartTimer(),
      'changed::parcels-list',
      () => this._refresh(),
      this,
    )
  }

  _restartTimer() {
    this.stopTimers()
    const minutes = this._settings.get_int('parcels-refresh-minutes')
    this.runInterval(minutes * 60, () => this._refresh())
  }

  /* --------------------------------------------------------------- barra */

  _buildButton() {
    const box = this.makePanelBox({ spacing: 4 })
    this._icon = this.makeIcon('package-x-generic-symbolic')
    this._badge = makeTextLabel({ text: '' })
    this._badge.visible = false
    box.add_child(this._icon)
    box.add_child(this._badge)

    this._button = this.makePanelButton(box)
    this._button.connect('clicked', () => this._menu.toggle())
  }

  _buildMenu() {
    const { menu, manager } = this.makeMenu(this._button, { width: 360 })
    this._menu = menu
    this._menuManager = manager

    const form = layout({ x_expand: true, spacing: 6 })
    this._codeEntry = new St.Entry({
      hint_text: 'Código (AA123456789BR)',
      style_class: 'pad2ps-module-entry',
      x_expand: true,
      can_focus: true,
    })
    this._nickEntry = new St.Entry({
      hint_text: 'Apelido',
      style_class: 'pad2ps-module-entry',
      can_focus: true,
      style: 'min-width: 110px;',
    })
    form.add_child(this._codeEntry)
    form.add_child(this._nickEntry)

    const addButton = new St.Button({
      style_class: 'icon-button',
      child: this.makeIcon('list-add-symbolic', { size: 16 }),
      can_focus: true,
    })
    addButton.connect('clicked', () => this._addParcel())
    form.add_child(addButton)

    const formItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    formItem.add_child(form)
    menu.addMenuItem(formItem)

    this._listSection = new PopupMenu.PopupMenuSection()
    menu.addMenuItem(this._listSection)

    const actions = layout({ x_expand: true, spacing: 6 })
    const refreshButton = new St.Button({
      style_class: 'button',
      child: makeTextLabel({ text: 'Atualizar' }),
      x_expand: true,
      can_focus: true,
    })
    refreshButton.connect('clicked', () => this._refresh())
    actions.add_child(refreshButton)

    const actionsItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    actionsItem.add_child(actions)
    menu.addMenuItem(actionsItem)
  }

  /* -------------------------------------------------------------- dados */

  get _entries() {
    return this._settings
      .get_strv('parcels-list')
      .map((entry) => {
        const [code, nick] = entry.split('|')
        return { code: code?.trim(), nick: (nick ?? '').trim() }
      })
      .filter((entry) => entry.code)
  }

  _addParcel() {
    const code = this._codeEntry.get_text().trim().toUpperCase()
    const nick = this._nickEntry.get_text().trim()
    if (!code) return

    const entries = this._entries.map((entry) => `${entry.code}|${entry.nick}`)
    if (entries.some((entry) => entry.startsWith(`${code}|`))) {
      this.notify('Pad2PS Dock (Beta)', 'Essa encomenda já está na lista.')
      return
    }

    entries.push(`${code}|${nick}`)
    this._settings.set_strv('parcels-list', entries)
    this._codeEntry.set_text('')
    this._nickEntry.set_text('')
    this._refresh()
  }

  _removeParcel(code) {
    const entries = this._entries
      .filter((entry) => entry.code !== code)
      .map((entry) => `${entry.code}|${entry.nick}`)
    this._settings.set_strv('parcels-list', entries)
    this._parcels = this._parcels.filter((parcel) => parcel.code !== code)
    this._render()
  }

  async _refresh() {
    const entries = this._entries
    if (entries.length === 0) {
      this._parcels = []
      this._render()
      return
    }

    const apiKey = this._settings.get_string('parcels-api-key')
    const parcels = []

    for (const entry of entries) {
      const result = await this.attempt(() =>
        apiKey ? this._fetch17Track(entry.code, apiKey) : this._fetchFallback(entry.code),
      )

      parcels.push({
        ...entry,
        status: result.ok ? result.value.status : `Erro: ${formatError(result.error)}`,
        events: result.ok ? result.value.events : [],
      })
    }

    this._parcels = parcels
    this._updates = parcels.filter((parcel) => parcel.events.length > 0).length
    this._render()
  }

  async _fetch17Track(code, apiKey) {
    const data = await http.fetchJson(TRACK_URL, {
      method: 'POST',
      headers: { '17token': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: [{ number: code }] }),
      ttl: 300,
    })

    const accepted = data?.data?.accepted?.[0]
    const track = accepted?.track ?? {}
    const events = (track.providers?.[0]?.events ?? track.events ?? [])
      .slice(0, 12)
      .map((event) => ({
        time: `${event.time_iso ?? ''}`.slice(0, 16).replace('T', ' '),
        description: event.description ?? '',
        location: event.location ?? '',
      }))

    return {
      status: events[0]?.description ?? track.info?.tag ?? 'Sem movimentação recente',
      events,
    }
  }

  async _fetchFallback(code) {
    const url = `${FALLBACK_URL}?user=test&token=1abcd00b2731640e886fb41a8a9671ad1434c599dbaa0a0de9a5aa619f29a83f&codigo=${encodeURIComponent(code)}`
    const data = await http.fetchJson(url, { ttl: 300 })

    const events = (data?.eventos ?? []).slice(0, 12).map((event) => ({
      time: `${event.data ?? ''} ${event.hora ?? ''}`.trim(),
      description: event.descricao ?? '',
      location: event.local ?? '',
    }))

    if (events.length === 0) throw new Error('consulta pública sem eventos (configure a chave da 17TRACK)')
    return { status: events[0].description, events }
  }

  /* ------------------------------------------------------------- render */

  _render() {
    this._badge.text = this._parcels.length > 0 ? String(this._parcels.length) : ''
    this._badge.visible = this._parcels.length > 0
    this._listSection.removeAll()

    if (this._parcels.length === 0) {
      this._listSection.addMenuItem(
        new PopupMenu.PopupMenuItem('Nenhuma encomenda cadastrada.', { reactive: false }),
      )
      return
    }

    for (const parcel of this._parcels) {
      const label = parcel.nick ? `${parcel.nick} — ${parcel.code}` : parcel.code
      const submenu = new PopupMenu.PopupSubMenuMenuItem(label, true)
      submenu.icon.icon_name = 'package-x-generic-symbolic'

      const statusLabel = makeTextLabel({
        text: parcel.status ?? '—',
        dim: true,
        wrap: true,
      })
      statusLabel.style = 'max-width: 300px;'
      const statusItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
      statusItem.add_child(statusLabel)
      submenu.menu.addMenuItem(statusItem)

      if (parcel.events.length > 0) {
        submenu.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem())
        for (const event of parcel.events) {
          const eventLabel = makeTextLabel({
            text: `${event.time}\n${event.description}${event.location ? `\n${event.location}` : ''}`,
            dim: true,
            wrap: true,
          })
          eventLabel.style = 'max-width: 300px;'
          const eventItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
          eventItem.add_child(eventLabel)
          submenu.menu.addMenuItem(eventItem)
        }
      }

      const deleteItem = new PopupMenu.PopupImageMenuItem('Excluir encomenda', 'user-trash-symbolic')
      deleteItem.connect('activate', () => this._removeParcel(parcel.code))
      submenu.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem())
      submenu.menu.addMenuItem(deleteItem)

      this._listSection.addMenuItem(submenu)
    }
  }

  onMenuOpen() {
    if (this._parcels.length === 0) this._refresh()
  }
}
