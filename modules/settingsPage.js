/*
 * ModuDock — Preferências: página "Módulos Extras".
 *
 * Um Adw.ExpanderRow por módulo, cada um com o interruptor principal ligado à chave
 * `<id>-enabled` (todos desligados por padrão) e as configurações do módulo nas
 * sub-linhas. Tudo em pt-BR; as chaves de API usam Gtk.PasswordEntry.
 */

import Adw from 'gi://Adw'
import Gdk from 'gi://Gdk'
import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import Gtk from 'gi://Gtk'
import Pango from 'gi://Pango'

import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js'

import { AI_PRESETS, AiClient, describeAiError, presetById, resolvePresetChange } from './aiProviders.js'
import { runApiCheck } from './apiChecks.js'

const MODULES = [
  {
    id: 'music',
    title: 'Player de Música (MPRIS)',
    subtitle: 'Pílula colorida pela capa, letra sincronizada e controles do Spotify, YouTube Music, VLC ou Rhythmbox',
    icon: 'audio-x-generic-symbolic',
    rows: [
      { type: 'switch', key: 'music-show-lyrics', title: 'Letra sincronizada', subtitle: 'Mostra a linha atual no lugar do artista (lrclib.net)' },
      { type: 'switch', key: 'music-show-progress', title: 'Progresso em volta da pílula', subtitle: 'Anel na cor da capa que avança com a música' },
      { type: 'switch', key: 'music-show-inline-buttons', title: 'Anterior e próxima sempre visíveis', subtitle: 'Sem isso, os botões só aparecem com o mouse em cima' },
      { type: 'spin', key: 'music-title-width', title: 'Largura da área de texto', subtitle: 'Título e letra, em pixels', min: 90, max: 320 },
      { type: 'password', key: 'music-tmdb-key', title: 'TMDB — Chave da API (v3)', subtitle: 'Opcional: pôster, nome da obra e temporada/episódio' },
      { type: 'note', text: 'A chave do TMDB é opcional e puramente estética: sem ela, o player funciona exatamente como antes.' },
      { type: 'test', check: 'tmdb', title: 'Verificar chave do TMDB', subtitle: 'Consulta a configuração da API com a chave digitada acima' },
      { type: 'password', key: 'music-youtube-key', title: 'YouTube — Chave da API (v3)', subtitle: 'Opcional: canal, ano e pôster quando toca um vídeo do YouTube' },
      { type: 'note', text: 'Também é opcional e estético: o player só usa em vídeos do YouTube. Com a URL do vídeo a consulta custa 1 unidade; sem ela, a busca custa 100 por vídeo (limite diário do YouTube).' },
      { type: 'test', check: 'youtubePlayer', title: 'Verificar chave do YouTube', subtitle: 'Consulta um vídeo público com a chave digitada acima' },
    ],
  },
  {
    id: 'clipboard',
    title: 'Área de Transferência',
    subtitle: 'Histórico de textos, links e imagens copiadas',
    icon: 'edit-paste-symbolic',
    rows: [
      { type: 'spin', key: 'clipboard-history-limit', title: 'Itens no histórico', min: 5, max: 200 },
      { type: 'switch', key: 'clipboard-capture-images', title: 'Capturar imagens', subtitle: 'Guarda prints e imagens copiadas' },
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
    subtitle: 'Mini chat com qualquer API compatível com OpenAI: Ollama e LM Studio locais, OpenAI, Gemini, OpenRouter, Groq, DeepSeek',
    icon: 'starred-symbolic',
    rows: [
      { type: 'preset', key: 'ai-preset', title: 'Preset do provedor', subtitle: 'Preenche a URL base; a chave, o modelo e os cabeçalhos continuam editáveis' },
      { type: 'entry', key: 'ai-base-url', title: 'URL base da API', subtitle: 'Ex.: http://localhost:11434/v1 ou https://api.openai.com/v1', bind: true },
      { type: 'password', key: 'ai-api-key', title: 'Chave de API', subtitle: 'Opcional — vazia, nenhum Authorization é enviado (IA local)' },
      { type: 'models', key: 'ai-model', title: 'Modelo', subtitle: 'Digite o ID ou escolha um dos modelos descobertos' },
      { type: 'entry', key: 'ai-system-prompt', title: 'Prompt do sistema', subtitle: 'Opcional' },
      { type: 'entry', key: 'ai-extra-headers', title: 'Cabeçalhos extras (JSON)', subtitle: 'Opcional — ex.: {"HTTP-Referer": "https://meusite"}' },
      { type: 'switch', key: 'ai-stream', title: 'Resposta em streaming', subtitle: 'Escreve a resposta palavra por palavra (SSE); desligue se o endpoint não suportar' },
      { type: 'switch', key: 'ai-send-on-enter', title: 'Enviar com Enter', subtitle: 'Ligado, Enter envia e Shift+Enter quebra linha; desligado, Enter quebra linha e só a setinha envia' },
      { type: 'test', title: 'Testar conexão', subtitle: 'Consulta GET /models com a URL, a chave e os cabeçalhos atuais' },
    ],
    extraNote: 'Tudo fala o padrão OpenAI (POST {URL base}/chat/completions). Sem chave configurada, nenhum cabeçalho Authorization é enviado — é assim que Ollama e LM Studio rodam sem token.',
  },
  {
    id: 'weather',
    title: 'Clima & Previsão',
    subtitle: 'Temperatura na barra e previsão de 5 dias pelo Open-Meteo (sem chave) ou por OpenWeatherMap/WeatherAPI.com',
    icon: 'weather-few-clouds-symbolic',
    rows: [
      { type: 'combo', key: 'weather-provider', title: 'Fonte dos dados', subtitle: 'Open-Meteo é grátis e não pede chave; os outros dois usam a chave abaixo', choices: ['openmeteo', 'openweathermap', 'weatherapi'], labels: ['Open-Meteo (sem chave)', 'OpenWeatherMap (One Call 3.0)', 'WeatherAPI.com'] },
      { type: 'password', key: 'weather-api-key', title: 'Chave da API', subtitle: 'Só para OpenWeatherMap ou WeatherAPI.com' },
      { type: 'entry', key: 'weather-city', title: 'Cidade', subtitle: 'Qualquer lugar do mundo: o nome é pesquisado no OpenStreetMap (ex.: Itapevi, SP)' },
      { type: 'combo', key: 'weather-unit', title: 'Unidade', choices: ['metric', 'imperial'], labels: ['Celsius (°C)', 'Fahrenheit (°F)'] },
      { type: 'spin', key: 'weather-refresh-minutes', title: 'Atualizar a cada', subtitle: 'Minutos', min: 5, max: 240 },
      { type: 'test', check: 'weather', title: 'Verificar chave do clima', subtitle: 'Faz uma consulta mínima com o provedor e a chave escolhidos acima' },
    ],
    extraNote: 'A cidade vem de Preferências e é pesquisada no Nominatim (OpenStreetMap), então o menu mostra o lugar digitado — antes o libgweather trocava Itapevi por Barueri. Também aceita coordenadas no campo da cidade, como -23.55, -46.93.',
  },
  {
    id: 'finance',
    title: 'Cotações & Cripto',
    subtitle: 'Moedas pela AwesomeAPI, cripto pelo CoinGecko',
    icon: 'view-list-symbolic',
    rows: [
      { type: 'list', key: 'finance-assets', title: 'Ativos monitorados', subtitle: 'Um por linha: USD-BRL, EUR-BRL, BTC-USD…' },
      { type: 'password', key: 'finance-coingecko-key', title: 'Demo API Key — CoinGecko', subtitle: 'Opcional' },
      { type: 'test', check: 'coingecko', title: 'Verificar chave do CoinGecko', subtitle: 'Consulta o preço de teste (BTC) com a chave acima' },
      { type: 'password', key: 'finance-alphavantage-key', title: 'Chave — Alpha Vantage', subtitle: 'Opcional, para ações' },
      { type: 'test', check: 'alphavantage', title: 'Verificar chave da Alpha Vantage', subtitle: 'Pede a cotação de teste (IBM) com a chave acima' },
      { type: 'spin', key: 'finance-refresh-minutes', title: 'Atualizar a cada', subtitle: 'Minutos', min: 1, max: 120 },
    ],
  },
  {
    id: 'live',
    title: 'Alertas de Live',
    subtitle: 'Twitch, YouTube e Kick ao vivo',
    icon: 'camera-video-symbolic',
    rows: [
      { type: 'entry', key: 'live-twitch-client-id', title: 'Twitch — Client ID', subtitle: 'dev.twitch.tv/console → seu aplicativo' },
      { type: 'password', key: 'live-twitch-client-secret', title: 'Twitch — Client Secret', subtitle: 'O módulo gera e renova o token da Helix sozinho com ele' },
      { type: 'password', key: 'live-twitch-token', title: 'Twitch — Access Token', subtitle: 'Opcional: só se você já tem um token válido' },
      { type: 'test', check: 'twitch', title: 'Verificar credenciais da Twitch', subtitle: 'Pede um token de aplicativo com o Client ID/Secret (ou usa o Access Token)' },
      { type: 'password', key: 'live-youtube-key', title: 'YouTube — API Key' },
      { type: 'test', check: 'youtube', title: 'Verificar chave do YouTube', subtitle: 'Consulta GET /videos com a chave acima' },
      { type: 'list', key: 'live-channels', title: 'Canais', subtitle: 'Um por linha: twitch:nome, youtube:@handle ou kick:nome — ou use "Colar link do canal" no popover' },
      { type: 'switch', key: 'live-notify', title: 'Notificar quando entrar ao vivo' },
      { type: 'switch', key: 'live-notify-game-change', title: 'Notificar quando trocar de jogo' },
      { type: 'switch', key: 'live-hide-reruns', title: 'Esconder reprises', subtitle: 'Canais repetindo uma live antiga (só a Twitch informa isso)' },
      { type: 'spin', key: 'live-refresh-minutes', title: 'Verificar a cada', subtitle: 'Minutos', min: 1, max: 60 },
    ],
    extraNote: 'A consulta segue o Parasocial: a Twitch vai em lotes de 100 canais por pedido, com avatar, nome de exibição, audiência e tempo no ar; a Kick tem o horário de início corrigido (a API manda UTC sem fuso); quem está ao vivo aparece ordenado por audiência. Twitch e YouTube pedem credencial; a Kick usa a API pública do próprio site (kick.com/api/v2), então basta o nome do canal. O botão "Colar link do canal" aceita twitch.tv/canal, youtube.com/@handle, youtube.com/channel/UC… e kick.com/canal. A Helix API da Twitch só responde com token: com o Client Secret o módulo pede um token de aplicativo ao id.twitch.tv e o renova quando vence, então não é preciso colar token à mão. O token colado no campo acima é usado apenas quando não há Client Secret.',
  },
  {
    id: 'qr',
    title: 'Links & QR Code',
    subtitle: 'Encurta o link e desenha o QR localmente',
    icon: 'view-grid-symbolic',
    rows: [
      { type: 'combo', key: 'qr-service', title: 'Serviço de encurtamento', choices: ['isgd', 'tinyurl', 'bitly', 'dub'], labels: ['is.gd', 'TinyURL', 'Bitly', 'Dub.co'] },
      { type: 'password', key: 'qr-api-key', title: 'Chave do serviço', subtitle: 'Só para Bitly/Dub.co' },
      { type: 'test', check: 'qr', title: 'Verificar chave do encurtador', subtitle: 'Testa o serviço escolhido (is.gd e TinyURL não usam chave)' },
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
    id: 'rss',
    title: 'Feeds RSS & Notícias',
    subtitle: 'RSS 2.0, Atom e RDF com cache offline, pastas via OPML e favoritos',
    icon: 'application-rss+xml-symbolic',
    rows: [
      { type: 'list', key: 'rss-feeds', title: 'Feeds assinados', subtitle: 'Uma por linha: URL, URL|Nome ou URL|Nome|Pasta' },
      { type: 'spin', key: 'rss-max-items', title: 'Manchetes por feed', subtitle: 'Guardadas no cache', min: 10, max: 200 },
      { type: 'spin', key: 'rss-refresh-minutes', title: 'Atualizar a cada', subtitle: 'Minutos', min: 5, max: 240 },
    ],
    extraNote: 'OPML: importe ou copie as assinaturas pelo submenu OPML do popover — o Shell não abre seletor de arquivos.',
  },
  {
    id: 'taskmanager',
    title: 'Gerenciador de Tarefas',
    subtitle: 'CPU, memória e swap na barra, com os processos que mais consomem e botão de encerrar',
    icon: 'utilities-system-monitor-symbolic',
    rows: [
      { type: 'switch', key: 'taskmanager-show-label', title: 'Mostrar CPU e memória na barra', subtitle: 'Desligado, fica só o ícone do gerenciador' },
      { type: 'spin', key: 'taskmanager-interval', title: 'Atualizar a cada', subtitle: 'Segundos', min: 1, max: 10 },
      { type: 'spin', key: 'taskmanager-process-count', title: 'Processos listados', subtitle: 'Do maior consumo para o menor', min: 3, max: 20 },
    ],
    extraNote: 'Os números saem de /proc, sem libgtop: porcentagem de CPU, memória e swap em GB/MB. O × encerra o processo com SIGTERM; o próprio Shell nunca aparece com o botão.',
  },
  {
    id: 'netmon',
    title: 'Rede & Velocidade',
    subtitle: 'Tráfego na barra, teste de velocidade com notas e histórico em PDF/TXT',
    icon: 'network-transmit-receive-symbolic',
    rows: [
      { type: 'switch', key: 'netmon-show-label', title: 'Mostrar as velocidades na barra', subtitle: 'Desligado, fica só o ícone de rede' },
      { type: 'combo', key: 'netmon-unit', title: 'Unidade', subtitle: 'Mb/s é o que o provedor anuncia; MB/s é o que aparece nos downloads', choices: ['bits', 'bytes'], labels: ['Bits (Mb/s)', 'Bytes (MB/s)'] },
      { type: 'entry', key: 'netmon-interface', title: 'Interface monitorada', subtitle: 'Vazio = rota padrão (ex.: wlp3s0, enp4s0, eth0)' },
      { type: 'spin', key: 'netmon-interval', title: 'Amostrar a cada', subtitle: 'Segundos', min: 1, max: 5 },
      { type: 'spin', key: 'netmon-test-size', title: 'Bloco de download', subtitle: 'MB por requisição; o Cloudflare limita a 5 MB em paralelo, então o teste corta acima disso', min: 1, max: 50 },
      { type: 'combo', key: 'netmon-server-mode', title: 'Servidor do teste', subtitle: 'Cloudflare mede a internet; personalizado mede a sua LAN. A troca é sempre manual', choices: ['cloudflare', 'custom'], labels: ['Cloudflare (padrão)', 'Servidor personalizado / LAN'] },
      { type: 'entry', key: 'netmon-server-url', title: 'Endereço do servidor personalizado', subtitle: 'http(s) com /downloading e /upload (ex.: http://192.168.1.10:3000)' },
      { type: 'spin', key: 'netmon-server-streams', title: 'Conexões no servidor personalizado', subtitle: 'Só vale no modo personalizado; o Cloudflare continua com 5 no download e 4 no upload', min: 1, max: 16 },
    ],
    extraNote: 'O tráfego vem de /proc/net/dev e a interface padrão de /proc/net/route — nenhum processo externo fica rodando. O teste mede ping ocioso, download, upload e o ping sob carga no speed.cloudflare.com, sem chave e sem instalar nada; as notas Navegar, Jogar, Assistir e Chamada vão de 0% a 100%. Cada teste concluído entra em ~/.local/share/modudock/speedtest-history.json (até 500 registros) e pode ser exportado em PDF ou TXT na pasta Documentos. Cancelar não grava nada.',
  },
  {
    id: 'launcher',
    title: 'Lançador de Comandos',
    subtitle: 'Scripts e comandos favoritos com busca, edição e execução por clique',
    icon: 'utilities-terminal-symbolic',
    rows: [
      { type: 'switch', key: 'launcher-show-label', title: 'Mostrar o rótulo "Comandos" na barra' },
      { type: 'spin', key: 'launcher-max-items', title: 'Comandos listados', min: 3, max: 40 },
      { type: 'list', key: 'launcher-commands', title: 'Favoritos', subtitle: 'Um por linha: Nome | comando | 1 — o 1 abre o comando num terminal' },
    ],
    extraNote: 'O comando roda por /bin/sh -c com pipes e redirecionamentos, sem parar o Shell. Também dá para adicionar, editar e remover pelo próprio popover. "1" no fim usa o gnome-terminal (ou kgx/x-terminal-emulator/xterm) para comandos interativos; sem ele, o processo roda em segundo plano.',
  },
  {
    id: 'colorpicker',
    title: 'Conta-Gotas & Régua',
    subtitle: 'Pega a cor exata da tela com a lupa do GNOME e mede distâncias em pixels',
    icon: 'applications-graphics-symbolic',
    rows: [
      { type: 'combo', key: 'colorpicker-format', title: 'Formato da cor', choices: ['hex', 'rgb', 'hsl'], labels: ['Hexadecimal (#RRGGBB)', 'RGB', 'HSL'] },
      { type: 'switch', key: 'colorpicker-copy-auto', title: 'Copiar ao pegar', subtitle: 'A cor vai direto para a área de transferência' },
    ],
    extraNote: 'O conta-gotas abre o seletor nativo do Shell (org.gnome.Shell.Screenshot.PickColor), o mesmo de \"Capturar cor\" da interface de captura: tem lupa e Esc cancela. A régua cobre o monitor principal — clique e arraste para medir, Esc ou botão direito fecha. As cores recentes ficam guardadas para copiar de novo.',
  },
]

/*
 * Posição e monitores valem para todos os módulos, então as duas linhas são
 * geradas a partir do id (as chaves são `<id>-bar-position` e `<id>-monitor`,
 * as mesmas que o gerenciador lê).
 */
function placementRows(moduleId) {
  return [
    {
      type: 'combo',
      key: `${moduleId}-bar-position`,
      title: 'Posição na barra',
      subtitle: 'Antes do menu, depois dele ou junto dos indicadores',
      choices: ['left', 'center', 'right'],
      labels: [
        'Antes do menu (canto esquerdo)',
        'Depois do menu (entre o menu e os apps)',
        'Junto do volume, internet e energia',
      ],
    },
    {
      type: 'monitor',
      key: `${moduleId}-monitor`,
      title: 'Monitores',
      subtitle: 'Em todos os monitores ou só em um',
    },
  ]
}

export function buildModulesPage(settings) {
  const page = new Adw.PreferencesPage({
    title: _('Módulos Extras'),
    icon_name: 'application-x-addon-symbolic',
    name: 'ModulesPage',
  })

  const intro = new Adw.PreferencesGroup({
    title: _('Módulos Extras'),
    description: _(
      'Todos os módulos começam desligados. Ao ligar, o botão aparece na barra; cada módulo escolhe se fica à direita (antes da bandeja), no meio ou à esquerda, e em quais monitores aparece.',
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
    title: escapeMarkup(module.title),
    subtitle: escapeMarkup(module.subtitle),
    icon_name: module.icon,
    show_enable_switch: true,
  })

  settings.bind(`${module.id}-enabled`, expander, 'enable-expansion', Gio.SettingsBindFlags.DEFAULT)

  const rows = [...(module.rows ?? []), ...placementRows(module.id)]
  for (const row of rows) {
    if (row.skipEnable) continue
    expander.add_row(buildRow(settings, row))
  }

  if (module.extraNote) {
    const note = new Adw.ActionRow({ title: escapeMarkup(module.extraNote) })
    note.add_css_class('dim-label')
    expander.add_row(note)
  }

  return expander
}

/*
 * O título/subtítulo das linhas do Adw é markup Pango: um "&" cru ("Clima &
 * Previsão") invalida o markup inteiro e a linha aparece sem nome. Escapar
 * antes de exibir mantém o texto literal e os cinco módulos com "&" nomeados.
 */
function escapeMarkup(text) {
  return GLib.markup_escape_text(String(text ?? ''), -1)
}

/*
 * Chaves novas do schema: a página Connect também abre com o schema antigo
 * instalado (extensão sem `make build`), e `get_*` de uma chave inexistente
 * derruba a janela inteira de Preferências.
 */
function hasKey(settings, key) {
  try {
    return Boolean(settings?.settings_schema?.has_key(key))
  } catch {
    return false
  }
}

function safeBoolean(settings, key, fallback = false) {
  if (!hasKey(settings, key)) return fallback
  try {
    return settings.get_boolean(key)
  } catch {
    return fallback
  }
}

function safeString(settings, key, fallback = '') {
  if (!hasKey(settings, key)) return fallback
  try {
    return settings.get_string(key)
  } catch {
    return fallback
  }
}

function safeInt(settings, key, fallback = 0) {
  if (!hasKey(settings, key)) return fallback
  try {
    return settings.get_int(key)
  } catch {
    return fallback
  }
}

function safeStrv(settings, key) {
  if (!hasKey(settings, key)) return []
  try {
    return settings.get_strv(key)
  } catch {
    return []
  }
}

/* Diálogo simples de aviso/erro das linhas do Assistente de IA. */
function showMessage(source, heading, body) {
  const dialog = new Adw.MessageDialog({
    heading,
    body,
    transient_for: source.get_root?.() ?? null,
  })
  dialog.add_response('ok', _('OK'))
  dialog.connect('response', () => dialog.destroy())
  dialog.present()
}

/* O Adw.ActionRow rejeita `subtitle: undefined`; monta as opções só com o que existe. */
function rowOptions(title, subtitle) {
  return subtitle
    ? { title: escapeMarkup(title), subtitle: escapeMarkup(subtitle) }
    : { title: escapeMarkup(title) }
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
  case 'monitor': {
    const combo = new Gtk.ComboBoxText({ valign: Gtk.Align.CENTER })
    const monitors = Gdk.Display.get_default()?.get_monitors()
    const count = Math.max(1, monitors?.get_n_items() ?? 1)

    combo.append_text('Todos os monitores')
    for (let i = 0; i < count; i++) combo.append_text(`Monitor ${i + 1}`)

    const current = settings.get_int(row.key)
    combo.set_active(current >= 0 && current < count ? current + 1 : 0)
    combo.connect('changed', () => {
      const active = combo.get_active()
      settings.set_int(row.key, active <= 0 ? -1 : active - 1)
    })

    const action = new Adw.ActionRow(rowOptions(row.title, row.subtitle))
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
    if (row.bind) {
      // Ligado à chave: o preset grava a URL base e o campo acompanha.
      settings.bind(row.key, entry, 'text', Gio.SettingsBindFlags.DEFAULT)
    } else {
      entry.set_text(settings.get_string(row.key))
      entry.connect('changed', () => settings.set_string(row.key, entry.get_text()))
    }

    const action = new Adw.ActionRow(rowOptions(row.title, row.subtitle))
    action.add_suffix(entry)
    return action
  }
  case 'preset': {
    const combo = new Gtk.ComboBoxText({ valign: Gtk.Align.CENTER })
    for (const preset of AI_PRESETS) combo.append(preset.id, preset.label)
    combo.set_active_id(presetById(settings.get_string(row.key)).id)

    combo.connect('changed', () => {
      const id = combo.get_active_id()
      if (!id) return

      const patch = resolvePresetChange(
        settings.get_string(row.key), id, settings.get_string('ai-model'))
      settings.set_string(row.key, id)
      if (patch.baseUrl) settings.set_string('ai-base-url', patch.baseUrl)
      if (patch.model !== null) settings.set_string('ai-model', patch.model)
    })

    const action = new Adw.ActionRow(rowOptions(row.title, row.subtitle))
    action.add_suffix(combo)
    return action
  }
  case 'models': {
    const box = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 6,
      valign: Gtk.Align.CENTER,
    })

    const entry = new Gtk.Entry({ valign: Gtk.Align.CENTER, width_request: 200 })
    settings.bind(row.key, entry, 'text', Gio.SettingsBindFlags.DEFAULT)
    box.append(entry)

    const button = new Gtk.Button({ label: _('Buscar Modelos'), valign: Gtk.Align.CENTER })
    box.append(button)

    // Um popover com o que o endpoint listou; clicar preenche o campo.
    const popover = new Gtk.Popover({ has_arrow: true })
    popover.set_parent(button)

    const list = new Gtk.ListBox({ selection_mode: Gtk.SelectionMode.NONE })
    list.add_css_class('boxed-list')

    const scroller = new Gtk.ScrolledWindow({
      child: list,
      hscrollbar_policy: Gtk.PolicyType.NEVER,
      propagate_natural_height: true,
      max_content_height: 320,
    })
    scroller.set_size_request(260, -1)

    // Alguns provedores devolvem centenas de modelos: o filtro encurta a lista
    // antes de escolher ("free", "70b"…).
    const filter = new Gtk.SearchEntry({
      placeholder_text: _('Filtrar modelos…'),
      margin_start: 6,
      margin_end: 6,
      margin_top: 6,
      margin_bottom: 6,
    })

    const popoverBox = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL })
    popoverBox.append(filter)
    popoverBox.append(scroller)
    popover.set_child(popoverBox)

    let discovered = []

    const refill = () => {
      const query = filter.get_text().trim().toLowerCase()
      const matches = query
        ? discovered.filter((id) => id.toLowerCase().includes(query))
        : discovered

      while (list.get_first_child()) list.remove(list.get_first_child())

      if (matches.length === 0) {
        const empty = new Gtk.Label({ label: _('Nenhum modelo com esse filtro'), wrap: true, xalign: 0 })
        empty.add_css_class('dim-label')
        list.append(new Gtk.ListBoxRow({ child: empty, activatable: false, selectable: false }))
        return
      }

      for (const id of matches) {
        const item = new Gtk.Button({
          label: id,
          halign: Gtk.Align.FILL,
          css_classes: ['flat'],
        })
        item.connect('clicked', () => {
          settings.set_string('ai-model', id)
          popover.popdown()
        })
        list.append(new Gtk.ListBoxRow({ child: item }))
      }
    }

    filter.connect('search-changed', refill)

    button.connect('clicked', () => {
      button.set_sensitive(false)
      button.set_label(_('Buscando…'))

      const client = new AiClient({ timeout: 30 })
      const baseUrl = settings.get_string('ai-base-url')

      client.listModels({
        baseUrl,
        apiKey: settings.get_string('ai-api-key'),
        extraHeaders: settings.get_string('ai-extra-headers'),
      }).then((models) => {
        settings.set_strv('ai-models', models)

        if (models.length === 0) {
          showMessage(button, _('Nenhum modelo listado'), _('O endpoint respondeu, mas não devolveu modelos. Digite o ID manualmente no campo ao lado.'))
          return
        }

        discovered = models
        filter.set_text('')
        refill()
        popover.popup()
      }).catch((error) => {
        showMessage(button, _('Não foi possível buscar modelos'), describeAiError(error, {
          preset: presetById(settings.get_string('ai-preset')),
          baseUrl,
        }))
      }).finally(() => {
        client.destroy()
        button.set_label(_('Buscar Modelos'))
        button.set_sensitive(true)
      })
    })

    const action = new Adw.ActionRow(rowOptions(row.title, row.subtitle))
    action.add_suffix(box)
    return action
  }
  case 'note': {
    // Aviso curto logo abaixo da linha que ele explica (ex.: chave opcional).
    const note = new Adw.ActionRow({
      ...rowOptions(row.text),
      title_lines: 2,
    })
    note.add_css_class('dim-label')
    note.set_activatable(false)
    return note
  }
  case 'test': {
    const box = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 8,
      valign: Gtk.Align.CENTER,
    })

    const status = new Gtk.Label({
      label: '',
      wrap: true,
      max_width_chars: 34,
      xalign: 0,
    })
    status.add_css_class('dim-label')
    box.append(status)

    const button = new Gtk.Button({
      label: row.check ? _('Verificar') : _('Testar Conexão'),
      valign: Gtk.Align.CENTER,
    })
    box.append(button)

    const succeed = ({ message }) => {
      status.set_label(message)
      status.add_css_class('success')
    }
    const fail = (error) => {
      status.set_label(String(error?.message ?? error))
      status.add_css_class('error')
    }

    button.connect('clicked', () => {
      button.set_sensitive(false)
      status.remove_css_class('success')
      status.remove_css_class('error')
      status.set_label(row.check ? _('Verificando…') : _('Testando…'))

      // Sem `check`, a linha é a do Assistente de IA (já tinha o teste antes).
      if (!row.check) {
        const client = new AiClient({ timeout: 30 })
        const baseUrl = settings.get_string('ai-base-url')

        client.testConnection({
          baseUrl,
          apiKey: settings.get_string('ai-api-key'),
          extraHeaders: settings.get_string('ai-extra-headers'),
          preset: presetById(settings.get_string('ai-preset')),
        }).then(succeed).catch((error) => {
          fail(new Error(describeAiError(error, {
            preset: presetById(settings.get_string('ai-preset')),
            baseUrl,
          })))
        }).finally(() => {
          client.destroy()
          button.set_sensitive(true)
        })
        return
      }

      runApiCheck(row.check, settings)
        .then(succeed)
        .catch(fail)
        .finally(() => button.set_sensitive(true))
    })

    const action = new Adw.ActionRow(rowOptions(row.title, row.subtitle))
    action.add_suffix(box)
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

/* Abre o seletor de pastas do sistema (GTK 4.10+, o que o Shell já usa). */
function pickFolder(button, onFolder) {
  if (typeof Gtk.FileDialog !== 'function') {
    showMessage(button, _('Seletor indisponível'), _('Esta versão do GTK não tem o seletor de pastas. Digite o caminho no campo acima.'))
    return
  }

  const dialog = new Gtk.FileDialog({ title: _('Escolher a pasta') })
  dialog.select_folder(button.get_root(), null, (self, result) => {
    try {
      const file = self.select_folder_finish(result)
      if (file) onFolder(file.get_path())
    } catch {
      // cancelado
    }
  })
}

/* Abre o seletor de vários arquivos; devolve os caminhos escolhidos. */
function pickFiles(button, onFiles) {
  if (typeof Gtk.FileDialog !== 'function') {
    showMessage(button, _('Seletor indisponível'), _('Esta versão do GTK não tem o seletor de arquivos.'))
    return
  }

  const dialog = new Gtk.FileDialog({ title: _('Escolher arquivos') })
  dialog.open_multiple(button.get_root(), null, (self, result) => {
    try {
      const files = self.open_multiple_finish(result)
      const paths = []
      for (let index = 0; index < files.get_n_items(); index++) {
        const path = files.get_item(index)?.get_path?.()
        if (path) paths.push(path)
      }
      if (paths.length) onFiles(paths)
    } catch {
      // cancelado
    }
  })
}

/* Linha com um rótulo de estado à esquerda do botão. */
function actionRow(title, subtitle) {
  return new Adw.ActionRow(rowOptions(title, subtitle))
}

/* O botão que abre o seletor de pastas para o campo de destino. */
function folderChooserRow(settings) {
  const row = actionRow(
    'Pasta de destino',
    'Onde os arquivos recebidos são gravados (padrão ~/Downloads/ModuDock)',
  )

  const button = new Gtk.Button({ label: _('Escolher…'), valign: Gtk.Align.CENTER })
  button.connect('clicked', () => pickFolder(button, (path) => settings.set_string('connect-files-folder', path)))
  row.add_suffix(button)

  return row
}

/** Linha só com texto explicativo, no estilo das notas dos módulos. */
function dimNote(text) {
  const row = new Adw.ActionRow({ title: _(text) })
  row.add_css_class('dim-label')
  row.set_activatable(false)
  return row
}

/** Linha com o valor atual de uma chave escrita pela extensão. */
function mirroredRow(settings, { title, subtitle = '', key, width = 40 }) {
  const row = actionRow(title, subtitle)

  const label = new Gtk.Label({ xalign: 1 })
  label.add_css_class('dim-label')
  label.set_ellipsize(Pango.EllipsizeMode.END)
  label.set_max_width_chars(width)

  const sync = () => label.set_label(safeString(settings, key, '') || _('nada ainda'))
  settings.connect(`changed::${key}`, sync)
  sync()

  row.add_suffix(label)
  return row
}

/* Linha com o estado do celular, escrito pela extensão em `phone-connected`. */
function phoneStatusRow(settings) {
  const row = actionRow(
    'Celular',
    'Este módulo fica bloqueado enquanto nenhum celular estiver conectado',
  )

  const label = new Gtk.Label({ xalign: 1 })
  label.add_css_class('dim-label')
  row.add_suffix(label)

  const sync = () => label.set_label(
    safeBoolean(settings, 'phone-connected', false) ? _('Conectado') : _('Nenhum celular conectado'),
  )
  settings.connect('changed::phone-connected', sync)
  sync()

  return row
}

/*
 * Página "Connect": tudo o que é conexão com o celular.
 *
 * O botão do Celular não é um módulo — ele fica fixo na barra, junto dos
 * indicadores de rede, Wi‑Fi e energia —, então esta página não tem um
 * interruptor para ele: só o nome deste computador na rede e as portas. É aqui
 * que ficam os módulos das Fases 1 e 2 (arquivos P2P, envio via navegador,
 * texto rápido e notificações/SMS), cada um com o seu interruptor e as suas
 * configurações.
 */
export function buildConnectPage(settings) {
  const page = new Adw.PreferencesPage({
    title: _('Connect'),
    icon_name: 'smartphone-symbolic',
    name: 'ConnectPage',
  })

  page.add(new Adw.PreferencesGroup({
    title: _('Celular'),
    description: _(
      'O botão do Celular fica fixo na barra, ao lado de rede, Wi‑Fi e ' +
      'energia — não é um módulo e não pode ser desligado. A descoberta é UDP ' +
      'na rede local e a sessão é WebSocket direto entre os aparelhos: sem ' +
      'nuvem, sem conta e sem servidor externo.',
    ),
  }))

  /*
   * Fase 1 dos módulos do Connect: dois interruptores independentes.
   * O de arquivos depende do app ModuDock no celular pareado; o link para o
   * navegador funciona sem celular e sem app. O bloqueio automático
   * (`requiresPhone`) é feito pelo Shell — aqui a página só avisa e mostra o
   * que está na fila.
   */
  const connectGroup = new Adw.PreferencesGroup({
    title: _('Módulos do Connect'),
    description: _(
      'Cada recurso do Connect é um módulo da barra, com botão e popover ' +
      'próprios: ao ligar o interruptor ele aparece junto dos indicadores (ou ' +
      'onde você escolher em Posição na barra), e desligado não ocupa espaço. ' +
      'Sete deles ficam bloqueados enquanto nenhum celular estiver conectado — ' +
      'o aviso de pareamento continua no botão fixo do Celular.',
    ),
  })
  page.add(connectGroup)

  /* --- Módulo 1: transferência de arquivos P2P --- */
  const filesExpander = new Adw.ExpanderRow({
    title: _('Transferência de Arquivos'),
    subtitle: _('Vários arquivos, pastas inteiras e APKs, sem compressão, na rede local'),
    icon_name: 'send-to-symbolic',
    show_enable_switch: true,
  })
  settings.bind('connect-files-enabled', filesExpander, 'enable-expansion', Gio.SettingsBindFlags.DEFAULT)
  connectGroup.add(filesExpander)

  filesExpander.add_row(phoneStatusRow(settings))

  filesExpander.add_row(buildRow(settings, {
    type: 'switch',
    key: 'connect-files-quick-receive',
    title: 'Recebimento Rápido',
    subtitle: 'Aceita sozinho os arquivos dos celulares pareados; desligado, pergunta no popover',
  }))
  filesExpander.add_row(buildRow(settings, {
    type: 'entry',
    key: 'connect-files-folder',
    title: 'Pasta de destino',
    subtitle: 'Recebidos e uploads do navegador; vazio = ~/Downloads/ModuDock',
  }))
  filesExpander.add_row(folderChooserRow(settings))

  /*
   * Enviar do PC: o Shell não abre seletor de arquivos, então a escolha é
   * feita aqui e a lista vai para a extensão pela chave `connect-files-outbox`;
   * ela envia quando houver celular conectado e esvazia a chave.
   */
  const sendRow = actionRow(
    'Enviar arquivos para o celular',
    'Um ou vários arquivos; o envio começa assim que houver uma sessão aberta',
  )
  {
    const box = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 8,
      valign: Gtk.Align.CENTER,
    })

    const status = new Gtk.Label({ label: '', xalign: 0 })
    status.add_css_class('dim-label')
    box.append(status)

    const button = new Gtk.Button({ label: _('Escolher arquivos…'), valign: Gtk.Align.CENTER })
    box.append(button)
    sendRow.add_suffix(box)

    button.connect('clicked', () => pickFiles(button, (paths) => {
      settings.set_strv('connect-files-outbox', paths)
      status.set_label(`${paths.length} arquivo(s) na fila`)
    }))
  }
  filesExpander.add_row(sendRow)

  const historyRow = new Adw.ActionRow({ title: _('Histórico'), subtitle: '' })
  {
    if (typeof historyRow.set_subtitle_lines === 'function') historyRow.set_subtitle_lines(4)

    const refresh = () => {
      const lines = safeStrv(settings, 'connect-files-history')
      historyRow.set_subtitle(lines.length
        ? lines.join('\n')
        : _('Nenhuma transferência ainda.'))
    }
    settings.connect('changed::connect-files-history', refresh)
    refresh()
  }
  filesExpander.add_row(historyRow)

  const filesNote = new Adw.ActionRow({
    title: _(
      'O protocolo é o nosso e anda na sessão WebSocket do pareamento: nada ' +
      'é comprimido, e o celular usa o app ModuDock (não o LocalSend).',
    ),
  })
  filesNote.add_css_class('dim-label')
  filesNote.set_activatable(false)
  filesExpander.add_row(filesNote)

  /* --- Módulo 2: envio via navegador --- */
  const browserExpander = new Adw.ExpanderRow({
    title: _('Compartilhamento Web e QR'),
    subtitle: _('Link HTTP local e QR Code para baixar ou enviar arquivos sem instalar nada'),
    icon_name: 'web-browser-symbolic',
    show_enable_switch: true,
  })
  settings.bind('connect-browser-enabled', browserExpander, 'enable-expansion', Gio.SettingsBindFlags.DEFAULT)
  connectGroup.add(browserExpander)

  browserExpander.add_row(buildRow(settings, {
    type: 'spin',
    key: 'connect-browser-ttl',
    title: 'Duração do link',
    subtitle: 'Minutos; ao fim, o servidor e o link saem do ar',
    min: 1,
    max: 180,
  }))
  browserExpander.add_row(buildRow(settings, {
    type: 'spin',
    key: 'connect-browser-port',
    title: 'Porta HTTP',
    subtitle: 'Se estiver ocupada, o sistema escolhe outra e o link mostra qual é',
    min: 1024,
    max: 65535,
  }))

  const shareRow = actionRow(
    'Arquivos compartilhados',
    'Arquivos e pastas inteiras; nada é servido antes de gerar o link',
  )
  {
    const box = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 6,
      valign: Gtk.Align.CENTER,
    })

    const count = new Gtk.Label({ label: '', xalign: 0 })
    count.add_css_class('dim-label')
    box.append(count)

    const refresh = () => {
      const total = safeStrv(settings, 'connect-browser-files').length
      count.set_label(total ? `${total} caminho(s)` : _('nenhum'))
    }

    const addFiles = new Gtk.Button({ label: _('Adicionar arquivos…'), valign: Gtk.Align.CENTER })
    addFiles.connect('clicked', () => pickFiles(addFiles, (paths) => {
      settings.set_strv('connect-browser-files', [
        ...safeStrv(settings, 'connect-browser-files'),
        ...paths,
      ])
      refresh()
    }))
    box.append(addFiles)

    const addFolder = new Gtk.Button({ label: _('Adicionar pasta…'), valign: Gtk.Align.CENTER })
    addFolder.connect('clicked', () => pickFolder(addFolder, (path) => {
      settings.set_strv('connect-browser-files', [
        ...safeStrv(settings, 'connect-browser-files'),
        path,
      ])
      refresh()
    }))
    box.append(addFolder)

    const clear = new Gtk.Button({ label: _('Limpar'), valign: Gtk.Align.CENTER })
    clear.connect('clicked', () => {
      settings.set_strv('connect-browser-files', [])
      refresh()
    })
    box.append(clear)

    shareRow.add_suffix(box)
    settings.connect('changed::connect-browser-files', refresh)
    refresh()
  }
  browserExpander.add_row(shareRow)

  const linkRow = actionRow(
    'Link ativo',
    'O QR Code aparece no popover do Celular, na barra',
  )
  {
    const label = new Gtk.Label({ xalign: 1 })
    label.add_css_class('dim-label')
    label.set_ellipsize(Pango.EllipsizeMode.END)
    label.set_max_width_chars(38)

    const sync = () => {
      const active = safeBoolean(settings, 'connect-browser-active', false)
      const url = safeString(settings, 'connect-browser-url', '')
      label.set_label(active && url ? url : _('fora do ar'))
    }
    settings.connect('changed::connect-browser-active', sync)
    settings.connect('changed::connect-browser-url', sync)
    sync()

    linkRow.add_suffix(label)

    const generate = new Gtk.Button({ label: _('Gerar link agora'), valign: Gtk.Align.CENTER })
    generate.connect('clicked', () => {
      const current = safeInt(settings, 'connect-browser-request', 0)
      settings.set_int('connect-browser-request', current + 1)
    })
    linkRow.add_suffix(generate)
  }
  browserExpander.add_row(linkRow)

  const browserNote = new Adw.ActionRow({
    title: _(
      'Funciona sem celular e sem app: qualquer aparelho na mesma rede abre o ' +
      'link no navegador e pode baixar os arquivos ou enviar outros para a ' +
      'pasta de destino.',
    ),
  })
  browserNote.add_css_class('dim-label')
  browserNote.set_activatable(false)
  browserExpander.add_row(browserNote)

  /* --- Módulo 3: área de transferência e texto rápido --- */
  const clipExpander = new Adw.ExpanderRow({
    title: _('Clipboard e Texto Rápido'),
    subtitle: _('Sincroniza o texto copiado e manda links para o celular em um clique'),
    icon_name: 'edit-paste-symbolic',
    show_enable_switch: true,
  })
  settings.bind('connect-clipboard-enabled', clipExpander, 'enable-expansion', Gio.SettingsBindFlags.DEFAULT)
  connectGroup.add(clipExpander)

  clipExpander.add_row(phoneStatusRow(settings))

  clipExpander.add_row(buildRow(settings, {
    type: 'switch',
    key: 'connect-clipboard-sync',
    title: 'Sincronização automática',
    subtitle: 'O que for copiado aqui vai para o celular e o que for copiado lá vem para cá',
  }))
  clipExpander.add_row(buildRow(settings, {
    type: 'switch',
    key: 'connect-clipboard-open-links',
    title: 'Abrir links recebidos',
    subtitle: 'Desligado, o link é copiado em silêncio em vez de abrir o navegador',
  }))

  const textRow = actionRow(
    'Enviar texto para o celular',
    'Textos e links; sai assim que houver um celular conectado',
  )
  {
    const entry = new Gtk.Entry({ hexpand: true, placeholder_text: _('Texto ou link') })
    entry.set_width_chars(22)

    const button = new Gtk.Button({ label: _('Enviar'), valign: Gtk.Align.CENTER })

    const send = () => {
      const text = entry.get_text().trim()
      if (!text) return
      settings.set_string('connect-clipboard-outbox', text)
      entry.set_text('')
    }

    entry.connect('activate', send)
    button.connect('clicked', send)

    const box = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 6,
      valign: Gtk.Align.CENTER,
    })
    box.append(entry)
    box.append(button)
    textRow.add_suffix(box)
  }
  clipExpander.add_row(textRow)

  const clipStatus = actionRow('Último envio', 'Escrito pela extensão')
  {
    const label = new Gtk.Label({ xalign: 1 })
    label.add_css_class('dim-label')
    label.set_ellipsize(Pango.EllipsizeMode.END)
    label.set_max_width_chars(34)

    const sync = () => label.set_label(
      safeString(settings, 'connect-clipboard-status', '') || _('nada ainda'),
    )
    settings.connect('changed::connect-clipboard-status', sync)
    sync()

    clipStatus.add_suffix(label)
  }
  clipExpander.add_row(clipStatus)

  const clipHistory = new Adw.ActionRow({ title: _('Recentes'), subtitle: '' })
  {
    if (typeof clipHistory.set_subtitle_lines === 'function') clipHistory.set_subtitle_lines(4)

    const refresh = () => {
      const lines = safeStrv(settings, 'connect-clipboard-history')
      clipHistory.set_subtitle(lines.length ? lines.join('\n') : _('Nenhum texto ainda.'))
    }
    settings.connect('changed::connect-clipboard-history', refresh)
    refresh()
  }
  clipExpander.add_row(clipHistory)

  const clipNote = new Adw.ActionRow({
    title: _(
      'O texto anda na mesma sessão WebSocket do pareamento, então só o ' +
      'celular pareado participa: nada passa por servidor nenhum.',
    ),
  })
  clipNote.add_css_class('dim-label')
  clipNote.set_activatable(false)
  clipExpander.add_row(clipNote)

  /* --- Módulo 4: notificações do Android e SMS --- */
  const notifyExpander = new Adw.ExpanderRow({
    title: _('Notificações e SMS'),
    subtitle: _('Espelha os avisos do celular no GNOME, com resposta rápida, e manda SMS'),
    icon_name: 'mail-unread-symbolic',
    show_enable_switch: true,
  })
  settings.bind('connect-notify-enabled', notifyExpander, 'enable-expansion', Gio.SettingsBindFlags.DEFAULT)
  connectGroup.add(notifyExpander)

  notifyExpander.add_row(phoneStatusRow(settings))

  notifyExpander.add_row(buildRow(settings, {
    type: 'switch',
    key: 'connect-notify-quiet',
    title: 'Sem banner',
    subtitle: 'Os avisos aparecem só na lista de notificações, sem faixa no topo',
  }))

  const notifyHistory = new Adw.ActionRow({ title: _('Notificações recentes'), subtitle: '' })
  {
    if (typeof notifyHistory.set_subtitle_lines === 'function') notifyHistory.set_subtitle_lines(4)

    const refresh = () => {
      const lines = safeStrv(settings, 'connect-notify-history')
      notifyHistory.set_subtitle(lines.length ? lines.join('\n') : _('Nenhuma notificação ainda.'))
    }
    settings.connect('changed::connect-notify-history', refresh)
    refresh()
  }
  notifyExpander.add_row(notifyHistory)

  const smsHistory = new Adw.ActionRow({ title: _('Conversas'), subtitle: '' })
  {
    if (typeof smsHistory.set_subtitle_lines === 'function') smsHistory.set_subtitle_lines(4)

    const refresh = () => {
      const lines = safeStrv(settings, 'connect-sms-history')
      smsHistory.set_subtitle(lines.length ? lines.join('\n') : _('Nenhuma conversa carregada.'))
    }
    settings.connect('changed::connect-sms-history', refresh)
    refresh()
  }
  notifyExpander.add_row(smsHistory)

  const smsRow = actionRow(
    'Enviar SMS',
    'Usa o chip do celular conectado; o número vai como está aqui',
  )
  {
    const to = new Gtk.Entry({ placeholder_text: _('Número') })
    to.set_width_chars(14)

    const text = new Gtk.Entry({ hexpand: true, placeholder_text: _('Mensagem') })

    const button = new Gtk.Button({ label: _('Enviar'), valign: Gtk.Align.CENTER })

    const send = () => {
      const address = to.get_text().trim()
      const body = text.get_text().trim()
      if (!address || !body) return

      settings.set_string('connect-sms-outbox', JSON.stringify({ to: address, text: body }))
      text.set_text('')
    }

    text.connect('activate', send)
    button.connect('clicked', send)

    const box = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 6,
      valign: Gtk.Align.CENTER,
    })
    box.append(to)
    box.append(text)
    box.append(button)
    smsRow.add_suffix(box)
  }
  notifyExpander.add_row(smsRow)

  const notifyNote = new Adw.ActionRow({
    title: _(
      'Cada aviso espelhado tem “Responder” (resposta rápida no próprio GNOME) ' +
      'e “Dispensar”; dispensar de um lado dispensa do outro.',
    ),
  })
  notifyNote.add_css_class('dim-label')
  notifyNote.set_activatable(false)
  notifyExpander.add_row(notifyNote)

  /* --- Módulo 5: mídia e volume --- */
  const mediaExpander = new Adw.ExpanderRow({
    title: _('Mídia e Volume'),
    subtitle: _('O celular comanda o player do PC (MPRIS) e o volume do sistema; aqui você comanda o player do celular'),
    icon_name: 'media-playback-start-symbolic',
    show_enable_switch: true,
  })
  settings.bind('connect-media-enabled', mediaExpander, 'enable-expansion', Gio.SettingsBindFlags.DEFAULT)
  connectGroup.add(mediaExpander)

  mediaExpander.add_row(phoneStatusRow(settings))
  mediaExpander.add_row(buildRow(settings, {
    type: 'switch',
    key: 'connect-media-control-volume',
    title: 'Volume do PC pelo celular',
    subtitle: 'Usa pactl (PipeWire/PulseAudio) e cai para wpctl quando o pactl não existe',
  }))
  mediaExpander.add_row(dimNote(
    'O mesmo protocolo serve nos dois sentidos (modudock.media.* e ' +
    'modudock.volume.*): quem recebe comando executa no próprio player.',
  ))

  /* --- Módulo 6: chamadas e Localizar Celular --- */
  const callsExpander = new Adw.ExpanderRow({
    title: _('Chamadas e Localizar Celular'),
    subtitle: _('Aviso de chamada no GNOME com silenciar/recusar/atender e toque para achar o aparelho'),
    icon_name: 'phone-symbolic',
    show_enable_switch: true,
  })
  settings.bind('connect-calls-enabled', callsExpander, 'enable-expansion', Gio.SettingsBindFlags.DEFAULT)
  connectGroup.add(callsExpander)

  callsExpander.add_row(phoneStatusRow(settings))
  callsExpander.add_row(buildRow(settings, {
    type: 'switch',
    key: 'connect-calls-pause-media',
    title: 'Pausar a mídia do PC na chamada',
    subtitle: 'Enquanto a chamada toca ou está ativa',
  }))
  callsExpander.add_row(buildRow(settings, {
    type: 'switch',
    key: 'connect-calls-resume-media',
    title: 'Retomar a mídia ao encerrar',
    subtitle: 'Só retoma o que este módulo pausou; o que já estava pausado fica pausado',
  }))
  callsExpander.add_row(mirroredRow(settings, {
    title: 'Chamada atual',
    key: 'connect-call-state',
  }))

  const ringRow = actionRow(
    'Localizar Celular',
    'Faz o aparelho tocar no volume máximo, mesmo no modo silencioso',
  )
  {
    const state = new Gtk.Label({ xalign: 1 })
    state.add_css_class('dim-label')

    const sync = () => state.set_label(
      safeBoolean(settings, 'connect-ring-active', false) ? _('tocando') : '',
    )
    settings.connect('changed::connect-ring-active', sync)
    sync()

    const button = new Gtk.Button({ label: _('Tocar agora'), valign: Gtk.Align.CENTER })
    button.connect('clicked', () => {
      settings.set_int('connect-ring-request', safeInt(settings, 'connect-ring-request', 0) + 1)
    })

    ringRow.add_suffix(state)
    ringRow.add_suffix(button)
  }
  callsExpander.add_row(ringRow)
  callsExpander.add_row(dimNote(
    'O aviso de chamada tem as ações Silenciar, Recusar e Atender: quem executa é ' +
    'sempre o celular (modudock.call.mute/reject/answer).',
  ))

  /* --- Módulo 7: armazenamento do celular no Nautilus --- */
  const storageExpander = new Adw.ExpanderRow({
    title: _('Armazenamento Remoto'),
    subtitle: _('Monta a memória do aparelho no gerenciador de arquivos (SFTP/WebDAV local via GVfs)'),
    icon_name: 'folder-remote-symbolic',
    show_enable_switch: true,
  })
  settings.bind('connect-storage-enabled', storageExpander, 'enable-expansion', Gio.SettingsBindFlags.DEFAULT)
  connectGroup.add(storageExpander)

  storageExpander.add_row(phoneStatusRow(settings))
  storageExpander.add_row(buildRow(settings, {
    type: 'switch',
    key: 'connect-storage-auto-mount',
    title: 'Montar ao conectar',
    subtitle: 'Assim que o celular manda o endereço, o GVfs monta sozinho',
  }))
  storageExpander.add_row(mirroredRow(settings, {
    title: 'Estado',
    key: 'connect-storage-status',
  }))

  const storageRow = actionRow(
    'Montar e abrir',
    'O endereço vem do app ModuDock; a montagem é feita pelo GVfs, sem root',
  )
  {
    const box = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 6,
      valign: Gtk.Align.CENTER,
    })

    const mount = new Gtk.Button({ label: _('Montar / Abrir'), valign: Gtk.Align.CENTER })
    mount.connect('clicked', () => settings.set_string('connect-storage-request', 'mount'))

    const unmount = new Gtk.Button({ label: _('Desmontar'), valign: Gtk.Align.CENTER })
    unmount.connect('clicked', () => settings.set_string('connect-storage-request', 'unmount'))

    const ask = new Gtk.Button({ label: _('Pedir endereço'), valign: Gtk.Align.CENTER })
    ask.connect('clicked', () => settings.set_string('connect-storage-request', 'info'))

    box.append(mount)
    box.append(unmount)
    box.append(ask)
    storageRow.add_suffix(box)
  }
  storageExpander.add_row(storageRow)
  storageExpander.add_row(dimNote(
    'O Nautilus abre o endereço montado como qualquer pasta de rede; ' +
    'desmontar aqui não apaga nada no celular.',
  ))

  /* --- Módulo 8: espelhamento e controle de tela --- */
  const screenExpander = new Adw.ExpanderRow({
    title: _('Espelhamento de Tela'),
    subtitle: _('Abre a tela do celular numa janela do GNOME pelo scrcpy sobre ADB Wi-Fi'),
    icon_name: 'video-display-symbolic',
    show_enable_switch: true,
  })
  settings.bind('connect-screen-enabled', screenExpander, 'enable-expansion', Gio.SettingsBindFlags.DEFAULT)
  connectGroup.add(screenExpander)

  screenExpander.add_row(phoneStatusRow(settings))
  screenExpander.add_row(buildRow(settings, {
    type: 'spin',
    key: 'connect-screen-max-size',
    title: 'Resolução máxima',
    subtitle: 'Largura em pixels (0 = tamanho natural do celular)',
    min: 0,
    max: 3840,
  }))
  screenExpander.add_row(buildRow(settings, {
    type: 'spin',
    key: 'connect-screen-bitrate',
    title: 'Bitrate',
    subtitle: 'Mbps do vídeo; mais alto gasta mais rede local',
    min: 1,
    max: 50,
  }))
  screenExpander.add_row(mirroredRow(settings, {
    title: 'Estado',
    key: 'connect-screen-status',
  }))

  const screenRow = actionRow(
    'Janela de espelhamento',
    'O botão Instalar do módulo baixa o build estático oficial do scrcpy do ' +
      'GitHub (sem root); no terminal: sudo dnf copr enable zeno/scrcpy && ' +
      'sudo dnf install scrcpy',
  )
  {
    const box = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 6,
      valign: Gtk.Align.CENTER,
    })

    const start = new Gtk.Button({ label: _('Abrir tela'), valign: Gtk.Align.CENTER })
    start.connect('clicked', () => settings.set_string('connect-screen-request', 'start'))

    const stop = new Gtk.Button({ label: _('Parar'), valign: Gtk.Align.CENTER })
    stop.connect('clicked', () => settings.set_string('connect-screen-request', 'stop'))

    box.append(start)
    box.append(stop)
    screenRow.add_suffix(box)
  }
  screenExpander.add_row(screenRow)
  screenExpander.add_row(dimNote(
    'O espelhamento usa a sessão autenticada do pareamento e o ADB por Wi‑Fi ' +
    'anunciado pelo celular; sem scrcpy/adb o módulo avisa o que falta em vez de falhar em silêncio.',
  ))

  /*
   * Posição e monitor: as mesmas duas linhas de todos os módulos, geradas a
   * partir do id. Os oito recursos do Connect deixaram de ser seções do
   * popover do Celular e passaram a ser módulos da barra.
   */
  for (const [expander, id] of [
    [filesExpander, 'connect-files'],
    [browserExpander, 'connect-browser'],
    [clipExpander, 'connect-clipboard'],
    [notifyExpander, 'connect-notify'],
    [mediaExpander, 'connect-media'],
    [callsExpander, 'connect-calls'],
    [storageExpander, 'connect-storage'],
    [screenExpander, 'connect-screen'],
  ]) {
    for (const row of placementRows(id)) expander.add_row(buildRow(settings, row))
  }

  const host = new Adw.PreferencesGroup({ title: _('Este computador') })
  host.add(buildRow(settings, {
    type: 'entry',
    key: 'phone-device-name',
    title: 'Nome na rede local',
    subtitle: 'Vazio = nome da máquina; é o nome que o celular vê ao parear',
  }))
  host.add(buildRow(settings, {
    type: 'switch',
    key: 'phone-show-label',
    title: 'Mostrar o nome do celular na barra',
    subtitle: 'Desligado, fica só o ícone; o destaque de conectado continua',
  }))
  page.add(host)

  const network = new Adw.PreferencesGroup({
    title: _('Rede local'),
    description: _(
      'Só mude as portas se outra coisa já estiver usando 53319/53320 (o ' +
      'LocalSend usa 53317). O QR Code entrega ao celular a porta escolhida ' +
      'aqui, e o firewall precisa liberar as duas.',
    ),
  })
  network.add(buildRow(settings, {
    type: 'spin',
    key: 'phone-udp-port',
    title: 'Descoberta (UDP)',
    subtitle: 'Anúncio multicast 224.0.0.167 e broadcast na rede local',
    min: 1024,
    max: 65535,
  }))
  network.add(buildRow(settings, {
    type: 'spin',
    key: 'phone-server-port',
    title: 'Servidor (WebSocket/TCP)',
    subtitle: 'Porta que o celular acessa para abrir a sessão',
    min: 1024,
    max: 65535,
  }))
  page.add(network)

  const pairing = new Adw.PreferencesGroup({ title: _('Pareamento') })
  const note = new Adw.ActionRow({
    title: _(
      'O PIN de 6 dígitos e o QR Code aparecem no popover do botão, na ' +
      'barra. O código vale 5 minutos e serve uma vez; os celulares pareados ' +
      'ficam em ~/.local/share/modudock/phone-devices.json com a chave que ' +
      'autentica a sessão.',
    ),
  })
  note.add_css_class('dim-label')
  note.set_activatable(false)
  pairing.add(note)
  page.add(pairing)

  return page
}
