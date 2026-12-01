/*
 * ModuDock: paleta única da barra e do menu.
 *
 * A Shell 51 não acompanha sozinha org.gnome.desktop.interface color-scheme:
 * com o sistema no claro a barra e os menus continuam escuros. A paleta repete
 * os tons de superfície do tema do Shell (os mesmos do menu de apps) para a
 * barra e o menu do ModuDock ficarem com a mesma cor, e o vigia abaixo refaz a
 * escolha quando o usuário troca claro/escuro nas configurações do sistema.
 */

import Gio from 'gi://Gio'

const INTERFACE_SETTINGS = new Gio.Settings({
  schema_id: 'org.gnome.desktop.interface',
})

export const PAD2PS_PALETTES = {
  dark: {
    surface: [0x36, 0x36, 0x3a],
    border: '#424247',
    foreground: '#ffffff',
  },
  light: {
    surface: [0xfa, 0xfa, 0xfb],
    border: '#e6e6eb',
    foreground: '#222226',
  },
}

export function isPad2psDark() {
  return INTERFACE_SETTINGS.get_string('color-scheme') === 'prefer-dark'
}

export function pad2psPalette() {
  return isPad2psDark() ? PAD2PS_PALETTES.dark : PAD2PS_PALETTES.light
}

export function connectPad2psColorScheme(callback) {
  return INTERFACE_SETTINGS.connect('changed::color-scheme', callback)
}

export function disconnectPad2psColorScheme(id) {
  if (id) INTERFACE_SETTINGS.disconnect(id)
}
