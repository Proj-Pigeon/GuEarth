export interface AsrAudioPayload {
  bytes: Uint8Array
  channels: number
  durationMs: number
  mimeType: string
  sampleRateHz: number
}

export interface AsrTranscriptResult {
  text: string
  durationMs: number
}

export interface AsrTranscribeOptions {
  hotwords: readonly string[]
  language: 'zh' | 'en' | 'auto'
  signal?: AbortSignal
}

export interface AsrTranscriptSnapshot {
  committedText: string
  partialText: string
}

export interface RealtimeAsrSessionOptions extends AsrTranscribeOptions {
  onTranscript: (snapshot: AsrTranscriptSnapshot) => void
}

export interface RealtimeAsrSession {
  appendPcm16: (chunk: Uint8Array) => void
  finish: (durationMs: number, signal?: AbortSignal) => Promise<AsrTranscriptResult>
  abort: () => void
}

export interface AsrSpeechProvider {
  readonly id: string
  readonly supportsRealtime: boolean
  transcribe: (
    audio: AsrAudioPayload,
    options: AsrTranscribeOptions
  ) => Promise<AsrTranscriptResult>
  createRealtimeSession?: (options: RealtimeAsrSessionOptions) => RealtimeAsrSession
}

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted
}

export async function readResponseText(response: Response, signal?: AbortSignal): Promise<string> {
  if (!signal || !response.body) {
    return response.text()
  }
  const toAbortError = (): Error =>
    signal.reason instanceof Error
      ? signal.reason
      : new AsrProviderError('ABORTED', '语音识别请求已超时或取消')
  const reader = response.body.getReader()
  if (isAborted(signal)) {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
    throw toAbortError()
  }
  const onAbort = (): void => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener('abort', onAbort, { once: true })
  const decoder = new TextDecoder()
  const parts: string[] = []
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (isAborted(signal)) {
        throw toAbortError()
      }
      if (done) {
        break
      }
      parts.push(decoder.decode(value, { stream: true }))
    }
    parts.push(decoder.decode())
    return parts.join('')
  } finally {
    signal.removeEventListener('abort', onAbort)
    reader.releaseLock()
  }
}

export class AsrProviderError extends Error {
  readonly code: 'EMPTY_RESULT' | 'INVALID_AUDIO' | 'INVALID_CONFIG' | 'REQUEST_FAILED' | 'ABORTED'

  constructor(
    code: 'EMPTY_RESULT' | 'INVALID_AUDIO' | 'INVALID_CONFIG' | 'REQUEST_FAILED' | 'ABORTED',
    message: string
  ) {
    super(message)
    this.name = 'AsrProviderError'
    this.code = code
  }
}

export interface AsrWebSocket {
  send: (data: string | Uint8Array) => void
  close: () => void
  onOpen: (listener: () => void) => void
  onMessage: (listener: (data: unknown) => void) => void
  onError: (listener: () => void) => void
  onClose: (listener: () => void) => void
}

export type AsrWebSocketFactory = (
  url: string,
  headers: Readonly<Record<string, string>>
) => AsrWebSocket

function isPrivateIpv4(hostname: string): boolean {
  const parts = hostname.split('.')
  if (parts.length !== 4) {
    return false
  }
  const octets: number[] = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return false
    }
    const num = Number(part)
    if (num < 0 || num > 255) {
      return false
    }
    octets.push(num)
  }
  const [a, b] = octets
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
}

export function isLocalOrPrivateHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replaceAll(/^\[|\]$/g, '')
  return (
    normalized === 'localhost' ||
    normalized === '::1' ||
    isPrivateIpv4(normalized) ||
    normalized.endsWith('.local')
  )
}

export function normalizeAsrBaseUrl(rawBaseUrl: string): string {
  const trimmed = rawBaseUrl.trim()
  if (!trimmed) {
    throw new AsrProviderError('INVALID_CONFIG', '请填写接口地址')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new AsrProviderError('INVALID_CONFIG', '接口地址格式不正确')
  }
  if (parsed.username || parsed.password) {
    throw new AsrProviderError('INVALID_CONFIG', '接口地址不能包含账号或密码')
  }
  const allowedHttp = parsed.protocol === 'http:' && isLocalOrPrivateHost(parsed.hostname)
  if (parsed.protocol !== 'https:' && !allowedHttp) {
    throw new AsrProviderError('INVALID_CONFIG', '接口地址需以 https:// 开头')
  }
  parsed.pathname = parsed.pathname.replace(/\/+$/, '')
  parsed.search = ''
  parsed.hash = ''
  return parsed.toString().replace(/\/$/, '')
}

export function extractAsrErrorMessage(raw: string, apiKey: string): string {
  let detail = raw.trim()
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null) {
      const record = parsed as Record<string, unknown>
      if (typeof record.message === 'string' && record.message.trim()) {
        detail = record.message.trim()
      } else if (typeof record.error === 'string' && record.error.trim()) {
        detail = record.error.trim()
      } else if (typeof record.error === 'object' && record.error !== null) {
        const message = (record.error as Record<string, unknown>).message
        if (typeof message === 'string' && message.trim()) {
          detail = message.trim()
        }
      }
    }
  } catch {
    void 0
  }
  const sanitized = apiKey ? detail.replaceAll(apiKey, '[redacted]') : detail
  return sanitized.replaceAll(/\s+/g, ' ').trim().slice(0, 180)
}
