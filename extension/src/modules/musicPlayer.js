/*
 * Pad2PS Dock (Beta) — Módulo 1: player de música (MPRIS).
 *
 * A pílula da barra e o popover usam só widgets e classes nativas do Shell:
 * St.Button com `.panel-button`, ícones `-symbolic` com `.system-status-icon`,
 * botões internos com `.icon-button` e um PopupMenu.PopupMenu normal. O serviço
 * MPRIS vem do Dhruva (ver musicPlayerService.js).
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
import { http } from './httpClient.js'
import { MusicPlayerService } from './musicPlayerService.js'

const COVER_SMALL = 28
const COVER_LARGE = 140

export class MusicPlayerModule extends BaseModule {
  static get moduleId() {
    return 'music'
  }

  enable() {
    this._service = new MusicPlayerService()
    this._artUrl = ''
    this._artCache = new Map()
    this._dragging = false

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
    this._applyInlineButtons()
    this._settings.connectObject(
      'changed::music-show-inline-buttons',
      () => this._applyInlineButtons(),
      'changed::music-title-width',
      () => this._applyTitleWidth(),
      this,
    )
  }

  destroy() {
    this._service?.disconnectObject(this)
    this._service?.destroy()
    this._service = null
    this._settings.disconnectObject(this)
    super.destroy()
  }

  /* ---------------------------------------------------------------- barra */

  _buildPill() {
    const box = this.makePanelBox({ spacing: 6 })

    this._artSmall = new St.Icon({
      icon_name: 'audio-x-generic-symbolic',
      icon_size: COVER_SMALL,
      style_class: 'pad2ps-module-art-small',
      y_align: Clutter.ActorAlign.CENTER,
    })
    box.add_child(this._artSmall)

    this._titleLabel = this.makePanelLabel('', {
      maxWidth: this._settings.get_int('music-title-width'),
    })
    box.add_child(this._titleLabel)

    this._pillControls = layout({
      spacing: 0,
      y_align: Clutter.ActorAlign.CENTER,
    })
    this._pillPrev = this._controlButton('media-skip-backward-symbolic', () =>
      this._service?.sendControl('Previous'),
    )
    this._pillPlay = this._controlButton('media-playback-start-symbolic', () =>
      this._service?.sendControl('PlayPause'),
    )
    this._pillNext = this._controlButton('media-skip-forward-symbolic', () =>
      this._service?.sendControl('Next'),
    )
    this._pillControls.add_child(this._pillPrev)
    this._pillControls.add_child(this._pillPlay)
    this._pillControls.add_child(this._pillNext)
    box.add_child(this._pillControls)

    this._button = this.makePanelButton(box)
    this._button.connect('clicked', () => this._menu.toggle())
  }

  _controlButton(iconName, callback, size = 14) {
    const button = new St.Button({
      style_class: 'icon-button',
      child: this.makeIcon(iconName, { size }),
      can_focus: true,
      reactive: true,
      track_hover: true,
      y_align: Clutter.ActorAlign.CENTER,
    })
    button.connect('clicked', () => callback())
    return button
  }

  _applyInlineButtons() {
    this._pillControls.visible =
      this._settings.get_boolean('music-show-inline-buttons')
  }

  _applyTitleWidth() {
    const width = this._settings.get_int('music-title-width')
    this._titleLabel.set_style(`max-width: ${width}px;`)
  }

  /* -------------------------------------------------------------- popover */

  _buildMenu() {
    const { menu, manager } = this.makeMenu(this._button, { width: 340 })
    this._menu = menu
    this._menuManager = manager

    this._headerItem = new PopupMenu.PopupBaseMenuItem({
      reactive: true,
      can_focus: false,
    })
    this._headerItem.connect('activate', () => this._service?.activatePlayer())

    const header = layout({ spacing: 12, x_expand: true })
    this._artLarge = new St.Icon({
      icon_name: 'audio-x-generic-symbolic',
      icon_size: COVER_LARGE,
      style_class: 'pad2ps-module-art-large',
    })
    header.add_child(this._artLarge)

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

    info.add_child(this._popupTitle)
    info.add_child(this._popupArtist)
    info.add_child(this._popupAlbum)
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
      if (duration > 0) this._service?.seekPosition(this._slider.value * duration * 1000)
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
    this._prevButton = this._controlButton('media-skip-backward-symbolic', () =>
      this._service?.sendControl('Previous'),
      20,
    )
    this._playButton = this._controlButton('media-playback-start-symbolic', () =>
      this._service?.sendControl('PlayPause'),
      24,
    )
    this._nextButton = this._controlButton('media-skip-forward-symbolic', () =>
      this._service?.sendControl('Next'),
      20,
    )
    this._loopButton = this._controlButton('media-playlist-repeat-symbolic', () =>
      this._service?.cycleLoop(),
      18,
    )

    for (const button of [
      this._shuffleButton,
      this._prevButton,
      this._playButton,
      this._nextButton,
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
      this._menu.close()
      return
    }

    this._titleLabel.text = title || 'Sem título'
    this._popupTitle.text = title || 'Sem título'
    this._popupArtist.text = artist || 'Artista desconhecido'
    this._popupAlbum.text = this._service?.album ?? ''

    const playIcon = isPlaying
      ? 'media-playback-pause-symbolic'
      : 'media-playback-start-symbolic'
    this._pillPlay.child.icon_name = playIcon
    this._playButton.child.icon_name = playIcon

    this._totalLabel.text = formatDuration(duration)

    this._shuffleButton.visible = Boolean(this._service?.canShuffle)
    this._loopButton.visible = Boolean(this._service?.canLoop)
    this._updateShuffleState()

    if (artUrl !== this._artUrl) {
      this._artUrl = artUrl
      this._loadArtwork(artUrl)
    }
  }

  _updateShuffleState() {
    setIconButtonActive(this._shuffleButton, Boolean(this._service?.isShuffle))
  }

  _onPosition(positionMs) {
    const duration = this._service?.duration ?? 0
    if (duration > 0) {
      if (!this._dragging) this._slider.value = Math.min(1, positionMs / (duration * 1000))
      this._elapsedLabel.text = formatDuration(positionMs / 1000)
      this._totalLabel.text = formatDuration(duration)
    }
  }

  /* ---------------------------------------------------------------- capa */

  async _loadArtwork(artUrl) {
    if (!artUrl) {
      this._setArtIcon(null, 'audio-x-generic-symbolic')
      return
    }

    if (this._artCache.has(artUrl)) {
      this._setArtIcon(this._artCache.get(artUrl), null)
      return
    }

    if (artUrl.startsWith('file://')) {
      const gicon = Gio.icon_new_for_string(artUrl)
      this._artCache.set(artUrl, gicon)
      this._setArtIcon(gicon, null)
      return
    }

    const result = await this.attempt(() => http.fetchImage(artUrl, 3600))
    if (!result.ok || this._artUrl !== artUrl) return

    const bytes = new GLib.Bytes(result.value)
    const gicon = new Gio.BytesIcon({ bytes })
    this._artCache.set(artUrl, gicon)
    this._setArtIcon(gicon, null)
  }

  _setArtIcon(gicon, fallbackIconName) {
    for (const icon of [this._artSmall, this._artLarge]) {
      if (gicon) {
        icon.gicon = gicon
        icon.icon_name = null
      } else {
        icon.gicon = null
        icon.icon_name = fallbackIconName
      }
    }
  }
}
