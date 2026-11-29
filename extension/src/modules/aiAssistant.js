/*
 * Pad2PS Dock (Beta) — Módulo 4: assistente de IA (mini chat).
 *
 * Um popover nativo com balões `.message` (a mesma bolha das notificações do
 * Shell), entrada de texto com Shift+Enter para quebrar linha e Enter para
 * enviar. Os provedores são chamados pelo httpClient compartilhado.
 */

import Clutter from 'gi://Clutter'
import GLib from 'gi://GLib'
import St from 'gi://St'

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { BaseModule, makeTextLabel,
  layout,
} from './baseModule.js'
import { formatError, http } from './httpClient.js'

const PROVIDERS = {
  gemini: {
    label: 'Google Gemini',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    keySetting: 'ai-api-key-gemini',
    url: 'https://generativelanguage.googleapis.com/v1beta/models',
  },
  openai: {
    label: 'OpenAI',
    models: ['gpt-4o-mini', 'gpt-4o'],
    keySetting: 'ai-api-key-openai',
    url: 'https://api.openai.com/v1/chat/completions',
  },
  groq: {
    label: 'Groq',
    models: ['llama-3.3-70b-versatile'],
    keySetting: 'ai-api-key-groq',
    url: 'https://api.groq.com/openai/v1/chat/completions',
  },
}

const QUICK_PROMPT =
  'Analise o texto a seguir e, se não estiver em português, traduza para pt-BR. Explique em poucas linhas.'

export class AiAssistantModule extends BaseModule {
  static get moduleId() {
    return 'ai'
  }

  enable() {
    this._messages = []
    this._busy = false

    this._buildButton()
    this._buildMenu()
    this.attachButton(this._button)

    this._settings.connectObject(
      'changed::ai-provider',
      () => this._syncProvider(),
      'changed::ai-model',
      () => this._syncModel(),
      this,
    )
  }

  /* --------------------------------------------------------------- barra */

  _buildButton() {
    const box = this.makePanelBox({ spacing: 0 })
    box.add_child(this.makeIcon('starred-symbolic'))
    this._button = this.makePanelButton(box)
    this._button.connect('clicked', () => this._menu.toggle())
  }

  _buildMenu() {
    const { menu, manager } = this.makeMenu(this._button, { width: 360 })
    this._menu = menu
    this._menuManager = manager

    this._providerItem = new PopupMenu.PopupSubMenuMenuItem(
      PROVIDERS[this._provider()].label,
      true,
    )
    this._providerItem.icon.icon_name = 'emblem-system-symbolic'
    menu.addMenuItem(this._providerItem)
    this._buildProviderMenu()

    this._scroll = new St.ScrollView({
      hscrollbar_policy: St.PolicyType.NEVER,
      vscrollbar_policy: St.PolicyType.AUTOMATIC,
    })
    this._scroll.set_style('max-height: 300px;')

    this._chatBox = layout({
      vertical: true,
      x_expand: true,
      spacing: 6,
    })
    this._scroll.set_child(this._chatBox)

    const scrollItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    scrollItem.add_child(this._scroll)
    menu.addMenuItem(scrollItem)

    const inputBox = layout({ x_expand: true, spacing: 6 })
    this._entry = new St.Entry({
      hint_text: 'Pergunte algo… (Enter envia)',
      style_class: 'pad2ps-module-entry',
      can_focus: true,
      x_expand: true,
    })
    this._entry.clutter_text.connect('key-press-event', (_text, event) => {
      const symbol = event.get_key_symbol()
      if (symbol !== Clutter.KEY_Return && symbol !== Clutter.KEY_KP_Enter) return false

      if (event.get_state() & Clutter.ModifierType.SHIFT_MASK) {
        this._entry.set_text(`${this._entry.get_text()}\n`)
        this._entry.clutter_text.set_cursor_position(-1)
        return true
      }

      this._send(this._entry.get_text())
      return true
    })
    inputBox.add_child(this._entry)

    this._sendButton = new St.Button({
      style_class: 'icon-button',
      child: this.makeIcon('go-next-symbolic', { size: 16 }),
      can_focus: true,
    })
    this._sendButton.connect('clicked', () => this._send(this._entry.get_text()))
    inputBox.add_child(this._sendButton)

    const inputItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    inputItem.add_child(inputBox)
    menu.addMenuItem(inputItem)

    const actions = layout({ x_expand: true, spacing: 6 })
    const analyzeButton = new St.Button({
      style_class: 'button',
      child: makeTextLabel({ text: 'Analisar o que copiei' }),
      x_expand: true,
      can_focus: true,
    })
    analyzeButton.connect('clicked', () => this._analyzeClipboard())
    actions.add_child(analyzeButton)

    const clearButton = new St.Button({
      style_class: 'button',
      child: makeTextLabel({ text: 'Limpar conversa' }),
      x_expand: true,
      can_focus: true,
    })
    clearButton.connect('clicked', () => {
      this._messages = []
      this._renderChat()
    })
    actions.add_child(clearButton)

    const actionsItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    actionsItem.add_child(actions)
    menu.addMenuItem(actionsItem)

    this._renderChat()
  }

  _buildProviderMenu() {
    this._providerItem.menu.removeAll()

    for (const [id, provider] of Object.entries(PROVIDERS)) {
      const providerItem = new PopupMenu.PopupSubMenuMenuItem(provider.label, true)
      providerItem.icon.icon_name = 'network-server-symbolic'
      for (const model of provider.models) {
        const modelItem = new PopupMenu.PopupMenuItem(model)
        if (this._provider() === id && this._model() === model)
          modelItem.setOrnament(PopupMenu.Ornament.CHECK)
        modelItem.connect('activate', () => {
          this._settings.set_string('ai-provider', id)
          this._settings.set_string('ai-model', model)
          this._syncProvider()
        })
        providerItem.menu.addMenuItem(modelItem)
      }
      this._providerItem.menu.addMenuItem(providerItem)
    }
  }

  _provider() {
    const provider = this._settings.get_string('ai-provider')
    return PROVIDERS[provider] ? provider : 'gemini'
  }

  _model() {
    const provider = PROVIDERS[this._provider()]
    const model = this._settings.get_string('ai-model')
    return provider.models.includes(model) ? model : provider.models[0]
  }

  _syncProvider() {
    this._providerItem.label.text = `${PROVIDERS[this._provider()].label} · ${this._model()}`
    this._buildProviderMenu()
  }

  _syncModel() {
    this._providerItem.label.text = `${PROVIDERS[this._provider()].label} · ${this._model()}`
    this._buildProviderMenu()
  }

  /* ---------------------------------------------------------------- chat */

  _renderChat() {
    this._chatBox.destroy_all_children()

    if (this._messages.length === 0) {
      this._chatBox.add_child(
        makeTextLabel({
          text: 'Pergunte algo ou use "Analisar o que copiei" para traduzir/resumir o texto da área de transferência.',
          dim: true,
          wrap: true,
        }),
      )
      return
    }

    for (const message of this._messages)
      this._chatBox.add_child(this._buildBubble(message))

    this.runOnce(30, () => {
      const adjustment = this._scroll.vadjustment
      if (adjustment) adjustment.value = adjustment.upper
    })
  }

  _buildBubble(message) {
    const row = layout({
      x_expand: true,
      x_align:
        message.role === 'user' ? Clutter.ActorAlign.END : Clutter.ActorAlign.START,
    })

    const bubble = layout({
      vertical: true,
      style_class: 'message',
      x_expand: false,
      style: 'max-width: 260px;',
    })

    const label = makeTextLabel({
      text: message.content,
      wrap: true,
    })
    bubble.add_child(label)

    if (message.role === 'assistant') {
      const actions = layout({ x_expand: true })
      actions.x_align = Clutter.ActorAlign.END
      const copyButton = new St.Button({
        style_class: 'icon-button',
        child: this.makeIcon('edit-copy-symbolic', { size: 12 }),
        can_focus: true,
      })
      copyButton.connect('clicked', () => {
        this.copyToClipboard(message.content)
        this.notify('Pad2PS Dock (Beta)', 'Resposta copiada.')
      })
      actions.add_child(copyButton)
      bubble.add_child(actions)
    }

    row.add_child(bubble)
    return row
  }

  async _analyzeClipboard() {
    const text = await this.pasteFromClipboard()
    if (!text.trim()) {
      this.notify('Pad2PS Dock (Beta)', 'A área de transferência está vazia.')
      return
    }

    this._send(`${QUICK_PROMPT}\n\n${text}`)
  }

  async _send(text) {
    const content = (text ?? '').trim()
    if (!content || this._busy) return

    this._entry.set_text('')
    this._messages.push({ role: 'user', content })
    this._renderChat()

    this._busy = true
    const provider = PROVIDERS[this._provider()]
    const apiKey = this._settings.get_string(provider.keySetting)

    if (!apiKey) {
      this._messages.push({
        role: 'assistant',
        content: `Falta a chave de API do ${provider.label}. Abra Preferências → Módulos Extras → Assistente de IA e cole a chave.`,
      })
      this._busy = false
      this._renderChat()
      return
    }

    const result = await this.attempt(() => this._request(provider, apiKey, content))
    this._busy = false

    this._messages.push({
      role: 'assistant',
      content: result.ok ? result.value : `Erro: ${formatError(result.error)}`,
    })
    this._renderChat()
  }

  async _request(provider, apiKey, content) {
    const model = this._model()
    const systemPrompt = this._settings.get_string('ai-system-prompt')
    const history = this._messages
      .filter((message) => message.role !== 'system')
      .slice(-12)

    if (this._provider() === 'gemini') {
      const url = `${provider.url}/${model}:generateContent?key=${encodeURIComponent(apiKey)}`
      const body = {
        contents: history.map((message) => ({
          role: message.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: message.content }],
        })),
      }
      if (systemPrompt) body.systemInstruction = { parts: [{ text: systemPrompt }] }

      const data = await http.fetchJson(url, {
        method: 'POST',
        body: JSON.stringify(body),
        contentType: 'application/json',
        ttl: 0,
      })

      const parts = data?.candidates?.[0]?.content?.parts ?? []
      const answer = parts.map((part) => part.text ?? '').join('').trim()
      if (!answer) throw new Error('O Gemini não devolveu texto.')
      return answer
    }

    const messages = []
    if (systemPrompt) messages.push({ role: 'system', content: systemPrompt })
    for (const message of history) messages.push(message)

    const data = await http.fetchJson(provider.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, messages, temperature: 0.7 }),
      contentType: 'application/json',
      ttl: 0,
    })

    const answer = data?.choices?.[0]?.message?.content?.trim()
    if (!answer) throw new Error(`${provider.label} não devolveu texto.`)
    return answer
  }

  onMenuOpen() {
    this._syncProvider()
    this._renderChat()
  }
}
