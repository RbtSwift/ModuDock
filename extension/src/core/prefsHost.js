/*
 * Pad2PS Dock — preferences shell.
 *
 * Adw.PreferencesWindow no longer renders a page list by itself (libadwaita
 * shows a horizontal switcher that overflows), so the unified window is built
 * here: a left sidebar in the style of GNOME Settings with one entry per
 * existing preferences page, and that page on the right.
 *
 * Nothing is regrouped: the pages arrive from the ArcMenu and Dash to Panel
 * code and each one becomes exactly one sidebar entry, in the order it is
 * added. The ported code talks to this host object instead of the window: it
 * exposes add(), set_visible_page_name(), get_visible_page(), push_subpage()
 * and pop_subpage(), the same calls the two upstream projects make on an
 * Adw.PreferencesWindow.
 */

import Adw from 'gi://Adw'
import Gtk from 'gi://Gtk'

import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js'

/* Symbolic icon per page name, all from the stock Adwaita icon theme. */
const PAGE_ICONS = {
  ZorinAppearancePage: 'preferences-desktop-theme-symbolic',
  GeneralPage: 'go-home-symbolic',
  MenuPage: 'view-app-grid-symbolic',
  MenuButtonPage: 'applications-system-symbolic',
  ModulesPage: 'application-x-addon-symbolic',
  position: 'video-display-symbolic',
  style: 'applications-graphics-symbolic',
  behavior: 'input-mouse-symbolic',
  action: 'preferences-system-symbolic',
  finetune: 'emblem-system-symbolic',
  Pad2PSAboutPage: 'help-about-symbolic',
}

function sidebarRow(iconName, label) {
  const box = new Gtk.Box({
    orientation: Gtk.Orientation.HORIZONTAL,
    spacing: 12,
    margin_top: 8,
    margin_bottom: 8,
    margin_start: 6,
    margin_end: 6,
  })

  box.append(new Gtk.Image({ icon_name: iconName, pixel_size: 16 }))
  box.append(new Gtk.Label({ label, xalign: 0, hexpand: true }))

  return box
}

export class PreferencesHost {
  constructor(window) {
    this._window = window
    this._pages = new Map()
    this._rows = new Map()
    this._containers = new Map()
    this._currentPage = null
    this._current = null
    this._building = false

    this._build()
  }

  /* ------------------------------------------------------------- layout */

  _build() {
    this._list = new Gtk.ListBox({
      css_classes: ['navigation-sidebar'],
      selection_mode: Gtk.SelectionMode.SINGLE,
      activate_on_single_click: true,
    })

    this._stack = new Gtk.Stack({
      transition_type: Gtk.StackTransitionType.CROSSFADE,
      hexpand: true,
      vexpand: true,
    })

    this._title = new Adw.WindowTitle({ title: 'Pad2PS Dock (Beta Zorin)' })

    const contentView = new Adw.ToolbarView({ content: this._stack })
    contentView.add_top_bar(new Adw.HeaderBar({ title_widget: this._title }))

    this._nav = new Adw.NavigationView({ hexpand: true, vexpand: true })
    this._nav.push(
      new Adw.NavigationPage({ child: contentView, title: 'Pad2PS Dock' }),
    )

    const sidebarScrolled = new Gtk.ScrolledWindow({
      hscrollbar_policy: Gtk.PolicyType.NEVER,
      vexpand: true,
    })
    sidebarScrolled.set_child(this._list)

    const sidebarView = new Adw.ToolbarView({ content: sidebarScrolled })
    sidebarView.add_top_bar(
      new Adw.HeaderBar({
        title_widget: new Adw.WindowTitle({
          title: 'Pad2PS Dock (Beta Zorin)',
          subtitle: _('Preferências'),
        }),
      }),
    )

    this._split = new Adw.NavigationSplitView({
      sidebar: new Adw.NavigationPage({
        child: sidebarView,
        title: 'Pad2PS Dock',
      }),
      content: new Adw.NavigationPage({ child: this._nav, title: 'Pad2PS Dock' }),
    })

    this._window.set_content(this._split)

    // gnome-shell's prefs dialog requires window.visible_page to be non-null
    // ("Extension did not provide any UI"). The real pages live in our own
    // stack, so an empty anchor page keeps that contract without being shown.
    this._anchor = new Adw.PreferencesPage({
      name: 'pad2ps-dock-beta-zorin-preferences',
      title: 'Pad2PS Dock',
    })
    this._window.add(this._anchor)

    this._list.connect('row-selected', (_list, row) => {
      if (!row || this._building) return

      for (const [name, candidate] of this._rows) {
        if (candidate === row) {
          this._select(name)
          break
        }
      }
    })
  }

  _select(name) {
    const row = this._rows.get(name)
    if (!row) return

    this._current = name

    this._building = true
    this._list.select_row(row)
    this._building = false

    this._stack.set_visible_child_name(name)
    this._title.title = this._pages.get(name)?.title ?? 'Pad2PS Dock'
    this._currentPage = this._pages.get(name) ?? this._currentPage

    // a page change always returns to the page root
    while (this._nav.get_navigation_stack().length > 1) this._nav.pop()
  }

  /* --------------------------------------------------------- pages API */

  add(page) {
    const name = page.name || page.title || `page-${this._pages.size}`

    const container = new Gtk.Box({
      orientation: Gtk.Orientation.VERTICAL,
      hexpand: true,
      vexpand: true,
    })

    container.append(page)

    const row = new Gtk.ListBoxRow({
      child: sidebarRow(
        PAGE_ICONS[name] ?? page.icon_name ?? 'emblem-none-symbolic',
        page.title ?? name,
      ),
      activatable: true,
    })

    this._list.append(row)
    this._stack.add_named(container, name)

    this._pages.set(name, page)
    this._rows.set(name, row)
    this._containers.set(name, container)

    if (this._rows.size === 1) this._select(name)

    return page
  }

  remove(page) {
    for (const [name, candidate] of this._pages) {
      if (candidate !== page) continue

      const row = this._rows.get(name)
      const container = this._containers.get(name)

      if (row) this._list.remove(row)
      if (container) this._stack.remove(container)

      this._pages.delete(name)
      this._rows.delete(name)
      this._containers.delete(name)
    }

    if (this._current === null && this._rows.size > 0)
      this._select(this._rows.keys().next().value)
  }

  get pages() {
    return [...this._pages.values()]
  }

  set_visible_page_name(name) {
    if (!this._rows.has(name)) return false

    this._select(name)

    return true
  }

  get_visible_page() {
    return this._currentPage
  }

  get visible_page() {
    return this._currentPage
  }

  /* ---------------------------------------------------- navigation API */

  push_subpage(page) {
    const title = page.title ?? ''

    const view = new Adw.ToolbarView({ content: page })
    view.add_top_bar(
      new Adw.HeaderBar({ title_widget: new Adw.WindowTitle({ title }) }),
    )

    const navPage = new Adw.NavigationPage({ child: view, title })
    this._nav.push(navPage)

    return navPage
  }

  pop_subpage() {
    if (this._nav.get_navigation_stack().length > 1) this._nav.pop()
  }

  /* ------------------------------------------------- window passthrough */

  set_search_enabled() {
    // the sidebar replaces the stock page switcher and its search field
    this._window.set_search_enabled?.(false)
  }

  set_default_size(width, height) {
    this._window.set_default_size(width, height)
  }

  get_root() {
    return this._window
  }

  connect(...args) {
    return this._window.connect(...args)
  }

  disconnect(...args) {
    return this._window.disconnect(...args)
  }
}
