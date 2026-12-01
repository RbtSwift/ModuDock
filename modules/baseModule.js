/*
 * ModuDock — Módulos Extras: base comum.
 *
 * Regra de ouro deste arquivo: nada de estilo próprio. Todo botão da barra é
 * um St.Button com a classe nativa `.panel-button` e todo ícone é symbolic com
 * `.system-status-icon`, então o tema claro/escuro, a cor de destaque e a altura
 * da barra (48 px por padrão) vêm prontos do GNOME Shell. Os popovers são
 * PopupMenu.PopupMenu normais — o `.popup-menu-content` do Shell já traz o
 * fundo, as bordas arredondadas e o espaçamento padrão.
 */

import Clutter from 'gi://Clutter'
import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import Pango from 'gi://Pango'
import St from 'gi://St'

import * as Main from 'resource:///org/gnome/shell/ui/main.js'
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

/*
 * Largura padrão dos popovers de módulo. Cada módulo passa a sua: o que tem
 * lista de várias colunas (Gerenciador de Tarefas, Clima, Assistente de IA,
 * Feeds) precisa de bem mais espaço que um menu de poucos itens, então o
 * tamanho é escolhido por conteúdo, não por um único número para todos.
 */
export const MENU_WIDTH = 340

export class BaseModule {
  /**
   * @param {object} manager ModuleManager
   * @param {Gio.Settings} settings schema dos módulos
   */
  constructor(manager, settings) {
    this._manager = manager
    this._settings = settings
    this._timers = new Set()
    this._timeouts = new Set()
    this._button = null
    this._menu = null
    this._menuManager = null
    this._menuItem = null
    this._cancellable = new Gio.Cancellable()
  }

  /* ------------------------------------------------------------ identidade */

  /** Id usado nas chaves de GSettings (`<id>-enabled`). */
  static get moduleId() {
    return ''
  }

  get settingsKey() {
    return `${this.constructor.moduleId}-enabled`
  }

  get settings() {
    return this._settings
  }

  get manager() {
    return this._manager
  }

  /** Núcleo do celular (phoneLinkCore), o mesmo objeto usado pelo gerenciador. */
  get phone() {
    if (this._manager?.phone) return this._manager.phone
    return typeof global !== 'undefined' ? global.modudockPhone ?? null : null
  }

  /** Serviço de arquivos do Connect (null quando o interruptor está desligado). */
  get files() {
    return this._manager?.files ?? null
  }

  /** Serviço de link/QR para o navegador (null quando está desligado). */
  get share() {
    return this._manager?.share ?? null
  }

  /** Serviço de texto rápido / área de transferência (null quando desligado). */
  get clipboard() {
    return this._manager?.clipboard ?? null
  }

  /**
   * Serviço de notificações do Android e SMS (null quando desligado).
   * Não pode se chamar `notify`: esse nome já é o aviso nativo do módulo.
   */
  get phoneNotify() {
    return this._manager?.notify ?? null
  }

  /** Serviço de mídia (MPRIS) e volume do sistema (null quando desligado). */
  get media() {
    return this._manager?.media ?? null
  }

  /** Serviço de chamadas e Localizar Celular (null quando desligado). */
  get calls() {
    return this._manager?.calls ?? null
  }

  /** Serviço de armazenamento remoto no Nautilus (null quando desligado). */
  get storage() {
    return this._manager?.storage ?? null
  }

  /** Serviço de espelhamento de tela (null quando desligado). */
  get screen() {
    return this._manager?.screen ?? null
  }

  /**
   * Módulos que só fazem sentido com um celular conectado sobrescrevem isto
   * com `true`; o gerenciador então chama setPhoneLocked() ao ligar o módulo e
   * a cada mudança de conexão.
   */
  static get requiresPhone() {
    return false
  }

  /** Painel vivo da barra (o do Zorin, não o substituto do login). */
  get panel() {
    return this._manager.livePanel?.() ?? this._manager.panel ?? null
  }

  get cancellable() {
    return this._cancellable
  }

  /** Altura atual da barra, para os módulos que desenham à mão. */
  get panelHeight() {
    return this._manager.panelHeight
  }

  /* --------------------------------------------------------------- barra */

  /** Cria o St.Button nativo da barra. */
  makePanelButton(child, { styleClass = 'panel-button' } = {}) {
    return new St.Button({
      style_class: styleClass,
      child,
      reactive: true,
      can_focus: true,
      track_hover: true,
      y_align: Clutter.ActorAlign.CENTER,
    })
  }

  /** Caixa interna padrão dos indicadores da barra. */
  makePanelBox({ spacing = 6 } = {}) {
    return layout({
      style_class: 'panel-status-indicators-box',
      y_align: Clutter.ActorAlign.CENTER,
      spacing,
    })
  }

  /** Ícone symbolic nativo: herda cor do tema e tamanho do painel. */
  makeIcon(iconName, { size = 16, styleClass = 'system-status-icon' } = {}) {
    return new St.Icon({
      icon_name: iconName,
      icon_size: size,
      style_class: styleClass,
      y_align: Clutter.ActorAlign.CENTER,
    })
  }

  /** Texto de barra com a tipografia nativa (mesma fonte do tema). */
  makePanelLabel(text, { styleClass = null, maxWidth = 0 } = {}) {
    const label = new St.Label({
      text,
      y_align: Clutter.ActorAlign.CENTER,
    })
    if (styleClass) label.add_style_class_name(styleClass)

    if (maxWidth > 0) {
      label.set_style(`max-width: ${maxWidth}px;`)
      label.clutter_text.ellipsize = Pango.EllipsizeMode.END
    }

    return label
  }

  /**
   * Lado da seta do popover conforme a barra estar em cima ou embaixo.
   *
   * A barra do Zorin é configurável (`panel-position`), mas o popover era
   * sempre criado com a seta embaixo — com a barra no topo o menu nasce fora
   * da tela e o Shell o encosta no canto superior esquerdo.
   */
  _menuArrowSide() {
    const panel = this.panel
    if (!panel) return St.Side.BOTTOM

    const monitor = Main.layoutManager.findMonitorForActor(panel)
    if (!monitor) return St.Side.BOTTOM

    const [, y] = panel.get_transformed_position()
    const top = y + panel.height / 2 < monitor.y + monitor.height / 2
    return top ? St.Side.TOP : St.Side.BOTTOM
  }

  /**
   * Abre/fecha o popover do módulo.
   *
   * Fecha o popover dos outros módulos antes (cada um tem o próprio
   * PopupMenuManager, então dois ficavam abertos um sobre o outro). O botão
   * não é reinserido aqui: remontar a caixa logo antes do open() deixa o ator
   * sem alocação e o menu nasce no canto da tela.
   */
  toggleMenu() {
    if (!this._menu) return

    if (this._phoneLocked) {
      this.notify('ModuDock', 'Conecte um celular para usar este módulo.')
      return
    }

    if (this._menu.isOpen) {
      this._menu.close()
      return
    }

    this._manager?.closeMenus?.(this)
    this._openMenu()
  }

  /**
   * Abre o popover com o botão já medido pela barra.
   *
   * Módulo ligado agora: o botão acabou de entrar na barra e pode ainda não ter
   * alocação. O PopupMenu tira a posição do botão uma única vez, no open(), e o
   * BoxPointer não se reposiciona sozinho — sem medida, o menu nasce no canto
   * superior esquerdo e fica lá. Nesse caso reencaixamos o botão e tentamos de
   * novo no ciclo seguinte (com limite, para nunca deixar de abrir).
   */
  _openMenu(attempt = 0) {
    if (!this._menu || this._menu.isOpen) return
    if (!this._button?.get_parent()) return

    if (!this._button.mapped && attempt < 6) {
      this._manager?.refresh?.()
      this.runOnce(120, () => this._openMenu(attempt + 1))
      return
    }

    this._menu.open()

    // Confere a âncora depois da animação: se a primeira medida pegou um frame
    // velho da barra, o popover é reancorado no botão em vez de ficar no canto.
    this.runOnce(180, () => this._repositionMenu())
  }

  /**
   * Reancora o popover aberto no botão da barra.
   *
   * `_updatePosition()` é o método que o próprio BoxPointer usa ao abrir; chamar
   * de novo só recalcula a posição a partir do botão, sem mexer no conteúdo.
   */
  _repositionMenu() {
    if (!this._menu?.isOpen) return

    const button = this._button
    if (!button?.mapped) return

    const pointer = this._menu._boxPointer ?? this._menu.actor
    if (typeof pointer?._updatePosition !== 'function') return

    const [buttonX, buttonY] = button.get_transformed_position()
    const [menuX, menuY] = pointer.get_transformed_position()
    const [menuWidth, menuHeight] = pointer.get_transformed_size()

    // "Longe" = o menu não encosta no botão nem no eixo em que ele vive
    // (embaixo: o menu termina perto do y do botão; em cima: começa perto).
    const pertoX = menuX < buttonX + 40 && menuX + menuWidth > buttonX - 40
    const pertoY =
      Math.abs(menuY + menuHeight - buttonY) < 80 ||
      Math.abs(menuY - buttonY) < 120

    if (pertoX && pertoY) return

    console.log(
      `ModuDock: popover de ${this.constructor.moduleId} fora do botão ` +
        `(menu ${menuX},${menuY} ${menuWidth}x${menuHeight} · botão ${buttonX},${buttonY}) — reancorando`,
    )
    pointer._updatePosition()
  }

  /**
   * Monta o popover nativo e o registra no gerenciador de menus.
   * `width` é livre por módulo (veja MENU_WIDTH); a altura acompanha o conteúdo
   * e os limites de cada lista com rolagem.
   */
  makeMenu(button, { width = MENU_WIDTH } = {}) {
    const menu = new PopupMenu.PopupMenu(button, 0.5, this._menuArrowSide())
    menu.actor.style = `width: ${width}px;`

    // O PopupMenu do Shell não se adiciona sozinho à uiGroup: sem isto o
    // open() falha em set_child_above_sibling (o mesmo padrão de appIcons.js).
    Main.uiGroup.add_child(menu.actor)

    // Nasce escondido. O ator entra na uiGroup visível e só ganha posição no
    // open(); sem este hide() cada módulo deixava o próprio popover desenhado
    // em (0,0) — o `superior esquerdo` — desde o login e a cada módulo ligado,
    // e o fantasma só saía quando o menu daquele módulo era aberto e fechado.
    menu.actor.hide()

    const manager = new PopupMenu.PopupMenuManager(button)
    manager.addMenu(menu)

    menu.connect('open-state-changed', (_menu, open) => {
      if (open) this.onMenuOpen()
      else this.onMenuClose()
    })

    return { menu, manager }
  }

  attachButton(button) {
    // Marca o botão para o painel não reorientar o conteúdo do módulo (ele
    // percorre a árvore e força todo St.BoxLayout a horizontal).
    button._pad2psOwnLayout = true
    this._manager.attach(button, this)
    this._button = button
    this._applyPhoneLock()
  }

  /**
   * Bloqueio condicional do núcleo do celular: sem aparelho conectado o botão
   * fica apagado e sem clique, com o aviso no tooltip; ao conectar, volta ao
   * normal sem recriar o módulo.
   */
  setPhoneLocked(locked) {
    const value = Boolean(locked)
    if (this._phoneLocked === value) return

    this._phoneLocked = value
    this._applyPhoneLock()
  }

  get phoneLocked() {
    return Boolean(this._phoneLocked)
  }

  _applyPhoneLock() {
    if (!this._button) return

    if (this._phoneLocked) {
      this._button.add_style_class_name('pad2ps-phone-locked')
      this._button.reactive = false
      this._button.can_focus = false
      this._button.tooltip_text = 'Conecte um celular para usar este módulo'
      if (this._menu?.isOpen) this._menu.close()
      return
    }

    // Só desfaz o que este bloqueio fez: módulo comum (nunca bloqueado) não
    // tem a classe, então o botão nem é tocado.
    if (!this._button.has_style_class_name('pad2ps-phone-locked')) return

    this._button.remove_style_class_name('pad2ps-phone-locked')
    this._button.reactive = true
    this._button.can_focus = true
    this._button.tooltip_text = ''
  }

  destroy() {
    this.stopTimers()
    this._cancellable?.cancel()
    this._cancellable = null

    if (this._menuManager && this._menu) {
      this._menuManager.removeMenu(this._menu)
    }
    this._menu?.destroy()
    this._menu = null
    this._menuManager = null
    this._menuItem = null

    this._button?.destroy()
    this._button = null
  }

  /* ------------------------------------------------------------- popover */

  /** Grupo com título, no mesmo tom dos menus nativos. */
  addSection(menu, title) {
    const section = new PopupMenu.PopupMenuSection()
    const box = layout({
      vertical: true,
      style_class: 'popup-menu-item',
      reactive: false,
      can_focus: false,
      x_expand: true,
    })
    box.add_child(makeHeading(title))
    const item = new PopupMenu.PopupBaseMenuItem({
      reactive: false,
      can_focus: false,
    })
    item.add_child(box)
    section.addMenuItem(item)
    menu.addMenuItem(section)
    return section
  }

  /** Item de texto simples (nativo, com hover e foco corretos). */
  addTextItem(menu, text, { dim = true, wrap = true, heading = false } = {}) {
    const item = new PopupMenu.PopupBaseMenuItem({
      reactive: false,
      can_focus: false,
    })
    const label = makeTextLabel({ text, dim, wrap, heading })
    label.x_expand = true
    item.add_child(label)
    menu.addMenuItem(item)
    return { item, label }
  }

  /** Item acionável com ícone symbolic à esquerda, como os menus do Shell. */
  addActionItem(menu, iconName, text, callback) {
    const item = new PopupMenu.PopupImageMenuItem(text, iconName)
    item.connect('activate', () => callback())
    menu.addMenuItem(item)
    return item
  }

  /** Item com widget próprio (slider, entrada de texto, grade...). */
  addWidgetItem(menu, child, { reactive = false, activate = null } = {}) {
    const item = new PopupMenu.PopupBaseMenuItem({
      reactive,
      can_focus: reactive,
    })
    item.add_child(child)
    if (activate) item.connect('activate', activate)
    menu.addMenuItem(item)
    return item
  }

  /** Rodapé de estado: carregando / erro / vazio, sempre em pt-BR. */
  setStatus(menuPlaceholder, message, iconName = null) {
    const box = menuPlaceholder
    box.destroy_all_children()

    const row = layout({
      style_class: 'popup-menu-item',
      reactive: false,
      x_expand: true,
      spacing: 8,
    })

    if (iconName) row.add_child(this.makeIcon(iconName, { size: 16 }))
    const label = makeTextLabel({ text: message, dim: true, wrap: true })
    label.x_expand = true
    row.add_child(label)

    box.add_child(row)
  }

  /* ----------------------------------------------------------- utilidades */

  notify(title, body, iconName = 'dialog-information-symbolic') {
    Main.notify(title, body)
  }

  /**
   * Copia texto para a área de transferência.
   *
   * A assinatura real do St.Clipboard é `set_text(St.ClipboardType, texto)`: o
   * primeiro argumento é o tipo de seleção (CLIPBOARD ou PRIMARY), nunca o
   * mimetype. Passar 'text/plain;charset=utf-8' ali vira o valor 0 do enum e,
   * no GNOME Shell 51, 0 é PRIMARY: o texto ia para a seleção do meio (colar
   * com o botão do meio) e o Ctrl+V não trazia nada — era esse o motivo de os
   * emojis não copiarem. O mimetype é escolhido pelo próprio St
   * (text/plain;charset=utf-8).
   */
  copyToClipboard(text) {
    try {
      St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text)
      return true
    } catch (error) {
      console.error(`ModuDock: não foi possível copiar — ${error}`)
      return false
    }
  }

  pasteFromClipboard() {
    return new Promise((resolve) => {
      try {
        St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_clipboard, text) => {
          resolve(text ?? '')
        })
      } catch {
        resolve('')
      }
    })
  }

  /** Timer nomeado, sempre limpo no destroy() — nada vaza no Shell. */
  runInterval(seconds, callback, { immediate = true } = {}) {
    if (immediate) callback()

    const id = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
      callback()
      return GLib.SOURCE_CONTINUE
    })
    this._timers.add(id)
    return id
  }

  runOnce(milliseconds, callback) {
    const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, milliseconds, () => {
      this._timeouts.delete(id)
      callback()
      return GLib.SOURCE_REMOVE
    })
    this._timeouts.add(id)
    return id
  }

  stopTimers() {
    for (const id of this._timers) GLib.source_remove(id)
    this._timers.clear()
    for (const id of this._timeouts) GLib.source_remove(id)
    this._timeouts.clear()
  }

  /** Chama uma Promise e devolve o erro formatado para a interface. */
  async attempt(task) {
    try {
      return { ok: true, value: await task() }
    } catch (error) {
      return { ok: false, error }
    }
  }

  /* ------------------------------------------------------------ hooks */

  onMenuOpen() {}

  onMenuClose() {}
}

/* ------------------------------------------------------- tipografia nativa
 *
 * O tema do Shell não define `.caption`/`.dim-label` (são classes do GTK), então
 * o texto dos módulos usa a fonte do sistema e só dois ajustes neutros: peso
 * negrito via Pango para títulos e opacidade para o texto secundário. Nenhuma
 * cor é fixada — claro, escuro e cor de destaque continuam vindo do tema.
 */

export function makeTextLabel({
  text = '',
  heading = false,
  dim = false,
  wrap = false,
  ellipsize = false,
} = {}) {
  const label = new St.Label({ text })

  if (heading) {
    const attributes = new Pango.AttrList()
    attributes.insert(Pango.attr_weight_new(Pango.Weight.BOLD))
    label.clutter_text.attributes = attributes
  }
  if (dim) label.opacity = 178
  if (wrap) {
    label.clutter_text.line_wrap = true
    label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR
  }
  if (ellipsize) label.clutter_text.ellipsize = Pango.EllipsizeMode.END

  return label
}

export function makeHeading(text) {
  return makeTextLabel({ text, heading: true })
}

/** Alterna o estado "ligado" de um botão `.icon-button` sem inventar cor. */
export function setIconButtonActive(button, active) {
  if (!button) return
  button.opacity = active ? 255 : 140
}

/**
 * Caixa nativa do Shell.
 *
 * No GNOME Shell 51 o St.BoxLayout não tem `spacing` nem `vertical`: a direção
 * é `orientation` (Clutter.Orientation) e o espaçamento entra pelo CSS do tema
 * (`spacing: Npx`), que é o mecanismo usado pelos widgets do próprio Shell.
 */
export function layout({
  vertical = false,
  spacing = 0,
  styleClass = null,
  style = null,
  ...props
} = {}) {
  const box = new St.BoxLayout({
    orientation: vertical
      ? Clutter.Orientation.VERTICAL
      : Clutter.Orientation.HORIZONTAL,
    ...props,
  })
  if (styleClass) box.add_style_class_name(styleClass)

  const css = [spacing ? `spacing: ${spacing}px;` : '', style ?? '']
    .filter(Boolean)
    .join(' ')
  if (css) box.set_style(css)

  return box
}

/** Formata segundos como mm:ss (ou h:mm:ss quando passa de uma hora). */
export function formatDuration(totalSeconds) {
  const seconds = Math.max(0, Math.floor(totalSeconds))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const rest = seconds % 60
  const pad = (value) => String(value).padStart(2, '0')
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(rest)}`
    : `${pad(minutes)}:${pad(rest)}`
}

/** Escapa texto para uso seguro em markup Pango. */
export function escapeMarkup(text) {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}
