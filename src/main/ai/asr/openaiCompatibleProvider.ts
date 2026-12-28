import { buildOpenAiHotwordPrompt } from './geographyHotwords'
import {
  AsrProviderError,
  extractAsrErrorMessage,
  normalizeAsrBaseUrl,
  readResponseText
} from './types'
import type {
  AsrAudioPayload,
  AsrSpeechProvider,
  AsrTranscribeOptions,
  AsrTranscriptResult
} from './types'

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024

interface OpenAiTranscriptionPayload {
  text?: string
}

function fileExtensionFromMime(mimeType: string): string {
  const base = mimeType.split(';', 1)[0]?.trim().toLowerCase() || 'audio/wav'
  if (base.includes('wav')) {
    return 'wav'
  }
  if (base.includes('webm')) {
    return 'webm'
  }
  if (base.includes('mp3') || base.includes('mpeg')) {
    return 'mp3'
  }
  if (base.includes('m4a') || base.includes('mp4')) {
    return 'm4a'
  }
  if (base.includes('ogg')) {
    return 'ogg'
  }
  return 'wav'
}

export interface OpenAiCompatibleAsrConfig {
  id: string
  apiKey: string
  baseUrl: string
  modelId: string
  fetchImpl?: typeof fetch
}

export class OpenAiCompatibleAsrProvider implements AsrSpeechProvider {
  readonly id: string
  readonly supportsRealtime = false
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly modelId: string
  private readonly fetchImpl: typeof fetch

  constructor(config: OpenAiCompatibleAsrConfig) {
    if (!config.modelId.trim()) {
      throw new AsrProviderError('INVALID_CONFIG', '请填写 ASR 模型代号')
    }
    this.id = config.id
    this.apiKey = config.apiKey.trim()
    this.baseUrl = normalizeAsrBaseUrl(config.baseUrl)
    this.modelId = config.modelId.trim()
    this.fetchImpl = config.fetchImpl ?? fetch
  }

  async transcribe(
    audio: AsrAudioPayload,
    options: AsrTranscribeOptions
  ): Promise<AsrTranscriptResult> {
    if (audio.bytes.byteLength > MAX_UPLOAD_BYTES) {
      throw new AsrProviderError('INVALID_AUDIO', '音频文件超过 25 MiB 限制')
    }
    const form = new FormData()
    const copy = Uint8Array.from(audio.bytes)
    form.append(
      'file',
      new Blob([copy], { type: audio.mimeType }),
      `recording.${fileExtensionFromMime(audio.mimeType)}`
    )
    form.append('model', this.modelId)
    if (options.language !== 'auto') {
      form.append('language', options.language)
    }
    const prompt = buildOpenAiHotwordPrompt(options.hotwords)
    if (prompt) {
      form.append('prompt', prompt)
    }
    const headers: Record<string, string> = {}
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`
    }
    const endpoint = `${this.baseUrl}/audio/transcriptions`
    const response = await this.fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: form,
      signal: options.signal
    })
    const raw = await readResponseText(response, options.signal)
    if (!response.ok) {
      const detail = extractAsrErrorMessage(raw, this.apiKey)
      throw new AsrProviderError(
        'REQUEST_FAILED',
        `ASR 识别失败（HTTP ${response.status}）${detail ? `：${detail}` : ''}`
      )
    }
    let payload: OpenAiTranscriptionPayload
    try {
      payload = JSON.parse(raw) as OpenAiTranscriptionPayload
    } catch {
      throw new AsrProviderError('REQUEST_FAILED', 'ASR 服务返回了无效的 JSON 响应')
    }
    const text = typeof payload.text === 'string' ? payload.text.trim() : ''
    if (!text) {
      throw new AsrProviderError('EMPTY_RESULT', '未识别到有效语音内容')
    }
    return { text, durationMs: audio.durationMs }
  }
}
