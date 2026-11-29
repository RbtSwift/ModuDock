/*
 * Pad2PS Dock — About & Credits page.
 *
 * Shows the official Pad2PS Dock logo and credits the two upstream projects
 * whose real code bases this extension unifies.
 */

import Adw from 'gi://Adw'
import Gio from 'gi://Gio'
import Gtk from 'gi://Gtk'
import Pango from 'gi://Pango'
import GObject from 'gi://GObject'

import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js'

function linkRow(title, subtitle, uri) {
  const row = new Adw.ActionRow({ title, subtitle, activatable: true })

  row.connect('activated', () => {
    Gio.AppInfo.launch_default_for_uri(uri, null)
  })

  row.add_suffix(
    new Gtk.Image({
      icon_name: 'adw-external-link-symbolic',
      valign: Gtk.Align.CENTER,
    }),
  )

  return row
}

export const AboutPage = GObject.registerClass(
  class Pad2PSAboutPage extends Adw.PreferencesPage {
    _init(metadata, path) {
      super._init({
        title: _('About & Credits'),
        icon_name: 'help-about-symbolic',
        name: 'Pad2PSAboutPage',
      })

      const hero = new Adw.PreferencesGroup()
      const box = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 6,
        margin_top: 18,
        margin_bottom: 12,
      })

      box.append(
        new Gtk.Picture({
          file: Gio.File.new_for_path(`${path}/assets/pad2ps-dock-beta-zorin.svg`),
          content_fit: Gtk.ContentFit.CONTAIN,
          width_request: 128,
          height_request: 128,
          halign: Gtk.Align.CENTER,
        }),
      )

      box.append(
        new Gtk.Label({
          label: metadata.name ?? 'Pad2PS Dock',
          css_classes: ['title-1'],
          halign: Gtk.Align.CENTER,
        }),
      )

      box.append(
        new Gtk.Label({
          label: _('Version %s').format(
            metadata['version-name'] ?? metadata.version,
          ),
          css_classes: ['dim-label'],
          halign: Gtk.Align.CENTER,
        }),
      )

      // Selo discreto do canal: deixa óbvio que esta é a instalação Beta,
      // separada da estável (pad2ps-dock@rbtswift).
      const betaBadge = new Gtk.Label({
        label: 'BETA',
        css_classes: ['accent', 'caption'],
        halign: Gtk.Align.CENTER,
        margin_top: 2,
      })
      const attributes = new Pango.AttrList()
      attributes.insert(Pango.attr_weight_new(Pango.Weight.BOLD))
      attributes.insert(Pango.attr_letter_spacing_new(1024))
      betaBadge.set_attributes(attributes)
      box.append(betaBadge)

      box.append(
        new Gtk.Label({
          label: _('Canal Beta · schema e UUID próprios (%s)').format(
            metadata.uuid ?? 'pad2ps-dock-beta-zorin@rbtswift',
          ),
          css_classes: ['dim-label', 'caption'],
          halign: Gtk.Align.CENTER,
          wrap: true,
        }),
      )

      box.append(
        new Gtk.Label({
          label: _(
            'A unified fork of Dash to Panel and ArcMenu: one taskbar with the ' +
              'real Zorin OS panel engine and the real application menu engine, ' +
              'running under a single GNOME Shell extension.',
          ),
          wrap: true,
          justify: Gtk.Justification.CENTER,
          max_width_chars: 56,
          halign: Gtk.Align.CENTER,
          margin_top: 6,
        }),
      )

      hero.add(box)
      this.add(hero)

      const engines = new Adw.PreferencesGroup({ title: _('Built on') })

      engines.add(
        linkRow(
          _('Dash to Panel — taskbar'),
          _('Panel, taskbar, system tray, clock, show desktop and intellihide') +
            ' · GPL-2.0-or-later',
          'https://github.com/home-sweet-gnome/dash-to-panel',
        ),
      )

      engines.add(
        linkRow(
          _('ArcMenu — application menu'),
          _('Menu layouts, search, pinned apps, categories and power options') +
            ' · GPL-2.0-or-later',
          'https://gitlab.com/arcmenu/ArcMenu',
        ),
      )

      engines.add(
        linkRow(
          _('Dhruva — player MPRIS'),
          _('Base do serviço de música em src/modules/musicPlayerService.js') +
            ' · GPL-3.0-or-later',
          'https://github.com/NarkAgni/dhruva',
        ),
      )

      this.add(engines)

      const project = new Adw.PreferencesGroup({ title: _('Pad2PS Dock') })

      project.add(
        linkRow(
          _('Projeto (canal Beta)'),
          'https://github.com/RbtSwift/Pad2PS-Dock-Beta-Zorin',
          'https://github.com/RbtSwift/Pad2PS-Dock-Beta-Zorin',
        ),
      )

      project.add(
        linkRow(
          _('Versão estável'),
          'https://github.com/RbtSwift/Pad2PS-Dock',
          'https://github.com/RbtSwift/Pad2PS-Dock',
        ),
      )

      project.add(
        new Adw.ActionRow({
          title: _('License'),
          subtitle: 'GPL-3.0-or-later',
        }),
      )

      this.add(project)
    }
  },
)
