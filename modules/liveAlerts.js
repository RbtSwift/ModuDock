/*
 * Pad2PS Dock (Beta) — Módulo 7: alertas de live (Twitch + YouTube).
 *
 * Twitch pela Helix API (Client ID + Client Secret, com token de aplicativo
 * gerado e renovado aqui) e YouTube pelo Data API v3.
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

    this._statusBox = layout({ x_expand: true })
    const statusItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    statusItem.add_child(this._statusBox)
    menu.addMenuItem(statusItem)

    const refreshItem = new PopupMenu.PopupImageMenuItem('Verificar agora', 'view-refresh-symbolic')
    refreshItem.connect('activate', () => this._refresh())
    menu.addMenuItem(refreshItem)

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
      .filter((entry) => entry.name && ['twitch', 'youtube'].includes(entry.platform))
  }

  async _refresh() {
    const channels = this._channels
    if (channels.length === 0) {
      this._renderStatus('Nenhum canal monitorado. Adicione twitch:nome ou youtube:handle nas preferências.', 'dialog-warning-symbolic')
      this._render()
      return
    }

    const live = []
    const offline = []
    const errors = []

    const twitch = channels.filter((channel) => channel.platform === 'twitch')
    const youtube = channels.filter((channel) => channel.platform === 'youtube')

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
      const info = await http.fetchJson(
        `${YOUTUBE_CHANNELS}${queryString({ part: 'id', forHandle: handle, key: apiKey })}`,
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

  /* ------------------------------------------------------------- render */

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
        stream.platform === 'twitch' ? 'camera-video-symbolic' : 'media-playback-start-symbolic',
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
  }

  _open(url) {
    Gio.AppInfo.launch_default_for_uri(url, null)
  }

  onMenuOpen() {
    if (this._live.length === 0 && this._offline.length === 0) this._refresh()
  }
}
