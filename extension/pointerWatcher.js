/*
 * Monitor de posição do ponteiro para a barra (substitui o módulo
 * ui/pointerWatcher.js, removido do GNOME Shell na versão 51).
 *
 * A API é a mesma que o intellihide.js espera: getPointerWatcher().addWatch() e
 * ._removeWatch(), síncronos. O sinal position-invalidated do Meta.CursorTracker
 * é usado quando existe; se não existir, cai num timer de 100 ms.
 */

import GLib from 'gi://GLib'

let watcher

class CursorPointerWatcher {
  constructor() {
    this._watches = new Map()
    this._nextId = 0
    this._tracker = global.backend.get_cursor_tracker()
    this._signalId = 0
    this._timerId = 0
    this._running = false
  }

  _start() {
    if (this._running)
      return

    this._running = true

    try {
      this._signalId = this._tracker.connect('position-invalidated', () =>
        this._dispatch(),
      )
    } catch (e) {
      this._signalId = 0
    }

    if (!this._signalId)
      this._timerId = GLib.timeout_add(
        GLib.PRIORITY_DEFAULT,
        100,
        () => {
          this._dispatch()
          return GLib.SOURCE_CONTINUE
        },
      )
  }

  _stop() {
    this._running = false

    if (this._signalId) {
      try {
        this._tracker.disconnect(this._signalId)
      } catch (e) {
        /* o tracker pode ter ido embora com a sessão */
      }
      this._signalId = 0
    }

    if (this._timerId) {
      GLib.Source.remove(this._timerId)
      this._timerId = 0
    }
  }

  _dispatch() {
    const now = Date.now()

    for (const watch of this._watches.values()) {
      if (now - watch.last < watch.delay)
        continue

      const [position] = this._tracker.get_pointer()
      watch.last = now
      watch.callback(position.x, position.y)
    }
  }

  addWatch(delay, callback) {
    const id = ++this._nextId
    this._watches.set(id, { delay, callback, last: Date.now() })
    this._start()
    return id
  }

  _removeWatch(id) {
    this._watches.delete(id)

    if (!this._watches.size)
      this._stop()
  }
}

export function getPointerWatcher() {
  if (!watcher)
    watcher = new CursorPointerWatcher()
  return watcher
}
