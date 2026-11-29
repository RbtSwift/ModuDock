/*
 * Pad2PS Dock (Beta Zorin) — Módulo 12: leitura de RSS 2.0, RSS 1.0 (RDF), Atom e
 * FeedBurner.
 *
 * Duas bases maduras, ambas GPL-3.0-or-later (compatíveis com a licença deste
 * projeto), forneceram a arquitetura:
 *
 *  - gnome-shell-extension-rss-feed, de todevelopers
 *    (https://github.com/todevelopers/gnome-shell-extension-rss-feed):
 *    escolher o parser pelo elemento raiz em vez de tentar uma regex única,
 *    decodificar o corpo pelo charset que os bytes realmente têm, dizer o
 *    motivo de uma falha de leitura e ler/escrever OPML.
 *  - gfeeds (https://gitlab.gnome.org/World/gfeeds): descobrir o feed a partir
 *    do HTML do site quando o endereço informado é uma página, e normalizar o
 *    artigo em título, link, data e resumo.
 *
 * O parser XML é o tXml (MIT, ver rssXml.js).
 */

import GLib from 'gi://GLib'

import { parse } from './rssXml.js'

const VOID_TAGS = ['img', 'br', 'hr']
const SUMMARY_LIMIT = 300

/** Falha de leitura de um feed, com mensagem já pronta para o popover. */
export class FeedParseError extends Error {
  constructor(message) {
    super(message)
    this.name = 'FeedParseError'
  }
}

/* ------------------------------------------------------------ utilidades */

const isNode = (value) => typeof value === 'object' && value !== null
const childrenOf = (node) => node.children.filter(isNode)
const rawText = (node) => node.children.filter((child) => typeof child === 'string').join('').trim()
/** Nome sem prefixo de namespace: `dc:date` e `content:encoded` contam como `date` e `encoded`. */
const localName = (node) => node.tagName.toLowerCase().replace(/^[^:]*:/, '')
const firstChild = (node, name) => childrenOf(node).find((child) => localName(child) === name) ?? null

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’',
  ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', copy: '©',
  reg: '®', trade: '™', deg: '°', middot: '·', euro: '€',
  pound: '£', times: '×', divide: '÷', bull: '•',
}

export function decodeEntities(value) {
  return String(value ?? '').replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]{1,31});/g, (match, entity) => {
    if (entity[0] === '#') {
      const hex = entity[1] === 'x' || entity[1] === 'X'
      const code = parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10)
      if (!Number.isNaN(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code)
        } catch {
          return match
        }
      }
      return match
    }

    return NAMED_ENTITIES[entity.toLowerCase()] ?? match
  })
}

// Uma tag começa logo depois do `<`, então "5 < 6 e 7 > 3" continua texto.
const TAG = /<[a-zA-Z/!][^<>]*>/g
// As palavras dos dois lados de uma quebra de linha não podem se juntar.
const BREAK = /<(?:br|\/(?:p|div|li|h[1-6]|tr|td|blockquote|figure))\b[^<>]*>/gi

const stripTags = (text) => String(text ?? '').replace(BREAK, ' ').replace(TAG, '')
const collapse = (text) => String(text).replace(/\s+/g, ' ').trim()

/** Título: marcação real sai antes da decodificação, para `Vec<u8>` sobreviver. */
export function plainTitle(raw) {
  return collapse(decodeEntities(stripTags(raw)))
}

/** Resumo: o HTML costuma vir escapado, então decodificar e só então remover as tags. */
export function plainSummary(raw) {
  const text = collapse(stripTags(decodeEntities(stripTags(raw))))
  return text.length > SUMMARY_LIMIT ? `${text.slice(0, SUMMARY_LIMIT).trimEnd()}…` : text
}

/** Data de feed (RFC 822 ou ISO 8601) em milissegundos; 0 quando não dá para ler. */
export function parseDate(value) {
  if (!value) return 0
  const normalized = String(value).trim().replace(/\bUT\b/, 'GMT').replace(/\s+/g, ' ')
  const time = Date.parse(normalized)
  return Number.isNaN(time) ? 0 : time
}

export function normalizeUrl(value) {
  const text = String(value ?? '').trim()
  if (!text) return ''
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`
}

export function resolveUrl(base, href) {
  const value = String(href ?? '').trim()
  if (!value) return ''
  if (!base) return normalizeUrl(value)
  try {
    return GLib.Uri.resolve_relative(base, value, GLib.UriFlags.NONE)
  } catch {
    return value
  }
}

export function hostOf(url) {
  try {
    return GLib.Uri.parse(url, GLib.UriFlags.NONE).get_host() ?? url
  } catch {
    return url
  }
}

/* ---------------------------------------------------------- corpo/charset */

function sniffEncoding(bytes) {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 300))
  return head.match(/encoding=["']([^"']+)["']/i)?.[1] ?? null
}

/**
 * Decodifica o corpo do feed.
 *
 * O cabeçalho diz utf-8 em quase todo feed, mas há servidores que servem
 * latin-1 com o cabeçalho errado: o cabeçalho só vale enquanto os bytes
 * concordam com ele, e aí a declaração do próprio XML decide.
 */
export function decodeFeedBytes(bytes, contentType = '') {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? [])
  let encoding = String(contentType).match(/charset=["']?([^\s;"']+)/i)?.[1] ?? 'utf-8'

  if (/^utf-?8$/i.test(encoding)) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(data).replace(/^\uFEFF/, '')
    } catch {
      encoding = sniffEncoding(data) ?? 'utf-8'
    }
  }

  // Um rótulo desconhecido é quase sempre um erro de digitação num feed utf-8.
  try {
    return new TextDecoder(encoding).decode(data).replace(/^\uFEFF/, '')
  } catch {
    return new TextDecoder().decode(data).replace(/^\uFEFF/, '')
  }
}

/* -------------------------------------------------------------- parser XML */

/**
 * O XML dos feeds é cheio de `&` solto e de tags vazias sem fechamento, o que
 * derruba qualquer parser estrito. Escapar o `&` que não é entidade e remover
 * os caracteres de controle resolve a maior parte dos casos.
 */
function sanitizeXml(text) {
  return String(text ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&(?!(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]{1,31});)/g, '&amp;')
}

function parseXml(text) {
  const clean = sanitizeXml(text)
  try {
    return parse(clean, { selfClosingTags: [] })
  } catch {
    return parse(clean, { selfClosingTags: VOID_TAGS })
  }
}

/** Por que um corpo que não gerou itens não pode ser lido. */
export function describeParseFailure(xml) {
  const text = String(xml ?? '').trim()

  if (!text) return 'Resposta vazia do servidor'
  if (/^(<!doctype html|<html)/i.test(text)) return 'O endereço devolveu uma página, não um feed'

  try {
    parseXml(text)
  } catch {
    return 'XML malformado'
  }

  return 'Não é um feed RSS/Atom'
}

/* ------------------------------------------------------------ metadados */

function readFeedMeta(nodes, { atom, baseUrl }) {
  const meta = { title: '', link: '', description: '' }

  for (const node of nodes) {
    switch (localName(node)) {
    case 'title':
      if (!meta.title) meta.title = plainTitle(rawText(node))
      break
    case 'link':
      if (atom) {
        const rel = node.attributes?.rel ?? 'alternate'
        if (rel === 'alternate') meta.link ||= resolveUrl(baseUrl, node.attributes?.href)
      } else if (!meta.link) {
        meta.link = resolveUrl(baseUrl, rawText(node))
      }
      break
    case 'description':
    case 'subtitle':
      if (!meta.description) meta.description = plainSummary(rawText(node))
      break
    default:
      break
    }
  }

  return meta
}

function readItem(node, { atom, baseUrl }) {
  const item = { title: '', link: '', summary: '', date: '', updated: '', guid: '' }

  for (const child of childrenOf(node)) {
    switch (localName(child)) {
    case 'title':
      if (!item.title) item.title = plainTitle(rawText(child))
      break
    case 'link':
      if (atom) {
        // O artigo é o link alternate; comments e enclosures só servem de reserva.
        const rel = child.attributes?.rel ?? 'alternate'
        if (rel === 'alternate' || !item.link)
          item.link = resolveUrl(baseUrl, child.attributes?.href)
      } else if (!item.link) {
        item.link = resolveUrl(baseUrl, rawText(child))
      }
      break
    case 'description':
    case 'summary':
    case 'encoded':
      if (!item.summary) item.summary = plainSummary(rawText(child))
      break
    case 'content':
      if (!item.summary) item.summary = plainSummary(rawText(child))
      break
    case 'pubdate':
    case 'published':
    case 'date':
      if (!item.date) item.date = rawText(child)
      break
    case 'updated':
      if (!item.updated) item.updated = rawText(child)
      break
    case 'guid':
    case 'id':
      if (!item.guid) item.guid = rawText(child)
      break
    default:
      break
    }
  }

  // published é opcional no Atom; updated é a data que toda entrada tem.
  const date = item.date || item.updated

  // Um guid que é URL também serve de endereço do artigo.
  if (!item.link && /^https?:\/\//i.test(item.guid)) item.link = item.guid

  if (!item.link && !item.title) return null

  return {
    // O id é o mesmo da versão anterior do módulo (SHA1 do link, ou do título),
    // para que o estado de leitura já salvo continue valendo.
    id: GLib.compute_checksum_for_string(GLib.ChecksumType.SHA1, item.link || item.title, -1),
    title: item.title || item.link,
    link: item.link,
    summary: item.summary,
    date,
    ts: parseDate(date),
  }
}

/**
 * Lê um feed e devolve `{ title, link, description, items }`.
 * Lança FeedParseError quando o corpo não é um feed legível.
 */
export function parseFeed(xml, sourceUrl = '') {
  if (!String(xml ?? '').trim()) throw new FeedParseError('Resposta vazia do servidor')

  let nodes
  try {
    nodes = parseXml(xml)
  } catch {
    throw new FeedParseError(describeParseFailure(xml))
  }

  const root = nodes.find((node) => isNode(node) && node.tagName[0] !== '?')
  if (!root) throw new FeedParseError('Conteúdo não é um feed')

  const kids = childrenOf(root)
  const rootName = localName(root)

  let metaNodes = []
  let itemNodes = []
  let atom = false

  if (rootName === 'rdf') {
    // RSS 1.0: o canal e os itens são irmãos dentro de rdf:RDF.
    const channel = kids.find((node) => localName(node) === 'channel')
    metaNodes = channel ? childrenOf(channel) : []
    itemNodes = kids.filter((node) => localName(node) === 'item')
  } else if (rootName === 'feed') {
    metaNodes = kids
    itemNodes = kids.filter((node) => localName(node) === 'entry')
    atom = true
  } else {
    // RSS 2.0 (inclusive FeedBurner): tudo fica dentro do primeiro <channel>.
    const channel = kids.find((node) => localName(node) === 'channel')
    if (!channel) throw new FeedParseError('Não é um feed RSS/Atom')
    metaNodes = childrenOf(channel)
    itemNodes = metaNodes.filter((node) => localName(node) === 'item')
  }

  const meta = readFeedMeta(metaNodes, { atom, baseUrl: sourceUrl })
  const items = []

  for (const node of itemNodes) {
    const item = readItem(node, { atom, baseUrl: sourceUrl })
    if (item) items.push(item)
  }

  return {
    title: meta.title || hostOf(sourceUrl) || sourceUrl,
    link: meta.link,
    description: meta.description,
    items,
  }
}

/* --------------------------------------------------------- descoberta */

/**
 * Endereço do feed anunciado por uma página HTML
 * (`<link rel="alternate" type="application/rss+xml" href="…">`).
 */
export function discoverFeedUrl(html, baseUrl = '') {
  const tags = String(html ?? '').match(/<link\b[^>]*>/gi) ?? []

  for (const tag of tags) {
    if (!/rel=["']?alternate/i.test(tag)) continue
    if (!/type=["']?application\/(?:rss|atom)\+xml/i.test(tag)) continue

    const href = tag.match(/href=["']([^"']+)["']/i)?.[1]
    if (href) return resolveUrl(baseUrl, href)
  }

  return ''
}

/* ----------------------------------------------------------------- OPML */

function attribute(attributes, name) {
  const lower = name.toLowerCase()
  for (const key of Object.keys(attributes ?? {})) {
    if (key.toLowerCase() === lower) return attributes[key]
  }
  return undefined
}

function outlineTitle(node) {
  return String(attribute(node.attributes, 'text') ?? attribute(node.attributes, 'title') ?? '').trim()
}

function collectOutlines(node, folder, feeds, seen) {
  const url = attribute(node.attributes, 'xmlUrl')

  if (url) {
    const normalized = normalizeUrl(url)
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized)
      feeds.push({ url: normalized, title: outlineTitle(node), folder })
    }
  }

  for (const child of node.children) {
    if (isNode(child) && localName(child) === 'outline')
      collectOutlines(child, folder, feeds, seen)
  }
}

/** Lê um OPML e devolve `[{ url, title, folder }]`, na ordem do arquivo. */
export function parseOpml(text) {
  let nodes
  try {
    nodes = parse(String(text ?? ''), { selfClosingTags: [], decodeEntities: true })
  } catch {
    return []
  }

  const root = nodes.find((node) => isNode(node) && node.tagName[0] !== '?')
  if (!root || localName(root) !== 'opml') return []

  const body = childrenOf(root).find((node) => localName(node) === 'body')
  if (!body) return []

  const feeds = []
  const seen = new Set()

  for (const child of childrenOf(body)) {
    if (localName(child) !== 'outline') continue
    const folder = attribute(child.attributes, 'xmlUrl') ? '' : outlineTitle(child)
    collectOutlines(child, folder, feeds, seen)
  }

  return feeds
}

function escapeAttribute(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function feedOutline(feed) {
  const title = escapeAttribute(feed.title || feed.url)
  return `<outline text="${title}" title="${title}" type="rss" xmlUrl="${escapeAttribute(feed.url)}"/>`
}

/** Gera um OPML 2.0 com as assinaturas, agrupadas pela pasta. */
export function buildOpml(feeds) {
  const order = []
  const folders = new Map()

  for (const feed of feeds) {
    const folder = feed.folder || ''

    if (!folder) {
      order.push({ feed })
      continue
    }

    let group = folders.get(folder)
    if (!group) {
      group = { folder, feeds: [] }
      folders.set(folder, group)
      order.push(group)
    }
    group.feeds.push(feed)
  }

  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    '\t<head>',
    '\t\t<title>Pad2PS Dock (Beta Zorin)</title>',
    '\t</head>',
    '\t<body>',
  ]

  for (const entry of order) {
    if (entry.feed) {
      lines.push(`\t\t${feedOutline(entry.feed)}`)
      continue
    }

    const name = escapeAttribute(entry.folder)
    lines.push(`\t\t<outline text="${name}" title="${name}">`)
    for (const feed of entry.feeds) lines.push(`\t\t\t${feedOutline(feed)}`)
    lines.push('\t\t</outline>')
  }

  lines.push('\t</body>', '</opml>')

  return `${lines.join('\n')}\n`
}

/** Nome do feed para a interface: título do OPML/página ou o host. */
export function feedDisplayTitle(source, publisherTitle = '') {
  return source?.title || publisherTitle || hostOf(source?.url ?? '')
}
