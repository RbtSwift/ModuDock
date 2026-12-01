/*
 * ModuDock — Módulos Extras: gerenciador.
 *
 * Porte do ModuleManager do ModuDock. Aqui ele fala com as caixas da
 * barra do Zorin (global.zorinTaskbar.panels, panel._leftBox/_centerBox/
 * _rightBox) em vez do global.pad2psDock — o resto do contrato com os módulos é
 * o mesmo: um módulo só existe enquanto a chave `<id>-enabled` estiver ligada,
 * e o botão vai para a caixa da barra escolhida em `<id>-bar-position`
 * (antes do menu, depois do menu entre ele e os apps, ou junto dos
 * indicadores do sistema). Sem essas chaves — só o player de música as tem —
 * o módulo fica junto dos indicadores, no primeiro monitor.
 *
 * Desligado, o módulo é destruído por inteiro: nenhum timeout, sinal ou ator
 * fica para trás.
 */

import Clutter from 'gi://Clutter'
import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import St from 'gi://St'

import * as Main from 'resource:///org/gnome/shell/ui/main.js'

import { AiAssistantModule } from './aiAssistant.js'
import { BrowserShareService } from './browserShare.js'
import { ClipboardModule } from './clipboard.js'
import { ConnectBrowserModule } from './connectBrowser.js'
import { ConnectCallsModule } from './connectCalls.js'
import { ConnectClipboardModule } from './connectClipboard.js'
import { ConnectFilesModule } from './connectFiles.js'
import { ConnectMediaModule } from './connectMedia.js'
import { ConnectNotifyModule } from './connectNotify.js'
import { ConnectScreenModule } from './connectScreen.js'
import { ConnectStorageModule } from './connectStorage.js'
import { ColorPickerModule } from './colorPicker.js'
import { CommandLauncherModule } from './commandLauncher.js'
import { EmojiPickerModule } from './emojiPicker.js'
import { FinanceModule } from './finance.js'
import { LiveAlertsModule } from './liveAlerts.js'
import { MusicPlayerModule } from './musicPlayer.js'
import { NetMonitorModule } from './netMonitor.js'
import { PhoneCallsService } from './phoneCalls.js'
import { PhoneClipboardService } from './phoneClipboard.js'
import { PhoneFilesService } from './phoneFiles.js'
import { resolveMonitorTargets } from './monitorTargets.js'
import { PhoneLinkModule } from './phoneLink.js'
import { getPhoneLinkCore, resetPhoneLinkCore } from './phoneLinkCore.js'
import { MprisAdapter, PhoneMediaControlService, SystemVolume } from './phoneMediaControl.js'
import { PhoneNotificationsService } from './phoneNotifications.js'
import { createCallNotifier, createNativeNotifier } from './phoneNotifySource.js'
import { PhoneScreenMirrorService, ScrcpyRunner } from './phoneScreenMirror.js'
import { PhoneStorageService, GvfsMount } from './phoneStorage.js'
import { PomodoroModule } from './pomodoro.js'
import { QrShortenerModule } from './qrShortener.js'
import { RssReaderModule } from './rssReader.js'
import { TaskManagerModule } from './taskManager.js'
import { WeatherModule } from './weather.js'

/*
 * Botões fixos: não são módulos de Preferências e não têm interruptor. O
 * Celular mora junto dos indicadores do sistema (rede, Wi‑Fi, energia), como
 * o Wi‑Fi e o Bluetooth do próprio Shell, e por isso entra sempre — em todos
 * os monitores (`allMonitors`).
 *
 * Os oito recursos da aba Connect NÃO ficam aqui: são módulos opcionais, com
 * interruptor, posição e monitor próprios, e só aparecem na barra quando o
 * usuário liga cada um em Preferências → Connect.
 */
const FIXED_MODULES = [PhoneLinkModule]

/* Ordem de exibição na barra (da esquerda para a direita dentro da caixa). */
const MODULE_CLASSES = [
  MusicPlayerModule,
  WeatherModule,
  FinanceModule,
  LiveAlertsModule,
  PomodoroModule,
  ClipboardModule,
  EmojiPickerModule,
  QrShortenerModule,
  AiAssistantModule,
  RssReaderModule,
  TaskManagerModule,
  NetMonitorModule,
  CommandLauncherModule,
  ColorPickerModule,
  // Aba Connect: opcionais, desligados por padrão, com popover próprio.
  ConnectFilesModule,
  ConnectBrowserModule,
  ConnectClipboardModule,
  ConnectNotifyModule,
  ConnectMediaModule,
  ConnectCallsModule,
  ConnectStorageModule,
  ConnectScreenModule,
]

/* Caixas nativas da barra onde um módulo pode morar. */
const MODULE_BOXES = ['left', 'center', 'right']

export class ZorinModules {
  /**
   * @param {Gio.Settings} settings schema org.gnome.shell.extensions.zorin-modules
   */
  constructor(settings) {
    this._settings = settings
    this._modules = new Map()
    this._buttons = new Map()
    this._boxWatchers = new Map()
    this._panel = null
    this._monitorsId = 0
    this._retryId = 0
    this._layoutRetries = 0
    this._heightWatchers = new Map()
    this._lastHeights = new Map()
    this._builtHeights = new Map()
    this._heightRebuildId = 0
    this._settleId = 0
    this._enabled = false
    this._phone = null
    this._phoneSubscriptions = []

    // Módulos da aba Connect: não são botões da barra, são serviços ligados
    // pelos interruptores da página Connect (arquivos P2P e navegador).
    this._files = null
    this._browse = null
    this._clipboard = null
    this._notify = null
    this._media = null
    this._calls = null
    this._storage = null
    this._screen = null
    this._fixedHitId = 0
  }

  /* -------------------------------------------------------------- ciclo */

  enable() {
    if (this._enabled) return
    this._enabled = true

    // O núcleo do celular só sobe com o módulo ligado; os módulos com
    // `requiresPhone` leem o estado dele para ficarem bloqueados.
    this._syncPhoneCore()
    this._syncConnectServices()

    this._syncAll()
    this._settings.connectObject(
      'changed',
      (_settings, key) => this._onKeyChanged(key),
      this,
    )

    this._monitorsId = Main.layoutManager.connect('monitors-changed', () => {
      this._panel = null
      this._rebuildAll()
    })

    // A barra termina de se montar depois do enable (tema, tamanho do painel e
    // caixas dos módulos): uma conferida tardia garante que a pílula e os
    // popovers usem a altura e as caixas definitivas.
    this._settleId = GLib.timeout_add_seconds(
      GLib.PRIORITY_DEFAULT,
      3,
      () => {
        this._settleId = 0
        if (!this._enabled) return GLib.SOURCE_REMOVE
        for (const entry of this._panelEntries())
          this._checkHeightMismatch(entry.panel)
        this._panel = null
        this._reorder()
        return GLib.SOURCE_REMOVE
      },
    )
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
    if (this._settleId) {
      GLib.source_remove(this._settleId)
      this._settleId = 0
    }
    if (this._heightRebuildId) {
      GLib.source_remove(this._heightRebuildId)
      this._heightRebuildId = 0
    }
    for (const [panel, id] of this._heightWatchers) panel.disconnect(id)
    this._heightWatchers.clear()
    this._lastHeights.clear()
    this._builtHeights.clear()

    this._destroyAll()
    this._panel = null

    this._files?.disable()
    this._files = null
    this._browse?.disable()
    this._browse = null
    this._clipboard?.disable()
    this._clipboard = null
    this._notify?.disable()
    this._notify = null
    this._calls?.disable()
    this._calls = null
    this._media?.disable()
    this._media = null
    this._storage?.disable()
    this._storage = null
    this._screen?.disable()
    this._screen = null

    if (this._fixedHitId) {
      GLib.source_remove(this._fixedHitId)
      this._fixedHitId = 0
    }

    for (const id of this._phoneSubscriptions ?? []) this._phone?.bus?.off(id)
    this._phoneSubscriptions = []
    resetPhoneLinkCore()
    this._phone = null
  }

  _onKeyChanged(key) {
    // Pedidos das Preferências para os módulos que agem na hora (o popover
    // faz o mesmo por clique direto no serviço).
    if (key === 'connect-ring-request') {
      this._calls?.toggleRing()
      return
    }

    if (key === 'connect-storage-request') {
      const request = this._settings.get_string(key)
      if (!request) return
      this._settings.set_string(key, '')
      if (request === 'mount') this._storage?.mountAndOpen()
      else if (request === 'unmount') this._storage?.unmount()
      else if (request === 'info') this._storage?.requestInfo()
      return
    }

    if (key === 'connect-screen-request') {
      const request = this._settings.get_string(key)
      if (!request) return
      this._settings.set_string(key, '')
      if (request === 'start') this._screen?.start()
      else if (request === 'stop') this._screen?.stop()
      return
    }

    if (key.endsWith('-monitor')) {
      const moduleId = key.slice(0, -'-monitor'.length)
      const moduleClass = MODULE_CLASSES.find(
        (candidate) => candidate.moduleId === moduleId,
      )
      if (!moduleClass) return

      this._disableModule(moduleId)
      if (this._settings.get_boolean(`${moduleId}-enabled`))
        this._enableModule(moduleClass)
      return
    }

    if (key.endsWith('-bar-position')) {
      this._reorder()
      return
    }

    if (!key.endsWith('-enabled')) return
    const moduleId = key.slice(0, -'-enabled'.length)
    const moduleClass = MODULE_CLASSES.find(
      (candidate) => candidate.moduleId === moduleId,
    )

    // Os oito recursos do Connect têm módulo e serviço com a mesma chave: o
    // serviço sobe antes do módulo para o popover já nascer com o estado certo.
    if (moduleId.startsWith('connect-')) {
      this._syncConnectServices()
      this._syncPhoneGate()
    }

    if (!moduleClass) return

    if (this._settings.get_boolean(key)) this._enableModule(moduleClass)
    else this._disableModule(moduleId)
  }

  _syncAll() {
    // Fixos primeiro: o Celular existe com a extensão ligada ou desligada.
    for (const moduleClass of FIXED_MODULES) this._enableModule(moduleClass)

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
      const key =
        position === 0 ? moduleClass.moduleId : `${moduleClass.moduleId}@${entry.index}`
      if (this._modules.has(key)) return

      const module = new moduleClass(this._host(entry), this._settings)
      this._modules.set(key, module)

      try {
        module.enable()
        if (moduleClass.requiresPhone)
          module.setPhoneLocked(!this._phone?.isDeviceConnected)
      } catch (error) {
        logError(
          error,
          `ModuDock: falha ao ativar o módulo ${key}`,
        )
        this._destroyModule(key)
      }
    })
  }

  /**
   * Sobe o núcleo do celular junto com a extensão: o botão é fixo na barra,
   * então não existe interruptor para ligá-lo. Desligar a extensão chama
   * disable(), que solta as portas UDP/TCP e encerra as sessões.
   */
  _syncPhoneCore() {
    if (this._phone) return

    this._phone = getPhoneLinkCore(this._settings)
    this._phone.enable()
    this._phoneSubscriptions = [
      this._phone.bus.on('device.connected', () => this._syncPhoneGate()),
      this._phone.bus.on('device.disconnected', () => this._syncPhoneGate()),
    ]
    this._syncPhoneGate()
  }

  /**
   * Bloqueio condicional: módulos que declaram `requiresPhone` ficam
   * inacessíveis enquanto nenhum celular estiver conectado e voltam sozinhos
   * quando a sessão começa.
   */
  _syncPhoneGate() {
    const connected = this._phone?.isDeviceConnected ?? false

    // Espelho para as Preferências: lá não existe acesso ao núcleo do Shell.
    try {
      this._settings.set_boolean('phone-connected', connected)
    } catch {
      // schema antigo sem a chave
    }

    this._files?.syncPhoneState?.(connected)
    this._clipboard?.syncPhoneState?.(connected)
    this._notify?.syncPhoneState?.(connected)
    this._media?.syncPhoneState?.(connected)
    this._calls?.syncPhoneState?.(connected)
    this._storage?.syncPhoneState?.(connected)
    this._screen?.syncPhoneState?.(connected)

    for (const module of this._modules.values()) {
      if (!module?.constructor?.requiresPhone) continue

      try {
        module.setPhoneLocked(!connected)
      } catch (error) {
        logError(error, 'ModuDock: falha ao bloquear módulo do celular')
      }
    }
  }

  /**
   * Sobe/derruba os serviços da aba Connect conforme os interruptores. Sem
   * celular conectado o serviço de arquivos continua existindo (ele espera a
   * sessão), mas o popover e as Preferências o mostram bloqueado.
   */
  _syncConnectServices() {
    // Schema antigo (extensão instalada sem make build) não tem as chaves: o
    // gerenciador não pode cair por causa disso.
    const read = (key) => {
      try {
        return this._settings.get_boolean(key)
      } catch {
        return false
      }
    }

    const filesEnabled = read('connect-files-enabled')
    const browserEnabled = read('connect-browser-enabled')
    const clipboardEnabled = read('connect-clipboard-enabled')
    const notifyEnabled = read('connect-notify-enabled')
    const mediaEnabled = read('connect-media-enabled')
    const callsEnabled = read('connect-calls-enabled')
    const storageEnabled = read('connect-storage-enabled')
    const screenEnabled = read('connect-screen-enabled')

    if (filesEnabled && !this._files) {
      this._files = new PhoneFilesService(this._phone, this._settings)
      this._files.enable()
    } else if (!filesEnabled && this._files) {
      this._files.disable()
      this._files = null
    }

    if (browserEnabled && !this._browse) {
      this._browse = new BrowserShareService(this._phone, this._settings, {
        files: this._files,
      })
      this._browse.enable()
    } else if (!browserEnabled && this._browse) {
      this._browse.disable()
      this._browse = null
    }

    if (clipboardEnabled && !this._clipboard) {
      this._clipboard = new PhoneClipboardService(this._phone, this._settings, {
        clipboard: new ShellClipboard(),
      })
      this._clipboard.enable()
    } else if (!clipboardEnabled && this._clipboard) {
      this._clipboard.disable()
      this._clipboard = null
    }

    if (notifyEnabled && !this._notify) {
      this._notify = new PhoneNotificationsService(this._phone, this._settings, {
        notifier: createNativeNotifier({
          onDismiss: (id) => this._notify?.dismiss(id),
          onReply: (id, text) => this._notify?.replyFromUi(id, text),
        }),
      })
      this._notify.enable()
    } else if (!notifyEnabled && this._notify) {
      this._notify.disable()
      this._notify = null
    }

    if (mediaEnabled && !this._media) {
      this._media = new PhoneMediaControlService(this._phone, this._settings, {
        mpris: new MprisAdapter(),
        volume: new SystemVolume(),
      })
      this._media.enable()
    } else if (!mediaEnabled && this._media) {
      this._media.disable()
      this._media = null
    }

    if (callsEnabled && !this._calls) {
      const manager = this
      // O Módulo 6 usa a mídia do Módulo 5 para pausar e retomar o PC, e
      // continua funcionando quando ele está desligado: os métodos viram
      // "nada a fazer".
      const mediaHost = {
        get enabled() {
          return Boolean(manager._media)
        },
        get pc() {
          return manager._media?.pc ?? null
        },
        pauseLocal: () => manager._media?.pauseLocal?.() ?? false,
        playLocal: () => manager._media?.playLocal?.() ?? false,
      }

      this._calls = new PhoneCallsService(this._phone, this._settings, {
        banner: createCallNotifier(),
        media: mediaHost,
      })
      this._calls.enable()
    } else if (!callsEnabled && this._calls) {
      this._calls.disable()
      this._calls = null
    }

    if (storageEnabled && !this._storage) {
      this._storage = new PhoneStorageService(this._phone, this._settings, {
        mount: new GvfsMount(),
      })
      this._storage.enable()
    } else if (!storageEnabled && this._storage) {
      this._storage.disable()
      this._storage = null
    }

    if (screenEnabled && !this._screen) {
      this._screen = new PhoneScreenMirrorService(this._phone, this._settings, {
        runner: new ScrcpyRunner(),
      })
      this._screen.enable()
    } else if (!screenEnabled && this._screen) {
      this._screen.disable()
      this._screen = null
    }

    if (!this._files && this._browse) this._browse.setFilesService?.(null)
    else if (this._files && this._browse) this._browse.setFilesService?.(this._files)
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
      logError(
        error,
        `ModuDock: falha ao desativar o módulo ${key}`,
      )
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

  /**
   * Painéis vivos da barra do Zorin, na ordem dos monitores (um por monitor).
   * global.zorinTaskbar.panels é publicado por PanelManager.enable().
   */
  _panelEntries() {
    const entries = []
    const panels = global.zorinTaskbar?.panels ?? []

    panels.forEach((entry, index) => {
      if (entry?.panel)
        entries.push({ panel: entry.panel, host: entry, index })
    })

    if (!entries.length && Main.panel)
      entries.push({ panel: Main.panel, host: null, index: 0 })

    return entries
  }

  /**
   * Em quais painéis este módulo deve aparecer. Sem a chave `<id>-monitor`, só
   * no primeiro. Com -1, em todos; com 0, 1, 2…, no monitor correspondente.
   */
  _monitorTargets(moduleClass) {
    const key = `${moduleClass.moduleId}-monitor`
    const hasKey = Boolean(this._settings.settings_schema?.has_key(key))

    // Schema antigo (extensão instalada sem make build): sem a chave, o módulo
    // fica só no primeiro monitor — e get_int() de chave inexistente derrubaria
    // o enable inteiro.
    let choice = 0
    if (hasKey) {
      try {
        choice = this._settings.get_int(key)
      } catch {
        choice = 0
      }
    }

    return resolveMonitorTargets(this._panelEntries(), {
      allMonitors: Boolean(moduleClass.allMonitors),
      hasKey,
      choice,
    })
  }

  /**
   * O que o módulo enxerga como manager: o mesmo painel do começo ao fim, para
   * o botão nunca pular de monitor sozinho.
   */
  _host(entry) {
    const owner = this

    return {
      panel: entry.panel,
      panelHeight: this._panelHeightFor(entry),
      // getters: o núcleo e os serviços do Connect podem subir depois deste
      // módulo entrar na barra
      get phone() {
        return owner._phone
      },
      get files() {
        return owner._files
      },
      get share() {
        return owner._browse
      },
      get clipboard() {
        return owner._clipboard
      },
      get notify() {
        return owner._notify
      },
      get media() {
        return owner._media
      },
      get calls() {
        return owner._calls
      },
      get storage() {
        return owner._storage
      },
      get screen() {
        return owner._screen
      },
      attach: (button, module) => this._attach(button, module, entry),
      refresh: () => this._reorder(),
      closeMenus: (module) => this.closeMenus(module),
      livePanel: () => this._livePanelFor(entry),
    }
  }

  /**
   * Painel vivo equivalente a uma entrada.
   *
   * No login o módulo pode nascer antes de `global.zorinTaskbar.panels`
   * existir e ficar preso ao substituto (`Main.panel`, a barra padrão do
   * GNOME, escondida no topo). Nesse caso devolvemos o painel de verdade do
   * mesmo monitor: sem isso o popover do módulo abre colado no canto superior
   * esquerdo, abaixo de uma barra que não é a do Zorin.
   */
  _livePanelFor(entry) {
    const panels = this._panelEntries()
    if (!panels.length) return entry?.panel ?? null
    if (panels.some((candidate) => candidate.panel === entry?.panel))
      return entry.panel

    const sameIndex = panels.find((candidate) => candidate.index === entry?.index)
    return (sameIndex ?? panels[0]).panel
  }

  /**
   * Um popover por vez: sem isso um módulo podia ficar aberto por baixo do
   * outro (cada módulo tem o próprio PopupMenuManager).
   */
  closeMenus(except = null) {
    for (const module of this._modules.values()) {
      if (module === except) continue
      if (module._menu?.isOpen) module._menu.close()
    }
  }

  /**
   * Altura real da barra.
   *
   * `panel.height` sozinho mentia no login: o painel do Zorin nasce com 32 px
   * e só depois o tema aplica os 48 px, então a pílula era desenhada para uma
   * barra que não existia mais (ficava fina e com o texto apertado). A caixa
   * do painel (`Main.layoutManager.panelBox`) é a que carrega o tamanho final,
   * então usamos a maior das duas.
   */
  _panelHeightFor(entry) {
    const box = Main.layoutManager.panelBox
    const height =
      Math.max(entry.panel?.height ?? 0, box?.height ?? 0) || 48

    // Guardado para comparar depois: se a barra crescer no login, os módulos
    // são recriados com a altura definitiva (senão a pílula fica fina).
    this._builtHeights.set(entry.panel, height)

    return height
  }

  /* --------------------------------------------------------------- barra */

  get panel() {
    if (this._panel?.panel) return this._panel.panel
    this._panel = this._findPanel()
    return this._panel?.panel ?? null
  }

  get panelHeight() {
    const panel = this.panel
    return (
      Math.max(panel?.height ?? 0, Main.layoutManager.panelBox?.height ?? 0) || 48
    )
  }

  _findPanel() {
    const panels = global.zorinTaskbar?.panels ?? []
    const first = panels.find((candidate) => candidate?.panel)
    if (first) return first
    return Main.panel ? { panel: Main.panel } : null
  }

  /** Chamado por BaseModule.attachButton(). */
  attach(button, module) {
    this._attach(button, module, this._findPanel())
  }

  _attach(button, module, entry) {
    this._buttons.set(module, { button, entry })
    this._reorder()

    if (!entry?.panel) this._retryAttach()
  }

  /** Onde este módulo pediu para ficar (chave `<id>-bar-position`). */
  _modulePosition(moduleClass) {
    if (moduleClass.fixedPosition) return moduleClass.fixedPosition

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

  /**
   * Posição visual de uma caixa da barra. O layout da barra é configurável
   * (`panel-element-positions`): no layout centralizado do Zorin a caixa
   * "esquerda" fica em `centerMonitor` e a "central" em `stackedBR`, então o
   * nome da caixa não diz onde ela aparece na tela.
   */
  _sideOfBox(panel, box) {
    for (const group of panel._elementGroups ?? []) {
      for (const element of group.elements ?? []) {
        if (element?.actor !== box) continue

        if (element.position === 'stackedTL') return 'left'
        if (
          element.position === 'centerMonitor' ||
          element.position === 'centered'
        )
          return 'center'
        if (element.position === 'stackedBR') return 'right'
      }
    }

    return null
  }

  _panelBoxes(panel) {
    // A barra cria uma caixa fixa para cada lado (ver panel.js); com elas a
    // posição do módulo não depende do layout escolhido para o menu, as
    // janelas e a bandeja.
    const own = panel.pad2psModuleBoxes
    if (own)
      return [
        { name: 'left', box: own.left, side: 'left' },
        { name: 'center', box: own.center, side: 'center' },
        { name: 'right', box: panel._rightBox, side: 'right' },
      ]
        .filter((item) => !!item.box)
        .map((item) => ({ ...item, x: item.box.x ?? 0 }))

    return [
      ['left', panel._leftBox],
      ['center', panel._centerBox],
      ['right', panel._rightBox],
    ]
      .filter(([, box]) => !!box)
      .map(([name, box]) => ({
        name,
        box,
        side: this._sideOfBox(panel, box),
        x: box.x ?? 0,
      }))
  }

  /** Caixa que corresponde ao lado pedido, caindo para a mais próxima. */
  _boxForSide(boxes, side) {
    const exact = boxes.filter((item) => item.side === side)
    if (exact.length)
      return (side === 'right' ? exact[exact.length - 1] : exact[0]).box

    const byX = [...boxes].sort((a, b) => a.x - b.x)

    if (side === 'left') return byX[0]?.box ?? null
    if (side === 'right') return byX[byX.length - 1]?.box ?? null

    // Sem grupo central na barra: o meio fica junto do menu, onde o Zorin
    // coloca o conteúdo do centro.
    return boxes.find((item) => item.name === 'left')?.box ?? byX[0]?.box ?? null
  }

  /**
   * A pílula de música (e o resto dos módulos) usa a altura da barra para se
   * desenhar. No login a barra começa mais baixa e cresce depois; quando isso
   * acontece os módulos são recriados com a altura certa, senão a pílula fica
   * espremida e o texto cortado.
   */
  _watchPanelHeight(panel) {
    if (!panel || this._heightWatchers.has(panel)) return

    this._lastHeights.set(panel, panel.height)

    const id = panel.connect('notify::height', () => {
      if (!this._enabled || !panel.height) return
      if (panel.height === this._lastHeights.get(panel)) return

      this._lastHeights.set(panel, panel.height)
      this._scheduleHeightRebuild()
    })

    this._heightWatchers.set(panel, id)
  }

  _checkHeightMismatch(panel) {
    if (!panel) return

    // A mesma conta de _panelHeightFor: comparar com `panel.height` cru fazia
    // a barra (32) parecer sempre diferente do que foi montado (48) e os
    // módulos eram recriados sem parar.
    const box = Main.layoutManager.panelBox
    const height = Math.max(panel.height ?? 0, box?.height ?? 0) || 48
    const built = this._builtHeights.get(panel)
    if (built === undefined || built === height) return

    this._scheduleHeightRebuild()
  }

  _scheduleHeightRebuild() {
    if (this._heightRebuildId || !this._modules.size) return

    this._heightRebuildId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
      this._heightRebuildId = 0
      if (this._enabled) this._rebuildAll()
      return GLib.SOURCE_REMOVE
    })
  }

  /** Reinsere os botões na caixa escolhida de cada painel. */
  _reorder() {
    if (!this._enabled) return

    // O módulo pode ter sido anexado antes de o painel definitivo existir;
    // nesse caso a entrada guardada é só um substituto sem as caixas da barra.
    const entries = this._panelEntries()
    const liveByPanel = new Map(entries.map((entry) => [entry.panel, entry]))
    const groups = new Map()

    for (const moduleClass of [...MODULE_CLASSES, ...FIXED_MODULES]) {
      for (const [key, module] of this._modules) {
        if (
          key !== moduleClass.moduleId &&
          !key.startsWith(`${moduleClass.moduleId}@`)
        )
          continue

        const record = this._buttons.get(module)
        if (!record?.entry?.panel) continue

        const entry =
          liveByPanel.get(record.entry.panel) ??
          entries[record.entry.index] ??
          entries[0] ??
          record.entry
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

    for (const [entry, items] of groups) {
      this._watchPanelHeight(entry.panel)
      this._checkHeightMismatch(entry.panel)

      const boxes = this._panelBoxes(entry.panel)
      if (!boxes.length) continue

      // A contagem por caixa mantém a ordem dos módulos quando dois deles
      // caem na mesma caixa (no layout centralizado isso é o normal).
      const counters = new Map()

      for (const { moduleClass, button } of items) {
        const side = this._modulePosition(moduleClass)

        // Fixo junto dos indicadores: caixa própria criada pelo build do
        // painel (pad2psPhoneBox), alocada logo antes do menu do sistema.
        if (side === 'system') {
          if (this._attachFixedBox(entry.panel, button, boxes)) attached = true
          continue
        }

        const box = this._boxForSide(boxes, side)
        if (!box) continue

        this._ensureBoxVisible(box)

        const counter = counters.get(box) ?? { left: 0, right: 0 }
        counters.set(box, counter)

        if (button.get_parent() === box) {
          attached = true
          if (side === 'left') counter.left++
          else if (side === 'right') counter.right++
          continue
        }

        if (button.get_parent()) button.get_parent().remove_child(button)

        // À esquerda o módulo entra no começo da caixa, antes do botão
        // Aplicativos. À direita entra no começo da caixa, antes da bandeja e
        // do relógio. No meio entra no fim do grupo, depois do menu.
        if (side === 'left') {
          box.insert_child_at_index(button, counter.left++)
        } else if (side === 'right') {
          box.insert_child_at_index(button, counter.right++)
        } else {
          box.add_child(button)
        }
        attached = true
      }
    }

    // Módulo ligado com a barra já montada: força a barra a medir os botões
    // novos no próximo frame, senão o primeiro popover pode ser posicionado com
    // uma alocação velha (e nascer no canto da tela).
    for (const entry of groups.keys()) entry.panel?.queue_relayout?.()

    if (!attached) this._retryAttach()
    else this._layoutRetries = 0
  }

  /**
   * Botão fixo do celular: entra na caixa da direita da barra, como um módulo
   * comum, e por isso é desenhado e clicado por um St.BoxLayout nativo (o
   * mesmo caminho de todos os módulos que abrem o popover). No fim da caixa
   * ele fica encostado nos indicadores de rede, Wi‑Fi e energia.
   *
   * Antes ele morava numa caixa própria alocada pelo painel; a caixa aparecia, mas
   * o clique não chegava ao botão — o popover nunca abria.
   */
  _attachFixedBox(panel, button, boxes) {
    const box = this._boxForSide(boxes, 'right')
    if (!box) {
      if (!this._fixedBoxWarned) {
        this._fixedBoxWarned = true
        console.warn('ModuDock: painel sem caixa da direita para o botão do celular')
      }
      return false
    }

    this._ensureBoxVisible(box)
    if (button.get_parent() === box) return true

    if (button.get_parent()) button.get_parent().remove_child(button)

    // No começo da caixa: é o trecho da barra que recebe o clique de verdade.
    // No fim dela o botão ficava embaixo dos botões do sistema (menu, relógio e
    // área de trabalho), que capturam o clique antes — o ícone aparecia, mas o
    // popover nunca abria.
    box.insert_child_at_index(button, 0)
    this._checkFixedHit(button, box)
    return true
  }

  /**
   * Confere, uma vez, se o clique chega no botão fixo.
   *
   * Se outro ator da barra estiver por cima, o ícone é desenhado e o clique vai
   * para ele (foi o que aconteceu com o Celular). Aqui a checagem usa o mesmo
   * teste de clique que o Shell faz, e só reclama quando há problema.
   */
  _checkFixedHit(button, box) {
    if (this._fixedHitId) return

    this._fixedHitId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
      this._fixedHitId = 0
      if (!this._enabled || !button?.mapped || button.get_parent() !== box)
        return GLib.SOURCE_REMOVE

      try {
        const [x, y] = button.get_transformed_position()
        const [width, height] = button.get_transformed_size()
        if (!width || !height) return GLib.SOURCE_REMOVE

        const hit = global.stage.get_actor_at_pos(
          Clutter.PickMode.REACTIVE,
          Math.round(x + width / 2),
          Math.round(y + height / 2),
        )

        for (let node = hit; node; node = node.get_parent()) {
          if (node === button) return GLib.SOURCE_REMOVE
        }

        console.warn(
          'ModuDock: outro elemento da barra cobre o botão do celular ' +
            `(${hit?.style_class ?? hit?.constructor?.name ?? 'desconhecido'})`,
        )
      } catch (error) {
        console.warn(`ModuDock: não foi possível conferir o botão do celular — ${error}`)
      }

      return GLib.SOURCE_REMOVE
    })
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

/*
 * Área de transferência do Shell para o módulo de texto do Connect.
 *
 * `St.Clipboard` só fala bytes: o texto entra e sai em UTF-8 com o mesmo
 * mimetype do resto da extensão, e o link abre no navegador padrão do sistema.
 * Fica aqui, e não em phoneClipboard.js, para o protocolo continuar testável
 * com `gjs` puro (sem St).
 */
const TEXT_MIME = 'text/plain;charset=utf-8'

class ShellClipboard {
  constructor() {
    this._clipboard = St.Clipboard.get_default()
    this._encoder = new TextEncoder()
    this._decoder = new TextDecoder()
  }

  getText(callback) {
    try {
      this._clipboard.get_content(
        St.ClipboardType.CLIPBOARD,
        TEXT_MIME,
        (_clipboard, bytes) => {
          if (!bytes || bytes.get_size() === 0) {
            callback('')
            return
          }

          try {
            callback(this._decoder.decode(bytes.get_data()))
          } catch {
            callback('')
          }
        },
      )
    } catch (error) {
      console.error(`ModuDock: área de transferência não lida — ${error}`)
      callback('')
    }
  }

  setText(text) {
    const value = String(text ?? '')
    if (!value) return false

    try {
      this._clipboard.set_content(
        St.ClipboardType.CLIPBOARD,
        TEXT_MIME,
        new GLib.Bytes(this._encoder.encode(value)),
      )
      return true
    } catch (error) {
      console.error(`ModuDock: texto não copiado — ${error}`)
      return false
    }
  }

  openUrl(url) {
    try {
      Gio.AppInfo.launch_default_for_uri(String(url), null)
      return true
    } catch (error) {
      console.error(`ModuDock: link não aberto — ${error}`)
      return false
    }
  }
}
