/*
 * ModuDock — Módulo 1: player de música (MPRIS).
 *
 * A pílula segue o desenho do player do Dhruva GNOME Extension (NarkAgni,
 * GPL-3.0-or-later): fundo, borda, botão de play e progresso saem da cor da
 * capa da faixa; o progresso corre em volta de toda a pílula; a letra
 * sincronizada (lrclib.net) toma o lugar do artista; e anterior/próxima só
 * aparecem com o mouse em cima. O serviço MPRIS continua sendo o port que já
 * existia (musicPlayerService.js).
 *
 * O popover segue um PopupMenu nativo do Shell — nada de CSS paralelo — e usa
 * a mesma cor da capa só no botão de play e na moldura da capa.
 */

import Clutter from 'gi://Clutter'
import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import Pango from 'gi://Pango'
import St from 'gi://St'

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'
import { Slider } from 'resource:///org/gnome/shell/ui/slider.js'

import {
  BaseModule,
  formatDuration,
  makeTextLabel,
  setIconButtonActive,
  layout,
} from './baseModule.js'
import { colorsFromFile } from './musicColors.js'
import { http } from './httpClient.js'
import { LyricsClient } from './musicLyrics.js'
import { PillProgress } from './musicProgress.js'
import { TmdbClient } from './tmdb.js'
import { isYoutubeContext, YoutubeClient } from './youtube.js'

/* O anel anda a cada 200 ms, lendo o relógio interpolado do serviço. */
const PROGRESS_TICK_MS = 200
/* A última posição do MPRIS costuma chegar antes do fim: fechar o anel aqui. */
const PROGRESS_END_TOLERANCE_MS = 500
import { MusicPlayerService } from './musicPlayerService.js'

const COVER_SMALL = 140
const PILL_MAX_HEIGHT = 36
const PILL_MIN_HEIGHT = 26
const SIDE_BUTTON_WIDTH = 22
const ART_CACHE_TTL_SECONDS = 24 * 60 * 60
// Marquee da letra: a mesma ideia do KaraokeLyricsWidget do Dhruva — se a
// frase não cabe, ela espera um instante e passeia de lado até o fim.
const MARQUEE_PAUSE_MS = 1200
const MARQUEE_MS_PER_PX = 35
const MARQUEE_MIN_DURATION_MS = 2600
const LYRIC_ENTER_DELAY_MS = 320
const NEUTRAL_ACCENT = { r: 0.6, g: 0.6, b: 0.6 }

export class MusicPlayerModule extends BaseModule {
  static get moduleId() {
    return 'music'
  }

  /* -------------------------------------------------------------- ciclo */

  enable() {
    this._service = new MusicPlayerService()
    this._lyrics = new LyricsClient()
    this._artUrl = ''
    this._artCache = new Map()
    this._colors = null
    this._dragging = false
    this._lyricsLines = []
    this._lyricsSynced = false
    this._lyricIndex = -1
    this._lyricsVisible = false
    this._lastTrackId = ''
    this._hovered = false
    this._destroyed = false
    this._lyricLayoutId = 0
    this._lyricMarqueeId = 0
    this._progressTickId = 0
    this._tmdbInfo = null
    this._youtubeInfo = null
    this._mediaToken = 0
    this._remotePosterUri = ''

    this._cacheDir = GLib.build_filenamev([
      GLib.get_user_cache_dir(),
      'pad2ps-dock-beta',
      'music-art',
    ])

    this._buildPill()
    this._buildMenu()
    this.attachButton(this._button)

    this._service.connectObject(
      'playback-state-changed',
      (_service, isPlaying, title, artist, artUrl, duration, hasPlayer) =>
        this._onPlayback(isPlaying, title, artist, artUrl, duration, hasPlayer),
      'position-changed',
      (_service, positionMs) => this._onPosition(positionMs),
      'players-changed',
      () => this._refreshPlayerSelector(),
      this,
    )

    this._button.visible = false
    this._setSideButtonsVisible(false)
    this._applyMetaWidth()
    this._applyProgressVisibility()
    this._applyColors()

    this._settings.connectObject(
      'changed::music-show-inline-buttons',
      () => this._setSideButtonsVisible(this._hovered),
      'changed::music-title-width',
      () => this._applyMetaWidth(),
      'changed::music-show-lyrics',
      () => this._onLyricsSettingChanged(),
      'changed::music-show-progress',
      () => this._applyProgressVisibility(),
      'changed::music-tmdb-key',
      () => this._onMediaKeyChanged(),
      'changed::music-youtube-key',
      () => this._onMediaKeyChanged(),
      this,
    )
  }

  destroy() {
    this._destroyed = true
    this._mediaToken++

    this._service?.disconnectObject(this)
    this._service?.destroy()
    this._service = null

    this._lyrics?.destroy()
    this._lyrics = null

    this._settings.disconnectObject(this)
    this._artCache.clear()
    this._lyricsLines = []

    this._clearLyricTimers()
    this._lyricLabel?.remove_all_transitions()

    super.destroy()
  }

  /* --------------------------------------------------------------- barra */

  _buildPill() {
    const panelHeight = this.panelHeight || 48
    const height = Math.max(
      PILL_MIN_HEIGHT,
      Math.min(PILL_MAX_HEIGHT, Math.round(panelHeight) - 6),
    )
    const radius = Math.round(height / 2)
    const artSize = height - 10

    this._pillHeight = height
    this._pillRadius = radius
    this._artSize = artSize
    this._playSize = artSize - 2
    this._playIconSize = Math.max(12, Math.round(this._playSize * 0.58))

    this._pill = new St.Widget({
      layout_manager: new Clutter.BinLayout(),
      style_class: 'pad2ps-music-pill',
      style: `height: ${height}px; border-radius: ${radius}px;`,
    })

    const content = new St.BoxLayout({
      orientation: Clutter.Orientation.HORIZONTAL,
      style_class: 'pad2ps-music-pill-content',
      style: 'spacing: 8px; padding: 0 5px;',
      x_expand: true,
      y_expand: true,
      y_align: Clutter.ActorAlign.CENTER,
    })

    this._artBin = new St.Bin({
      style_class: 'pad2ps-music-art',
      style: `width: ${artSize}px; height: ${artSize}px; border-radius: ${Math.round(artSize / 2)}px;`,
      y_align: Clutter.ActorAlign.CENTER,
      clip_to_allocation: true,
    })
    this._artIcon = new St.Icon({
      icon_name: 'audio-x-generic-symbolic',
      icon_size: Math.max(14, Math.round(artSize * 0.5)),
      y_align: Clutter.ActorAlign.CENTER,
      x_align: Clutter.ActorAlign.CENTER,
    })
    this._artBin.set_child(this._artIcon)
    content.add_child(this._artBin)

    this._metaViewport = new St.Widget({
      layout_manager: new Clutter.BinLayout(),
      clip_to_allocation: true,
      x_expand: true,
      y_align: Clutter.ActorAlign.CENTER,
    })

    this._infoBox = this._buildInfoBox()
    this._lyricsBox = this._buildLyricsBox()

    this._metaViewport.add_child(this._infoBox)
    this._metaViewport.add_child(this._lyricsBox)
    content.add_child(this._metaViewport)

    this._controlsBox = new St.BoxLayout({
      orientation: Clutter.Orientation.HORIZONTAL,
      style: 'spacing: 1px;',
      y_align: Clutter.ActorAlign.CENTER,
    })

    this._prevButton = this._sideButton('media-skip-backward-symbolic', () =>
      this._service?.sendControl('Previous'),
    )
    this._nextButton = this._sideButton('media-skip-forward-symbolic', () =>
      this._service?.sendControl('Next'),
    )

    this._playIcon = new St.Icon({
      icon_name: 'media-playback-start-symbolic',
      icon_size: this._playIconSize,
      x_align: Clutter.ActorAlign.CENTER,
      y_align: Clutter.ActorAlign.CENTER,
    })
    this._playButton = new St.Button({
      style_class: 'pad2ps-music-play',
      child: this._playIcon,
      reactive: true,
      can_focus: true,
      y_align: Clutter.ActorAlign.CENTER,
    })
    this._playButton.set_size(this._playSize, this._playSize)
    this._playButton.set_pivot_point(0.5, 0.5)
    this._playButton.connect('clicked', () => this._service?.sendControl('PlayPause'))
    this._playButton.connect('notify::hover', () => {
      this._playButton.ease({
        scale_x: this._playButton.hover ? 1.08 : 1,
        scale_y: this._playButton.hover ? 1.08 : 1,
        duration: 120,
        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
      })
    })

    this._controlsBox.add_child(this._prevButton)
    this._controlsBox.add_child(this._playButton)
    this._controlsBox.add_child(this._nextButton)
    content.add_child(this._controlsBox)

    this._pill.add_child(content)

    this._progress = new PillProgress(2)
    this._pill.add_child(this._progress.actor)

    this._button = this.makePanelButton(this._pill, {
      styleClass: 'panel-button pad2ps-music-button',
    })
    this._button.set_style(
      'padding: 0 2px; background-color: transparent; border: none; box-shadow: none;',
    )
    this._button.connect('clicked', () => this.toggleMenu())
    this._button.connect('notify::hover', () => {
      this._hovered = this._button.hover
      this._setSideButtonsVisible(this._hovered)
      this._applyPillStyle()
    })
  }

  _buildInfoBox() {
    const box = new St.BoxLayout({
      orientation: Clutter.Orientation.VERTICAL,
      style: 'spacing: 0px;',
      y_align: Clutter.ActorAlign.CENTER,
    })

    this._titleLabel = this._pillLabel('pad2ps-music-title', {
      alignment: Pango.Alignment.LEFT,
    })
    this._artistLabel = this._pillLabel('pad2ps-music-artist', {
      alignment: Pango.Alignment.LEFT,
    })

    box.add_child(this._titleLabel)
    box.add_child(this._artistLabel)
    return box
  }

  _buildLyricsBox() {
    const box = new St.BoxLayout({
      orientation: Clutter.Orientation.VERTICAL,
      style: 'spacing: 0px;',
      y_align: Clutter.ActorAlign.CENTER,
      visible: false,
    })

    this._miniTitle = this._pillLabel('pad2ps-music-lyric-title', {
      alignment: Pango.Alignment.CENTER,
    })

    // A letra não é cortada com reticências: ela mora numa janela de recorte e
    // passeia de lado quando a frase é maior que a pílula, como no Dhruva.
    this._lyricClip = new St.BoxLayout({
      orientation: Clutter.Orientation.HORIZONTAL,
      clip_to_allocation: true,
      x_expand: true,
      y_align: Clutter.ActorAlign.CENTER,
    })
    this._lyricLabel = this._pillLabel('pad2ps-music-lyric', {
      alignment: Pango.Alignment.LEFT,
      expand: false,
      ellipsize: Pango.EllipsizeMode.NONE,
    })
    this._lyricClip.add_child(this._lyricLabel)

    box.add_child(this._miniTitle)
    box.add_child(this._lyricClip)
    return box
  }

  _pillLabel(
    styleClass,
    { alignment, expand = true, ellipsize = Pango.EllipsizeMode.END },
  ) {
    const label = new St.Label({ style_class: styleClass })
    label.clutter_text.line_wrap = false
    label.clutter_text.ellipsize = ellipsize
    label.clutter_text.line_alignment = alignment
    label.clutter_text.justify = true
    label.x_expand = expand
    if (!expand) label.x_align = Clutter.ActorAlign.START
    return label
  }

  _sideButton(iconName, callback) {
    const button = new St.Button({
      style_class: 'pad2ps-music-side',
      width: 0,
      child: new St.Icon({
        icon_name: iconName,
        icon_size: Math.max(11, Math.round(this._artSize * 0.52)),
      }),
      reactive: false,
      can_focus: false,
      clip_to_allocation: true,
      opacity: 0,
      y_align: Clutter.ActorAlign.CENTER,
    })
    button.connect('clicked', () => callback())
    return button
  }

  _applyMetaWidth() {
    const width = this._settings.get_int('music-title-width')
    this._metaViewport.set_style(`width: ${width}px;`)
    // A janela da letra precisa da mesma largura fixa: sem isso ela cresce até
    // o tamanho da frase e não existe "excedente" para rolar.
    this._lyricClip?.set_style(`width: ${width}px;`)
    if (this._lyricsVisible) this._queueLyricLayout()
  }

  _applyProgressVisibility() {
    if (!this._progress) return
    this._progress.actor.visible = this._settings.get_boolean('music-show-progress')
  }

  /** Anterior/próxima: só no hover, a menos que o usuário fixe os botões. */
  _setSideButtonsVisible(hovered) {
    if (this._destroyed) return

    const always = this._settings.get_boolean('music-show-inline-buttons')
    const shown = hovered || always

    for (const button of [this._prevButton, this._nextButton]) {
      if (!button) continue
      button.remove_all_transitions()
      button.reactive = shown
      button.can_focus = shown
      button.ease({
        opacity: shown ? 255 : 0,
        width: shown ? SIDE_BUTTON_WIDTH : 0,
        scale_x: shown ? 1 : 0.4,
        scale_y: shown ? 1 : 0.4,
        duration: 150,
        mode: shown
          ? Clutter.AnimationMode.EASE_OUT_QUAD
          : Clutter.AnimationMode.EASE_IN_QUAD,
      })
    }
  }

  /* ------------------------------------------------------- cores da capa */

  _applyPillStyle() {
    if (this._destroyed || !this._pill) return

    const colors = this._colors
    const background = colors
      ? colors.background
      : 'rgba(127, 127, 127, 0.16)'
    const border = colors
      ? this._hovered
        ? colors.borderHover
        : colors.border
      : 'rgba(127, 127, 127, 0.3)'

    this._pill.set_style(
      `height: ${this._pillHeight}px; ` +
        `border-radius: ${this._pillRadius}px; ` +
        `background-color: ${background}; ` +
        `border: 1px solid ${border};`,
    )
  }

  _applyColors() {
    if (this._destroyed) return
    this._applyPillStyle()

    const colors = this._colors
    const accent = colors ? colors.accentCss : 'rgba(127, 127, 127, 0.32)'
    const onAccent = colors ? colors.onAccent : null

    this._playButton.set_style(
      `border-radius: 999px; background-color: ${accent};`,
    )
    this._playIcon.set_style(onAccent ? `color: ${onAccent};` : '')

    for (const button of [this._prevButton, this._nextButton])
      button.child.set_style(colors ? 'color: #ffffff;' : '')

    this._titleLabel.set_style(colors ? `color: ${colors.title};` : '')
    this._artistLabel.set_style(colors ? `color: ${colors.artist};` : '')
    this._miniTitle.set_style(colors ? `color: ${colors.title};` : '')
    this._lyricLabel.set_style(colors ? `color: ${colors.lyric};` : '')

    this._progress.setColor(colors ? colors.accent : NEUTRAL_ACCENT)

    if (this._menuPlayButton)
      this._menuPlayButton.set_style(
        `width: 34px; height: 34px; border-radius: 999px; background-color: ${accent};`,
      )
    if (this._menuPlayIcon)
      this._menuPlayIcon.set_style(onAccent ? `color: ${onAccent};` : '')
  }

  async _loadArtwork(artUrl) {
    this._artUrl = artUrl || ''

    if (!artUrl) {
      this._resetArt()
      this._remotePosterUri = ''
      // Pôster do TMDB ou do YouTube só entra quando o MPRIS não manda capa.
      const poster = this._tmdbInfo?.posterUrl ?? this._youtubeInfo?.posterUrl
      if (poster) this._loadRemoteArt(poster)
      return
    }

    this._remotePosterUri = ''
    const cached = this._artCache.get(artUrl)
    if (cached) {
      this._applyArt(cached, artUrl)
      return
    }

    const result = await this.attempt(() => this._resolveArtPath(artUrl))
    if (!result.ok || this._artUrl !== artUrl) return

    const path = result.value
    if (!path) {
      this._resetArt()
      return
    }

    const colors = colorsFromFile(path)
    const entry = {
      uri: Gio.File.new_for_path(path).get_uri(),
      colors,
    }
    this._artCache.set(artUrl, entry)
    if (this._artUrl !== artUrl) return

    this._applyArt(entry, artUrl)
  }

  /** Devolve um caminho local para a capa (baixando e guardando se preciso). */
  async _resolveArtPath(artUrl) {
    if (artUrl.startsWith('file://')) return Gio.File.new_for_uri(artUrl).get_path()
    if (!/^https?:\/\//.test(artUrl)) return null

    GLib.mkdir_with_parents(this._cacheDir, 0o755)
    const digest = GLib.compute_checksum_for_string(
      GLib.ChecksumType.SHA1,
      artUrl,
      -1,
    )
    const path = GLib.build_filenamev([this._cacheDir, `${digest}.img`])
    if (GLib.file_test(path, GLib.FileTest.EXISTS)) return path

    const bytes = await http.fetchImage(artUrl, ART_CACHE_TTL_SECONDS)
    GLib.file_set_contents(path, bytes)
    return path
  }

  _applyArt({ uri, colors }, artUrl) {
    // St aceita `background-size: cover`, mas não o atalho `background-position:
    // center` (ele avisa "Ignoring length property"); como as capas são
    // quadradas e a moldura também, o recorte padrão já fica centralizado.
    const background = `background-image: url("${uri}"); background-size: cover;`

    this._artBin.set_style(
      `width: ${this._artSize}px; height: ${this._artSize}px; ` +
        `border-radius: ${Math.round(this._artSize / 2)}px; ${background}`,
    )
    this._artIcon.visible = false

    this._menuArt.set_style(
      `width: ${COVER_SMALL}px; height: ${COVER_SMALL}px; ` +
        `border-radius: 16px; ${background}`,
    )
    this._menuArtIcon.visible = false

    this._colors = colors
    this._applyColors()
  }

  _resetArt() {
    this._artBin.set_style(
      `width: ${this._artSize}px; height: ${this._artSize}px; ` +
        `border-radius: ${Math.round(this._artSize / 2)}px;`,
    )
    this._artIcon.visible = true

    this._menuArt.set_style(
      `width: ${COVER_SMALL}px; height: ${COVER_SMALL}px; border-radius: 16px;`,
    )
    this._menuArtIcon.visible = true

    this._colors = null
    this._applyColors()
    this._progress.reset()
  }

  /* ---------------------------------------------------------------- TMDB */

  /**
   * Procura a obra no TMDB com a chave do usuário. Sem chave, não faz nada —
   * o módulo é o mesmo de antes, só sem pôster e sem temporada/episódio.
   */
  async _lookupTmdb(title, artist, album) {
    const key = this._settings.get_string('music-tmdb-key').trim()
    if (!key || !title) return

    const token = this._mediaToken
    const trackId = `${title}|${artist}`
    const result = await this.attempt(() =>
      new TmdbClient(key).lookup({ title, artist, album }),
    )

    // Falha aqui é silenciosa de propósito: pôster é enfeite, não propósito.
    if (!result.ok || !result.value) return
    if (token !== this._mediaToken || this._lastTrackId !== trackId) return

    this._tmdbInfo = result.value
    this._popupWork.text = this._tmdbLabel(result.value)

    if (result.value.posterUrl && !this._artUrl)
      this._loadRemoteArt(result.value.posterUrl)
  }

  _tmdbLabel(info) {
    const parts = [info.workName].filter(Boolean)

    if (info.kind === 'tv' && info.season > 0 && info.episode > 0)
      parts.push(`Temporada ${info.season}, Episódio ${info.episode}`)
    else if (info.year > 0) parts.push(String(info.year))

    if (info.episodeName && info.episodeName !== info.workName)
      parts.push(info.episodeName)

    return parts.join(' · ')
  }

  /** Pôster remoto (TMDB ou YouTube) na pílula e no popover. */
  async _loadRemoteArt(posterUrl) {
    if (!posterUrl || this._artUrl || this._destroyed) return

    const token = this._mediaToken
    const result = await this.attempt(() => this._resolveArtPath(posterUrl))
    if (!result.ok || !result.value) return
    if (token !== this._mediaToken || this._artUrl || this._destroyed) return

    const path = result.value
    const entry = {
      uri: Gio.File.new_for_path(path).get_uri(),
      colors: colorsFromFile(path),
    }
    this._artCache.set(posterUrl, entry)
    this._remotePosterUri = posterUrl
    this._applyArt(entry, posterUrl)
  }

  _clearRemoteArt() {
    if (!this._remotePosterUri) return
    this._remotePosterUri = ''
    if (!this._artUrl) this._resetArt()
  }

  /** YouTube: só com chave e quando o player expõe um vídeo do YouTube. */
  async _lookupYoutube(title, artist, album, identity, url, artUrl) {
    const key = this._settings.get_string('music-youtube-key').trim()
    if (!key || !title) return

    const token = this._mediaToken
    const trackId = `${title}|${artist}`
    const result = await this.attempt(() =>
      new YoutubeClient(key).lookup({ title, artist, album, identity, url, artUrl }),
    )

    if (!result.ok || !result.value) return
    if (token !== this._mediaToken || this._lastTrackId !== trackId) return

    this._youtubeInfo = result.value
    this._popupWork.text = this._youtubeLabel(result.value)

    if (result.value.posterUrl && !this._artUrl)
      this._loadRemoteArt(result.value.posterUrl)
  }

  _youtubeLabel(info) {
    const parts = ['YouTube']
    const artist = this._artistLabel?.text ?? ''

    if (info.channel && info.channel !== artist) parts.push(info.channel)
    if (info.year > 0) parts.push(String(info.year))

    return parts.join(' · ')
  }

  /** TMDB para obra/série; YouTube para vídeo — um não atropela o outro. */
  _lookupVideoInfo(title, artist, album, identity, url, artUrl) {
    if (isYoutubeContext({ title, album, identity, url, artUrl })) {
      this._lookupYoutube(title, artist, album, identity, url, artUrl)
      return
    }

    this._lookupTmdb(title, artist, album)
  }

  _clearMediaInfo() {
    this._mediaToken++
    this._tmdbInfo = null
    this._youtubeInfo = null
    if (this._popupWork) this._popupWork.text = ''
    this._clearRemoteArt()
  }

  /** Chave digitada nas Preferências: refaz a busca da faixa atual. */
  _onMediaKeyChanged() {
    if (this._destroyed || !this._lastTrackId) return

    const title = this._titleLabel?.text ?? ''
    if (!title) return

    this._clearMediaInfo()
    this._lookupVideoInfo(
      title,
      this._artistLabel?.text ?? '',
      this._service?.album ?? '',
      this._service?.activePlayerName ?? '',
      this._service?.url ?? '',
      this._artUrl ?? '',
    )
  }

  /* -------------------------------------------------------------- popover */

  _buildMenu() {
    const { menu, manager } = this.makeMenu(this._button, { width: 380 })
    this._menu = menu
    this._menuManager = manager

    this._headerItem = new PopupMenu.PopupBaseMenuItem({
      reactive: true,
      can_focus: false,
    })
    this._headerItem.connect('activate', () => this._service?.activatePlayer())

    const header = layout({ spacing: 12, x_expand: true })

    this._menuArt = new St.Bin({
      style_class: 'pad2ps-module-art-large',
      style: `width: ${COVER_SMALL}px; height: ${COVER_SMALL}px; border-radius: 16px;`,
      y_align: Clutter.ActorAlign.CENTER,
      clip_to_allocation: true,
    })
    this._menuArtIcon = new St.Icon({
      icon_name: 'audio-x-generic-symbolic',
      icon_size: 48,
      x_align: Clutter.ActorAlign.CENTER,
      y_align: Clutter.ActorAlign.CENTER,
    })
    this._menuArt.set_child(this._menuArtIcon)
    header.add_child(this._menuArt)

    const info = layout({
      vertical: true,
      spacing: 2,
      x_expand: true,
      y_align: Clutter.ActorAlign.CENTER,
    })
    this._popupTitle = makeTextLabel({ heading: true, wrap: true })
    this._popupTitle.x_expand = true
    this._popupArtist = makeTextLabel({ dim: true, ellipsize: true })
    this._popupAlbum = makeTextLabel({ dim: true, ellipsize: true })
    // Obra do TMDB ou vídeo do YouTube (vazio sem chave ou sem match).
    this._popupWork = makeTextLabel({ dim: true, ellipsize: true })

    info.add_child(this._popupTitle)
    info.add_child(this._popupArtist)
    info.add_child(this._popupAlbum)
    info.add_child(this._popupWork)
    header.add_child(info)
    this._headerItem.add_child(header)
    menu.addMenuItem(this._headerItem)

    const progress = layout({ vertical: true, spacing: 2, x_expand: true })
    this._slider = new Slider(0.0)
    this._slider.x_expand = true
    this._slider.connect('drag-begin', () => {
      this._dragging = true
    })
    this._slider.connect('drag-end', () => {
      this._dragging = false
      const duration = this._service?.duration ?? 0
      if (duration > 0)
        this._service?.seekPosition(this._slider.value * duration * 1000)
    })
    progress.add_child(this._slider)

    const times = layout({ x_expand: true })
    this._elapsedLabel = makeTextLabel({ text: '0:00', dim: true })
    this._totalLabel = makeTextLabel({ text: '0:00', dim: true })
    this._totalLabel.x_align = Clutter.ActorAlign.END
    this._totalLabel.x_expand = true
    times.add_child(this._elapsedLabel)
    times.add_child(this._totalLabel)
    progress.add_child(times)

    const progressItem = new PopupMenu.PopupBaseMenuItem({
      reactive: false,
      can_focus: false,
    })
    progressItem.add_child(progress)
    menu.addMenuItem(progressItem)

    const controls = layout({
      x_expand: true,
      style: 'spacing: 6px;',
    })
    controls.set_x_align(Clutter.ActorAlign.CENTER)

    this._shuffleButton = this._controlButton('media-playlist-shuffle-symbolic', () =>
      this._service?.toggleShuffle(),
      18,
    )
    this._prevButtonMenu = this._controlButton('media-skip-backward-symbolic', () =>
      this._service?.sendControl('Previous'),
      20,
    )

    this._menuPlayIcon = new St.Icon({
      icon_name: 'media-playback-start-symbolic',
      icon_size: 20,
      x_align: Clutter.ActorAlign.CENTER,
      y_align: Clutter.ActorAlign.CENTER,
    })
    this._menuPlayButton = new St.Button({
      style_class: 'icon-button',
      child: this._menuPlayIcon,
      reactive: true,
      can_focus: true,
      y_align: Clutter.ActorAlign.CENTER,
    })
    this._menuPlayButton.set_size(34, 34)
    this._menuPlayButton.connect('clicked', () =>
      this._service?.sendControl('PlayPause'),
    )

    this._nextButtonMenu = this._controlButton('media-skip-forward-symbolic', () =>
      this._service?.sendControl('Next'),
      20,
    )
    this._loopButton = this._controlButton('media-playlist-repeat-symbolic', () =>
      this._service?.cycleLoop(),
      18,
    )

    for (const button of [
      this._shuffleButton,
      this._prevButtonMenu,
      this._menuPlayButton,
      this._nextButtonMenu,
      this._loopButton,
    ])
      controls.add_child(button)

    const controlsItem = new PopupMenu.PopupBaseMenuItem({
      reactive: false,
      can_focus: false,
    })
    controlsItem.add_child(controls)
    menu.addMenuItem(controlsItem)

    this._playerSection = new PopupMenu.PopupMenuSection()
    menu.addMenuItem(this._playerSection)
    this._playerSelector = null

    this._emptyItem = new PopupMenu.PopupBaseMenuItem({
      reactive: false,
      can_focus: false,
    })
    const emptyLabel = makeTextLabel({
      text: 'Nenhum player aberto. Abra o Spotify, o YouTube Music, o VLC ou o Rhythmbox.',
      dim: true,
      wrap: true,
    })
    emptyLabel.x_expand = true
    this._emptyItem.add_child(emptyLabel)
    menu.addMenuItem(this._emptyItem)
  }

  _controlButton(iconName, callback, size = 14) {
    const button = new St.Button({
      style_class: 'icon-button',
      child: new St.Icon({ icon_name: iconName, icon_size: size }),
      can_focus: true,
      reactive: true,
      track_hover: true,
      y_align: Clutter.ActorAlign.CENTER,
    })
    button.connect('clicked', () => callback())
    return button
  }

  _refreshPlayerSelector() {
    const players = this._service?.players ?? []
    const active = this._service?.activePlayer

    if (this._playerSelector) {
      this._playerSelector.destroy()
      this._playerSelector = null
    }

    if (players.length > 1) {
      const submenu = new PopupMenu.PopupSubMenuMenuItem('Player', true)
      submenu.icon.icon_name = 'media-playback-start-symbolic'
      for (const player of players) {
        const item = new PopupMenu.PopupMenuItem(player.name, {
          reactive: true,
        })
        if (player.busName === active) item.setOrnament(PopupMenu.Ornament.CHECK)
        item.connect('activate', () => {
          this._service?.selectPlayer(player.busName)
          this._refreshPlayerSelector()
        })
        submenu.menu.addMenuItem(item)
      }
      this._playerSection.addMenuItem(submenu)
      this._playerSelector = submenu
    }
  }

  /* ------------------------------------------------------------- estado */

  _onPlayback(isPlaying, title, artist, artUrl, duration, hasPlayer) {
    this._button.visible = hasPlayer
    this._emptyItem.visible = !hasPlayer

    if (!hasPlayer) {
      if (this._menu) this._menu.close()
      this._lastTrackId = ''
      this._clearLyrics()
      this._setLyricsMode(false)
      this._progress.reset()
      this._clearMediaInfo()
      return
    }

    const trackId = `${title}|${artist}`
    const trackChanged = trackId !== this._lastTrackId
    if (trackChanged) {
      this._lastTrackId = trackId
      this._clearLyrics()
      this._setLyricsMode(false)
      this._progress.reset()
      this._clearMediaInfo()
      this._fetchLyrics(title, artist, duration)
      this._lookupVideoInfo(
        title,
        artist,
        this._service?.album ?? '',
        this._service?.activePlayerName ?? '',
        this._service?.url ?? '',
        artUrl,
      )
    }

    this._titleLabel.text = title || 'Sem título'
    this._artistLabel.text = artist || 'Artista desconhecido'
    this._popupTitle.text = title || 'Sem título'
    this._popupArtist.text = artist || 'Artista desconhecido'
    this._popupAlbum.text = this._service?.album ?? ''
    this._miniTitle.text = title || 'Sem título'

    const playIcon = isPlaying
      ? 'media-playback-pause-symbolic'
      : 'media-playback-start-symbolic'
    this._playIcon.icon_name = playIcon
    this._menuPlayIcon.icon_name = playIcon

    this._totalLabel.text = formatDuration(duration)

    this._shuffleButton.visible = Boolean(this._service?.canShuffle)
    this._loopButton.visible = Boolean(this._service?.canLoop)
    this._updateShuffleState()

    if (!isPlaying) this._setLyricsMode(false)
    else this._ensureProgressTicker()

    if (artUrl !== this._artUrl) this._loadArtwork(artUrl)
  }

  _updateShuffleState() {
    setIconButtonActive(this._shuffleButton, Boolean(this._service?.isShuffle))
  }

  _onPosition(positionMs) {
    this._updateProgress(positionMs)
  }

  /**
   * O MPRIS entrega a posição em saltos (uma consulta a cada ~250 ms, com o
   * atraso do D-Bus). Um tique curto lê o relógio interpolado do serviço, então
   * o anel avança 5 vezes por segundo e acompanha o tempo real da faixa.
   */
  _ensureProgressTicker() {
    if (this._progressTickId || this._destroyed) return
    this._progressTickId = this.runOnce(PROGRESS_TICK_MS, () => this._tickProgress())
  }

  _tickProgress() {
    this._progressTickId = 0
    if (this._destroyed || !this._service?.isPlaying) return

    this._updateProgress(this._service.positionMs)
    this._ensureProgressTicker()
  }

  _updateProgress(positionMs) {
    const duration = this._service?.duration ?? 0
    if (duration <= 0) return

    const durationMs = duration * 1000
    const ratio = Math.max(0, Math.min(1, positionMs / durationMs))
    const shown = durationMs - positionMs <= PROGRESS_END_TOLERANCE_MS ? 1 : ratio

    if (!this._dragging) {
      this._slider.value = shown
      this._elapsedLabel.text = formatDuration(positionMs / 1000)
      this._totalLabel.text = formatDuration(duration)
    }

    this._progress?.setProgress(shown)
    this._syncLyrics(positionMs)
  }

  /* -------------------------------------------------------------- letras */

  _onLyricsSettingChanged() {
    if (!this._settings.get_boolean('music-show-lyrics')) {
      this._clearLyrics()
      this._setLyricsMode(false)
      return
    }

    if (this._lastTrackId)
      this._fetchLyrics(
        this._titleLabel.text,
        this._artistLabel.text,
        this._service?.duration ?? 0,
      )
  }

  _clearLyrics() {
    this._lyricsLines = []
    this._lyricsSynced = false
    this._lyricIndex = -1

    this._clearLyricTimers()
    if (this._lyricLabel) {
      this._lyricLabel.remove_all_transitions()
      this._lyricLabel.text = ''
      this._lyricLabel.translation_x = 0
    }
  }

  async _fetchLyrics(title, artist, duration) {
    if (!this._lyrics || !this._settings.get_boolean('music-show-lyrics')) return
    if (!title) return

    const trackId = `${title}|${artist}`
    const result = await this.attempt(() =>
      this._lyrics.getLyrics(title, artist, duration, this._service?.album ?? ''),
    )

    if (!result.ok || !result.value || this._lastTrackId !== trackId) return

    this._lyricsLines = result.value.lines
    this._lyricsSynced = Boolean(result.value.synced)
    this._lyricIndex = -1
    this._syncLyrics(this._service?.positionMs ?? 0)
  }

  _syncLyrics(positionMs) {
    if (!this._lyricsSynced || this._lyricsLines.length === 0) return

    let index = -1
    for (let i = this._lyricsLines.length - 1; i >= 0; i--) {
      if (positionMs >= this._lyricsLines[i].time) {
        index = i
        break
      }
    }
    if (index < 0) return

    if (!this._lyricsVisible) this._setLyricsMode(true)

    if (index !== this._lyricIndex) {
      this._lyricIndex = index
      this._setLyricText(this._lyricsLines[index].text)
    }
  }

  _setLyricText(text) {
    if (!this._lyricLabel || this._lyricLabel.text === text) return

    this._stopLyricMarquee()
    this._lyricLabel.text = text
    this._lyricLabel.opacity = 0
    this._lyricLabel.ease({
      opacity: 255,
      duration: 180,
      mode: Clutter.AnimationMode.EASE_OUT_QUAD,
    })
    this._queueLyricLayout()
  }

  /* ------------------------------------------------ a letra passando de lado */

  _clearLyricTimers() {
    if (this._lyricLayoutId) {
      GLib.source_remove(this._lyricLayoutId)
      this._lyricLayoutId = 0
    }
    if (this._lyricMarqueeId) {
      GLib.source_remove(this._lyricMarqueeId)
      this._lyricMarqueeId = 0
    }
  }

  _stopLyricMarquee() {
    if (this._lyricMarqueeId) {
      GLib.source_remove(this._lyricMarqueeId)
      this._lyricMarqueeId = 0
    }
    if (!this._lyricLabel) return

    this._lyricLabel.remove_all_transitions()
    this._lyricLabel.translation_x = 0
  }

  /** Mede só depois que o texto novo e a pílula já foram alocados. */
  _queueLyricLayout() {
    if (this._lyricLayoutId) GLib.source_remove(this._lyricLayoutId)

    this._lyricLayoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
      this._lyricLayoutId = 0
      this._layoutLyric()
      return GLib.SOURCE_REMOVE
    })
  }

  _layoutLyric() {
    if (this._destroyed || !this._lyricLabel || !this._lyricClip) return

    this._stopLyricMarquee()

    const text = this._lyricLabel.text
    const width = this._lyricClip.width
    if (!text || width <= 0) return

    const [, natural] = this._lyricLabel.get_preferred_width(-1)
    const overflow = Math.ceil(natural) - Math.floor(width)

    if (overflow <= 2) {
      // Frase curta: fica parada e centralizada na pílula.
      this._lyricLabel.translation_x = Math.max(
        0,
        Math.round((width - natural) / 2),
      )
      return
    }

    const duration = Math.max(
      MARQUEE_MIN_DURATION_MS,
      Math.round(overflow * MARQUEE_MS_PER_PX),
    )

    this._lyricMarqueeId = GLib.timeout_add(
      GLib.PRIORITY_DEFAULT,
      LYRIC_ENTER_DELAY_MS,
      () => {
        this._lyricMarqueeId = 0
        this._scrollLyric(overflow, duration, true)
        return GLib.SOURCE_REMOVE
      },
    )
  }

  /** Vai até o fim da frase, espera, volta ao começo e repete enquanto durar. */
  _scrollLyric(overflow, duration, forward) {
    if (this._destroyed || !this._lyricLabel) return

    this._lyricLabel.ease({
      translation_x: forward ? -overflow : 0,
      duration,
      mode: Clutter.AnimationMode.EASE_IN_OUT_SINE,
    })

    this._lyricMarqueeId = GLib.timeout_add(
      GLib.PRIORITY_DEFAULT,
      duration + MARQUEE_PAUSE_MS,
      () => {
        this._lyricMarqueeId = 0
        this._scrollLyric(overflow, duration, !forward)
        return GLib.SOURCE_REMOVE
      },
    )
  }

  /** Troca título+artista por título+letra, sem mexer no tamanho da pílula. */
  _setLyricsMode(enabled) {
    if (this._lyricsVisible === enabled) return
    this._lyricsVisible = enabled

    const shown = enabled ? this._lyricsBox : this._infoBox
    const hidden = enabled ? this._infoBox : this._lyricsBox
    if (!shown || !hidden) return

    if (enabled) this._miniTitle.text = this._titleLabel.text
    shown.visible = true
    hidden.visible = false

    if (enabled) {
      const colors = this._colors
      this._lyricLabel.set_style(colors ? `color: ${colors.lyric};` : '')
      // A janela de recorte só tem largura depois de visível.
      this._queueLyricLayout()
    } else {
      this._stopLyricMarquee()
    }
  }
}
