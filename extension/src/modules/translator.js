/*
 * Pad2PS Dock (Beta) — Módulo 8: tradutor instantâneo.
 *
 * Texto original com detecção automática e tradução no popover. LibreTranslate
 * (endpoint configurável, funciona sem chave) ou DeepL (Free/Pro, chave
 * opcional). Botões "Colar e Traduzir" e "Copiar Tradução".
 */

import Pango from 'gi://Pango'
import St from 'gi://St'

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { BaseModule, makeTextLabel,
  layout,
} from './baseModule.js'
import { formatError, http } from './httpClient.js'

const LANGUAGES = [
  { code: 'pt', label: 'Português', deepl: 'PT-BR' },
  { code: 'en', label: 'Inglês', deepl: 'EN-US' },
  { code: 'es', label: 'Espanhol', deepl: 'ES' },
  { code: 'fr', label: 'Francês', deepl: 'FR' },
  { code: 'de', label: 'Alemão', deepl: 'DE' },
  { code: 'ja', label: 'Japonês', deepl: 'JA' },
]

export class TranslatorModule extends BaseModule {
  static get moduleId() {
    return 'translator'
  }

  enable() {
    this._buildButton()
    this._buildMenu()
    this.attachButton(this._button)

    this._settings.connectObject(
      'changed::translator-target',
      () => this._syncLanguage(),
      this,
    )
  }

  /* --------------------------------------------------------------- barra */

  _buildButton() {
    const label = makeTextLabel({ text: 'A/文' })
    this._button = this.makePanelButton(label)
    this._button.connect('clicked', () => this._menu.toggle())
  }

  _buildMenu() {
    const { menu, manager } = this.makeMenu(this._button, { width: 380 })
    this._menu = menu
    this._menuManager = manager

    this._languageItem = new PopupMenu.PopupSubMenuMenuItem('Destino', true)
    this._languageItem.icon.icon_name = 'preferences-desktop-locale-symbolic'
    menu.addMenuItem(this._languageItem)
    this._buildLanguageMenu()

    this._sourceLabel = makeTextLabel({ text: 'Texto original (detecção automática)', dim: true })
    const sourceTitle = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    sourceTitle.add_child(this._sourceLabel)
    menu.addMenuItem(sourceTitle)

    this._sourceEntry = new St.Entry({
      hint_text: 'Cole ou digite o texto…',
      style_class: 'pad2ps-module-entry',
      can_focus: true,
      x_expand: true,
    })
    this._sourceEntry.clutter_text.line_wrap = true
    this._sourceEntry.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR
    const sourceItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    sourceItem.add_child(this._sourceEntry)
    menu.addMenuItem(sourceItem)

    menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem())

    this._resultLabel = makeTextLabel({ text: 'Tradução', dim: true })
    const resultTitle = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    resultTitle.add_child(this._resultLabel)
    menu.addMenuItem(resultTitle)

    this._translation = makeTextLabel({ text: '—', wrap: true })
    this._translation.style = 'max-width: 340px;'
    this._translationItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    this._translationItem.add_child(this._translation)
    menu.addMenuItem(this._translationItem)

    const actions = layout({ x_expand: true, spacing: 6 })

    const pasteButton = new St.Button({
      style_class: 'button',
      child: makeTextLabel({ text: 'Colar e Traduzir' }),
      x_expand: true,
      can_focus: true,
    })
    pasteButton.connect('clicked', () => this._pasteAndTranslate())
    actions.add_child(pasteButton)

    const copyButton = new St.Button({
      style_class: 'button',
      child: makeTextLabel({ text: 'Copiar Tradução' }),
      x_expand: true,
      can_focus: true,
    })
    copyButton.connect('clicked', () => {
      const text = this._translation.text
      if (!text || text === '—') return
      this.copyToClipboard(text)
      this.notify('Pad2PS Dock (Beta)', 'Tradução copiada.')
    })
    actions.add_child(copyButton)

    const actionsItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    actionsItem.add_child(actions)
    menu.addMenuItem(actionsItem)
  }

  _buildLanguageMenu() {
    this._languageItem.menu.removeAll()

    for (const language of LANGUAGES) {
      const item = new PopupMenu.PopupMenuItem(language.label)
      if (this._settings.get_string('translator-target') === language.code)
        item.setOrnament(PopupMenu.Ornament.CHECK)
      item.connect('activate', () => {
        this._settings.set_string('translator-target', language.code)
        this._syncLanguage()
      })
      this._languageItem.menu.addMenuItem(item)
    }
  }

  _syncLanguage() {
    const language = LANGUAGES.find(
      (entry) => entry.code === this._settings.get_string('translator-target'),
    )
    this._languageItem.label.text = `Destino: ${language?.label ?? 'Português'}`
    this._buildLanguageMenu()
  }

  async _pasteAndTranslate() {
    const text = await this.pasteFromClipboard()
    if (!text.trim()) {
      this._translation.text = 'A área de transferência está vazia.'
      return
    }

    this._sourceEntry.set_text(text)
    this._translate(text)
  }

  async _translate(text) {
    const target = this._settings.get_string('translator-target')
    const language = LANGUAGES.find((entry) => entry.code === target) ?? LANGUAGES[0]
    const provider = this._settings.get_string('translator-provider')
    const apiKey = this._settings.get_string('translator-api-key')

    this._translation.text = 'Traduzindo…'

    const result = await this.attempt(async () => {
      if (provider === 'deepl') {
        if (!apiKey) throw new Error('Falta a chave da API do DeepL.')
        const endpoint = apiKey.endsWith(':fx')
          ? 'https://api-free.deepl.com/v2/translate'
          : 'https://api.deepl.com/v2/translate'
        const data = await http.fetchJson(endpoint, {
          method: 'POST',
          headers: { Authorization: `DeepL-Auth-Key ${apiKey}` },
          body: JSON.stringify({ text: [text], target_lang: language.deepl }),
          contentType: 'application/json',
          ttl: 0,
        })
        return data?.translations?.[0]?.text ?? ''
      }

      const endpoint = this._settings.get_string('translator-endpoint').replace(/\/+$/, '')
      const body = { q: text, source: 'auto', target: language.code, format: 'text' }
      if (apiKey) body.api_key = apiKey

      const data = await http.fetchJson(`${endpoint}/translate`, {
        method: 'POST',
        body: JSON.stringify(body),
        contentType: 'application/json',
        ttl: 0,
      })
      return data?.translatedText ?? ''
    })

    this._translation.text = result.ok
      ? result.value || 'Sem tradução.'
      : `Erro: ${formatError(result.error)}`
  }

  onMenuOpen() {
    this._syncLanguage()
  }
}
