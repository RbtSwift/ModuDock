/*
 * Pad2PS Dock (Beta Zorin) — Módulo 6: cotações e cripto.
 *
 * AwesomeAPI para pares de moeda (sem chave), CoinGecko para cripto (opcional
 * com Demo API Key) e Alpha Vantage para ações (chave opcional). As cores de
 * alta/baixa usam os tons semânticos do Adwaita; todo o resto é nativo.
 */

import Clutter from 'gi://Clutter'
import St from 'gi://St'

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

import { BaseModule, makeTextLabel,
  layout,
} from './baseModule.js'
import { formatError, http, queryString } from './httpClient.js'

const UP_COLOR = '#26a269'
const DOWN_COLOR = '#c01c28'

const CRYPTO_IDS = {
  BTC: 'bitcoin',
  ETH: 'ethereum',
  SOL: 'solana',
  ADA: 'cardano',
  DOGE: 'dogecoin',
  LTC: 'litecoin',
  XRP: 'ripple',
  BNB: 'binancecoin',
}

function formatMoney(value, digits = 2) {
  if (!Number.isFinite(value)) return '—'
  return value.toLocaleString('pt-BR', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
}

export class FinanceModule extends BaseModule {
  static get moduleId() {
    return 'finance'
  }

  enable() {
    this._rows = []
    this._tickerIndex = 0

    this._buildButton()
    this._buildMenu()
    this.attachButton(this._button)

    this._restartTimer()
    this._settings.connectObject(
      'changed::finance-refresh-minutes',
      () => this._restartTimer(),
      'changed::finance-assets',
      () => this._refresh(),
      this,
    )
  }

  _restartTimer() {
    this.stopTimers()
    const minutes = this._settings.get_int('finance-refresh-minutes')
    this.runInterval(minutes * 60, () => this._refresh())
  }

  /* --------------------------------------------------------------- barra */

  _buildButton() {
    const box = this.makePanelBox({ spacing: 6 })
    this._tickerLabel = makeTextLabel({ text: '—' })
    box.add_child(this._tickerLabel)

    this._button = this.makePanelButton(box)
    this._button.connect('clicked', () => this._menu.toggle())
  }

  _buildMenu() {
    const { menu, manager } = this.makeMenu(this._button, { width: 360 })
    this._menu = menu
    this._menuManager = manager

    this._tableBox = layout({ vertical: true, x_expand: true, spacing: 4 })
    const tableItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    tableItem.add_child(this._tableBox)
    menu.addMenuItem(tableItem)

    this._statusBox = layout({ x_expand: true })
    const statusItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, can_focus: false })
    statusItem.add_child(this._statusBox)
    menu.addMenuItem(statusItem)

    const refreshItem = new PopupMenu.PopupImageMenuItem('Atualizar agora', 'view-refresh-symbolic')
    refreshItem.connect('activate', () => this._refresh())
    menu.addMenuItem(refreshItem)

    this._renderStatus('Carregando…')
  }

  _renderStatus(message, iconName = null) {
    this._statusBox.destroy_all_children()
    if (iconName) this._statusBox.add_child(this.makeIcon(iconName, { size: 16 }))
    this._statusBox.add_child(makeTextLabel({ text: message, dim: true, wrap: true }))
  }

  /* -------------------------------------------------------------- dados */

  get _assets() {
    const list = this._settings.get_strv('finance-assets')
    return list.length > 0 ? list : ['USD-BRL', 'EUR-BRL', 'BTC-USD']
  }

  async _refresh() {
    const assets = this._assets
    const currencyPairs = assets.filter((asset) => /^[A-Z]{3}-[A-Z]{3}$/.test(asset) && !CRYPTO_IDS[asset.split('-')[0]])
    const cryptoPairs = assets.filter((asset) => CRYPTO_IDS[asset.split('-')[0]])

    this._renderStatus('Atualizando…')

    const rows = []

    if (currencyPairs.length > 0) {
      const result = await this.attempt(() =>
        http.fetchJson(`https://economia.awesomeapi.com.br/last/${currencyPairs.join(',')}`, {
          ttl: 120,
        }),
      )

      if (result.ok) {
        for (const [key, value] of Object.entries(result.value ?? {})) {
          rows.push({
            label: key.replace('BRL', '/BRL'),
            value: formatMoney(Number(value.bid), 3),
            change: Number(value.pctChange),
            high: formatMoney(Number(value.high), 3),
            low: formatMoney(Number(value.low), 3),
          })
        }
      } else {
        this._renderStatus(`Erro nas moedas: ${formatError(result.error)}`, 'dialog-error-symbolic')
      }
    }

    if (cryptoPairs.length > 0) {
      const ids = cryptoPairs.map((asset) => CRYPTO_IDS[asset.split('-')[0]]).join(',')
      const headers = {}
      const key = this._settings.get_string('finance-coingecko-key')
      if (key) headers['x-cg-demo-api-key'] = key

      const result = await this.attempt(() =>
        http.fetchJson(
          `https://api.coingecko.com/api/v3/simple/price${queryString({
            ids,
            vs_currencies: 'usd',
            include_24hr_change: 'true',
          })}`,
          { headers, ttl: 180 },
        ),
      )

      if (result.ok) {
        for (const asset of cryptoPairs) {
          const id = CRYPTO_IDS[asset.split('-')[0]]
          const entry = result.value?.[id]
          if (!entry) continue
          rows.push({
            label: asset.replace('-USD', '/USD'),
            value: `$ ${formatMoney(entry.usd, 2)}`,
            change: Number(entry.usd_24h_change),
            high: '—',
            low: '—',
          })
        }
      } else {
        this._renderStatus(`Erro nas cripto: ${formatError(result.error)}`, 'dialog-error-symbolic')
      }
    }

    if (rows.length === 0 && this._tickerLabel.text === '—')
      this._renderStatus('Sem dados. Confira os pares em Preferências → Módulos Extras → Cotações.', 'dialog-warning-symbolic')
    else this._renderStatus(`Atualizado · ${new Date().toLocaleTimeString('pt-BR')}`)

    this._rows = rows
    this._render()
  }

  _render() {
    if (this._rows.length === 0) return

    const ticker = this._rows[this._tickerIndex % this._rows.length]
    this._tickerIndex++
    const arrow = ticker.change >= 0 ? '▲' : '▼'
    this._tickerLabel.text = `${ticker.label} ${ticker.value} ${arrow}`

    this._tableBox.destroy_all_children()
    for (const row of this._rows) this._tableBox.add_child(this._buildRow(row))
  }

  _buildRow(row) {
    const box = layout({ x_expand: true, spacing: 8 })

    box.add_child(makeTextLabel({ text: row.label }))

    const valueLabel = makeTextLabel({ text: row.value })
    valueLabel.x_expand = true
    box.add_child(valueLabel)

    const change = Number.isFinite(row.change) ? row.change : 0
    const changeLabel = makeTextLabel({
      text: `${change >= 0 ? '+' : ''}${change.toFixed(2)}%`,
    })
    changeLabel.set_style(`color: ${change >= 0 ? UP_COLOR : DOWN_COLOR};`)
    box.add_child(changeLabel)

    const rangeLabel = makeTextLabel({ text: `${row.low} – ${row.high}`, dim: true })
    rangeLabel.x_align = Clutter.ActorAlign.END
    box.add_child(rangeLabel)

    return box
  }

  onMenuOpen() {
    if (this._rows.length === 0) this._refresh()
  }
}
