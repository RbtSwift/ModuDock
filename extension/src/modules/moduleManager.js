/*
 * Pad2PS Dock (Beta) — Módulos Extras: gerenciador.
 *
 * Um módulo só existe enquanto a chave `<id>-enabled` estiver ligada. Ligado, o
 * gerenciador cria a instância e insere o botão na caixa da barra escolhida em
 * `<id>-bar-position` (direita: antes da bandeja e do relógio; meio: depois do
 * botão Aplicativos, antes dos apps favoritos; esquerda: no canto esquerdo).
 * Sem essa chave, o módulo cai na caixa direita, como antes. Desligado,
 * destrói tudo (nenhum timeout, sinal ou ator fica para trás).
 *
 * Módulos que declaram a chave `<id>-monitor` ganham uma instância por painel:
 * -1 mostra em todos os monitores; 0, 1, 2… escolhe um só. Os demais módulos
 * continuam com uma instância única, no primeiro monitor.
 */

import GLib from 'gi://GLib'

import * as Main from 'resource:///org/gnome/shell/ui/main.js'

import { AiAssistantModule } from './aiAssistant.js'
import { ClipboardModule } from './clipboard.js'
import { EmojiPickerModule } from './emojiPicker.js'
import { FinanceModule } from './finance.js'
import { LiveAlertsModule } from './liveAlerts.js'
import { MusicPlayerModule } from './musicPlayer.js'
import { PomodoroModule } from './pomodoro.js'
import { QrShortenerModule } from './qrShortener.js'
import { RssReaderModule } from './rssReader.js'
import { TranslatorModule } from './translator.js'
import { WeatherModule } from './weather.js'

/* Ordem de exibição na barra (da esquerda para a direita dentro da caixa direita). */
const MODULE_CLASSES = [
  MusicPlayerModule,
  WeatherModule,
  FinanceModule,
  LiveAlertsModule,
  PomodoroModule,
  ClipboardModule,
  EmojiPickerModule,
  TranslatorModule,
  QrShortenerModule,
  AiAssistantModule,
  RssReaderModule,
]

/* Caixas nativas da barra onde um módulo pode morar. */
const MODULE_BOXES = ['left', 'center', 'right']

export class ModuleManager {
  constructor(extension, settings) {
    this._extension = extension
    this._settings = settings
    this._modules = new Map()
    this._buttons = new Map()
    this._boxWatchers = new Map()
    this._panel = null
    this._monitorsId = 0
    this._retryId = 0
    this._layoutRetries = 0
    this._enabled = false
  }

  /* -------------------------------------------------------------- ciclo */

  enable() {
    if (this._enabled) return
    this._enabled = true

    this._syncAll()
    this._settings.connectObject('changed', (_settings, key) => this._onKeyChanged(key), this)

    this._monitorsId = Main.layoutManager.connect('monitors-changed', () => {
      this._panel = null
      this._rebuildAll()
    })
  }

  disable() {
    if (!this._enabled) return
    this._enabled = false

    this._settings.disconnectObject(this)
    if (this._monitorsId) {
      Main.layoutManager.disconnect(this._monitorsId)
      this._monitorsId = 0
    }
    if (this._retryId) {
      GLib.source_remove(this._retryId)
      this._retryId = 0
    }

    this._destroyAll()
    this._panel = null
  }

  _onKeyChanged(key) {
    if (key.endsWith('-monitor')) {
      const moduleId = key.slice(0, -'-monitor'.length)
      const moduleClass = MODULE_CLASSES.find((candidate) => candidate.moduleId === moduleId)
      if (!moduleClass) return

      this._disableModule(moduleId)
      if (this._settings.get_boolean(`${moduleId}-enabled`)) this._enableModule(moduleClass)
      return
    }

    if (key.endsWith('-bar-position')) {
      this._reorder()
      return
    }

    if (!key.endsWith('-enabled')) return
    const moduleId = key.slice(0, -'-enabled'.length)
    const moduleClass = MODULE_CLASSES.find((candidate) => candidate.moduleId === moduleId)
    if (!moduleClass) return

    if (this._settings.get_boolean(key)) this._enableModule(moduleClass)
    else this._disableModule(moduleId)
  }

  _syncAll() {
    for (const moduleClass of MODULE_CLASSES) {
      const key = `${moduleClass.moduleId}-enabled`
      if (this._settings.get_boolean(key)) this._enableModule(moduleClass)
    }
  }

  _rebuildAll() {
    this._destroyAll()
    this._syncAll()
  }

  _enableModule(moduleClass) {
    const targets = this._monitorTargets(moduleClass)

    targets.forEach((entry, position) => {
      // A primeira instância mantém o id puro; as demais ganham o monitor.
      const key = position === 0 ? moduleClass.moduleId : `${moduleClass.moduleId}@${entry.index}`
      if (this._modules.has(key)) return

      const module = new moduleClass(this._host(entry), this._settings)
      this._modules.set(key, module)

      try {
        module.enable()
      } catch (error) {
        logError(error, `Pad2PS Dock (Beta): falha ao ativar o módulo ${key}`)
        this._destroyModule(key)
      }
    })
  }

  _disableModule(id) {
    for (const key of [...this._modules.keys()]) {
      if (key === id || key.startsWith(`${id}@`)) this._destroyModule(key)
    }
    this._reorder()
  }

  _destroyModule(key) {
    const module = this._modules.get(key)
    if (!module) return

    this._buttons.delete(module)
    try {
      module.destroy()
    } catch (error) {
      logError(error, `Pad2PS Dock (Beta): falha ao desativar o módulo ${key}`)
    }
    this._modules.delete(key)
  }

  _destroyAll() {
    for (const key of [...this._modules.keys()]) this._destroyModule(key)
    this._buttons.clear()

    for (const [box, id] of this._boxWatchers) {
      if (box) box.disconnect(id)
    }
    this._boxWatchers.clear()
  }

  /* ---------------------------------------------------- painéis/monitores */

  /** Painéis vivos, na ordem dos monitores (um por monitor). */
  _panelEntries() {
    const entries = []
    const panels = global.pad2psDock?.panels ?? []

    panels.forEach((entry, index) => {
      if (entry?.panel)
        entries.push({ panel: entry.panel, geom: entry.geom ?? null, index, host: entry })
    })

    if (!entries.length && Main.panel)
      entries.push({ panel: Main.panel, geom: { h: Main.panel.height }, index: 0, host: null })

    return entries
  }

  /**
   * Em quais painéis este módulo deve aparecer. Sem a chave `<id>-monitor`, só
   * no primeiro. Com -1, em todos; com 0, 1, 2…, no monitor correspondente.
   */
  _monitorTargets(moduleClass) {
    const entries = this._panelEntries()
    if (!entries.length) return []

    const key = `${moduleClass.moduleId}-monitor`
    if (!this._settings.settings_schema?.has_key(key)) return entries.slice(0, 1)

    const choice = this._settings.get_int(key)
    if (choice < 0) return entries

    const match = entries.filter((entry) => entry.index === choice)
    return match.length ? match : entries.slice(0, 1)
  }

  /**
   * O que o módulo enxerga como manager: o mesmo painel do começo ao fim, para
   * o botão nunca pular de monitor sozinho.
   */
  _host(entry) {
    return {
      panel: entry.panel,
      panelHeight: entry.geom?.h ?? entry.panel?.height ?? 48,
      attach: (button, module) => this._attach(button, module, entry),
      refresh: () => this._reorder(),
    }
  }

  /* --------------------------------------------------------------- barra */

  get panel() {
    if (this._panel?.panel) return this._panel.panel
    this._panel = this._findPanel()
    return this._panel?.panel ?? null
  }

  get panelHeight() {
    const panel = this.panel
    return this._panel?.geom?.h ?? panel?.height ?? 48
  }

  _findPanel() {
    const panels = global.pad2psDock?.panels ?? []
    const first = panels.find((candidate) => candidate?.panel)
    if (first) return first
    return Main.panel ? { panel: Main.panel, geom: { h: Main.panel.height } } : null
  }

  /** Chamado por BaseModule.attachButton(). */
  attach(button, module) {
    this._attach(button, module, this._findPanel())
  }

  _attach(button, module, entry) {
    this._buttons.set(module, { button, entry })
    this._reorder()

    // Anexar antes de o painel definitivo existir deixa o layout sem a caixa
    // esquerda: uma nova passada, com o painel já publicado, recalcula os grupos.
    if (!entry?.panel || !entry.host?.refreshModuleLayout) this._retryAttach()
  }

  /** Onde este módulo pediu para ficar (chave `<id>-bar-position`). */
  _modulePosition(moduleClass) {
    const key = `${moduleClass.moduleId}-bar-position`
    const schema = this._settings.settings_schema
    if (!schema || !schema.has_key(key)) return 'right'

    const value = this._settings.get_string(key)
    return MODULE_BOXES.includes(value) ? value : 'right'
  }

  /**
   * A caixa dos módulos só entra no layout do painel quando tem conteúdo.
   * Garante que ela continue visível se o painel recalcular os grupos.
   */
  _ensureBoxVisible(box) {
    if (!box) return

    if (!this._boxWatchers.has(box)) {
      const id = box.connect('notify::visible', () => {
        if (!box.visible && box.get_n_children() > 0) box.visible = true
      })
      this._boxWatchers.set(box, id)
    }

    if (!box.visible) box.visible = true
  }

  /** Reinsere os botões na caixa escolhida de cada painel. */
  _reorder() {
    if (!this._enabled) return

    // O módulo pode ter sido anexado antes de o painel definitivo existir;
    // nesse caso a entrada guardada é só um substituto sem o layout do painel.
    const liveByPanel = new Map(this._panelEntries().map((entry) => [entry.panel, entry]))
    const groups = new Map()

    for (const moduleClass of MODULE_CLASSES) {
      for (const [key, module] of this._modules) {
        if (key !== moduleClass.moduleId && !key.startsWith(`${moduleClass.moduleId}@`)) continue

        const record = this._buttons.get(module)
        if (!record?.entry?.panel) continue

        const entry = liveByPanel.get(record.entry.panel) ?? record.entry
        if (entry !== record.entry) this._buttons.set(module, { ...record, entry })

        const list = groups.get(entry) ?? []
        list.push({ moduleClass, button: record.button })
        groups.set(entry, list)
      }
    }

    if (!groups.size) {
      this._retryAttach()
      return
    }

    let attached = false
    let pendingLayout = false

    for (const [entry, items] of groups) {
      const panel = entry.panel
      const boxes = {
        left: panel._pad2psModulesBox ?? null,
        center: panel._centerBox ?? null,
        right: panel._rightBox ?? null,
      }
      if (!boxes.left && !boxes.center && !boxes.right) continue

      let rightIndex = 0

      for (const { moduleClass, button } of items) {
        const preferred = this._modulePosition(moduleClass)
        const name = boxes[preferred] ? preferred : 'right'
        const box = boxes[name]
        if (!box) continue

        if (name !== 'right') this._ensureBoxVisible(box)

        if (button.get_parent() === box) {
          attached = true
          if (name === 'right') rightIndex++
          continue
        }

        if (button.get_parent()) button.get_parent().remove_child(button)

        // À direita o módulo entra no começo da caixa, à esquerda da bandeja e
        // do relógio. No meio e à esquerda ele entra no fim: assim fica depois
        // do botão Aplicativos, entre ele e os apps favoritos.
        if (name === 'right') {
          box.insert_child_at_index(button, rightIndex)
          rightIndex++
        } else {
          box.add_child(button)
        }
        attached = true
      }

      // A caixa dos módulos entra no layout do painel só quando tem conteúdo;
      // depois de mover um módulo para lá o painel precisa recalcular.
      entry.host?.refreshModuleLayout?.()

      if (!entry.host?.refreshModuleLayout) pendingLayout = true
    }

    if (!attached) this._retryAttach()
    else if (pendingLayout && this._layoutRetries < 20) {
      this._layoutRetries++
      this._retryAttach()
    } else if (!pendingLayout) this._layoutRetries = 0
  }

  _retryAttach() {
    if (this._retryId || !this._enabled) return

    this._retryId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
      this._retryId = 0
      this._panel = null
      this._reorder()
      return GLib.SOURCE_REMOVE
    })
  }
}
