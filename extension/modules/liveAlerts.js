/*
 * Pad2PS Dock (Beta) — Módulo 7: alertas de live (Twitch + YouTube).
 *
 * Twitch pela Helix API (Client ID + Client Secret, com token de aplicativo
 * gerado e renovado aqui), YouTube pelo Data API v3 e Kick pela API pública do
 * próprio site (sem chave). No popover, um botão lê o link copiado
 * (twitch.tv/canal, youtube.com/@handle, kick.com/canal) e cadastra o canal.
 * O ícone da barra fica neutro quando ninguém está ao vivo e acende com um
 * contador quando algum canal favorito entra. Lista no popover, separada em
 * "Ao Vivo Agora" e "Offline", com abertura no navegador padrão.
 */

import Clutter from 'gi://Clutter'
import Gio from 'gi://Gio'
import St from 'gi://St'

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { BaseModule, makeTextLabel,
  layout,
} from './baseModule.js'
import { formatError, http, queryString } from './httpClient.js'

const TWITCH_STREAMS = 'https://api.twitch.tv/helix/streams'
const TWITCH_TOKEN_URL = 'https://id.twitch.tv/oauth2/token'
const YOUTUBE_SEARCH = 'https://www.googleapis.com/youtube/v3/search'
const YOUTUBE_CHANNELS = 'https://www.googleapis.com/youtube/v3/channels'
const KICK_CHANNEL = 'https://kick.com/api/v2/channels'

const PLATFORMS = ['twitch', 'youtube', 'kick']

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

export class LiveAlertsModule extends BaseModule {
  static get moduleId() {
    return 'live'
  }

  enable() {
    this._live = []
    this._offline = []
    this._knownLive = new Set()
    this._appToken = null

    this._buildButton()
    this._buildMenu()
    this.attachButton(this._button)

    this._restartTimer()
    this._settings.connectObject(
      'changed::live-refresh-minutes',
      () => this._restartTimer(),
      'changed::live-channels',
      () => this._restartTimer(),
      // Credencial nova = token novo: o guardado deixa de valer na hora.
      'changed::live-twitch-client-id',
      () => this._forgetToken(),
      'changed::live-twitch-client-secret',
      () => this._forgetToken(),
      'changed::live-twitch-token',
      () => this._forgetToken(),
      this,
    )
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
    const { menu, manager } = this.makeMenu(this._button, { width: 380 })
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
    const channels = this._channels
    if (channels.length === 0) {
      this._renderStatus('Nenhum canal monitorado. Use "Colar link do canal" aqui ou preencha twitch:nome, youtube:@handle ou kick:nome nas preferências.', 'dialog-warning-symbolic')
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
    } else {
      offline.push(...[])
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

    this._live = live
    this._offline = offline

    for (const stream of live) {
      if (!this._knownLive.has(stream.id)) {
        this._knownLive.add(stream.id)
        if (this._settings.get_boolean('live-notify'))
          this.notify(`${stream.channel} está ao vivo`, `${stream.title}${stream.game ? ` · ${stream.game}` : ''}`)
      }
    }

    this._renderStatus(
      errors.length ? `Erro: ${errors.join(' · ')}` : `Verificado · ${new Date().toLocaleTimeString('pt-BR')}`,
      errors.length ? 'dialog-error-symbolic' : null,
    )
    this._render()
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

  async _fetchTwitch(channels) {
    const { clientId, secret } = this._twitchCredentials()
    if (!clientId) throw new Error('Configure o Client ID da Twitch nas preferências.')

    const query = channels.map((channel) => `user_login=${encodeURIComponent(channel.name)}`).join('&')
    const url = `${TWITCH_STREAMS}?${query}`
    const request = async (token) =>
      http.fetchJson(url, {
        headers: { 'Client-Id': clientId, Authorization: `Bearer ${token}` },
        ttl: 60,
      })

    let data
    try {
      data = await request(await this._twitchToken(clientId))
    } catch (error) {
      if (error?.status !== 401) throw error

      // Token venceu (ou foi revogado): com Client Secret pede outro e tenta
      // mais uma vez; sem ele só resta avisar o que fazer.
      if (!secret)
        throw new Error(
          'Token da Twitch inválido ou vencido. Informe o Client Secret (ou um Access Token novo) nas preferências.',
        )

      this._appToken = null
      data = await request(await this._twitchToken(clientId, { refresh: true }))
    }

    const streams = data?.data ?? []
    const live = streams.map((stream) => ({
      id: `twitch:${stream.id}`,
      platform: 'twitch',
      channel: stream.user_name,
      title: stream.title,
      game: stream.game_name,
      viewers: stream.viewer_count,
      url: `https://twitch.tv/${stream.user_login}`,
    }))

    const liveNames = new Set(streams.map((stream) => stream.user_login.toLowerCase()))
    const offline = channels
      .filter((channel) => !liveNames.has(channel.name.toLowerCase()))
      .map((channel) => ({
        platform: 'twitch',
        channel: channel.name,
        url: `https://twitch.tv/${channel.name}`,
      }))

    return { live, offline }
  }

  async _fetchYouTube(channels) {
    const apiKey = this._settings.get_string('live-youtube-key')
    if (!apiKey) throw new Error('Configure a API Key do YouTube.')

    const live = []
    const offline = []

    for (const channel of channels) {
      const handle = channel.name.startsWith('@') ? channel.name : `@${channel.name}`
      // Link /channel/UC… traz o id do canal, não o @handle.
      const byId = /^UC[\w-]{16,}$/.test(channel.name)
      const info = await http.fetchJson(
        `${YOUTUBE_CHANNELS}${queryString(
          byId
            ? { part: 'id', id: channel.name, key: apiKey }
            : { part: 'id', forHandle: handle, key: apiKey },
        )}`,
        { ttl: 3600 },
      )
      const channelId = info?.items?.[0]?.id
      if (!channelId) {
        offline.push({ platform: 'youtube', channel: handle, url: `https://youtube.com/${handle}` })
        continue
      }

      const search = await http.fetchJson(
        `${YOUTUBE_SEARCH}${queryString({
          part: 'snippet',
          channelId,
          eventType: 'live',
          type: 'video',
          maxResults: 1,
          key: apiKey,
        })}`,
        { ttl: 120 },
      )

      const item = search?.items?.[0]
      if (item?.id?.videoId) {
        live.push({
          id: `youtube:${item.id.videoId}`,
          platform: 'youtube',
          channel: item.snippet?.channelTitle ?? handle,
          title: item.snippet?.title ?? '',
          game: 'YouTube',
          viewers: null,
          url: `https://youtube.com/watch?v=${item.id.videoId}`,
        })
      } else {
        offline.push({ platform: 'youtube', channel: handle, url: `https://youtube.com/${handle}` })
      }
    }

    return { live, offline }
  }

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
        http.fetchJson(`${KICK_CHANNEL}/${encodeURIComponent(slug)}`, { ttl: 60 }),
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
          game: stream.categories?.[0]?.name ?? 'Kick',
          viewers: stream.viewer_count ?? null,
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

  /* ------------------------------------------------------------- render */

  _platformIcon(platform) {
    if (platform === 'twitch') return 'camera-video-symbolic'
    if (platform === 'kick') return 'camera-web-symbolic'
    return 'media-playback-start-symbolic'
  }

  _render() {
    const count = this._live.length
    this._countLabel.text = count > 0 ? String(count) : ''
    this._countLabel.visible = count > 0
    this._icon.icon_name = count > 0 ? 'camera-video-symbolic' : 'camera-video-symbolic'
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

    for (const stream of this._live) {
      const item = new PopupMenu.PopupImageMenuItem(
        `${stream.channel} · ${stream.title}`,
        this._platformIcon(stream.platform),
      )
      item.connect('activate', () => this._open(stream.url))
      this._liveSection.addMenuItem(item)
    }

    this._offlineSection.addMenuItem(new PopupMenu.PopupSeparatorMenuItem())
    this._offlineSection.addMenuItem(
      new PopupMenu.PopupMenuItem('Offline', { reactive: false }),
    )

    if (this._offline.length === 0)
      this._offlineSection.addMenuItem(
        new PopupMenu.PopupMenuItem('Todos os canais estão ao vivo.', { reactive: false }),
      )

    for (const channel of this._offline) {
      const item = new PopupMenu.PopupImageMenuItem(channel.channel, 'media-record-symbolic')
      item.connect('activate', () => this._open(channel.url))
      this._offlineSection.addMenuItem(item)
    }

    this._renderChannels()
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
    this.notify('Pad2PS Dock (Beta)', `Canal removido: ${line}`)
  }

  async _replaceChannel(line) {
    const text = await this.pasteFromClipboard()
    const parsed = parseChannelInput(text)

    if (!parsed) {
      this.notify(
        'Pad2PS Dock (Beta)',
        'Copie o link do canal novo (twitch.tv, youtube.com ou kick.com) e tente de novo.',
      )
      return
    }

    const novo = `${parsed.platform}:${parsed.name}`
    const lines = this._settings.get_strv('live-channels').map((item) => (item === line ? novo : item))

    this._settings.set_strv('live-channels', [...new Set(lines)])
    this.notify('Pad2PS Dock (Beta)', `Canal atualizado: ${line} → ${novo}`)
  }

  _open(url) {
    Gio.AppInfo.launch_default_for_uri(url, null)
  }

  /* ------------------------------------------------- canais pelo link */

  async _pasteChannelLink() {
    const text = await this.pasteFromClipboard()

    if (!text?.trim()) {
      this.notify('Pad2PS Dock (Beta)', 'A área de transferência está vazia — copie o link do canal e tente de novo.')
      return
    }

    const parsed = parseChannelInput(text)

    if (!parsed) {
      this.notify(
        'Pad2PS Dock (Beta)',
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
      this.notify('Pad2PS Dock (Beta)', `${platform}:${name} já está na lista.`)
      return false
    }

    this._settings.set_strv('live-channels', [...current, `${platform}:${name}`])
    this.notify('Pad2PS Dock (Beta)', `Canal adicionado: ${platform}:${name}`)
    // `changed::live-channels` já refaz a consulta.
    return true
  }

  onMenuOpen() {
    if (this._live.length === 0 && this._offline.length === 0) this._refresh()
  }
}
