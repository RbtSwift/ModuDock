/*
 * ModuDock — Módulo 13: Lançador de Comandos.
 *
 * A inspiração vem de três extensões, sem código delas: o executor (comando
 * único preso na barra), o custom-command-menu (vários comandos num menu) e o
 * argos (scripts com nome e saída). Aqui os favoritos ficam em GSettings no
 * formato `Nome | comando | 1` (o 1 abre num terminal), com busca, execução
 * por clique/Enter, edição e remoção. O comando roda por /bin/sh -c, então
 * pipes, redirecionamentos e variáveis funcionam como no terminal.
 *
 * Nada bloqueia o Shell: o processo é iniciado com spawn_command_line_async e
 * o menu fecha em seguida.
 */

import GLib from 'gi://GLib'
import St from 'gi://St'

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { BaseModule, layout, makeTextLabel } from './baseModule.js'

const SEPARATOR = '|'
const DEFAULT_COMMANDS = [
  'Pasta pessoal|xdg-open "$HOME"|0',
  'Captura de tela|gnome-screenshot --interactive|0',
]

/** Aspas simples no padrão do shell: 'texto' com '\\'' para cada aspa. */
function shellQuote(text) {
  return `'${String(text).replaceAll("'", "'\\''")}'`
}

/** "Nome | comando | 1" → objeto; o nome não pode ter "|". */
function parseEntry(line) {
  const text = String(line ?? '').trim()
  if (!text) return null

  const first = text.indexOf(SEPARATOR)
  if (first < 0) return { name: text, command: text, terminal: false }

  const last = text.lastIndexOf(SEPARATOR)
  const name = text.slice(0, first).trim()
  const hasFlag = last > first && /^[01]$/.test(text.slice(last + 1).trim())
  const command = text
    .slice(first + 1, hasFlag ? last : undefined)
    .trim()

  if (!name || !command) return null
  return { name, command, terminal: hasFlag && text.slice(last + 1).trim() === '1' }
}

function serializeEntry(entry) {
  return `${entry.name.replaceAll(SEPARATOR, '/')}${SEPARATOR}${entry.command}${SEPARATOR}${entry.terminal ? 1 : 0}`
}

/** Terminal gráfico disponível, com os argumentos de cada um. */
function terminalInvocation(command) {
  const candidates = [
    ['gnome-terminal', ['--', 'bash', '-lc', command]],
    ['kgx', ['--', 'bash', '-lc', command]],
    ['x-terminal-emulator', ['-e', `bash -lc ${shellQuote(command)}`]],
    ['xterm', ['-e', `bash -lc ${shellQuote(command)}`]],
  ]

  for (const [program, args] of candidates) {
    if (!GLib.find_program_in_path(program)) continue
    return [program, ...args]
  }
  return null
}

export class CommandLauncherModule extends BaseModule {
  static get moduleId() {
    return 'launcher'
  }

  enable() {
    this._query = ''
    this._terminal = false
    this._editing = -1

    this._buildButton()
    this._buildMenu()
    this.attachButton(this._button)

    this._updateLabel()

    this._settings.connectObject(
      'changed::launcher-show-label', () => this._updateLabel(), this)
    this._settings.connectObject(
      'changed::launcher-commands', () => this._render(), this)
    this._settings.connectObject(
      'changed::launcher-max-items', () => this._render(), this)
  }

  destroy() {
    try {
      this._settings.disconnectObject(this)
    } catch {
      // o schema pode já ter sido descarregado no teardown da Shell
    }
    super.destroy()
  }

  /* --------------------------------------------------------------- barra */

  _buildButton() {
    const box = this.makePanelBox({ spacing: 6 })
    this._icon = this.makeIcon('utilities-terminal-symbolic')
    this._label = makeTextLabel({ text: 'Comandos' })

    box.add_child(this._icon)
    box.add_child(this._label)

    this._button = this.makePanelButton(box)
    this._button.connect('clicked', () => this.toggleMenu())
    this._button.accessible_name = 'Lançador de comandos'
  }

  _updateLabel() {
    this._label.visible = this._settings.get_boolean('launcher-show-label')
  }

  /* ------------------------------------------------------------- popover */

  _buildMenu() {
    const { menu, manager } = this.makeMenu(this._button, { width: 400 })
    this._menu = menu
    this._menuManager = manager

    this._search = new St.Entry({
      hint_text: 'Filtrar comandos…',
      can_focus: true,
      x_expand: true,
    })
    this._search.clutter_text.connect('text-changed', () => {
      this._query = this._search.get_text().trim().toLowerCase()
      this._render()
    })

    const searchItem = new PopupMenu.PopupBaseMenuItem({
      reactive: false,
      can_focus: false,
    })
    searchItem.add_child(this._search)
    menu.addMenuItem(searchItem)

    this._listSection = new PopupMenu.PopupMenuSection()
    menu.addMenuItem(this._listSection)

    this._footer = this.addTextItem(menu, '', { dim: true })

    this.addTextItem(menu, 'Favorito', { heading: true, dim: false })

    this._nameEntry = new St.Entry({
      hint_text: 'Nome do comando',
      can_focus: true,
      x_expand: true,
    })

    const nameItem = new PopupMenu.PopupBaseMenuItem({
      reactive: false,
      can_focus: false,
    })
    nameItem.add_child(this._nameEntry)
    menu.addMenuItem(nameItem)

    const commandRow = layout({ x_expand: true, spacing: 4 })
    this._commandEntry = new St.Entry({
      hint_text: 'Comando (ex.: git pull && make)',
      can_focus: true,
      x_expand: true,
    })
    commandRow.add_child(this._commandEntry)

    const paste = new St.Button({
      style_class: 'icon-button',
      can_focus: true,
      child: this.makeIcon('edit-paste-symbolic', { size: 16 }),
    })
    paste.accessible_name = 'Colar comando'
    paste.connect('clicked', async () => {
      const text = await this.pasteFromClipboard()
      if (text) this._commandEntry.set_text(text.trim())
    })
    commandRow.add_child(paste)

    const commandItem = new PopupMenu.PopupBaseMenuItem({
      reactive: false,
      can_focus: false,
    })
    commandItem.add_child(commandRow)
    menu.addMenuItem(commandItem)

    const actionRow = layout({ x_expand: true, spacing: 6 })

    this._terminalButton = new St.Button({
      style_class: 'button',
      can_focus: true,
      x_expand: true,
      child: makeTextLabel({ text: 'Terminal: não' }),
    })
    this._terminalButton.connect('clicked', () => {
      this._terminal = !this._terminal
      this._terminalButton.child.text = `Terminal: ${this._terminal ? 'sim' : 'não'}`
      this._terminalButton.opacity = this._terminal ? 255 : 165
    })
    this._terminalButton.opacity = 165
    actionRow.add_child(this._terminalButton)

    this._saveButton = new St.Button({
      style_class: 'button',
      can_focus: true,
      x_expand: true,
      child: makeTextLabel({ text: 'Adicionar' }),
    })
    this._saveButton.connect('clicked', () => this._save())
    actionRow.add_child(this._saveButton)

    this._cancelButton = new St.Button({
      style_class: 'button',
      can_focus: true,
      child: makeTextLabel({ text: 'Cancelar' }),
      visible: false,
    })
    this._cancelButton.connect('clicked', () => this._clearForm())
    actionRow.add_child(this._cancelButton)

    const actionItem = new PopupMenu.PopupBaseMenuItem({
      reactive: false,
      can_focus: false,
    })
    actionItem.add_child(actionRow)
    menu.addMenuItem(actionItem)

    menu.connect('open-state-changed', (_menu, open) => {
      if (!open) return
      this._render()
      this.runOnce(50, () => this._search.grab_key_focus())
    })
  }

  /* -------------------------------------------------------------- estado */

  _favorites() {
    const raw = this._settings.get_strv('launcher-commands')
    return raw.map(parseEntry).filter((entry) => !!entry)
  }

  _storeFavorites(entries) {
    this._settings.set_strv(
      'launcher-commands',
      entries.map((entry) => serializeEntry(entry)),
    )
  }

  _save() {
    const name = this._nameEntry.get_text().trim()
    const command = this._commandEntry.get_text().trim()

    if (!name || !command) {
      this._footer.label.text = 'Preencha o nome e o comando.'
      return
    }

    const entries = this._favorites()
    const entry = { name, command, terminal: this._terminal }

    if (this._editing >= 0 && this._editing < entries.length) {
      entries[this._editing] = entry
    } else {
      entries.push(entry)
    }

    this._storeFavorites(entries)
    this._clearForm()
    this._render()
  }

  _clearForm() {
    this._editing = -1
    this._nameEntry.set_text('')
    this._commandEntry.set_text('')
    this._terminal = false
    this._terminalButton.child.text = 'Terminal: não'
    this._terminalButton.opacity = 165
    this._saveButton.child.text = 'Adicionar'
    this._cancelButton.visible = false
  }

  _edit(index) {
    const entry = this._favorites()[index]
    if (!entry) return

    this._editing = index
    this._nameEntry.set_text(entry.name)
    this._commandEntry.set_text(entry.command)
    this._terminal = entry.terminal
    this._terminalButton.child.text = `Terminal: ${entry.terminal ? 'sim' : 'não'}`
    this._terminalButton.opacity = entry.terminal ? 255 : 165
    this._saveButton.child.text = 'Salvar'
    this._cancelButton.visible = true
    this._nameEntry.grab_key_focus()
  }

  _remove(index) {
    const entries = this._favorites()
    if (index < 0 || index >= entries.length) return

    const [removed] = entries.splice(index, 1)
    this._storeFavorites(entries)
    if (this._editing === index) this._clearForm()
    else if (this._editing > index) this._editing--

    this._footer.label.text = `"${removed.name}" removido.`
    this._render()
  }

  /* ------------------------------------------------------------- desenho */

  _render() {
    if (!this._listSection) return

    this._listSection.removeAll()

    const all = this._favorites()
    const matches = this._query
      ? all.filter(
        (entry) =>
          entry.name.toLowerCase().includes(this._query) ||
          entry.command.toLowerCase().includes(this._query),
      )
      : all

    const limit = Math.max(3, this._settings.get_int('launcher-max-items') || 12)
    const visible = matches.slice(0, limit)

    if (visible.length === 0) {
      const item = new PopupMenu.PopupBaseMenuItem({
        reactive: false,
        can_focus: false,
      })
      item.add_child(makeTextLabel({
        text: all.length
          ? 'Nenhum comando com esse filtro'
          : 'Nenhum favorito ainda — adicione um abaixo',
        dim: true,
      }))
      this._listSection.addMenuItem(item)
    } else {
      visible.forEach((entry) => {
        const index = all.indexOf(entry)
        this._listSection.addMenuItem(this._makeRow(entry, index))
      })
    }

    this._footer.label.text = all.length
      ? `${all.length} favorito${all.length === 1 ? '' : 's'} · ` +
        'clique para executar, Enter também'
      : 'Os favoritos ficam em Preferências → Módulos Extras.'
  }

  _makeRow(entry, index) {
    const item = new PopupMenu.PopupBaseMenuItem({ reactive: true, can_focus: true })

    const text = layout({ vertical: true, spacing: 2, x_expand: true })
    text.add_child(makeTextLabel({ text: entry.name, ellipsize: true }))

    const detail = makeTextLabel({
      text: entry.terminal ? `${entry.command}  ·  terminal` : entry.command,
      dim: true,
      ellipsize: true,
    })
    detail.set_style('max-width: 250px;')
    detail.x_expand = true
    text.add_child(detail)

    const run = new St.Button({
      style_class: 'icon-button',
      can_focus: true,
      child: this.makeIcon('media-playback-start-symbolic', { size: 14 }),
    })
    run.accessible_name = `Executar ${entry.name}`
    run.connect('clicked', () => this._run(entry))

    const edit = new St.Button({
      style_class: 'icon-button',
      can_focus: true,
      child: this.makeIcon('document-edit-symbolic', { size: 14 }),
    })
    edit.accessible_name = `Editar ${entry.name}`
    edit.connect('clicked', () => this._edit(index))

    const remove = new St.Button({
      style_class: 'icon-button',
      can_focus: true,
      child: this.makeIcon('user-trash-symbolic', { size: 14 }),
    })
    remove.accessible_name = `Remover ${entry.name}`
    remove.connect('clicked', () => this._remove(index))

    item.add_child(text)
    item.add_child(run)
    item.add_child(edit)
    item.add_child(remove)

    item.connect('activate', () => this._run(entry))
    return item
  }

  /* ------------------------------------------------------------- execução */

  _run(entry) {
    let argv = null

    try {
      if (entry.terminal) {
        const terminal = terminalInvocation(entry.command)
        if (!terminal) {
          this.notify(
            'Nenhum terminal encontrado',
            'Instale o gnome-terminal (ou kgx/xterm) ou desligue o modo terminal deste favorito.',
            'dialog-error-symbolic',
          )
          return
        }
        argv = terminal
      } else {
        argv = ['/bin/sh', '-c', entry.command]
      }

      // GLib fala com o processo e recolhe o filho sozinho; o wrapper de
      // Gio.Subprocess, se fosse descartado pelo GC, não teria quem esperasse.
      const started = GLib.spawn_command_line_async(
        argv.map((part) => shellQuote(part)).join(' '),
      )
      if (!started) throw new Error('o sistema recusou o comando')
    } catch (error) {
      this.notify(
        'Não foi possível executar',
        `${entry.name} — ${error?.message ?? error}`,
        'dialog-error-symbolic',
      )
      return
    }

    this._menu?.close()
    this.notify('Comando iniciado', entry.name, 'utilities-terminal-symbolic')
  }
}
