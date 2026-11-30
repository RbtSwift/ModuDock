/*
 * Pad2PS Dock Beta Zorin — Preferências: página "Pad2PS".
 *
 * Duas coisas que não são módulo da barra e por isso não cabem em "Módulos
 * Extras": o tema de ícones e pastas (Reversal, com as 12 versões de cor) e o
 * silenciamento dos avisos de ArcMenu, Dash to Panel e outros projetos que
 * ocupavam o mesmo lugar do menu e da barra.
 *
 * A página só escreve nas chaves pad2ps-* do schema zorin-modules; quem aplica
 * são Pad2psIconTheme e Pad2psNotificationFilter, no lado da Shell.
 */

import Adw from 'gi://Adw'
import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import Gtk from 'gi://Gtk'

import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js'

import {
  REVERSAL_VARIANTS,
  installedReversalVariants,
  isReversalInstalled,
  reversalThemeName,
} from './iconTheme.js'

export function buildPad2psPage(settings) {
  const page = new Adw.PreferencesPage({
    title: _('Pad2PS'),
    icon_name: 'preferences-desktop-theme-symbolic',
    name: 'Pad2psPage',
  })

  page.add(buildIconsGroup(settings))
  page.add(buildNotificationsGroup(settings))

  return page
}

function buildIconsGroup(settings) {
  const group = new Adw.PreferencesGroup({
    title: _('Ícones e pastas'),
    description: _(
      'O Reversal troca os ícones dos aplicativos e o desenho das pastas. ' +
      'Ele não vem na ISO do Zorin: rode bash scripts/install-reversal.sh ' +
      'uma vez para instalar as 12 versões e depois escolha a cor aqui.',
    ),
  })

  const useSwitch = new Adw.SwitchRow({
    title: _('Usar o Reversal'),
    subtitle: _(
      'Desligado, os ícones voltam ao tema que estava em uso antes ' +
      '(Zorin, Adwaita ou o seu)',
    ),
  })
  settings.bind(
    'pad2ps-icons-enabled', useSwitch, 'active', Gio.SettingsBindFlags.DEFAULT)
  group.add(useSwitch)

  const status = new Adw.ActionRow({
    title: _('Temas instalados'),
    subtitle: describeInstalled(),
  })
  status.add_css_class('dim-label')

  const labels = REVERSAL_VARIANTS.map((variant) => variant.label)
  const combo = new Adw.ComboRow({
    title: _('Versão das pastas'),
    subtitle: _('As 12 cores do Reversal, do padrão amarelo ao vermelho'),
    model: Gtk.StringList.new(labels),
  })

  const current = settings.get_string('pad2ps-icons-variant')
  const index = REVERSAL_VARIANTS.findIndex((variant) => variant.id === current)
  combo.set_selected(index >= 0 ? index : 0)

  combo.connect('notify::selected', () => {
    const selected = REVERSAL_VARIANTS[combo.get_selected()]
    if (!selected) return
    settings.set_string('pad2ps-icons-variant', selected.id)
  })

  group.add(combo)
  group.add(status)

  const note = new Adw.ActionRow({
    title: _(
      'Trocar a cor aplica na hora, sem sair da sessão. O tema anterior fica ' +
      'guardado e volta quando o interruptor é desligado.',
    ),
  })
  note.add_css_class('dim-label')
  note.set_activatable(false)
  group.add(note)

  return group
}

function describeInstalled() {
  const installed = installedReversalVariants()

  if (installed.length === REVERSAL_VARIANTS.length)
    return _('As 12 versões do Reversal estão instaladas.')

  if (installed.length === 0)
    return _('Nenhuma versão instalada — rode bash scripts/install-reversal.sh')

  return _('Instaladas: ') + installed.join(', ')
}

function buildNotificationsGroup(settings) {
  const group = new Adw.PreferencesGroup({
    title: _('Avisos de outros projetos'),
    description: _(
      'ArcMenu, Dash to Panel, Dash to Dock e os docks Pad2PS anteriores ' +
      'avisam pela área de notificações mesmo quando não estão em uso. Com ' +
      'isto ligado, os avisos desses nomes não aparecem nem como banner nem ' +
      'na lista.',
    ),
  })

  const silenceSwitch = new Adw.SwitchRow({
    title: _('Ocultar avisos de outros menus e docks'),
    subtitle: _('Vale para os nomes listados abaixo, sem diferenciar maiúsculas'),
  })
  settings.bind(
    'pad2ps-silence-enabled', silenceSwitch, 'active',
    Gio.SettingsBindFlags.DEFAULT)
  group.add(silenceSwitch)

  const buffer = new Gtk.TextBuffer()
  buffer.set_text(settings.get_strv('pad2ps-silenced-projects').join('\n'), -1)

  const view = new Gtk.TextView({
    buffer,
    top_margin: 6,
    bottom_margin: 6,
    left_margin: 6,
    right_margin: 6,
    wrap_mode: Gtk.WrapMode.WORD_CHAR,
  })

  const scroller = new Gtk.ScrolledWindow({
    child: view,
    height_request: 120,
    hexpand: true,
    vexpand: false,
  })

  const box = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 6,
    margin_top: 6,
    margin_bottom: 6,
  })
  box.append(scroller)

  let saveId = 0
  buffer.connect('changed', () => {
    if (saveId) GLib.source_remove(saveId)
    saveId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
      saveId = 0
      const text = buffer.get_text(
        buffer.get_start_iter(), buffer.get_end_iter(), false)
      settings.set_strv(
        'pad2ps-silenced-projects',
        text.split('\n').map((line) => line.trim())
          .filter((line) => line.length > 0),
      )
      return GLib.SOURCE_REMOVE
    })
  })

  const listRow = new Adw.ActionRow({
    title: _('Projetos silenciados'),
    subtitle: _('Um nome por linha — "Pad2PS" cobre todas as versões do dock'),
  })
  listRow.add_suffix(box)
  listRow.set_activatable(false)
  group.add(listRow)

  return group
}
