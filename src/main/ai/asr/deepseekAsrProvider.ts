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
import { readWavLayout } from './wav'

export const DEEPSEEK_ASR_DEFAULT_BASE_URL = 'https://api.deepseek.com/v1'
export const DEEPSEEK_ASR_PATH = '/tools/asr'
const MAX_DURATION_MS = 120_000
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024
const SUPPORTED_WAV_RATES = new Set([8000, 16_000, 22_050, 24_000, 32_000, 44_100, 48_000])

export function normalizeDeepSeekAsrBaseUrl(rawBaseUrl: string): string {
  const normalized = normalizeAsrBaseUrl(rawBaseUrl || DEEPSEEK_ASR_DEFAULT_BASE_URL)
  const parsed = new URL(normalized)
  if (!/\/v\d+$/i.test(parsed.pathname)) {
    parsed.pathname = `${parsed.pathname.replace(/\/$/, '')}/v1`
  }
  return parsed.toString().replace(/\/$/, '')
}

function statusHint(status: number): string {
  switch (status) {
    case 400: {
      return '音频格式须为 16-bit PCM WAV'
    }
    case 401:
    case 403: {
      return 'API Key 无效或无权限'
    }
    case 408: {
      return '音频上传超时'
    }
    case 413: {
      return '音频文件超过 8 MiB 上限'
    }
    case 429: {
      return '并发请求过多，请稍后重试'
    }
    case 503: {
      return '语音服务繁忙，请稍后重试'
    }
    case 504: {
      return '语音识别超时'
    }
    default: {
      return ''
    }
  }
}

export interface DeepSeekAsrConfig {
  id: string
  apiKey: string
  baseUrl?: string
  fetchImpl?: typeof fetch
}

export class DeepSeekAsrProvider implements AsrSpeechProvider {
  readonly id: string
  readonly supportsRealtime = false
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly fetchImpl: typeof fetch

  constructor(config: DeepSeekAsrConfig) {
    if (!config.apiKey.trim()) {
      throw new AsrProviderError('INVALID_CONFIG', '请先配置 DeepSeek API Key')
    }
    this.id = config.id
    this.apiKey = config.apiKey.trim()
    this.baseUrl = normalizeDeepSeekAsrBaseUrl(config.baseUrl || DEEPSEEK_ASR_DEFAULT_BASE_URL)
    this.fetchImpl = config.fetchImpl ?? fetch
  }

  async transcribe(
    audio: AsrAudioPayload,
    options: AsrTranscribeOptions
  ): Promise<AsrTranscriptResult> {
    if (!Number.isFinite(audio.durationMs) || audio.durationMs < 0) {
      throw new AsrProviderError('INVALID_AUDIO', '音频时长无效')
    }
    if (audio.durationMs > MAX_DURATION_MS) {
      throw new AsrProviderError('INVALID_AUDIO', 'DeepSeek ASR 单段音频不能超过 120 秒')
    }
    if (audio.bytes.byteLength > MAX_UPLOAD_BYTES) {
      throw new AsrProviderError('INVALID_AUDIO', 'DeepSeek ASR 音频不能超过 8 MiB')
    }
    const wav = readWavLayout(audio.bytes)
    if (wav?.format !== 1 || wav.bitsPerSample !== 16) {
      throw new AsrProviderError('INVALID_AUDIO', 'DeepSeek ASR 仅接受 16-bit PCM WAV 音频')
    }
    if (wav.channels !== 1 && wav.channels !== 2) {
      throw new AsrProviderError('INVALID_AUDIO', 'DeepSeek ASR WAV 须为单声道或双声道')
    }
    if (!SUPPORTED_WAV_RATES.has(wav.sampleRateHz)) {
      throw new AsrProviderError('INVALID_AUDIO', 'DeepSeek ASR 不支持该 WAV 采样率')
    }
    const frameBytes = wav.channels * 2
    if (wav.dataBytes === 0 || wav.dataBytes % frameBytes !== 0) {
      throw new AsrProviderError('INVALID_AUDIO', 'DeepSeek ASR WAV 数据不完整')
    }
    const form = new FormData()
    const copy = Uint8Array.from(audio.bytes)
    form.append('file', new Blob([copy], { type: 'audio/wav' }), 'speech.wav')
    const response = await this.fetchImpl(`${this.baseUrl}${DEEPSEEK_ASR_PATH}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}` },
      body: form,
      signal: options.signal
    })
    const raw = await readResponseText(response, options.signal)
    if (!response.ok) {
      const hint = statusHint(response.status)
      const detail = extractAsrErrorMessage(raw, this.apiKey)
      throw new AsrProviderError(
        'REQUEST_FAILED',
        `DeepSeek ASR 识别失败（HTTP ${response.status}）${hint ? `：${hint}` : ''}${detail ? ` (${detail})` : ''}`
      )
    }
    let payload: unknown
    try {
      payload = JSON.parse(raw)
    } catch {
      throw new AsrProviderError('REQUEST_FAILED', 'DeepSeek ASR 返回了无效的 JSON 响应')
    }
    if (typeof payload !== 'object' || payload === null) {
      throw new AsrProviderError('REQUEST_FAILED', 'DeepSeek ASR 响应格式错误')
    }
    const record = payload as Record<string, unknown>
    const text = typeof record.text === 'string' ? record.text.trim() : ''
    if (!text) {
      throw new AsrProviderError('EMPTY_RESULT', '未识别到有效语音内容')
    }
    const duration =
      typeof record.duration_ms === 'number' && Number.isFinite(record.duration_ms)
        ? Math.round(record.duration_ms)
        : audio.durationMs
    return { text, durationMs: duration }
  }
}
