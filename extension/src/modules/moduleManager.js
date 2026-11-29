/*
 * Pad2PS Dock (Beta) — Módulos Extras: gerenciador.
 *
 * Um módulo só existe enquanto a chave `<id>-enabled` estiver ligada. Ligado, o
 * gerenciador cria a instância e insere o botão no início da caixa direita da
 * barra do Dash to Panel — à esquerda da bandeja do sistema e do relógio, que
 * são os outros filhos dessa mesma caixa. Desligado, destrói tudo (nenhum
 * timeout, sinal ou ator fica para trás).
 */

import GLib from 'gi://GLib'

import * as Main from 'resource:///org/gnome/shell/ui/main.js'

import { AiAssistantModule } from './aiAssistant.js'
import { ClipboardModule } from './clipboard.js'
import { EmojiPickerModule } from './emojiPicker.js'
import { FinanceModule } from './finance.js'
import { LiveAlertsModule } from './liveAlerts.js'
import { MusicPlayerModule } from './musicPlayer.js'
import { ParcelTrackerModule } from './parcelTracker.js'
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
  ParcelTrackerModule,
  RssReaderModule,
]

export class ModuleManager {
  constructor(extension, settings) {
    this._extension = extension
    this._settings = settings
    this._modules = new Map()
    this._buttons = new Map()
    this._panel = null
    this._monitorsId = 0
    this._retryId = 0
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
      this._retryAttach()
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

    for (const module of this._modules.values()) module.destroy()
    this._modules.clear()
    this._buttons.clear()
    this._panel = null
  }

  _onKeyChanged(key) {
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

  _enableModule(moduleClass) {
    const id = moduleClass.moduleId
    if (this._modules.has(id)) return

    const module = new moduleClass(this, this._settings)
    this._modules.set(id, module)

    try {
      module.enable()
    } catch (error) {
      logError(error, `Pad2PS Dock (Beta): falha ao ativar o módulo ${id}`)
      this._disableModule(id)
    }
  }

  _disableModule(id) {
    const module = this._modules.get(id)
    if (!module) return

    this._buttons.delete(module)
    try {
      module.destroy()
    } catch (error) {
      logError(error, `Pad2PS Dock (Beta): falha ao desativar o módulo ${id}`)
    }
    this._modules.delete(id)
    this._reorder()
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
    this._buttons.set(module, button)
    this._reorder()

    if (!this.panel)
      this._retryAttach()
  }

  /** Reinsere todos os botões na ordem do registro, no começo da caixa direita. */
  _reorder() {
    const panel = this.panel
    const box = panel?._rightBox
    if (!box) {
      this._retryAttach()
      return
    }

    let index = 0
    for (const moduleClass of MODULE_CLASSES) {
      const module = this._modules.get(moduleClass.moduleId)
      if (!module) continue

      const button = this._buttons.get(module)
      if (!button || button.get_parent() === box) {
        if (button && button.get_parent() === box) index++
        continue
      }

      box.insert_child_at_index(button, index)
      index++
    }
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
