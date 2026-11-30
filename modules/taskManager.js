/*
 * Pad2PS Dock Beta Zorin — Módulo 11: Gerenciador de Tarefas.
 *
 * Mesma ideia do win10-task-manager-on-linux e do TuxManager, mas sem janela:
 * o resumo de CPU, memória e swap fica na barra e o popover lista os processos
 * que mais consomem, com busca e botão de encerrar. Nada de biblioteca nova —
 * os números saem de /proc (/proc/stat, /proc/meminfo e /proc/<pid>/stat) por
 * GLib, então funciona igual em qualquer distro com GNOME.
 *
 * A aparência é toda nativa: St.Button .panel-button na barra, PopupMenu do
 * Shell no popover, St.Icon symbolic e as classes .button/.icon-button do tema.
 * Nenhuma cor ou fonte é fixada à mão — claro, escuro e cor de destaque vêm do
 * tema em uso.
 */

import Clutter from 'gi://Clutter'
import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import Pango from 'gi://Pango'
import St from 'gi://St'

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { BaseModule, layout, makeTextLabel } from './baseModule.js'

/* Ordem dos processos no popover. */
const SORTS = [
  { id: 'cpu', label: 'CPU' },
  { id: 'memory', label: 'Memória' },
  { id: 'name', label: 'Nome' },
]

/* Tamanho da página do kernel: o rss de /proc/<pid>/stat vem em páginas. */
const PAGE_SIZE = 4096

function readText(path) {
  try {
    const [ok, contents] = GLib.file_get_contents(path)
    if (!ok || !contents) return ''
    return new TextDecoder().decode(contents)
  } catch {
    return ''
  }
}

/* 1.234.567 kB → "1,2 GB" no padrão brasileiro. */
function formatBytes(kilobytes) {
  const bytes = Math.max(0, Number(kilobytes) || 0) * 1024
  const gb = bytes / 1024 ** 3
  if (gb >= 1) return `${gb.toFixed(1).replace('.', ',')} GB`
  const mb = bytes / 1024 ** 2
  return `${Math.round(mb)} MB`
}

function percent(value) {
  return `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%`
}

/*
 * PID deste processo. O GJS não expõe g_get_pid(), então o número vem do
 * primeiro campo de /proc/self/stat — o mesmo arquivo que o módulo já lê.
 */
function currentPid() {
  const stat = readText('/proc/self/stat')
  const pid = Number(stat.slice(0, stat.indexOf(' ')))
  return Number.isFinite(pid) ? pid : -1
}

export class TaskManagerModule extends BaseModule {
  static get moduleId() {
    return 'taskmanager'
  }

  enable() {
    this._cpu = 0
    this._cores = GLib.get_num_processors()
    this._memory = { total: 0, available: 0, swapTotal: 0, swapFree: 0 }
    this._processes = []
    this._processTicks = new Map()
    this._prevTotal = 0
    this._prevIdle = 0
    this._totalDelta = 0
    this._sort = 'cpu'
    this._query = ''
    this._timerId = 0

    this._buildButton()
    this._buildMenu()
    this.attachButton(this._button)

    this._startTimer()

    this._settings.connectObject(
      'changed::taskmanager-interval', () => this._startTimer(), this)
    this._settings.connectObject(
      'changed::taskmanager-show-label', () => this._updateButton(), this)
    this._settings.connectObject(
      'changed::taskmanager-process-count', () => this._render(), this)
  }

  destroy() {
    if (this._timerId) {
      GLib.source_remove(this._timerId)
      this._timerId = 0
    }
    try {
      this._settings.disconnectObject(this)
    } catch {
      // o schema pode já ter sido descarregado no teardown da Shell
    }
    this._processTicks.clear()
    super.destroy()
  }

  /* --------------------------------------------------------------- barra */

  _buildButton() {
    const box = this.makePanelBox({ spacing: 4 })
    this._icon = this.makeIcon('utilities-system-monitor-symbolic')
    this._cpuValue = makeTextLabel({ text: '0%' })
    this._memoryValue = makeTextLabel({ text: '0%' })
    this._separator = makeTextLabel({ text: '·', dim: true })

    box.add_child(this._icon)
    box.add_child(this._cpuValue)
    box.add_child(this._separator)
    box.add_child(this._memoryValue)

    this._button = this.makePanelButton(box)
    this._button.connect('clicked', () => this._menu.toggle())
    this._button.accessible_name = 'Gerenciador de Tarefas'
  }

  _updateButton() {
    const show = this._settings.get_boolean('taskmanager-show-label')
    this._cpuValue.visible = show
    this._memoryValue.visible = show
    this._separator.visible = show
  }

  _startTimer() {
    if (this._timerId) {
      GLib.source_remove(this._timerId)
      this._timerId = 0
    }

    const seconds = Math.max(
      1, this._settings.get_int('taskmanager-interval') || 2)

    // A primeira amostra só guarda os contadores: sem um intervalo anterior não
    // existe porcentagem de CPU para calcular.
    this._sample()

    this._timerId = GLib.timeout_add_seconds(
      GLib.PRIORITY_DEFAULT, seconds, () => {
        this._sample()
        return GLib.SOURCE_CONTINUE
      })
  }

  /* ------------------------------------------------------------- popover */

  _buildMenu() {
    const { menu, manager } = this.makeMenu(this._button, { width: 360 })
    this._menu = menu
    this._menuManager = manager

    this.addTextItem(menu, 'Sistema', { heading: true, dim: false })

    this._cpuRow = this._addValueRow(menu, 'Processador')
    this._memoryRow = this._addValueRow(menu, 'Memória')
    this._swapRow = this._addValueRow(menu, 'Swap')

    this.addTextItem(menu, 'Processos', { heading: true, dim: false })

    // Busca e ordenação: mesmos widgets nativos dos menus (St.Entry e .button).
    const toolbar = layout({ x_expand: true, spacing: 6 })

    this._search = new St.Entry({
      hint_text: 'Filtrar processos…',
      can_focus: true,
      x_expand: true,
    })
    this._search.clutter_text.connect('text-changed', () => {
      this._query = this._search.get_text()
      this._render()
    })
    toolbar.add_child(this._search)

    const searchItem = new PopupMenu.PopupBaseMenuItem({
      reactive: false,
      can_focus: false,
    })
    searchItem.add_child(toolbar)
    menu.addMenuItem(searchItem)

    const sortBox = layout({ x_expand: true, spacing: 4 })
    this._sortButtons = new Map()

    for (const sort of SORTS) {
      const button = new St.Button({
        style_class: 'button',
        child: makeTextLabel({ text: sort.label }),
        can_focus: true,
        x_expand: true,
      })
      button.connect('clicked', () => {
        this._sort = sort.id
        this._render()
      })
      this._sortButtons.set(sort.id, button)
      sortBox.add_child(button)
    }

    const sortItem = new PopupMenu.PopupBaseMenuItem({
      reactive: false,
      can_focus: false,
    })
    sortItem.add_child(sortBox)
    menu.addMenuItem(sortItem)

    this._processSection = new PopupMenu.PopupMenuSection()
    menu.addMenuItem(this._processSection)

    this._footer = this.addTextItem(menu, 'Atualizado agora', { dim: true })

    menu.connect('open-state-changed', (_menu, open) => {
      if (open) this._render()
    })
  }

  /** Linha "Rótulo .......... valor" com o valor atualizável. */
  _addValueRow(menu, title) {
    const item = new PopupMenu.PopupBaseMenuItem({
      reactive: false,
      can_focus: false,
    })
    const row = layout({ x_expand: true, spacing: 8 })
    const label = makeTextLabel({ text: title })
    label.x_expand = true
    const value = makeTextLabel({ text: '—', dim: true })
    row.add_child(label)
    row.add_child(value)
    item.add_child(row)
    menu.addMenuItem(item)
    return value
  }

  /* -------------------------------------------------------------- coleta */

  _sample() {
    const cpu = this._readCpu()
    const memory = this._readMemory()
    const processes = this._readProcesses()

    this._cpu = cpu
    this._memory = memory
    this._processes = processes

    this._cpuValue.text = percent(cpu)
    if (memory.total > 0) {
      this._memoryValue.text = percent(
        1 - memory.available / memory.total)
    }
    this._updateButton()

    if (this._menu?.isOpen)
      this._render()
  }

  _readCpu() {
    const stat = readText('/proc/stat').split('\n', 1)[0].trim()
    if (!stat.startsWith('cpu')) return this._cpu

    const values = stat.split(/\s+/).slice(1).map((value) => {
      const number = Number(value)
      return Number.isFinite(number) ? number : 0
    })

    const idle = (values[3] ?? 0) + (values[4] ?? 0)
    const total = values.reduce((sum, value) => sum + value, 0)

    this._totalDelta =
      this._prevTotal > 0 && total > this._prevTotal
        ? total - this._prevTotal
        : 0

    let usage = this._cpu
    if (this._totalDelta > 0) {
      const idleDelta = idle - this._prevIdle
      usage = 1 - idleDelta / this._totalDelta
    }

    this._prevTotal = total
    this._prevIdle = idle
    this._cores = GLib.get_num_processors()

    return Math.max(0, Math.min(1, usage))
  }

  _readMemory() {
    const info = {}

    for (const line of readText('/proc/meminfo').split('\n')) {
      const match = /^(\w+):\s+(\d+)/.exec(line)
      if (match) info[match[1]] = Number(match[2])
    }

    const total = info.MemTotal ?? 0
    const available =
      info.MemAvailable ??
      (info.MemFree ?? 0) + (info.Buffers ?? 0) + (info.Cached ?? 0)

    return {
      total,
      available: Math.min(total, available),
      swapTotal: info.SwapTotal ?? 0,
      swapFree: info.SwapFree ?? 0,
    }
  }

  /**
   * Lê todos os /proc/<pid>/stat de uma vez. O consumo de CPU de cada processo
   * usa o mesmo delta de jiffies de /proc/stat, então a soma dos processos fica
   * coerente com a porcentagem geral.
   */
  _readProcesses() {
    const ticks = new Map()
    const list = []

    let enumerator = null
    try {
      enumerator = Gio.File.new_for_path('/proc').enumerate_children(
        'standard::name', Gio.FileQueryInfoFlags.NONE, null)
    } catch (error) {
      console.error(`Pad2PS Dock (Beta): não foi possível listar /proc — ${error}`)
      return list
    }

    let info = null
    while ((info = enumerator.next_file(null)) !== null) {
      const pidText = info.get_name()
      if (!/^\d+$/.test(pidText)) continue

      const stat = readText(`/proc/${pidText}/stat`)
      const close = stat.lastIndexOf(')')
      if (close < 0) continue

      const open = stat.indexOf('(')
      const name = stat.slice(open + 1, close)
      const rest = stat.slice(close + 2).split(' ')

      const totalTicks =
        (Number(rest[11]) || 0) + (Number(rest[12]) || 0)
      const rssPages = Number(rest[21]) || 0

      const previous = this._processTicks.get(Number(pidText)) ?? 0
      ticks.set(Number(pidText), totalTicks)

      let cpu = 0
      if (previous > 0 && this._totalDelta > 0)
        cpu = ((totalTicks - previous) / this._totalDelta) * 100

      list.push({
        pid: Number(pidText),
        name: name || pidText,
        cpu: Math.max(0, cpu),
        memory: rssPages * PAGE_SIZE,
      })
    }

    try {
      enumerator.close(null)
    } catch {
      // o processo pode ter saído no meio da enumeração
    }

    this._processTicks = ticks
    return list
  }

  /* ------------------------------------------------------------- desenho */

  _render() {
    const memory = this._memory

    this._cpuRow.text =
      `${percent(this._cpu)} — ${this._cores} núcleos`

    if (memory.total > 0) {
      this._memoryRow.text =
        `${formatBytes(memory.total - memory.available)} de ` +
        `${formatBytes(memory.total)} (${percent(
          1 - memory.available / memory.total)})`
    } else {
      this._memoryRow.text = '—'
    }

    if (memory.swapTotal > 0) {
      const used = memory.swapTotal - memory.swapFree
      this._swapRow.text =
        `${formatBytes(used)} de ${formatBytes(memory.swapTotal)} ` +
        `(${percent(used / memory.swapTotal)})`
    } else {
      this._swapRow.text = 'Sem swap'
    }

    for (const [id, button] of this._sortButtons) {
      button.opacity = this._sort === id ? 255 : 140
    }

    this._renderProcesses()

    const now = GLib.DateTime.new_now_local().format('%H:%M:%S')
    this._footer.label.text = `Atualizado às ${now}`
  }

  /** Processos filtrados e ordenados, sem passar do limite do popover. */
  _visibleProcesses() {
    const query = this._query.trim().toLowerCase()

    const matching = query
      ? this._processes.filter(
        (process) =>
          process.name.toLowerCase().includes(query) ||
          String(process.pid) === query,
      )
      : this._processes

    const sorted = [...matching].sort((a, b) => {
      if (this._sort === 'memory') return b.memory - a.memory
      if (this._sort === 'name') return a.name.localeCompare(b.name)
      return b.cpu - a.cpu
    })

    const limit = query
      ? 30
      : Math.max(3, this._settings.get_int('taskmanager-process-count') || 6)

    return sorted.slice(0, limit)
  }

  _renderProcesses() {
    if (!this._processSection) return

    const scroll = this._menu?.actor
    this._processSection.removeAll()

    const processes = this._visibleProcesses()

    if (processes.length === 0) {
      const section = this._processSection
      const item = new PopupMenu.PopupBaseMenuItem({
        reactive: false,
        can_focus: false,
      })
      const label = makeTextLabel({
        text: this._query
          ? 'Nenhum processo com esse filtro'
          : 'Nenhum processo lido',
        dim: true,
      })
      item.add_child(label)
      section.addMenuItem(item)
      return
    }

    // O processo que desenha o próprio Shell nunca é encerrado pelo botão: um
    // clique ali derrubaria a sessão inteira.
    const shellPid = currentPid()

    for (const process of processes)
      this._processSection.addMenuItem(this._makeProcessRow(process, shellPid))

    scroll?.queue_relayout()
  }

  _makeProcessRow(process, shellPid) {
    const item = new PopupMenu.PopupBaseMenuItem({
      reactive: false,
      can_focus: false,
    })

    const row = layout({ x_expand: true, spacing: 8 })

    const name = makeTextLabel({ text: process.name, ellipsize: true })
    name.x_expand = true
    name.clutter_text.ellipsize = Pango.EllipsizeMode.END

    const pid = makeTextLabel({ text: String(process.pid), dim: true })
    pid.set_style('min-width: 48px;')

    const cpu = makeTextLabel({
      text: process.cpu >= 0.1 ? `${process.cpu.toFixed(0)}%` : '—',
      dim: process.cpu < 0.1,
    })
    cpu.set_style('min-width: 44px;')
    cpu.x_align = Clutter.ActorAlign.END

    const memory = makeTextLabel({
      text: formatBytes(process.memory / 1024),
      dim: true,
    })
    memory.set_style('min-width: 68px;')
    memory.x_align = Clutter.ActorAlign.END

    row.add_child(name)
    row.add_child(pid)
    row.add_child(cpu)
    row.add_child(memory)

    if (process.pid !== shellPid) {
      const kill = new St.Button({
        style_class: 'icon-button',
        can_focus: true,
        child: this.makeIcon('window-close-symbolic', { size: 14 }),
      })
      kill.accessible_name = `Encerrar ${process.name}`
      kill.connect('clicked', () => this._kill(process))
      row.add_child(kill)
    }

    item.add_child(row)
    return item
  }

  /**
   * SIGTERM no processo escolhido. Sem privilégio o kernel recusa e o stderr do
   * kill explica o motivo — ele vai inteiro para a notificação, em pt-BR.
   */
  _kill(process) {
    const [, , stderr, status] =
      GLib.spawn_command_line_sync(`kill -TERM ${process.pid}`)

    if (status !== 0) {
      const detail = stderr?.length
        ? new TextDecoder().decode(stderr).trim().split('\n')[0]
        : ''
      this.notify(
        'Não foi possível encerrar',
        `${process.name} (${process.pid})` + (detail ? ` — ${detail}` : ''),
        'dialog-error-symbolic',
      )
      return
    }

    // 300 ms é tempo de o processo sumir do /proc antes de recontar.
    this.runOnce(300, () => this._sample())
  }
}
