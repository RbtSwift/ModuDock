/*
 * ModuDock — Módulo 12: Rede & Velocidade.
 *
 * A ideia vem de três extensões, sem código delas: o netspeed-plus (velocidade
 * na barra), o astra-monitor (visão por interface, totais e diagnóstico) e o
 * netspeedsimplified (teste de velocidade simples e legível). Nada de
 * biblioteca nova: o tráfego sai de /proc/net/dev, a interface padrão de
 * /proc/net/route, o ping é um /bin/ping assíncrono e o teste de velocidade
 * mede o tempo real de download/upload contra o endpoint público do
 * speed.cloudflare.com, pela mesma Soup.Session dos outros módulos.
 *
 * Tudo é assíncrono: nenhum pedido ou comando bloqueia a thread do Shell.
 */

import Clutter from 'gi://Clutter'
import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import St from 'gi://St'

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { BaseModule, layout, makeTextLabel } from './baseModule.js'
import { formatError, http } from './httpClient.js'

const PING_HOST = '1.1.1.1'
const DOWNLOAD_URL = 'https://speed.cloudflare.com/__down?bytes='
const UPLOAD_URL = 'https://speed.cloudflare.com/__up'
const WARMUP_BYTES = 1024 * 1024

function readText(path) {
  try {
    const [ok, contents] = GLib.file_get_contents(path)
    if (!ok || !contents) return ''
    return new TextDecoder().decode(contents)
  } catch {
    return ''
  }
}

/** Uma casa decimal no padrão brasileiro. */
function decimal(value, digits = 1) {
  return value.toFixed(digits).replace('.', ',')
}

/** Velocidade "de verdade": 1000 bits por kb/s (o que o provedor anuncia). */
function formatBits(bitsPerSecond) {
  if (!Number.isFinite(bitsPerSecond) || bitsPerSecond <= 0) return '0 b/s'
  const units = ['b/s', 'kb/s', 'Mb/s', 'Gb/s']
  let value = bitsPerSecond
  let index = 0
  while (value >= 1000 && index < units.length - 1) {
    value /= 1000
    index++
  }
  return `${decimal(value, value >= 100 ? 0 : 1)} ${units[index]}`
}

/** Velocidade em bytes: 1024 por kB (o que aparece nos gerenciadores). */
function formatBytesRate(bytesPerSecond) {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '0 B/s'
  const units = ['B/s', 'kB/s', 'MB/s', 'GB/s']
  let value = bytesPerSecond
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index++
  }
  return `${decimal(value, value >= 100 ? 0 : 1)} ${units[index]}`
}

function formatRate(bytesPerSecond, unit) {
  return unit === 'bytes'
    ? formatBytesRate(bytesPerSecond)
    : formatBits(bytesPerSecond * 8)
}

/** Versão curta da barra: ↓12,4Mb (sem espaço, para caber no painel). */
function formatCompact(bytesPerSecond, unit) {
  const bits = unit !== 'bytes'
  const suffix = bits ? 'b' : 'B'
  const base = bits ? 1000 : 1024
  const steps = ['', 'k', 'M', 'G']
  let value = bits ? bytesPerSecond * 8 : bytesPerSecond
  let index = 0
  while (value >= base && index < steps.length - 1) {
    value /= base
    index++
  }
  const text = value >= 10 ? String(Math.round(value)) : decimal(value, 1)
  return `${text}${steps[index]}${suffix}`
}

function formatTotal(bytes) {
  const units = ['B', 'kB', 'MB', 'GB', 'TB']
  let value = Math.max(0, Number(bytes) || 0)
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index++
  }
  return `${decimal(value, value >= 100 ? 0 : 1)} ${units[index]}`
}

/** Contadores de /proc/net/dev por interface. */
function readInterfaces() {
  const stats = new Map()
  const lines = readText('/proc/net/dev').split('\n')

  for (const line of lines.slice(2)) {
    const colon = line.indexOf(':')
    if (colon < 0) continue

    const name = line.slice(0, colon).trim()
    if (!name) continue

    const fields = line
      .slice(colon + 1)
      .trim()
      .split(/\s+/)
      .map((value) => Number(value) || 0)

    stats.set(name, { rx: fields[0] ?? 0, tx: fields[8] ?? 0 })
  }

  return stats
}

/** Interface da rota padrão (destino 00000000 em /proc/net/route). */
function defaultInterface() {
  for (const line of readText('/proc/net/route').split('\n').slice(1)) {
    const fields = line.trim().split(/\s+/)
    if (fields.length > 2 && fields[1] === '00000000') return fields[0]
  }
  return null
}

export class NetMonitorModule extends BaseModule {
  static get moduleId() {
    return 'netmon'
  }

  enable() {
    this._stats = new Map()
    this._rates = new Map()
    this._previous = new Map()
    this._interface = null
    this._unit = 'bits'
    this._pinging = false
    this._testing = false
    this._lastTest = null
    this._lastLatency = null
    this._timerId = 0

    this._buildButton()
    this._buildMenu()
    this.attachButton(this._button)

    this._startTimer()

    this._settings.connectObject(
      'changed::netmon-interval', () => this._startTimer(), this)
    this._settings.connectObject(
      'changed::netmon-show-label', () => this._updateButton(), this)
    this._settings.connectObject(
      'changed::netmon-unit', () => {
        this._unit = this._settings.get_string('netmon-unit')
        this._updateButton()
        if (this._menu?.isOpen) this._render()
      }, this)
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

    this._previous.clear()
    this._rates.clear()
    super.destroy()
  }

  /* --------------------------------------------------------------- barra */

  _buildButton() {
    const box = this.makePanelBox({ spacing: 4 })
    this._icon = this.makeIcon('network-transmit-receive-symbolic')
    this._downLabel = makeTextLabel({ text: '—' })
    this._upLabel = makeTextLabel({ text: '—', dim: true })

    box.add_child(this._icon)
    box.add_child(this._downLabel)
    box.add_child(this._upLabel)

    this._button = this.makePanelButton(box)
    this._button.connect('clicked', () => this.toggleMenu())
    this._button.accessible_name = 'Rede e velocidade'
  }

  _updateButton() {
    const show = this._settings.get_boolean('netmon-show-label')
    this._downLabel.visible = show
    this._upLabel.visible = show
  }

  _startTimer() {
    if (this._timerId) {
      GLib.source_remove(this._timerId)
      this._timerId = 0
    }

    this._unit = this._settings.get_string('netmon-unit')
    this._updateButton()
    this._sample()

    const seconds = Math.max(1, this._settings.get_int('netmon-interval') || 1)
    this._timerId = GLib.timeout_add_seconds(
      GLib.PRIORITY_DEFAULT,
      seconds,
      () => {
        this._sample()
        return GLib.SOURCE_CONTINUE
      },
    )
  }

  /* ------------------------------------------------------------- popover */

  _buildMenu() {
    const { menu, manager } = this.makeMenu(this._button, { width: 380 })
    this._menu = menu
    this._menuManager = manager

    this.addTextItem(menu, 'Agora', { heading: true, dim: false })
    this._ifaceRow = this._addValueRow(menu, 'Interface')
    this._downRow = this._addValueRow(menu, 'Recebendo')
    this._upRow = this._addValueRow(menu, 'Enviando')
    this._totalRow = this._addValueRow(menu, 'Desde o boot')

    this.addTextItem(menu, 'Interfaces ativas', { heading: true, dim: false })
    this._interfaceSection = new PopupMenu.PopupMenuSection()
    menu.addMenuItem(this._interfaceSection)

    this.addTextItem(menu, 'Diagnóstico', { heading: true, dim: false })
    this._latencyRow = this._addValueRow(menu, 'Latência')

    this._pingItem = this.addActionItem(
      menu,
      'network-wireless-signal-good-symbolic',
      'Testar latência (ping)',
      () => this._testPing(),
    )

    this._speedItem = this.addActionItem(
      menu,
      'document-send-symbolic',
      'Testar velocidade (download e upload)',
      () => this._testSpeed(),
    )

    this._testStatus = this.addTextItem(
      menu,
      'O teste baixa e envia alguns MB para o speed.cloudflare.com.',
      { dim: true, wrap: true },
    )

    this._footer = this.addTextItem(menu, 'Aguardando a primeira amostra', {
      dim: true,
    })
  }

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

  _selectedInterface(stats) {
    const chosen = this._settings.get_string('netmon-interface').trim()
    if (chosen && stats.has(chosen)) return chosen
    if (this._interface && stats.has(this._interface)) return this._interface

    const route = defaultInterface()
    if (route && stats.has(route)) return route

    // Loopback só entra quando escolhido em Preferências: ele nunca é a
    // interface "principal" de quem quer ver o tráfego da internet.
    let busiest = null
    let most = -1
    for (const [name, values] of stats) {
      if (name === 'lo') continue
      const total = values.rx + values.tx
      if (total > most) {
        most = total
        busiest = name
      }
    }
    return busiest
  }

  _sample() {
    const now = GLib.get_monotonic_time() / 1000000
    const stats = readInterfaces()
    const rates = new Map()

    for (const [name, values] of stats) {
      const previous = this._previous.get(name)
      if (previous) {
        const delta = Math.max(0.2, now - previous.time)
        rates.set(name, {
          down: Math.max(0, (values.rx - previous.rx) / delta),
          up: Math.max(0, (values.tx - previous.tx) / delta),
        })
      }
    }

    this._stats = stats
    this._rates = rates
    this._previous = new Map()
    for (const [name, values] of stats)
      this._previous.set(name, { rx: values.rx, tx: values.tx, time: now })

    this._interface = this._selectedInterface(stats)
    this._updateButton()

    const rate = rates.get(this._interface) ?? { down: 0, up: 0 }
    this._downLabel.text = `↓${formatCompact(rate.down, this._unit)}`
    this._upLabel.text = `↑${formatCompact(rate.up, this._unit)}`

    if (this._menu?.isOpen) this._render()
  }

  _render() {
    if (!this._menu) return

    const name = this._interface
    const values = name ? this._stats.get(name) : null
    const rate = this._rates.get(name) ?? { down: 0, up: 0 }

    this._ifaceRow.text = name
      ? `${name}${name === defaultInterface() ? ' · rota padrão' : ''}`
      : 'Nenhuma interface com tráfego'
    this._downRow.text = name ? formatRate(rate.down, this._unit) : '—'
    this._upRow.text = name ? formatRate(rate.up, this._unit) : '—'
    this._totalRow.text = values
      ? `${formatTotal(values.rx)} ↓ · ${formatTotal(values.tx)} ↑`
      : '—'

    this._renderInterfaces()
    this._renderTest()

    const time = GLib.DateTime.new_now_local().format('%H:%M:%S')
    this._footer.label.text = `Atualizado às ${time}`
  }

  _renderInterfaces() {
    if (!this._interfaceSection) return
    this._interfaceSection.removeAll()

    const entries = [...this._stats.entries()]
      .filter(([name]) => name !== this._interface)
      .sort((a, b) => b[1].rx + b[1].tx - (a[1].rx + a[1].tx))
      .slice(0, 6)

    if (entries.length === 0) {
      const item = new PopupMenu.PopupBaseMenuItem({
        reactive: false,
        can_focus: false,
      })
      item.add_child(makeTextLabel({
        text: this._stats.size
          ? 'Nenhuma outra interface com tráfego'
          : 'Nenhuma interface de rede lida',
        dim: true,
      }))
      this._interfaceSection.addMenuItem(item)
      return
    }

    for (const [name, values] of entries) {
      const rate = this._rates.get(name) ?? { down: 0, up: 0 }
      const item = new PopupMenu.PopupBaseMenuItem({
        reactive: false,
        can_focus: false,
      })
      const row = layout({ x_expand: true, spacing: 8 })
      const label = makeTextLabel({ text: name, ellipsize: true })
      label.x_expand = true
      const down = makeTextLabel({
        text: `↓${formatCompact(rate.down, this._unit)}`,
        dim: true,
      })
      down.x_align = Clutter.ActorAlign.END
      const up = makeTextLabel({
        text: `↑${formatCompact(rate.up, this._unit)}`,
        dim: true,
      })
      up.x_align = Clutter.ActorAlign.END
      const total = makeTextLabel({
        text: formatTotal(values.rx + values.tx),
        dim: true,
      })
      total.set_style('min-width: 70px;')
      total.x_align = Clutter.ActorAlign.END

      row.add_child(label)
      row.add_child(down)
      row.add_child(up)
      row.add_child(total)
      item.add_child(row)
      this._interfaceSection.addMenuItem(item)
    }
  }

  onMenuOpen() {
    this._render()
  }

  _renderTest() {
    if (!this._testStatus) return

    if (this._lastTest) {
      const test = this._lastTest
      this._testStatus.label.text =
        `Último teste (${test.time}): ${decimal(test.down, 1)} Mb/s ↓ · ` +
        `${decimal(test.up, 1)} Mb/s ↑ · ${Math.round(test.latency)} ms`
      return
    }

    if (this._lastLatency !== null) {
      this._testStatus.label.text =
        `Latência para ${PING_HOST}: ${Math.round(this._lastLatency)} ms. ` +
        'O teste de velocidade baixa e envia MB para o speed.cloudflare.com.'
      return
    }

    if (!this._pinging && !this._testing) {
      this._testStatus.label.text =
        `O teste baixa e envia MB para o speed.cloudflare.com e mede o ` +
        `ping de ${PING_HOST}.`
    }
  }

  /* ---------------------------------------------------------- diagnóstico */

  _testPing() {
    if (this._pinging) return
    this._pinging = true
    this._pingItem.label.text = 'Testando latência…'
    this._pingItem.reactive = false

    let process
    try {
      process = Gio.Subprocess.new(
        ['/bin/ping', '-c', '4', '-W', '2', PING_HOST],
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
      )
    } catch (error) {
      this._finishPing(null, `Não foi possível executar o ping — ${error}`)
      return
    }

    process.communicate_utf8_async(
      null,
      this.cancellable,
      (source, result) => {
        let output = ''
        let detail = ''
        try {
          const [, stdout, stderr] = source.communicate_utf8_finish(result)
          output = stdout ?? ''
          detail = stderr ?? ''
        } catch (error) {
          this._finishPing(null, `Ping cancelado — ${error}`)
          return
        }

        const times = [...output.matchAll(/=\s*([\d.]+)\s*ms/g)]
          .map((match) => Number(match[1]))
          .filter((value) => Number.isFinite(value))

        if (times.length === 0) {
          const reason = detail.trim().split('\n').pop() || 'sem resposta'
          this._finishPing(null, `Sem resposta de ${PING_HOST} (${reason})`)
          return
        }

        const average = times.reduce((sum, value) => sum + value, 0) / times.length
        this._finishPing(average, null)
      },
    )
  }

  _finishPing(average, error) {
    this._pinging = false
    this._pingItem.label.text = 'Testar latência (ping)'
    this._pingItem.reactive = true

    if (error) {
      this._latencyRow.text = '—'
      this._testStatus.label.text = error
      return
    }

    this._latencyRow.text = `${Math.round(average)} ms · ${PING_HOST}`
    this._lastLatency = average
    if (this._lastTest) this._lastTest.latency = average
    this._renderTest()
  }

  /**
   * Teste de velocidade: um aquecimento curto (TLS, congestion control) e
   * depois o download e o upload cronometrados de verdade. A conta é bytes
   * transferidos ÷ tempo de parede, não a média que o servidor informa.
   */
  async _testSpeed() {
    if (this._testing) return
    this._testing = true
    this._speedItem.label.text = 'Testando velocidade…'
    this._speedItem.reactive = false
    this._testStatus.label.text = 'Aquecendo a conexão…'

    const sizeMB = Math.max(5, this._settings.get_int('netmon-test-size') || 25)
    const downloadBytes = sizeMB * 1024 * 1024
    const uploadBytes = Math.min(downloadBytes, 10 * 1024 * 1024)

    let latency = this._lastLatency ?? this._lastTest?.latency ?? null

    try {
      if (latency === null) latency = await this._measuredLatency()

      await http.fetchBytes(`${DOWNLOAD_URL}${WARMUP_BYTES}`, { ttl: 0 })
      this._testStatus.label.text = `Baixando ${sizeMB} MB…`

      let started = GLib.get_monotonic_time()
      const downloaded = await http.fetchBytes(`${DOWNLOAD_URL}${downloadBytes}`, {
        ttl: 0,
      })
      let seconds = (GLib.get_monotonic_time() - started) / 1000000
      const down = (downloaded.length * 8) / Math.max(0.001, seconds) / 1000000

      const upMB = Math.round(uploadBytes / (1024 * 1024))
      this._testStatus.label.text = `Enviando ${upMB} MB…`

      started = GLib.get_monotonic_time()
      await http.fetchBytes(UPLOAD_URL, {
        method: 'POST',
        body: 'x'.repeat(uploadBytes),
        contentType: 'application/octet-stream',
        ttl: 0,
      })
      seconds = (GLib.get_monotonic_time() - started) / 1000000
      const up = (uploadBytes * 8) / Math.max(0.001, seconds) / 1000000

      this._lastLatency = latency
      this._lastTest = {
        down,
        up,
        latency: latency ?? 0,
        time: GLib.DateTime.new_now_local().format('%H:%M'),
      }
      this._testStatus.label.text =
        `${decimal(down, 1)} Mb/s de download · ${decimal(up, 1)} Mb/s de ` +
        `upload · ${Math.round(latency ?? 0)} ms de latência`
    } catch (error) {
      this._testStatus.label.text =
        `Não foi possível completar o teste — ${formatError(error)}`
    } finally {
      this._testing = false
      this._speedItem.label.text = 'Testar velocidade (download e upload)'
      this._speedItem.reactive = true
      if (this._menu?.isOpen) this._renderTest()
    }
  }

  /** Latência por requisições curtas (o ping pode não ter permissão). */
  async _measuredLatency() {
    const samples = []
    for (let index = 0; index < 3; index++) {
      const started = GLib.get_monotonic_time()
      await http.fetchDocument(`${DOWNLOAD_URL}0`, { ttl: 0 })
      samples.push((GLib.get_monotonic_time() - started) / 1000)
    }
    return Math.min(...samples)
  }
}
