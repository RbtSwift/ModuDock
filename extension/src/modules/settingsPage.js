/*
 * Pad2PS Dock (Beta) — Preferências: página "Módulos Extras".
 *
 * Doze Adw.ExpanderRow, cada um com o interruptor principal ligado à chave
 * `<id>-enabled` (todos desligados por padrão) e as configurações do módulo nas
 * sub-linhas. Tudo em pt-BR; as chaves de API usam Gtk.PasswordEntry.
 */

import Adw from 'gi://Adw'
import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import Gtk from 'gi://Gtk'

import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js'

const MODULES = [
  {
    id: 'music',
    title: 'Player de Música (MPRIS)',
    subtitle: 'Capa, título e controles do Spotify, YouTube Music, VLC ou Rhythmbox',
    icon: 'audio-x-generic-symbolic',
    rows: [
      { type: 'switch', key: 'music-show-inline-buttons', title: 'Mostrar botões na barra', subtitle: 'Anterior, play/pause e próxima dentro da pílula' },
      { type: 'spin', key: 'music-title-width', title: 'Largura máxima do título', subtitle: 'Em pixels', min: 90, max: 320 },
    ],
  },
  {
    id: 'clipboard',
    title: 'Área de Transferência',
    subtitle: 'Histórico de textos, links e imagens copiadas',
    icon: 'edit-paste-symbolic',
    rows: [
      { type: 'spin', key: 'clipboard-history-limit', title: 'Itens no histórico', min: 5, max: 200 },
      { type: 'switch', key: 'clipboard-capture-images', title: 'Capturar imagens', subtitle: 'Usa wl-paste no Wayland' },
    ],
  },
  {
    id: 'emoji',
    title: 'Seletor de Emojis',
    subtitle: 'Busca em pt-BR por categoria, copia com um clique',
    icon: 'face-smile-symbolic',
    rows: [],
    extraNote: 'O interruptor principal do topo liga o módulo; a aba Recentes é atualizada sozinha.',
  },
  {
    id: 'ai',
    title: 'Assistente de IA',
    subtitle: 'Mini chat com Gemini, OpenAI ou Groq',
    icon: 'starred-symbolic',
    rows: [
      { type: 'combo', key: 'ai-provider', title: 'Provedor padrão', choices: ['gemini', 'openai', 'groq'], labels: ['Google Gemini', 'OpenAI', 'Groq'] },
      { type: 'entry', key: 'ai-model', title: 'Modelo', subtitle: 'gemini-2.5-flash, gpt-4o-mini, llama-3.3-70b-versatile…' },
      { type: 'entry', key: 'ai-system-prompt', title: 'Prompt de sistema', subtitle: 'Opcional' },
      { type: 'password', key: 'ai-api-key-gemini', title: 'Chave da API — Gemini' },
      { type: 'password', key: 'ai-api-key-openai', title: 'Chave da API — OpenAI' },
      { type: 'password', key: 'ai-api-key-groq', title: 'Chave da API — Groq' },
    ],
  },
  {
    id: 'weather',
    title: 'Clima & Previsão',
    subtitle: 'Temperatura na barra e previsão de 5 dias',
    icon: 'weather-few-clouds-symbolic',
    rows: [
      { type: 'combo', key: 'weather-provider', title: 'Provedor', choices: ['openweathermap', 'weatherapi'], labels: ['OpenWeatherMap', 'WeatherAPI'] },
      { type: 'password', key: 'weather-api-key', title: 'Chave da API' },
      { type: 'entry', key: 'weather-city', title: 'Cidade', subtitle: 'Ex.: Itapevi, BR' },
      { type: 'switch', key: 'weather-use-coords', title: 'Usar coordenadas', subtitle: 'Em vez do nome da cidade' },
      { type: 'spin', key: 'weather-refresh-minutes', title: 'Atualizar a cada', subtitle: 'Minutos', min: 5, max: 240 },
      { type: 'combo', key: 'weather-unit', title: 'Unidade', choices: ['metric', 'imperial'], labels: ['Celsius (°C)', 'Fahrenheit (°F)'] },
    ],
  },
  {
    id: 'finance',
    title: 'Cotações & Cripto',
    subtitle: 'Moedas pela AwesomeAPI, cripto pelo CoinGecko',
    icon: 'view-list-symbolic',
    rows: [
      { type: 'list', key: 'finance-assets', title: 'Ativos monitorados', subtitle: 'Um por linha: USD-BRL, EUR-BRL, BTC-USD…' },
      { type: 'password', key: 'finance-coingecko-key', title: 'Demo API Key — CoinGecko', subtitle: 'Opcional' },
      { type: 'password', key: 'finance-alphavantage-key', title: 'Chave — Alpha Vantage', subtitle: 'Opcional, para ações' },
      { type: 'spin', key: 'finance-refresh-minutes', title: 'Atualizar a cada', subtitle: 'Minutos', min: 1, max: 120 },
    ],
  },
  {
    id: 'live',
    title: 'Alertas de Live',
    subtitle: 'Twitch e YouTube ao vivo',
    icon: 'camera-video-symbolic',
    rows: [
      { type: 'entry', key: 'live-twitch-client-id', title: 'Twitch — Client ID' },
      { type: 'password', key: 'live-twitch-token', title: 'Twitch — Access Token' },
      { type: 'password', key: 'live-youtube-key', title: 'YouTube — API Key' },
      { type: 'list', key: 'live-channels', title: 'Canais', subtitle: 'Um por linha: twitch:nome ou youtube:handle' },
      { type: 'switch', key: 'live-notify', title: 'Notificar quando entrar ao vivo' },
      { type: 'spin', key: 'live-refresh-minutes', title: 'Verificar a cada', subtitle: 'Minutos', min: 1, max: 60 },
    ],
  },
  {
    id: 'translator',
    title: 'Tradutor Instantâneo',
    subtitle: 'LibreTranslate ou DeepL',
    icon: 'preferences-desktop-locale-symbolic',
    rows: [
      { type: 'combo', key: 'translator-provider', title: 'Provedor', choices: ['libretranslate', 'deepl'], labels: ['LibreTranslate', 'DeepL'] },
      { type: 'entry', key: 'translator-endpoint', title: 'Endpoint do LibreTranslate', subtitle: 'Ex.: https://libretranslate.com' },
      { type: 'password', key: 'translator-api-key', title: 'Chave da API', subtitle: 'Opcional no LibreTranslate, obrigatória no DeepL' },
      { type: 'combo', key: 'translator-target', title: 'Idioma de destino', choices: ['pt', 'en', 'es', 'fr', 'de', 'ja'], labels: ['Português', 'Inglês', 'Espanhol', 'Francês', 'Alemão', 'Japonês'] },
    ],
  },
  {
    id: 'qr',
    title: 'Links & QR Code',
    subtitle: 'Encurta o link e desenha o QR localmente',
    icon: 'view-grid-symbolic',
    rows: [
      { type: 'combo', key: 'qr-service', title: 'Serviço de encurtamento', choices: ['isgd', 'tinyurl', 'bitly', 'dub'], labels: ['is.gd', 'TinyURL', 'Bitly', 'Dub.co'] },
      { type: 'password', key: 'qr-api-key', title: 'Chave do serviço', subtitle: 'Só para Bitly/Dub.co' },
    ],
  },
  {
    id: 'pomodoro',
    title: 'Pomodoro & Cronômetro',
    subtitle: 'Foco, pausas e cronômetro livre',
    icon: 'alarm-symbolic',
    rows: [
      { type: 'spin', key: 'pomodoro-focus', title: 'Foco', subtitle: 'Minutos', min: 1, max: 120 },
      { type: 'spin', key: 'pomodoro-short-break', title: 'Pausa curta', subtitle: 'Minutos', min: 1, max: 60 },
      { type: 'spin', key: 'pomodoro-long-break', title: 'Pausa longa', subtitle: 'Minutos', min: 1, max: 120 },
      { type: 'switch', key: 'pomodoro-play-sound', title: 'Tocar som ao terminar' },
    ],
  },
  {
    id: 'parcels',
    title: 'Rastreador de Encomendas',
    subtitle: '17TRACK com fallback público',
    icon: 'package-x-generic-symbolic',
    rows: [
      { type: 'password', key: 'parcels-api-key', title: 'Chave da 17TRACK', subtitle: 'Opcional; sem ela usa a consulta pública' },
      { type: 'list', key: 'parcels-list', title: 'Encomendas', subtitle: 'Uma por linha: AA123456789BR|Placa de Vídeo' },
      { type: 'spin', key: 'parcels-refresh-minutes', title: 'Verificar a cada', subtitle: 'Minutos', min: 5, max: 360 },
    ],
  },
  {
    id: 'rss',
    title: 'Feeds RSS & Notícias',
    subtitle: 'Manchetes com contador de não lidos',
    icon: 'application-rss+xml-symbolic',
    rows: [
      { type: 'list', key: 'rss-feeds', title: 'Feeds assinados', subtitle: 'Uma URL por linha' },
      { type: 'spin', key: 'rss-refresh-minutes', title: 'Atualizar a cada', subtitle: 'Minutos', min: 5, max: 240 },
    ],
  },
]

export function buildModulesPage(settings) {
  const page = new Adw.PreferencesPage({
    title: _('Módulos Extras'),
    icon_name: 'application-x-addon-symbolic',
    name: 'ModulesPage',
  })

  const intro = new Adw.PreferencesGroup({
    title: _('Módulos Extras (Beta)'),
    description: _(
      'Todos os módulos começam desligados. Ao ligar, o botão aparece na barra, à esquerda da bandeja do sistema e do relógio.',
    ),
  })
  page.add(intro)

  const group = new Adw.PreferencesGroup({ title: _('Módulos') })
  page.add(group)

  for (const module of MODULES) group.add(buildExpander(settings, module))

  return page
}

function buildExpander(settings, module) {
  const expander = new Adw.ExpanderRow({
    title: module.title,
    subtitle: module.subtitle,
    icon_name: module.icon,
    show_enable_switch: true,
  })

  settings.bind(`${module.id}-enabled`, expander, 'enable-expansion', Gio.SettingsBindFlags.DEFAULT)

  for (const row of module.rows ?? []) {
    if (row.skipEnable) continue
    expander.add_row(buildRow(settings, row))
  }

  if (module.extraNote) {
    const note = new Adw.ActionRow({ title: module.extraNote })
    note.add_css_class('dim-label')
    expander.add_row(note)
  }

  return expander
}

/* O Adw.ActionRow rejeita `subtitle: undefined`; monta as opções só com o que existe. */
function rowOptions(title, subtitle) {
  return subtitle ? { title, subtitle } : { title }
}

function buildRow(settings, row) {
  switch (row.type) {
  case 'switch': {
    const action = new Adw.SwitchRow(rowOptions(row.title, row.subtitle))
    settings.bind(row.key, action, 'active', Gio.SettingsBindFlags.DEFAULT)
    return action
  }
  case 'spin': {
    const spin = new Gtk.SpinButton({
      adjustment: new Gtk.Adjustment({
        lower: row.min ?? 1,
        upper: row.max ?? 999,
        step_increment: 1,
        page_increment: 5,
        page_size: 0,
      }),
      valign: Gtk.Align.CENTER,
      digits: 0,
    })
    spin.set_value(settings.get_int(row.key))
    spin.connect('value-changed', () => settings.set_int(row.key, spin.get_value()))

    const action = new Adw.ActionRow(rowOptions(row.title, row.subtitle))
    action.add_suffix(spin)
    action.activatable_widget = spin
    return action
  }
  case 'combo': {
    const combo = new Gtk.ComboBoxText({ valign: Gtk.Align.CENTER })
    for (const label of row.labels) combo.append_text(label)

    const current = settings.get_string(row.key)
    const index = row.choices.indexOf(current)
    combo.set_active(index >= 0 ? index : 0)
    combo.connect('changed', () => {
      const active = combo.get_active()
      if (active >= 0) settings.set_string(row.key, row.choices[active])
    })

    const action = new Adw.ActionRow(rowOptions(row.title))
    action.add_suffix(combo)
    return action
  }
  case 'password': {
    const entry = new Gtk.PasswordEntry({
      show_peek_icon: true,
      valign: Gtk.Align.CENTER,
      width_request: 240,
    })
    entry.set_text(settings.get_string(row.key))
    entry.connect('changed', () => settings.set_string(row.key, entry.get_text()))

    const action = new Adw.ActionRow(rowOptions(row.title, row.subtitle))
    action.add_suffix(entry)
    return action
  }
  case 'entry': {
    const entry = new Gtk.Entry({ valign: Gtk.Align.CENTER, width_request: 240 })
    entry.set_text(settings.get_string(row.key))
    entry.connect('changed', () => settings.set_string(row.key, entry.get_text()))

    const action = new Adw.ActionRow(rowOptions(row.title, row.subtitle))
    action.add_suffix(entry)
    return action
  }
  case 'list':
  default: {
    const buffer = new Gtk.TextBuffer()
    buffer.set_text(settings.get_strv(row.key).join('\n'), -1)

    const view = new Gtk.TextView({
      buffer,
      top_margin: 6,
      bottom_margin: 6,
      left_margin: 6,
      right_margin: 6,
      wrap_mode: Gtk.WrapMode.WORD_CHAR,
    })

    const scroller = new Gtk.ScrolledWindow({
      child: view,
      height_request: 96,
      hexpand: true,
      vexpand: false,
    })

    const box = new Gtk.Box({
      orientation: Gtk.Orientation.VERTICAL,
      spacing: 6,
      margin_top: 6,
      margin_bottom: 6,
    })
    box.append(scroller)

    let saveId = 0
    buffer.connect('changed', () => {
      if (saveId) GLib.source_remove(saveId)
      saveId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
        saveId = 0
        const text = buffer.get_text(buffer.get_start_iter(), buffer.get_end_iter(), false)
        const values = text
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line.length > 0)
        settings.set_strv(row.key, values)
        return GLib.SOURCE_REMOVE
      })
    })

    const action = new Adw.ActionRow(rowOptions(row.title, row.subtitle))
    action.add_suffix(box)
    action.set_activatable(false)
    return action
  }
  }
}
