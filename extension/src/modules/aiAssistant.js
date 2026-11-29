/*
 * Pad2PS Dock (Beta Zorin) — Módulo 4: assistente de IA (mini chat).
 *
 * Um popover nativo com balões `.message` (a mesma bolha das notificações do
 * Shell) e entrada de texto que envia com Enter ou só com a setinha, conforme
 * `ai-send-on-enter`, com Shift+Enter quebrando linha. O seletor de modelo tem
 * filtro, porque APIs como OpenRouter listam centenas de modelos. Qualquer
 * endpoint compatível com OpenAI atende: o preset só escolhe
 * a URL base, e o mesmo caminho de código vale para Ollama/LM Studio locais e
 * para OpenAI, Gemini, OpenRouter, Groq ou DeepSeek.
 *
 * A resposta chega em SSE (`stream: true`) e vai sendo escrita no balão
 * enquanto o servidor gera o texto; o mesmo botão que envia vira "parar".
 * Nada aqui bloqueia a thread do Shell: todo pedido é assíncrono e cancelável.
 */

import Clutter from 'gi://Clutter'
import Gio from 'gi://Gio'
import Pango from 'gi://Pango'
import St from 'gi://St'

import * as Main from 'resource:///org/gnome/shell/ui/main.js'
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { BaseModule, escapeMarkup, layout, makeTextLabel } from './baseModule.js'
import { AI_PRESETS, AiClient, describeAiError, presetById } from './aiProviders.js'

const EXTENSION_UUID = 'pad2ps-dock-beta-zorin@rbtswift'

/* Ações do submenu "Usar seleção": o texto selecionado ou copiado vai junto. */
const SELECTION_ACTIONS = [
  { kind: 'summarize', label: 'Resumir', prompt: 'Resuma o texto a seguir em poucos tópicos, em pt-BR.' },
  { kind: 'translate', label: 'Traduzir para pt-BR', prompt: 'Traduza o texto a seguir para pt-BR. Se já estiver em português, explique o conteúdo.' },
  { kind: 'explain', label: 'Explicar', prompt: 'Explique o texto a seguir em linguagem simples, em pt-BR.' },
  { kind: 'paste', label: 'Colar no campo', prompt: null },
]

const MAX_HISTORY = 12
const STREAM_PAINT_MS = 50
/*
 * Teto curto de propósito: com 439 modelos (OpenRouter) o submenu empurrava o
 * resto do popover para fora da tela. Quem precisa de outro modelo usa o filtro.
 */
const MAX_LISTED_MODELS = 8

export class AiAssistantModule extends BaseModule {
  static get moduleId() {
    return 'ai'
  }

  enable() {
    this._messages = []
    this._busy = false
    this._client = null
    this._cancellable = null
    this._streamingLabel = null
    this._streamTarget = null
    this._streamPaintId = 0
    this._nextMessageId = 1
    this._modelItems = []
    this._filterEntry = null

    this._migrateLegacySettings()
    this._buildButton()
    this._buildMenu()
    this.attachButton(this._button)

    this._settings.connectObject(
      'changed::ai-preset', () => this._syncSelector(),
      'changed::ai-base-url', () => this._syncSelector(),
      'changed::ai-api-key', () => this._syncSelector(),
      'changed::ai-model', () => this._syncSelector(),
      'changed::ai-models', () => this._syncSelector(),
      'changed::ai-stream', () => this._syncSelector(),
      'changed::ai-send-on-enter', () => this._syncSendHint(),
      this,
    )
  }

  /**
   * A versão anterior tinha um provedor (gemini/openai/groq) e uma chave por
   * provedor. Na primeira execução isso vira preset + URL base + chave única,
   * sem perder o que o usuário já tinha configurado; as chaves antigas ficam
   * no schema como legado, então nada some do dconf.
   */
  _migrateLegacySettings() {
    if (this._settings.get_boolean('ai-migrated')) return

    this._settings.set_boolean('ai-migrated', true)

    const legacyKeys = {
      gemini: 'ai-api-key-gemini',
      openai: 'ai-api-key-openai',
      groq: 'ai-api-key-groq',
    }

    const provider = this._settings.get_string('ai-provider')
    const keySetting = legacyKeys[provider]
    if (!keySetting) return

    const apiKey = this._settings.get_string(keySetting).trim()
    if (!apiKey) return // instalação nova: fica no preset padrão (Ollama local)

    const preset = presetById(provider)
    this._settings.set_string('ai-preset', preset.id)
    this._settings.set_string('ai-base-url', preset.baseUrl)
    this._settings.set_string('ai-api-key', apiKey)
  }

  /* --------------------------------------------------------------- barra */

  _buildButton() {
    const box = this.makePanelBox({ spacing: 0 })
    this._buttonIcon = this.makeIcon('starred-symbolic')
    box.add_child(this._buttonIcon)
    this._button = this.makePanelButton(box)
    this._button.connect('clicked', () => this._menu.toggle())
  }

  _buildMenu() {
    const { menu, manager } = this.makeMenu(this._button, { width: 380 })
    this._menu = menu
    this._menuManager = manager

    // Cabeçalho: preset/modelo ativos, com troca rápida sem abrir as Preferências.
    this._selectorItem = new PopupMenu.PopupSubMenuMenuItem('Provedor · modelo', true)
    this._selectorItem.icon.icon_name = 'network-server-symbolic'
    menu.addMenuItem(this._selectorItem)

    this._selectionItem = new PopupMenu.PopupSubMenuMenuItem('Usar seleção', true)
    this._selectionItem.icon.icon_name = 'edit-paste-symbolic'
    for (const action of SELECTION_ACTIONS) {
      const item = new PopupMenu.PopupMenuItem(action.label)
      item.connect('activate', () => this._useSelection(action))
      this._selectionItem.menu.addMenuItem(item)
    }
    menu.addMenuItem(this._selectionItem)

    this._clearItem = new PopupMenu.PopupImageMenuItem('Limpar conversa', 'edit-clear-all-symbolic')
    this._clearItem.connect('activate', () => this._clearConversation())
    menu.addMenuItem(this._clearItem)

    this._scroll = new St.ScrollView({
      hscrollbar_policy: St.PolicyType.NEVER,
      vscrollbar_policy: St.PolicyType.AUTOMATIC,
      style_class: 'vfade',
    })
    this._scroll.set_style('max-height: 300px;')

    this._chatBox = layout({ vertical: true, x_expand: true, spacing: 6 })
    this._scroll.set_child(this._chatBox)

    const scrollItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    scrollItem.add_child(this._scroll)
    menu.addMenuItem(scrollItem)

    menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem())

    const inputBox = layout({ x_expand: true, spacing: 6 })
    this._entry = new St.Entry({
      hint_text: '',
      style_class: 'pad2ps-module-entry',
      can_focus: true,
      x_expand: true,
    })
    this._entry.clutter_text.connect('key-press-event', (_text, event) => {
      const symbol = event.get_key_symbol()
      if (symbol !== Clutter.KEY_Return && symbol !== Clutter.KEY_KP_Enter) return Clutter.EVENT_PROPAGATE

      const shift = (event.get_state() & Clutter.ModifierType.SHIFT_MASK) !== 0
      if (shift || !this._settings.get_boolean('ai-send-on-enter')) {
        this._entry.set_text(`${this._entry.get_text()}\n`)
        this._entry.clutter_text.set_cursor_position(-1)
        return Clutter.EVENT_STOP
      }

      this._toggleSend()
      return Clutter.EVENT_STOP
    })
    this._syncSendHint()
    inputBox.add_child(this._entry)

    this._sendButton = new St.Button({
      style_class: 'icon-button',
      child: this.makeIcon('go-next-symbolic', { size: 16 }),
      can_focus: true,
      accessible_name: 'Enviar',
    })
    this._sendButton.connect('clicked', () => this._toggleSend())
    inputBox.add_child(this._sendButton)

    const inputItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    inputItem.add_child(inputBox)
    menu.addMenuItem(inputItem)

    this._syncSelector()
    this._syncSendHint()
    this._renderChat()
  }

  _syncSendHint() {
    if (!this._entry) return
    this._entry.hint_text = this._settings.get_boolean('ai-send-on-enter')
      ? 'Pergunte algo… (Enter envia)'
      : 'Pergunte algo… (Enter quebra linha; a setinha envia)'
  }

  /* ------------------------------------------------------ preset / modelo */

  _presetId() {
    const id = this._settings.get_string('ai-preset')
    return AI_PRESETS.some((preset) => preset.id === id) ? id : 'ollama'
  }

  _preset() {
    return presetById(this._presetId())
  }

  _baseUrl() {
    return this._settings.get_string('ai-base-url') || this._preset().baseUrl
  }

  _apiKey() {
    return this._settings.get_string('ai-api-key')
  }

  _model() {
    return this._settings.get_string('ai-model').trim()
  }

  _knownModels() {
    const models = this._settings.get_strv('ai-models').filter((model) => model.trim())
    const current = this._model()
    if (current && !models.includes(current)) models.unshift(current)
    return models
  }

  _syncSelector() {
    if (!this._selectorItem) return

    const preset = this._preset()
    const model = this._model() || 'modelo não definido'
    this._selectorItem.label.text = `${preset.label} · ${model}`
    this._selectorItem.icon.icon_name = preset.local ? 'computer-symbolic' : 'network-server-symbolic'
    this._buildSelectorMenu()
  }

  _buildSelectorMenu() {
    const menu = this._selectorItem.menu
    menu.removeAll()
    this._modelItems = []

    // APIs como OpenRouter listam centenas de modelos: o campo no topo encurta
    // a lista enquanto se digita ("free", "claude"…), sem sair do popover.
    this._filterEntry = new St.Entry({
      hint_text: 'Filtrar modelos…',
      style_class: 'pad2ps-module-entry',
      can_focus: true,
      x_expand: true,
    })
    this._filterEntry.clutter_text.connect('text-changed', () => this._fillModelItems())
    this.addWidgetItem(menu, this._filterEntry)
    this._fillModelItems()

    menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem())

    const presetsItem = new PopupMenu.PopupSubMenuMenuItem('Provedor / preset', true)
    presetsItem.icon.icon_name = 'emblem-system-symbolic'
    for (const preset of AI_PRESETS) {
      const item = new PopupMenu.PopupMenuItem(preset.label)
      if (preset.id === this._presetId()) item.setOrnament(PopupMenu.Ornament.CHECK)
      item.connect('activate', () => this._applyPreset(preset.id))
      presetsItem.menu.addMenuItem(item)
    }
    menu.addMenuItem(presetsItem)

    menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem())

    this.addActionItem(menu, 'view-refresh-symbolic', 'Buscar modelos', () => this._discoverModels())
    this.addActionItem(menu, 'emblem-system-symbolic', 'Abrir Preferências', () => this._openPreferences())
  }

  /** Repovoa só a parte de modelos, logo abaixo do campo de filtro (posição 0). */
  _fillModelItems() {
    const menu = this._selectorItem?.menu
    if (!menu) return

    for (const item of this._modelItems) item.destroy()
    this._modelItems = []

    const all = this._knownModels()
    const query = (this._filterEntry?.get_text() ?? '').trim().toLowerCase()
    const matches = query ? all.filter((model) => model.toLowerCase().includes(query)) : all
    const shown = matches.slice(0, MAX_LISTED_MODELS)

    let position = 1
    const push = (item) => {
      menu.addMenuItem(item, position++)
      this._modelItems.push(item)
    }

    if (!all.length) {
      push(this._makeTextItem('Nenhum modelo conhecido ainda. Use "Buscar modelos".'))
      return
    }

    if (!matches.length) {
      push(this._makeTextItem(`Nenhum modelo com "${query}".`))
      return
    }

    for (const model of shown) {
      const item = new PopupMenu.PopupMenuItem(model)
      if (model === this._model()) item.setOrnament(PopupMenu.Ornament.CHECK)
      item.connect('activate', () => {
        this._settings.set_string('ai-model', model)
        menu.close()
      })
      push(item)
    }

    if (matches.length > shown.length)
      push(this._makeTextItem(`${matches.length} modelos: mostrando ${shown.length}. Use o filtro acima.`))
  }

  _makeTextItem(text) {
    const item = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    const label = makeTextLabel({ text, dim: true, wrap: true })
    label.x_expand = true
    item.add_child(label)
    return item
  }

  _applyPreset(id) {
    const previous = this._settings.get_string('ai-preset')
    const next = presetById(id)

    this._settings.set_string('ai-preset', next.id)
    if (next.baseUrl) this._settings.set_string('ai-base-url', next.baseUrl)

    // Não sobrescreve um modelo digitado à mão; só troca o que ainda era o
    // padrão do preset anterior (ou estava vazio).
    const current = this._model()
    if (!current || current === presetById(previous).defaultModel) {
      if (next.defaultModel) this._settings.set_string('ai-model', next.defaultModel)
      else this._settings.set_string('ai-model', '')
    }
  }

  async _discoverModels() {
    const client = new AiClient({ timeout: 30 })
    this.notify('Pad2PS Dock (Beta Zorin)', 'Buscando modelos no endpoint…')

    try {
      const models = await client.listModels({
        baseUrl: this._baseUrl(),
        apiKey: this._apiKey(),
        extraHeaders: this._settings.get_string('ai-extra-headers'),
      })

      this._settings.set_strv('ai-models', models)

      if (!models.length) {
        this.notify('Pad2PS Dock (Beta Zorin)', 'O endpoint respondeu, mas não listou modelos. Digite o ID nas Preferências.')
        return
      }

      if (!this._model()) this._settings.set_string('ai-model', models[0])
      this.notify('Pad2PS Dock (Beta Zorin)', `${models.length} modelo(s) encontrados: ${models.slice(0, 4).join(', ')}${models.length > 4 ? '…' : ''}`)
    } catch (error) {
      this.notify(
        'Pad2PS Dock (Beta Zorin)',
        describeAiError(error, { preset: this._preset(), baseUrl: this._baseUrl() }),
      )
    } finally {
      client.destroy()
    }
  }

  _openPreferences() {
    try {
      const extension = Main.extensionManager.lookup(EXTENSION_UUID)?.stateObj
      extension?.openPreferences?.()
    } catch (error) {
      console.error(`Pad2PS Dock (Beta Zorin): não foi possível abrir as Preferências — ${error}`)
    }
  }

  /* ---------------------------------------------------------------- chat */

  _renderChat() {
    this._chatBox.destroy_all_children()
    this._streamingLabel = null

    if (this._messages.length === 0) {
      const hint = layout({ vertical: true, x_expand: true, spacing: 6 })
      hint.add_child(makeTextLabel({
        text: 'Pergunte algo ou use "Usar seleção" para resumir, traduzir ou explicar o que está selecionado/copiado.',
        dim: true,
        wrap: true,
      }))
      hint.add_child(makeTextLabel({
        text: `${this._preset().label} · ${this._model() || 'escolha um modelo'}`,
        dim: true,
        wrap: true,
      }))
      this._chatBox.add_child(hint)
      return
    }

    for (const message of this._messages)
      this._chatBox.add_child(this._buildBubble(message))

    this._scrollToEnd()
  }

  _buildBubble(message) {
    const row = layout({
      x_expand: true,
      x_align: message.role === 'user' ? Clutter.ActorAlign.END : Clutter.ActorAlign.START,
    })

    const bubble = layout({
      vertical: true,
      style_class: 'message',
      x_expand: false,
      style: 'max-width: 290px;',
      spacing: 4,
    })
    row.add_child(bubble)

    if (message.streaming) {
      const label = makeTextLabel({ text: message.content || '…', wrap: true })
      label.x_expand = true
      bubble.add_child(label)
      this._streamingLabel = label
    } else if (message.role === 'assistant' && message.content) {
      const content = layout({ vertical: true, x_expand: true, spacing: 4 })
      renderRichText(content, message.content)
      bubble.add_child(content)
    } else if (message.content) {
      bubble.add_child(makeTextLabel({ text: message.content, wrap: true }))
    }

    if (message.error) {
      const errorRow = layout({ x_expand: true, spacing: 6 })
      errorRow.add_child(this.makeIcon('dialog-warning-symbolic', { size: 14 }))
      errorRow.add_child(makeTextLabel({ text: message.error, wrap: true, dim: true }))
      bubble.add_child(errorRow)
    }

    if (message.stopped)
      bubble.add_child(makeTextLabel({ text: 'Geração interrompida.', dim: true, wrap: true }))

    if (message.role === 'assistant' && message.content && !message.streaming) {
      const actions = layout({ x_expand: true })
      actions.x_align = Clutter.ActorAlign.END

      const copyButton = new St.Button({
        style_class: 'icon-button',
        child: this.makeIcon('edit-copy-symbolic', { size: 12 }),
        can_focus: true,
        accessible_name: 'Copiar resposta',
      })
      copyButton.connect('clicked', () => {
        this.copyToClipboard(message.content)
        this.notify('Pad2PS Dock (Beta Zorin)', 'Resposta copiada.')
      })
      actions.add_child(copyButton)
      bubble.add_child(actions)
    }

    return row
  }

  _scrollToEnd() {
    this.runOnce(20, () => {
      const adjustment = this._scroll?.vadjustment
      if (adjustment) adjustment.set_value(adjustment.upper)
    })
  }

  _setBusy(busy) {
    this._busy = busy
    if (!this._sendButton) return

    this._sendButton.child.icon_name = busy ? 'process-stop-symbolic' : 'go-next-symbolic'
    this._sendButton.set_accessible_name(busy ? 'Parar geração' : 'Enviar')
    this._buttonIcon.icon_name = busy ? 'process-working-symbolic' : 'starred-symbolic'
  }

  _toggleSend() {
    if (this._busy) {
      this._stop()
      return
    }
    this._send(this._entry.get_text())
  }

  _stop() {
    this._cancellable?.cancel()
    this._client?.destroy()
  }

  _clearConversation() {
    this._stop()
    this._messages = []
    this._renderChat()
  }

  _buildMessages(replyId) {
    const messages = []
    const systemPrompt = this._settings.get_string('ai-system-prompt').trim()
    if (systemPrompt) messages.push({ role: 'system', content: systemPrompt })

    const history = this._messages
      .filter((message) => message.id !== replyId && message.content && !message.error)
      .slice(-MAX_HISTORY)

    for (const message of history)
      messages.push({ role: message.role, content: message.content })

    return messages
  }

  _paintStreaming(reply) {
    this._streamTarget = reply
    if (this._streamPaintId) return

    this._streamPaintId = this.runOnce(STREAM_PAINT_MS, () => {
      this._streamPaintId = 0
      const target = this._streamTarget
      if (!target || !this._streamingLabel) return
      this._streamingLabel.set_text(`${target.content}▍`)
      this._scrollToEnd()
    })
  }

  async _send(text) {
    const content = String(text ?? '').trim()
    if (!content || this._busy) return

    this._entry.set_text('')

    const userMessage = { id: this._nextMessageId++, role: 'user', content }
    const reply = { id: this._nextMessageId++, role: 'assistant', content: '', streaming: true }
    this._messages.push(userMessage, reply)

    this._renderChat()
    this._setBusy(true)

    const client = new AiClient()
    const cancellable = new Gio.Cancellable()
    this._client = client
    this._cancellable = cancellable

    try {
      const answer = await client.streamChat({
        baseUrl: this._baseUrl(),
        apiKey: this._apiKey(),
        extraHeaders: this._settings.get_string('ai-extra-headers'),
        model: this._model(),
        messages: this._buildMessages(reply.id),
        temperature: 0.7,
        stream: this._settings.get_boolean('ai-stream'),
        cancellable,
        onToken: (token) => {
          reply.content += token
          this._paintStreaming(reply)
        },
      })

      if (!reply.content && answer) reply.content = answer
      // Cancelar encerra a leitura sem exceção, com o texto que já chegou.
      if (cancellable.is_cancelled()) reply.stopped = true
      else if (!reply.content.trim()) reply.error = 'O provedor não devolveu texto.'
    } catch (error) {
      if (cancellable.is_cancelled()) reply.stopped = true
      else reply.error = describeAiError(error, { preset: this._preset(), baseUrl: this._baseUrl() })
    } finally {
      reply.streaming = false
      this._client = null
      this._cancellable = null
      this._streamTarget = null
      this._setBusy(false)
      this._renderChat()
      client.destroy()
    }
  }

  /* ----------------------------------------------------- seleção/copiar */

  _clipboardText(type) {
    return new Promise((resolve) => {
      try {
        St.Clipboard.get_default().get_text(type, (_clipboard, text) => resolve(text ?? ''))
      } catch {
        resolve('')
      }
    })
  }

  /** A seleção do sistema vem na PRIMARY; o texto copiado, na CLIPBOARD. */
  async _readSelection() {
    const primary = await this._clipboardText(St.ClipboardType.PRIMARY)
    if (primary.trim()) return primary
    return this._clipboardText(St.ClipboardType.CLIPBOARD)
  }

  async _useSelection(action) {
    const text = (await this._readSelection()).trim()
    if (!text) {
      this.notify('Pad2PS Dock (Beta Zorin)', 'Nada selecionado ou copiado.')
      return
    }

    if (!action.prompt) {
      this._entry.set_text(text)
      this._entry.clutter_text.set_cursor_position(-1)
      return
    }

    this._send(`${action.prompt}\n\n${text}`)
  }

  onMenuOpen() {
    this._syncSelector()
  }

  destroy() {
    this._stop()
    super.destroy()
  }
}

/* ------------------------------------------------------- texto formatado
 *
 * A resposta vem em Markdown. Em vez de um renderizador completo (e de uma
 * dependência a mais), cada bloco vira um St.Label nativo: títulos em negrito
 * e maiores por atributos Pango, listas com marcador, blocos de código em
 * monospace e o resto com marcação inline (`code`, **negrito**, *itálico*).
 * Nenhuma cor é fixada — tema claro/escuro continuam vindo do Shell.
 */

const HEADING_SCALE = { 1: 1.3, 2: 1.18, 3: 1.08, 4: 1.0, 5: 1.0, 6: 1.0 }

function inlineMarkup(text) {
  let out = escapeMarkup(text)
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '$1 ($2)')
  out = out.replace(/`([^`\n]+)`/g, '<span font_family="monospace">$1</span>')
  out = out.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
  out = out.replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<i>$2</i>')
  return out
}

/** Divide o Markdown em blocos simples: título, lista, citação, código, texto. */
function parseBlocks(text) {
  const blocks = []
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n')
  let paragraph = []
  let code = null

  const flush = () => {
    if (!paragraph.length) return
    blocks.push({ kind: 'paragraph', text: paragraph.join('\n') })
    paragraph = []
  }

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      if (code !== null) {
        blocks.push({ kind: 'code', text: code.join('\n') })
        code = null
      } else {
        flush()
        code = []
      }
      continue
    }

    if (code !== null) {
      code.push(line)
      continue
    }

    if (!line.trim()) {
      flush()
      continue
    }

    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.*)$/)
    if (heading) {
      flush()
      blocks.push({ kind: 'heading', level: heading[1].length, text: heading[2].trim() })
      continue
    }

    const quote = line.match(/^\s*>\s?(.*)$/)
    if (quote) {
      flush()
      blocks.push({ kind: 'quote', text: quote[1] })
      continue
    }

    const bullet = line.match(/^\s*[-*+]\s+(.*)$/)
    if (bullet) {
      flush()
      blocks.push({ kind: 'list', marker: '•', text: bullet[1] })
      continue
    }

    const ordered = line.match(/^\s*(\d+)[.)]\s+(.*)$/)
    if (ordered) {
      flush()
      blocks.push({ kind: 'list', marker: `${ordered[1]}.`, text: ordered[2] })
      continue
    }

    paragraph.push(line)
  }

  if (code !== null) blocks.push({ kind: 'code', text: code.join('\n') })
  flush()
  return blocks
}

function makeBlockLabel(text, attributes = null) {
  const label = new St.Label({ text })
  label.x_expand = true
  label.clutter_text.line_wrap = true
  label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR
  label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE
  if (attributes) label.clutter_text.attributes = attributes
  return label
}

function renderRichText(container, text) {
  for (const block of parseBlocks(text)) {
    if (block.kind === 'code') {
      const attributes = new Pango.AttrList()
      attributes.insert(Pango.attr_family_new('monospace'))
      container.add_child(makeBlockLabel(block.text, attributes))
      continue
    }

    if (block.kind === 'heading') {
      const attributes = new Pango.AttrList()
      attributes.insert(Pango.attr_weight_new(Pango.Weight.BOLD))
      attributes.insert(Pango.attr_scale_new(HEADING_SCALE[block.level] ?? 1))
      container.add_child(makeBlockLabel(block.text, attributes))
      continue
    }

    if (block.kind === 'quote') {
      const label = makeBlockLabel('')
      label.clutter_text.set_markup(`<i>${inlineMarkup(block.text)}</i>`)
      label.opacity = 200
      container.add_child(label)
      continue
    }

    if (block.kind === 'list') {
      const label = makeBlockLabel('')
      label.clutter_text.set_markup(`${escapeMarkup(block.marker)}  ${inlineMarkup(block.text)}`)
      container.add_child(label)
      continue
    }

    const label = makeBlockLabel('')
    label.clutter_text.set_markup(inlineMarkup(block.text))
    container.add_child(label)
  }
}
