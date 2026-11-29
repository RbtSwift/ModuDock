/*
 * Pad2PS Dock (Beta Zorin) — Assistente de IA: provedores e cliente HTTP.
 *
 * Camada sem widgets, usada pelo popover (processo do Shell) e pelas
 * Preferências (processo do GTK). O padrão é o "OpenAI-compatible":
 * `POST {baseUrl}/chat/completions` com `stream: true` e SSE. É o mesmo
 * caminho para nuvem e para LLM local — Ollama, LM Studio, llama.cpp,
 * LocalAI, Open WebUI, OpenAI, OpenRouter, Groq, DeepSeek e o endpoint
 * compatível do Gemini falam esse dialeto.
 *
 * Nada aqui depende de St/PopupMenu, então o `prefs.js` também pode importar
 * este arquivo para o preset, o "Buscar Modelos" e o "Testar Conexão".
 */

import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import Soup from 'gi://Soup?version=3.0'

/** Timeout de um pedido de chat: gerações longas precisam de folga. */
const TIMEOUT_SECONDS = 180

/**
 * Presets rápidos. Todos preenchem apenas a URL base: a chave, o modelo e os
 * cabeçalhos continuam editáveis, e um endpoint fora da lista entra em
 * "custom" digitando a URL.
 */
export const AI_PRESETS = [
  {
    id: 'ollama',
    label: 'Ollama (local)',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: 'llama3.2',
    local: true,
    hint: 'Rode "ollama serve" e baixe um modelo com "ollama pull llama3.2". Sem chave de API.',
  },
  {
    id: 'lmstudio',
    label: 'LM Studio (local)',
    baseUrl: 'http://localhost:1234/v1',
    defaultModel: 'local-model',
    local: true,
    hint: 'No LM Studio, ligue Developer → Start Server. Sem chave de API.',
  },
  {
    id: 'llamacpp',
    label: 'llama.cpp / LocalAI / Open WebUI (local)',
    baseUrl: 'http://localhost:8080/v1',
    defaultModel: '',
    local: true,
    hint: 'llama.cpp: "./llama-server -m modelo.gguf"; LocalAI e Open WebUI usam a mesma porta por padrão.',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    hint: 'Precisa de chave em platform.openai.com/api-keys.',
  },
  {
    id: 'gemini',
    label: 'Google Gemini (endpoint compatível)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.5-flash',
    hint: 'Chave em aistudio.google.com/apikey. O endpoint /openai aceita o mesmo corpo da OpenAI.',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4o-mini',
    hint: 'Chave em openrouter.ai/keys; o modelo usa o formato "fornecedor/modelo".',
  },
  {
    id: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
    hint: 'Chave em console.groq.com/keys.',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    hint: 'Chave em platform.deepseek.com.',
  },
  {
    id: 'custom',
    label: 'Personalizado (qualquer URL)',
    baseUrl: '',
    defaultModel: '',
    hint: 'Qualquer endpoint compatível com OpenAI. Informe a URL base terminando em /v1.',
  },
]

export function presetById(id) {
  return AI_PRESETS.find((preset) => preset.id === id) ?? AI_PRESETS[0]
}

/** Erro com mensagem já pronta para o usuário (e status HTTP, quando há). */
export class AiError extends Error {
  constructor(message, { status = 0, kind = '' } = {}) {
    super(message)
    this.name = 'AiError'
    this.status = status
    this.kind = kind
  }
}

/* --------------------------------------------------------------- endereços */

export function normalizeBaseUrl(value) {
  let url = String(value ?? '').trim()
  if (!url) return ''
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = `http://${url}`
  return url.replace(/\/+$/, '')
}

export function chatCompletionsUrl(baseUrl) {
  const base = normalizeBaseUrl(baseUrl)
  if (!base) return ''
  if (/\/chat\/completions$/i.test(base)) return base
  return `${base}/chat/completions`
}

export function modelsUrl(baseUrl) {
  const base = normalizeBaseUrl(baseUrl)
  if (!base) return ''
  if (/\/chat\/completions$/i.test(base))
    return base.replace(/\/chat\/completions$/i, '/models')
  return `${base}/models`
}

export function isLocalUrl(url) {
  try {
    const host = GLib.Uri.parse(normalizeBaseUrl(url), GLib.UriFlags.NONE).get_host() ?? ''
    return ['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]'].includes(host.toLowerCase())
  } catch {
    return false
  }
}

function hostOf(url) {
  try {
    return GLib.Uri.parse(normalizeBaseUrl(url), GLib.UriFlags.NONE).get_host() ?? url
  } catch {
    return url
  }
}

/**
 * Ao trocar de preset, a URL base é sempre preenchida; o modelo só é trocado
 * quando ainda está vazio ou quando era o modelo padrão do preset anterior —
 * assim um modelo digitado à mão nunca é sobrescrito.
 */
export function resolvePresetChange(previousId, nextId, currentModel) {
  const previous = presetById(previousId)
  const next = presetById(nextId)
  const model = String(currentModel ?? '').trim()
  const replaceModel = !model || model === previous.defaultModel

  return {
    baseUrl: next.baseUrl || null,
    model: replaceModel ? next.defaultModel ?? '' : null,
  }
}

/* ------------------------------------------------------------- cabeçalhos */

/** Cabeçalhos extras em JSON; vazio devolve {}. */
export function parseExtraHeaders(value) {
  if (typeof value === 'object' && value !== null) return value

  const text = String(value ?? '').trim()
  if (!text) return {}

  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new AiError(`Os cabeçalhos extras não são um JSON válido: ${error.message}`)
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new AiError('Os cabeçalhos extras devem ser um objeto JSON, por exemplo {"HTTP-Referer": "https://site"}.')

  const headers = {}
  for (const [name, value_] of Object.entries(parsed)) {
    if (value_ === null || value_ === undefined) continue
    headers[name] = typeof value_ === 'string' ? value_ : String(value_)
  }
  return headers
}

/* ------------------------------------------------------------------ erros */

function snippet(text, limit = 180) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  return clean.length > limit ? `${clean.slice(0, limit)}…` : clean
}

/** Mensagem de erro que a própria API devolveu, quando é JSON. */
function apiMessage(text) {
  try {
    const json = JSON.parse(text)
    const error = json?.error
    if (typeof error === 'string') return snippet(error)
    if (error?.message) return snippet(error.message)
    if (json?.message) return snippet(json.message)
  } catch {
    /* corpo não é JSON: usa o texto cru */
  }
  return snippet(text)
}

function httpError(status, body, baseUrl) {
  const detail = apiMessage(body)
  const tail = detail ? ` Detalhe: ${detail}` : ''

  if (status === 401 || status === 403)
    return new AiError(`A API recusou a autenticação (HTTP ${status}). Confira a chave de API nas Preferências.${tail}`, { status, kind: 'auth' })

  if (status === 404)
    return new AiError(`Endpoint não encontrado (HTTP 404) em ${chatCompletionsUrl(baseUrl)}. Confira a URL base — em geral ela termina em /v1.${tail}`, { status, kind: 'notfound' })

  if (status === 429)
    return new AiError(`Limite de requisições atingido (HTTP 429). Tente de novo em alguns segundos.${tail}`, { status, kind: 'rate-limit' })

  if (status >= 500)
    return new AiError(`O servidor de IA falhou (HTTP ${status})${detail ? `. Detalhe: ${detail}` : '.'}`, { status, kind: 'server' })

  return new AiError(`O provedor respondeu HTTP ${status}.${tail}`, { status })
}

function presetHint(preset) {
  if (preset?.id === 'ollama') return ' (Ollama: "ollama serve"; modelo: "ollama pull llama3.2")'
  if (preset?.id === 'lmstudio') return ' (LM Studio: Developer → Start Server)'
  if (preset?.id === 'llamacpp') return ' (llama.cpp: "./llama-server -m modelo.gguf")'
  return ''
}

/**
 * Traduz qualquer exceção para uma frase útil em pt-BR, com atenção especial
 * ao caso mais comum: preset local com o servidor desligado.
 */
export function describeAiError(error, { preset = null, baseUrl = '' } = {}) {
  if (error instanceof AiError) return error.message

  const raw = error?.message ?? String(error ?? '')
  const cancelled = error?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)
    || /cancell?ed|interromp/i.test(raw)
  if (cancelled) return 'Geração interrompida.'

  const target = normalizeBaseUrl(baseUrl || preset?.baseUrl || '')

  // O libsoup entrega recusa de conexão/DNS/TLS como Gio.IOError, e a
  // mensagem vem traduzida ("Conexão recusada" em pt-BR): classificar pelo
  // domínio do erro acerta em qualquer idioma.
  const offline = error?.domain === 'g-io-error-quark'
    || error?.domain === 'soup-error-quark'
    || /connection refused|sem conexão|não foi possível conectar|could not connect|failed to connect|network is unreachable|name or service not known|connection closed|timed out|timeout/i.test(raw)

  if (offline && isLocalUrl(target))
    return `O endpoint local ${target} não respondeu. Inicie o servidor${presetHint(preset)} ou escolha outro preset nas Preferências.`

  if (offline)
    return `Sem conexão com ${hostOf(target)}. Verifique a rede ou a URL base. Detalhe: ${snippet(raw)}`

  return raw ? snippet(raw, 300) : 'Erro inesperado ao falar com o provedor.'
}

/* ----------------------------------------------------------------- cliente */

function isCancelled(error, cancellable) {
  if (cancellable?.is_cancelled?.()) return true
  if (error?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) return true
  return /cancell?ed|closed/i.test(error?.message ?? '')
}

function extractContent(json) {
  const choice = json?.choices?.[0]
  const value = choice?.delta?.content
    ?? choice?.message?.content
    ?? choice?.text
    ?? json?.message?.content   // formato nativo do Ollama
    ?? ''

  if (typeof value === 'string') return value
  if (Array.isArray(value))
    return value.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('')
  return ''
}

/**
 * Cliente mínimo de uma API compatível com OpenAI.
 *
 * Um `AiClient` guia um pedido: `streamChat()` para conversar (SSE) e
 * `listModels()`/`testConnection()` para descoberta. `destroy()` aborta o que
 * estiver em andamento, então fechar o popover não deixa conexão pendurada.
 */
export class AiClient {
  constructor({ timeout = TIMEOUT_SECONDS } = {}) {
    this._session = new Soup.Session({
      timeout,
      idle_timeout: 30,
      user_agent: 'Pad2PS-Dock-Beta-Zorin/4.2.0 (AI Assistant)',
    })
  }

  destroy() {
    try {
      this._session?.abort()
    } catch {
      /* sessão já liberada */
    }
    this._session = null
  }

  _sessionOrThrow() {
    if (!this._session) throw new AiError('O cliente de IA foi encerrado.')
    return this._session
  }

  _headers({ apiKey = '', extraHeaders = null, accept = 'application/json' } = {}) {
    const headers = { Accept: accept }
    const key = String(apiKey ?? '').trim()
    // Sem chave, nenhum Authorization: é o que permite rodar Ollama/LM Studio
    // sem inventar um token que o servidor local recusaria.
    if (key) headers.Authorization = `Bearer ${key}`

    for (const [name, value] of Object.entries(parseExtraHeaders(extraHeaders))) {
      if (!value) continue
      headers[name] = value
    }
    return headers
  }

  async _open(method, url, { headers = {}, body = null, cancellable = null } = {}) {
    if (!url) throw new AiError('A URL base da API está vazia. Escolha um preset nas Preferências.')

    let message = null
    try {
      message = Soup.Message.new(method, url)
    } catch {
      message = null
    }
    if (!message) throw new AiError(`Endereço inválido: ${url}`)

    for (const [name, value] of Object.entries(headers))
      message.request_headers.append(name, String(value))

    if (body !== null) {
      // set_request_body_from_bytes já define o Content-Type: acrescentá-lo
      // de novo criaria dois cabeçalhos e alguns servidores recusam.
      const bytes = new TextEncoder().encode(JSON.stringify(body))
      message.set_request_body_from_bytes('application/json', new GLib.Bytes(bytes))
    }

    const session = this._sessionOrThrow()
    const stream = await new Promise((resolve, reject) => {
      session.send_async(message, GLib.PRIORITY_DEFAULT, cancellable, (self, result) => {
        try {
          resolve(self.send_finish(result))
        } catch (error) {
          reject(error)
        }
      })
    })

    return { message, stream }
  }

  _close(stream) {
    try {
      stream?.close(null)
    } catch {
      /* já fechado pelo servidor */
    }
  }

  async _readAll(stream, cancellable) {
    const chunks = []
    try {
      while (true) {
        const bytes = await new Promise((resolve, reject) => {
          stream.read_bytes_async(8192, GLib.PRIORITY_DEFAULT, cancellable, (self, result) => {
            try {
              resolve(self.read_bytes_finish(result))
            } catch (error) {
              reject(error)
            }
          })
        })

        if (!bytes || bytes.get_size() === 0) break
        chunks.push(bytes.get_data())
      }
    } catch (error) {
      if (!isCancelled(error, cancellable)) throw error
    }

    const size = chunks.reduce((total, chunk) => total + chunk.length, 0)
    const all = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      all.set(chunk, offset)
      offset += chunk.length
    }
    return new TextDecoder().decode(all)
  }

  /**
   * Lê a resposta linha a linha: cada evento SSE (`data: {...}`) é um pedaço
   * da resposta. Servidores que ignoram `stream: true` devolvem um JSON
   * comum — nesse caso o texto acumulado é interpretado no fim.
   */
  async _readEvents(stream, { cancellable = null, onToken = null } = {}) {
    const reader = new Gio.DataInputStream({ base_stream: stream })
    const decoder = new TextDecoder()
    let text = ''
    let raw = ''
    let sawEvent = false

    try {
      while (true) {
        const [line] = await new Promise((resolve, reject) => {
          reader.read_line_async(GLib.PRIORITY_DEFAULT, cancellable, (self, result) => {
            try {
              resolve(self.read_line_finish(result))
            } catch (error) {
              reject(error)
            }
          })
        })

        if (line === null) break

        const value = decoder.decode(line).replace(/\r$/, '')
        if (!value) continue
        if (value.startsWith(':')) continue           // comentário/keep-alive
        if (!value.startsWith('data:')) {
          raw += `${value}\n`
          continue
        }

        sawEvent = true
        const payload = value.slice(5).trim()
        if (payload === '[DONE]') break

        let json = null
        try {
          json = JSON.parse(payload)
        } catch {
          continue
        }

        const piece = extractContent(json)
        if (piece) {
          text += piece
          onToken?.(piece)
        }
      }
    } catch (error) {
      if (!isCancelled(error, cancellable)) throw error
    } finally {
      this._close(stream)
    }

    if (!sawEvent && !text) {
      let json = null
      try {
        json = JSON.parse(raw.trim())
      } catch {
        json = null
      }

      if (!json)
        throw new AiError(`O provedor respondeu em um formato inesperado. ${snippet(raw)}`.trim())

      const content = extractContent(json) || apiMessage(raw)
      if (content) {
        text = content
        onToken?.(content)
      }
    }

    return text
  }

  /**
   * Conversa com o modelo. Devolve o texto completo; `onToken` recebe cada
   * pedaço conforme chega, para o balão ir sendo escrito.
   */
  async streamChat({
    baseUrl,
    apiKey = '',
    extraHeaders = null,
    model,
    messages = [],
    temperature = 0.7,
    maxTokens = 0,
    stream = true,
    cancellable = null,
    onToken = null,
  } = {}) {
    const url = chatCompletionsUrl(baseUrl)
    if (!url) throw new AiError('A URL base da API está vazia. Escolha um preset nas Preferências.')

    const selected = String(model ?? '').trim()
    if (!selected)
      throw new AiError('Nenhum modelo definido. Digite um ID de modelo ou use "Buscar modelos" nas Preferências.')

    const body = { model: selected, messages, stream: Boolean(stream), temperature }
    if (maxTokens > 0) body.max_tokens = maxTokens

    const { message, stream: input } = await this._open('POST', url, {
      headers: this._headers({ apiKey, extraHeaders, accept: 'text/event-stream, application/json' }),
      body,
      cancellable,
    })

    const status = message.get_status()
    if (status < 200 || status >= 300) {
      const text = await this._readAll(input, cancellable)
      this._close(input)
      throw httpError(status, text, baseUrl)
    }

    return this._readEvents(input, { cancellable, onToken })
  }

  /** `GET {baseUrl}/models`: os IDs disponíveis no endpoint. */
  async listModels({ baseUrl, apiKey = '', extraHeaders = null, cancellable = null } = {}) {
    const url = modelsUrl(baseUrl)
    if (!url) throw new AiError('A URL base da API está vazia. Escolha um preset nas Preferências.')

    const { message, stream } = await this._open('GET', url, {
      headers: this._headers({ apiKey, extraHeaders }),
      cancellable,
    })

    const status = message.get_status()
    const text = await this._readAll(stream, cancellable)
    this._close(stream)

    if (status < 200 || status >= 300) throw httpError(status, text, baseUrl)

    let json = null
    try {
      json = JSON.parse(text)
    } catch {
      throw new AiError(`O endpoint ${url} não devolveu JSON. Confira se é uma API compatível com OpenAI.`)
    }

    const entries = json?.data ?? json?.models ?? []
    if (!Array.isArray(entries))
      throw new AiError(`O endpoint ${url} não listou modelos neste formato.`)

    const ids = entries
      .map((entry) => {
        if (typeof entry === 'string') return entry
        return entry?.id ?? entry?.name ?? entry?.model ?? ''
      })
      .filter((id) => typeof id === 'string' && id.trim())
      .map((id) => id.trim())

    return [...new Set(ids)].sort((a, b) => a.localeCompare(b))
  }

  /** Igual a listModels, mas com a mensagem amigável já traduzida. */
  async testConnection({ baseUrl, apiKey = '', extraHeaders = null, preset = null } = {}) {
    try {
      const models = await this.listModels({ baseUrl, apiKey, extraHeaders })
      return { models, message: models.length ? `Conexão ok — ${models.length} modelo(s) disponível(is).` : 'Conexão ok, mas o endpoint não listou modelos. Digite o ID manualmente.' }
    } catch (error) {
      throw new AiError(describeAiError(error, { preset, baseUrl }))
    }
  }
}
