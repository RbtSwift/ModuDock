/*
 * Pad2PS Dock Beta Zorin — tema de ícones e pastas (Reversal).
 *
 * O Reversal não vem na ISO do Zorin: scripts/install-reversal.sh baixa o
 * repositório do projeto e monta as 12 versões de cor em ~/.local/share/icons.
 * Aqui só ficam a escolha (chave pad2ps-icons-*) e a aplicação em
 * org.gnome.desktop.interface icon-theme, com o tema anterior guardado para
 * quando o interruptor for desligado.
 *
 * Este arquivo é lido também pelas preferências (prefs.js é GTK, não Shell),
 * então ele não importa nada de resource:///org/gnome/shell.
 */

import Gio from 'gi://Gio'
import GLib from 'gi://GLib'

/* As 12 versões de pasta do Reversal, na ordem do projeto. */
export const REVERSAL_VARIANTS = [
  { id: 'default', label: 'Padrão (amarelo)' },
  { id: 'black', label: 'Preto' },
  { id: 'blue', label: 'Azul' },
  { id: 'brown', label: 'Marrom' },
  { id: 'cyan', label: 'Ciano' },
  { id: 'green', label: 'Verde' },
  { id: 'grey', label: 'Cinza' },
  { id: 'lightblue', label: 'Azul-claro' },
  { id: 'orange', label: 'Laranja' },
  { id: 'pink', label: 'Rosa' },
  { id: 'purple', label: 'Roxo' },
  { id: 'red', label: 'Vermelho' },
]

/** Nome do tema instalado para uma versão ('Reversal', 'Reversal-blue'…). */
export function reversalThemeName(variant) {
  const known = REVERSAL_VARIANTS.some((entry) => entry.id === variant)
  return !known || variant === 'default'
    ? 'Reversal'
    : `Reversal-${variant}`
}

function iconDirectories() {
  const dataDirs = [GLib.get_user_data_dir(), ...GLib.get_system_data_dirs()]
  return dataDirs.map((directory) => `${directory}/icons`)
}

/** O tema está instalado no sistema (usuário ou /usr/share/icons)? */
export function isReversalInstalled(variant) {
  const name = reversalThemeName(variant)
  return iconDirectories().some((directory) =>
    Gio.File.new_for_path(`${directory}/${name}/index.theme`).query_exists(null),
  )
}

export function installedReversalVariants() {
  return REVERSAL_VARIANTS
    .filter((variant) => isReversalInstalled(variant.id))
    .map((variant) => variant.label)
}

export class Pad2psIconTheme {
  /** @param {Gio.Settings} settings schema org.gnome.shell.extensions.zorin-modules */
  constructor(settings) {
    this._settings = settings
    this._interface = null
    this._applied = false
  }

  enable() {
    try {
      this._interface = new Gio.Settings({
        schema_id: 'org.gnome.desktop.interface',
      })
    } catch (error) {
      console.error(`Pad2PS Dock (Beta): sem org.gnome.desktop.interface — ${error}`)
      this._interface = null
      return
    }

    this._settings.connectObject(
      'changed::pad2ps-icons-enabled', () => this.apply(), this)
    this._settings.connectObject(
      'changed::pad2ps-icons-variant', () => this.apply(), this)

    this.apply()
  }

  disable() {
    try {
      this._settings.disconnectObject(this)
    } catch {
      // teardown da Shell: o schema pode já ter saído
    }

    if (this._applied) this._restore()
    this._interface = null
    this._applied = false
  }

  /** Aplica a escolha atual; sem o Reversal instalado, não mexe em nada. */
  apply() {
    if (!this._interface) return

    if (!this._settings.get_boolean('pad2ps-icons-enabled')) {
      if (this._applied) this._restore()
      return
    }

    const variant = this._settings.get_string('pad2ps-icons-variant')
    const name = reversalThemeName(variant)

    if (!isReversalInstalled(variant)) {
      console.warn(
        `Pad2PS Dock (Beta): ${name} não está instalado — ` +
        'rode bash scripts/install-reversal.sh',
      )
      return
    }

    const current = this._interface.get_string('icon-theme')
    if (current === name) {
      this._applied = true
      return
    }

    // Guarda o tema de antes uma única vez: trocar de cor não deve gravar o
    // Reversal como "tema anterior".
    if (!this._applied) {
      this._settings.set_string('pad2ps-icons-previous', current)
      this._applied = true
    }

    this._interface.set_string('icon-theme', name)
  }

  _restore() {
    const previous = this._settings.get_string('pad2ps-icons-previous')
    const name = previous && !previous.startsWith('Reversal')
      ? previous
      : 'Adwaita'

    if (this._interface.get_string('icon-theme') !== name)
      this._interface.set_string('icon-theme', name)
  }
}
