/*
 * ModuDock — Módulo 7: alertas de live (Twitch + YouTube + Kick).
 *
 * A consulta segue a abordagem do Parasocial (corngoblin/Parasocial, GPL-3.0):
 * Twitch em lotes de 100 logins por pedido, perfil (avatar e nome de exibição)
 * vindo de /users, `type` para separar live de reprise, `started_at` para o
 * tempo no ar e ordenação por audiência; Kick com o `created_at` sem fuso
 * corrigido (a API devolve UTC sem o "Z"). Nenhuma linha do Parasocial foi
 * copiada — daqui ele só inspirou quais endpoints e parâmetros usar.
 *
 * As credenciais continuam as mesmas chaves de sempre (`live-twitch-client-id`,
 * `live-twitch-client-secret`, `live-twitch-token`, `live-youtube-key`), então
 * nada precisa ser recadastrado. Twitch usa token de aplicativo renovado com o
 * Client Secret; YouTube usa o Data API v3; Kick usa a API pública do site, sem
 * chave.
 */

import Clutter from 'gi://Clutter'
import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import St from 'gi://St'

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { BaseModule, makeHeading, makeTextLabel,
  layout,
} from './baseModule.js'
import { formatError, http, queryString } from './httpClient.js'
import { parseFeed } from './rssParsers.js'

const TWITCH_API = 'https://api.twitch.tv/helix'
const TWITCH_TOKEN_URL = 'https://id.twitch.tv/oauth2/token'
const YOUTUBE_API = 'https://www.googleapis.com/youtube/v3'
/* O feed público lista a live ativa e não consome cota. */
const YOUTUBE_FEED = 'https://www.youtube.com/feeds/videos.xml'
/* Campos mínimos: a resposta fica pequena e o custo é o mesmo. */
const YOUTUBE_CHANNEL_FIELDS = 'items(id,snippet(title,thumbnails/default/url))'
const YOUTUBE_VIDEO_FIELDS =
  'items(id,snippet(title,channelTitle,liveBroadcastContent),liveStreamingDetails(actualStartTime,actualEndTime,concurrentViewers))'
const KICK_CHANNEL = 'https://kick.com/api/v2/channels'

/** Logins por pedido na Helix: o limite da Twitch é 100 por chamada. */
const TWITCH_BATCH = 100
/** Avatar muda pouco; uma hora de cache evita baixar a cada verificação. */
const AVATAR_TTL = 3600
const AVATAR_SIZE = 24

const PLATFORMS = ['twitch', 'youtube', 'kick']

const PLATFORM_NAMES = { twitch: 'Twitch', youtube: 'YouTube', kick: 'Kick' }

/* ------------------------------------------------------- links de canal */

/** Segmentos da Twitch que são páginas do site, não nome de canal. */
const TWITCH_RESERVED = new Set([
  'directory', 'videos', 'settings', 'subscriptions', 'search', 'downloads',
  'inventory', 'wallet', 'drops', 'friends', 'p', 'turbo', 'jobs', 'login',
])

/** Segmentos do YouTube que são páginas do site, não canal. */
const YOUTUBE_RESERVED = new Set([
  'watch', 'results', 'feed', 'playlist', 'shorts', 'live', 'embed', 'gaming',
])

function tidy(value) {
  return (value ?? '').trim().replace(/^@+/, '').replace(/\/+$/, '')
}

function fromTwitchPath(path) {
  const segment = path.split('/').filter(Boolean)[0]?.toLowerCase()
  if (!segment || TWITCH_RESERVED.has(segment)) return null
  return { platform: 'twitch', name: segment }
}

function fromKickPath(path) {
  const segment = path.split('/').filter(Boolean)[0]?.toLowerCase()
  if (!segment || ['browse', 'following', 'search', 'categories'].includes(segment)) return null
  return { platform: 'kick', name: segment }
}

function fromYouTubePath(path) {
  const [first, second] = path.split('/').filter(Boolean)
  if (!first) return null

  const head = first.toLowerCase()

  if (first.startsWith('@')) return { platform: 'youtube', name: tidy(first) }
  if ((head === 'c' || head === 'user') && second) return { platform: 'youtube', name: tidy(second) }
  // /channel/UC… — o próprio id do canal serve de identificador na API.
  if (head === 'channel' && second) return { platform: 'youtube', name: second }
  if (YOUTUBE_RESERVED.has(head)) return null
  return { platform: 'youtube', name: tidy(first) }
}

/**
 * Entende o texto colado: link da Twitch, do YouTube ou da Kick, ou o formato
 * antigo `plataforma:nome`. Devolve `{ platform, name }` ou null.
 */
export function parseChannelInput(text) {
  const raw = (text ?? '').trim()
  if (!raw) return null

  const tagged = raw.match(/^(twitch|youtube|kick)\s*[:/]\s*(\S+)/i)
  if (tagged) {
    const name = tidy(tagged[2])
    return name ? { platform: tagged[1].toLowerCase(), name } : null
  }

  const url = raw.match(/^(?:https?:\/\/)?([a-z0-9.-]+\.[a-z]{2,})(\/[^\s?#]*)?/i)
  if (!url) return null

  const host = url[1].toLowerCase().replace(/^(www|m)\./, '')
  const path = url[2] ?? ''

  if (host === 'twitch.tv') return fromTwitchPath(path)
  if (host === 'kick.com') return fromKickPath(path)
  if (host === 'youtube.com') return fromYouTubePath(path)
  return null
}

/* -------------------------------------------------------------- formatos */

/** Divide uma lista em blocos de `size` — o que a Helix aceita por pedido. */
function chunk(items, size) {
  const blocks = []
  for (let index = 0; index < items.length; index += size)
    blocks.push(items.slice(index, index + size))
  return blocks
}

/** 1234 → "1,2 mil"; 1 240 000 → "1,2 mi". */
function formatViewers(count) {
  if (count === null || count === undefined) return null
  const value = Number(count)
  if (!Number.isFinite(value)) return null
  if (value >= 1000000) return `${(value / 1000000).toFixed(1).replace('.', ',')} mi`
  if (value >= 1000) return `${(value / 1000).toFixed(value >= 10000 ? 0 : 1).replace('.', ',')} mil`
  return String(value)
}

/** "2026-11-30T18:05:00Z" → "2h14" / "37min"; null quando não há data. */
function formatUptime(startedAt) {
  if (!startedAt) return null
  const started = new Date(startedAt).getTime()
  if (!Number.isFinite(started)) return null

  const minutes = Math.max(0, Math.floor((Date.now() - started) / 60000))
  if (minutes < 60) return `${minutes}min`

  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest ? `${hours}h${String(rest).padStart(2, '0')}` : `${hours}h`
}

/**
 * A Kick manda `created_at` em UTC sem indicar o fuso ("2026-11-30 18:05:00").
 * Sem o "Z" o JavaScript leria como hora local e o tempo no ar sairia errado.
 */
function kickStartedAt(value) {
  if (!value) return null
  const text = String(value).trim()
  if (/[zZ]$/.test(text) || /[+-]\d{2}:?\d{2}$/.test(text)) return text
  return `${text.replace(' ', 'T')}Z`
}

export class LiveAlertsModule extends BaseModule {
  static get moduleId() {
    return 'live'
  }

  enable() {
    this._live = []
    this._offline = []
    this._knownLive = new Map()
    this._checked = false
    this._refreshing = false
    this._appToken = null
    this._avatars = new Map()

    this._buildButton()
    this._buildMenu()
    this.attachButton(this._button)

    this._restartTimer()
    this._settings.connectObject(
      'changed::live-refresh-minutes',
      () => this._restartTimer(),
      'changed::live-channels',
      () => this._restartTimer(),
      'changed::live-hide-reruns',
      () => this._refresh(),
      'changed::live-notify',
      () => this._render(),
      'changed::live-notify-game-change',
      () => this._render(),
      // Credencial nova = token novo: o guardado deixa de valer na hora.
      'changed::live-twitch-client-id',
      () => this._forgetToken(),
      'changed::live-twitch-client-secret',
      () => this._forgetToken(),
      'changed::live-twitch-token',
      () => this._forgetToken(),
      this,
    )

    // Voltar a rede depois de dormir/suspender é o momento em que a primeira
    // verificação costuma falhar; como no Parasocial, ela é refeita na hora.
    this._network = Gio.NetworkMonitor.get_default()
    this._network.connectObject(
      'network-changed',
      (_monitor, available) => {
        if (available) this.runOnce(3000, () => this._refresh())
      },
      this,
    )
  }

  destroy() {
    this._network?.disconnectObject(this)
    this._settings.disconnectObject(this)
    this._avatars?.clear()
    this._avatars = null
    super.destroy()
  }

  _restartTimer() {
    this.stopTimers()
    const minutes = this._settings.get_int('live-refresh-minutes')
    this.runInterval(minutes * 60, () => this._refresh())
  }

  /* --------------------------------------------------------------- barra */

  _buildButton() {
    const box = this.makePanelBox({ spacing: 4 })
    this._icon = this.makeIcon('camera-video-symbolic')
    this._countLabel = makeTextLabel({ text: '' })
    this._countLabel.visible = false
    box.add_child(this._icon)
    box.add_child(this._countLabel)

    this._button = this.makePanelButton(box)
    this._button.connect('clicked', () => this.toggleMenu())
  }

  _buildMenu() {
    const { menu, manager } = this.makeMenu(this._button, { width: 420 })
    this._menu = menu
    this._menuManager = manager

    this._liveSection = new PopupMenu.PopupMenuSection()
    menu.addMenuItem(this._liveSection)

    this._offlineSection = new PopupMenu.PopupMenuSection()
    menu.addMenuItem(this._offlineSection)

    this._channelsSection = new PopupMenu.PopupMenuSection()
    menu.addMenuItem(this._channelsSection)

    this._statusBox = layout({ x_expand: true })
    const statusItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    statusItem.add_child(this._statusBox)
    menu.addMenuItem(statusItem)

    const refreshItem = new PopupMenu.PopupImageMenuItem('Verificar agora', 'view-refresh-symbolic')
    refreshItem.connect('activate', () => this._refresh())
    menu.addMenuItem(refreshItem)

    const pasteItem = new PopupMenu.PopupMenuItem('Colar link do canal')
    pasteItem.connect('activate', () => this._pasteChannelLink())
    menu.addMenuItem(pasteItem)

    this._renderStatus('Verificando canais…')
  }

  _renderStatus(message, iconName = null) {
    this._statusBox.destroy_all_children()
    if (iconName) this._statusBox.add_child(this.makeIcon(iconName, { size: 16 }))
    this._statusBox.add_child(makeTextLabel({ text: message, dim: true, wrap: true }))
  }

  /* -------------------------------------------------------------- dados */

  get _channels() {
    return this._settings
      .get_strv('live-channels')
      .map((entry) => {
        const [platform, name] = entry.split(':')
        return { platform: platform?.trim().toLowerCase(), name: name?.trim() }
      })
      .filter((entry) => entry.name && PLATFORMS.includes(entry.platform))
  }

  async _refresh() {
    // Relógio, botão, menu e "voltar a rede" podem chamar ao mesmo tempo; duas
    // consultas sobrepostas só duplicariam pedidos.
    if (this._refreshing) return
    this._refreshing = true

    try {
      await this._collect()
    } finally {
      this._refreshing = false
    }
  }

  async _collect() {
    const channels = this._channels
    if (channels.length === 0) {
      this._renderStatus('Nenhum canal monitorado. Use "Colar link do canal" aqui ou preencha twitch:nome, youtube:@handle ou kick:nome nas preferências.', 'dialog-warning-symbolic')
      this._live = []
      this._offline = []
      this._render()
      return
    }

    const live = []
    const offline = []
    const errors = []

    const twitch = channels.filter((channel) => channel.platform === 'twitch')
    const youtube = channels.filter((channel) => channel.platform === 'youtube')
    const kick = channels.filter((channel) => channel.platform === 'kick')

    if (twitch.length > 0) {
      const result = await this.attempt(() => this._fetchTwitch(twitch))
      if (result.ok) live.push(...result.value.live), offline.push(...result.value.offline)
      else errors.push(`Twitch: ${formatError(result.error)}`)
    }

    if (youtube.length > 0) {
      const result = await this.attempt(() => this._fetchYouTube(youtube))
      if (result.ok) live.push(...result.value.live), offline.push(...result.value.offline)
      else errors.push(`YouTube: ${formatError(result.error)}`)
    }

    if (kick.length > 0) {
      const result = await this.attempt(() => this._fetchKick(kick))
      if (result.ok) live.push(...result.value.live), offline.push(...result.value.offline)
      else errors.push(`Kick: ${formatError(result.error)}`)
    }

    const hideReruns = this._settings.get_boolean('live-hide-reruns')
    const visibleLive = hideReruns ? live.filter((stream) => !stream.rerun) : live

    // Quem está ao vivo primeiro e, dentro disso, quem tem mais gente assistindo
    // — a mesma ordem padrão do Parasocial (COUNT).
    visibleLive.sort((a, b) =>
      (b.viewers ?? 0) - (a.viewers ?? 0) || a.channel.localeCompare(b.channel),
    )

    await this._loadAvatars(visibleLive)

    this._live = visibleLive
    this._offline = offline

    this._notifyChanges(visibleLive)

    this._renderStatus(
      errors.length
        ? `Erro: ${errors.join(' · ')}`
        : `Verificado · ${new Date().toLocaleTimeString('pt-BR')} · ${visibleLive.length} ao vivo`,
      errors.length ? 'dialog-error-symbolic' : null,
    )
    this._render()
  }

  /**
   * Avisa só o que mudou desde a verificação anterior.
   *
   * A primeira consulta depois de ligar não notifica: com vários canais já ao
   * vivo, o login virava uma saraivada de banners. É o mesmo `firstRun` do
   * Parasocial.
   */
  _notifyChanges(live) {
    const notifyLive = this._settings.get_boolean('live-notify')
    const notifyGame = this._settings.get_boolean('live-notify-game-change')
    const previous = this._knownLive
    const current = new Map()

    for (const stream of live) {
      current.set(stream.id, stream.game)

      if (!notifyLive || !this._checked) continue

      const before = previous.get(stream.id)
      if (before === undefined) {
        this.notify(
          `${stream.channel} está ao vivo`,
          [stream.game, stream.title].filter(Boolean).join(' · '),
          'camera-video-symbolic',
        )
      } else if (notifyGame && before !== stream.game) {
        this.notify(
          `${stream.channel} trocou de jogo`,
          `${before} → ${stream.game}${stream.title ? ` · ${stream.title}` : ''}`,
          'camera-video-symbolic',
        )
      }
    }

    this._knownLive = current
    this._checked = true
  }

  /* -------------------------------------------------------------- twitch */

  _twitchCredentials() {
    return {
      clientId: this._settings.get_string('live-twitch-client-id').trim(),
      secret: this._settings.get_string('live-twitch-client-secret').trim(),
      manualToken: this._settings.get_string('live-twitch-token').trim(),
    }
  }

  _forgetToken() {
    this._appToken = null
    this._restartTimer()
  }

  /**
   * Token para a Helix API.
   *
   * Antes o módulo só aceitava um token colado à mão e, quando ele vencia (a
   * Twitch expira em cerca de 60 dias), tudo virava 401 "Invalid OAuth token".
   * Com o Client Secret o token de aplicativo é pedido ao id.twitch.tv e
   * renovado quando falta pouco para vencer.
   */
  async _twitchToken(clientId, { refresh = false } = {}) {
    const { secret, manualToken } = this._twitchCredentials()

    if (!secret) {
      if (manualToken) return manualToken
      throw new Error(
        'Configure o Client Secret da Twitch (ou cole um Access Token) nas preferências.',
      )
    }

    const validUntil = this._appToken?.expires ?? 0
    if (!refresh && validUntil > Date.now() + 120000) return this._appToken.token

    const body = [
      `client_id=${encodeURIComponent(clientId)}`,
      `client_secret=${encodeURIComponent(secret)}`,
      'grant_type=client_credentials',
    ].join('&')

    const data = await http.fetchJson(TWITCH_TOKEN_URL, {
      method: 'POST',
      body,
      contentType: 'application/x-www-form-urlencoded',
      ttl: 0,
    })

    const token = data?.access_token
    if (!token)
      throw new Error('A Twitch não devolveu um token — confira o Client ID e o Client Secret.')

    this._appToken = {
      token,
      expires: Date.now() + (data.expires_in ?? 3600) * 1000,
    }
    return token
  }

  /**
   * Um pedido à Helix que já cuida do token.
   *
   * `params` é uma lista de pares repetíveis (`user_login=a&user_login=b`),
   * porque é assim que /streams e /users aceitam vários canais de uma vez.
   */
  async _twitchData(path, params) {
    const { clientId, secret } = this._twitchCredentials()
    if (!clientId) throw new Error('Configure o Client ID da Twitch nas preferências.')

    const query = params
      .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
      .join('&')
    const url = `${TWITCH_API}${path}?${query}`

    const request = async (token) => {
      const page = await http.fetchJson(url, {
        headers: { 'Client-Id': clientId, Authorization: `Bearer ${token}` },
        ttl: 60,
      })
      if (page?.error) throw new Error(page.message ?? page.error)
      return page?.data ?? []
    }

    try {
      return await request(await this._twitchToken(clientId))
    } catch (error) {
      if (error?.status !== 401) throw error

      // Token venceu (ou foi revogado): com Client Secret pede outro e tenta
      // mais uma vez; sem ele só resta avisar o que fazer.
      if (!secret)
        throw new Error(
          'Token da Twitch inválido ou vencido. Informe o Client Secret (ou um Access Token novo) nas preferências.',
        )

      this._appToken = null
      return request(await this._twitchToken(clientId, { refresh: true }))
    }
  }

  async _fetchTwitch(channels) {
    const logins = [...new Set(channels.map((channel) => channel.name.toLowerCase()))]
    const batches = chunk(logins, TWITCH_BATCH)

    const streams = []
    for (const batch of batches) {
      const page = await this._twitchData('/streams', batch.map((login) => ['user_login', login]))
      streams.push(...page)
    }

    // O avatar e o nome de exibição vêm de /users; o /streams já traz o login.
    const profiles = new Map()
    for (const batch of batches) {
      const page = await this._twitchData('/users', batch.map((login) => ['login', login]))
      for (const user of page)
        profiles.set(user.login?.toLowerCase(), user)
    }

    const live = streams.map((stream) => {
      const profile = profiles.get(stream.user_login?.toLowerCase())
      return {
        id: `twitch:${stream.id}`,
        platform: 'twitch',
        channel: profile?.display_name || stream.user_name,
        title: stream.title ?? '',
        game: stream.game_name || PLATFORM_NAMES.twitch,
        viewers: stream.viewer_count ?? null,
        startedAt: stream.started_at ?? null,
        rerun: !!stream.type && stream.type !== 'live',
        avatar: profile?.profile_image_url ?? null,
        url: `https://twitch.tv/${stream.user_login}`,
      }
    })

    const liveNames = new Set(streams.map((stream) => stream.user_login.toLowerCase()))
    const offline = channels
      .filter((channel) => !liveNames.has(channel.name.toLowerCase()))
      .map((channel) => ({
        platform: 'twitch',
        channel: profiles.get(channel.name.toLowerCase())?.display_name || channel.name,
        url: `https://twitch.tv/${channel.name}`,
      }))

    return { live, offline }
  }

  /* ------------------------------------------------------------- youtube */

  /**
   * YouTube sem queimar a cota: `search.list` custa 100 unidades por chamada e
   * com uma verificação a cada 3 minutos derrubava a cota diária em poucas
   * horas (HTTP 403 quotaExceeded). O feed público do canal lista a live ativa
   * entre os vídeos recentes e não consome cota; o `videos.list` (1 unidade)
   * confirma quais daqueles ids estão ao vivo agora.
   */
  async _fetchYouTube(channels) {
    const apiKey = this._settings.get_string('live-youtube-key').trim()
    if (!apiKey) throw new Error('Configure a API Key do YouTube.')

    const live = []
    const offline = []
    const failures = []

    for (const channel of channels) {
      const handle = channel.name.startsWith('@') ? channel.name : `@${channel.name}`
      // Link /channel/UC… traz o id do canal, não o @handle.
      const byId = /^UC[\w-]{16,}$/.test(channel.name)
      const channelUrl = byId
        ? `https://youtube.com/channel/${channel.name}`
        : `https://youtube.com/${handle}`

      const info = await this.attempt(() =>
        http.fetchJson(
          `${YOUTUBE_API}/channels${queryString(
            byId
              ? { part: 'id,snippet', id: channel.name, key: apiKey, fields: YOUTUBE_CHANNEL_FIELDS }
              : { part: 'id,snippet', forHandle: handle, key: apiKey, fields: YOUTUBE_CHANNEL_FIELDS },
          )}`,
          { ttl: 3600 },
        ),
      )

      if (!info.ok) {
        // Cota estourada não melhora tentando os outros canais.
        if (/quota/i.test(String(info.error?.message ?? ''))) throw info.error
        failures.push(`${handle}: ${formatError(info.error)}`)
        continue
      }

      const entry = info.value?.items?.[0]
      const channelAvatar = entry?.snippet?.thumbnails?.default?.url ?? null

      if (!entry?.id) {
        offline.push({ platform: 'youtube', channel: handle, url: channelUrl })
        continue
      }

      const feed = await this.attempt(async () => {
        const xml = await http.fetchText(
          `${YOUTUBE_FEED}${queryString({ channel_id: entry.id })}`,
          { ttl: 120 },
        )
        return parseFeed(xml)
      })

      if (!feed.ok) {
        failures.push(`${handle}: ${formatError(feed.error)}`)
        continue
      }

      const ids = []
      for (const item of feed.value.items.slice(0, 15)) {
        const id = item.link.match(/(?:[?&]v=|youtu\.be\/|\/shorts\/)([\w-]{11})/)?.[1]
        if (id && !ids.includes(id)) ids.push(id)
      }

      if (ids.length === 0) {
        offline.push({ platform: 'youtube', channel: handle, url: channelUrl })
        continue
      }

      const details = await this.attempt(() =>
        http.fetchJson(
          `${YOUTUBE_API}/videos${queryString({
            part: 'snippet,liveStreamingDetails',
            id: ids.join(','),
            key: apiKey,
            fields: YOUTUBE_VIDEO_FIELDS,
          })}`,
          { ttl: 120 },
        ),
      )

      if (!details.ok) {
        failures.push(`${handle}: ${formatError(details.error)}`)
        continue
      }

      const stream = (details.value?.items ?? []).find(
        (item) =>
          item?.snippet?.liveBroadcastContent === 'live' ||
          (item?.liveStreamingDetails?.actualStartTime &&
            !item?.liveStreamingDetails?.actualEndTime),
      )

      if (!stream?.id) {
        offline.push({ platform: 'youtube', channel: handle, url: channelUrl })
        continue
      }

      live.push({
        id: `youtube:${stream.id}`,
        platform: 'youtube',
        channel: stream.snippet?.channelTitle ?? entry.snippet?.title ?? handle,
        title: stream.snippet?.title ?? '',
        game: PLATFORM_NAMES.youtube,
        viewers: stream.liveStreamingDetails?.concurrentViewers
          ? Number(stream.liveStreamingDetails.concurrentViewers)
          : null,
        startedAt: stream.liveStreamingDetails?.actualStartTime ?? null,
        rerun: false,
        avatar: channelAvatar,
        url: `https://youtube.com/watch?v=${stream.id}`,
      })
    }

    // Só é erro da plataforma se nada respondeu; um canal com problema não
    // pode apagar a lista dos outros.
    if (failures.length > 0 && live.length === 0 && offline.length === 0)
      throw new Error(failures.join(' · '))

    return { live, offline }
  }

  /* ---------------------------------------------------------------- kick */

  /**
   * Kick: a API pública do site devolve `livestream` com `is_live`, título,
   * audiência e categoria — sem chave, ao contrário da API oficial. Canal
   * inexistente responde 404, que aqui é só "offline".
   */
  async _fetchKick(channels) {
    const live = []
    const offline = []
    const failures = []

    for (const channel of channels) {
      const slug = tidy(channel.name)
      if (!slug) continue

      const data = await this.attempt(() =>
        http.fetchJson(`${KICK_CHANNEL}/${encodeURIComponent(slug)}`, {
          headers: { Accept: 'application/json' },
          ttl: 60,
        }),
      )

      if (!data.ok) {
        if (data.error?.status === 404) {
          offline.push({ platform: 'kick', channel: slug, url: `https://kick.com/${slug}` })
          continue
        }
        failures.push(`${slug}: ${formatError(data.error)}`)
        continue
      }

      const info = data.value
      const stream = info?.livestream
      const name = info?.user?.username ?? slug
      const url = `https://kick.com/${info?.slug ?? slug}`

      if (stream?.is_live) {
        live.push({
          id: `kick:${stream.id ?? slug}`,
          platform: 'kick',
          channel: name,
          title: stream.session_title ?? '',
          game: stream.categories?.[0]?.name ?? PLATFORM_NAMES.kick,
          viewers: stream.viewer_count ?? null,
          startedAt: kickStartedAt(stream.created_at),
          rerun: false,
          avatar: info?.user?.profile_pic ?? null,
          url,
        })
      } else {
        offline.push({ platform: 'kick', channel: name, url })
      }
    }

    // Nada respondeu: o erro é da plataforma, vale mostrar no menu.
    if (failures.length > 0 && live.length === 0 && offline.length === 0)
      throw new Error(failures.join(' · '))

    return { live, offline }
  }

  /* ------------------------------------------------------------- avatares */

  /** Baixa (uma vez por hora) os avatares das lives, em paralelo. */
  async _loadAvatars(streams) {
    if (!this._avatars) return

    const urls = [...new Set(streams.map((stream) => stream.avatar).filter(Boolean))]
      .filter((url) => !this._avatars.has(url))

    await Promise.all(
      urls.map(async (url) => {
        const result = await this.attempt(() => http.fetchImage(url, AVATAR_TTL))
        if (result.ok && this._avatars) this._avatars.set(url, result.value)
      }),
    )
  }

  /** Avatar redondo do canal ou, sem ele, o ícone da plataforma. */
  _streamIcon(stream) {
    const bytes = stream.avatar ? this._avatars?.get(stream.avatar) : null
    if (bytes) {
      return new St.Icon({
        gicon: Gio.BytesIcon.new(new GLib.Bytes(bytes)),
        icon_size: AVATAR_SIZE,
        style_class: 'popup-menu-icon',
        y_align: Clutter.ActorAlign.CENTER,
      })
    }
    return this.makeIcon(this._platformIcon(stream.platform), { size: 20 })
  }

  /* ------------------------------------------------------------- render */

  _platformIcon(platform) {
    if (platform === 'twitch') return 'camera-video-symbolic'
    if (platform === 'kick') return 'camera-web-symbolic'
    return 'media-playback-start-symbolic'
  }

  /** Linha secundária do item: jogo · espectadores · tempo no ar · reprise. */
  _metaLine(stream) {
    const parts = []
    if (stream.game) parts.push(stream.game)

    const viewers = formatViewers(stream.viewers)
    if (viewers) parts.push(`${viewers} espectadores`)

    const uptime = formatUptime(stream.startedAt)
    if (uptime) parts.push(uptime)
    if (stream.rerun) parts.push('reprise')

    return parts.join(' · ')
  }

  _render() {
    const count = this._live.length
    this._countLabel.text = count > 0 ? String(count) : ''
    this._countLabel.visible = count > 0
    this._icon.icon_name = 'camera-video-symbolic'
    this._button.opacity = count > 0 ? 255 : 190

    this._liveSection.removeAll()
    this._offlineSection.removeAll()

    this._liveSection.addMenuItem(
      new PopupMenu.PopupMenuItem('Ao Vivo Agora', { reactive: false }),
    )

    if (this._live.length === 0) {
      this._liveSection.addMenuItem(
        new PopupMenu.PopupMenuItem('Nenhum canal ao vivo agora.', { reactive: false }),
      )
    }

    for (const stream of this._live)
      this._liveSection.addMenuItem(this._liveRow(stream))

    this._offlineSection.addMenuItem(new PopupMenu.PopupSeparatorMenuItem())
    this._offlineSection.addMenuItem(
      new PopupMenu.PopupMenuItem('Offline', { reactive: false }),
    )

    if (this._offline.length === 0)
      this._offlineSection.addMenuItem(
        new PopupMenu.PopupMenuItem('Todos os canais estão ao vivo.', { reactive: false }),
      )

    for (const channel of this._offline)
      this._offlineSection.addMenuItem(this._offlineRow(channel))

    this._renderChannels()
  }

  /**
   * Item de quem está ao vivo, no formato do Parasocial: avatar, nome, jogo,
   * audiência, tempo no ar e o título da live numa terceira linha.
   */
  _liveRow(stream) {
    const item = new PopupMenu.PopupBaseMenuItem()

    const box = layout({ spacing: 10, x_expand: true })
    box.add_child(this._streamIcon(stream))

    const text = layout({ vertical: true, spacing: 2, x_expand: true })

    const header = layout({ spacing: 8, x_expand: true })
    header.add_child(makeHeading(stream.channel))

    const live = makeTextLabel({ text: 'AO VIVO', dim: true })
    live.set_style('font-size: 9px; letter-spacing: 1px;')
    header.add_child(live)
    text.add_child(header)

    const meta = this._metaLine(stream)
    if (meta) {
      const metaLabel = makeTextLabel({ text: meta, dim: true, ellipsize: true })
      metaLabel.set_style('max-width: 300px;')
      text.add_child(metaLabel)
    }

    if (stream.title) {
      const title = makeTextLabel({ text: stream.title, dim: true, ellipsize: true })
      title.set_style('max-width: 300px;')
      text.add_child(title)
    }

    box.add_child(text)
    item.add_child(box)
    item.connect('activate', () => this._open(stream.url))
    return item
  }

  _offlineRow(channel) {
    const item = new PopupMenu.PopupBaseMenuItem()

    const box = layout({ spacing: 10, x_expand: true })
    box.add_child(this.makeIcon(this._platformIcon(channel.platform), { size: 20 }))

    const text = layout({ vertical: true, spacing: 2, x_expand: true })
    text.add_child(makeTextLabel({ text: channel.channel }))
    text.add_child(
      makeTextLabel({ text: `${PLATFORM_NAMES[channel.platform]} · offline`, dim: true }),
    )

    box.add_child(text)
    item.add_child(box)
    item.connect('activate', () => this._open(channel.url))
    return item
  }

  /**
   * Lista dos canais cadastrados, com o que dá para fazer com cada um: abrir,
   * trocar o link (colando outro no lugar) e remover — sem passar pelo campo
   * de texto das preferências.
   */
  _renderChannels() {
    this._channelsSection.removeAll()

    const lines = this._settings.get_strv('live-channels')
    const entries = lines
      .map((line) => ({ line, parsed: parseChannelInput(line) }))
      .filter((entry) => !!entry.parsed)

    if (entries.length === 0) return

    this._channelsSection.addMenuItem(
      new PopupMenu.PopupMenuItem('Canais monitorados', { reactive: false }),
    )

    for (const { line, parsed } of entries) {
      const entry = new PopupMenu.PopupSubMenuMenuItem(line, true)
      entry.icon.icon_name = this._platformIcon(parsed.platform)

      const openItem = new PopupMenu.PopupImageMenuItem('Abrir canal', 'web-browser-symbolic')
      openItem.connect('activate', () => this._open(this._channelUrl(parsed)))
      entry.menu.addMenuItem(openItem)

      entry.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem())

      const replaceItem = new PopupMenu.PopupImageMenuItem(
        'Substituir pelo link copiado',
        'edit-paste-symbolic',
      )
      replaceItem.connect('activate', () => this._replaceChannel(line))
      entry.menu.addMenuItem(replaceItem)

      const removeItem = new PopupMenu.PopupImageMenuItem('Remover canal', 'user-trash-symbolic')
      removeItem.connect('activate', () => this._removeChannel(line))
      entry.menu.addMenuItem(removeItem)

      this._channelsSection.addMenuItem(entry)
    }
  }

  _channelUrl({ platform, name }) {
    if (platform === 'twitch') return `https://twitch.tv/${name}`
    if (platform === 'kick') return `https://kick.com/${name}`
    return name.startsWith('UC') ? `https://youtube.com/channel/${name}` : `https://youtube.com/@${name}`
  }

  _removeChannel(line) {
    const lines = this._settings.get_strv('live-channels').filter((item) => item !== line)
    this._settings.set_strv('live-channels', lines)
    this.notify('ModuDock', `Canal removido: ${line}`)
  }

  async _replaceChannel(line) {
    const text = await this.pasteFromClipboard()
    const parsed = parseChannelInput(text)

    if (!parsed) {
      this.notify(
        'ModuDock',
        'Copie o link do canal novo (twitch.tv, youtube.com ou kick.com) e tente de novo.',
      )
      return
    }

    const novo = `${parsed.platform}:${parsed.name}`
    const lines = this._settings.get_strv('live-channels').map((item) => (item === line ? novo : item))

    this._settings.set_strv('live-channels', [...new Set(lines)])
    this.notify('ModuDock', `Canal atualizado: ${line} → ${novo}`)
  }

  _open(url) {
    Gio.AppInfo.launch_default_for_uri(url, null)
  }

  /* ------------------------------------------------- canais pelo link */

  async _pasteChannelLink() {
    const text = await this.pasteFromClipboard()

    if (!text?.trim()) {
      this.notify('ModuDock', 'A área de transferência está vazia — copie o link do canal e tente de novo.')
      return
    }

    const parsed = parseChannelInput(text)

    if (!parsed) {
      this.notify(
        'ModuDock',
        'Link não reconhecido. Aceito twitch.tv/canal, youtube.com/@handle e kick.com/canal.',
      )
      return
    }

    this._addChannel(parsed)
  }

  _addChannel({ platform, name }) {
    const current = this._settings.get_strv('live-channels')

    const already = current.some((line) => {
      const existing = parseChannelInput(line)
      return existing &&
        existing.platform === platform &&
        existing.name.toLowerCase() === name.toLowerCase()
    })

    if (already) {
      this.notify('ModuDock', `${platform}:${name} já está na lista.`)
      return false
    }

    this._settings.set_strv('live-channels', [...current, `${platform}:${name}`])
    this.notify('ModuDock', `Canal adicionado: ${platform}:${name}`)
    // `changed::live-channels` já refaz a consulta.
    return true
  }

  onMenuOpen() {
    if (this._live.length === 0 && this._offline.length === 0) this._refresh()
  }
}
