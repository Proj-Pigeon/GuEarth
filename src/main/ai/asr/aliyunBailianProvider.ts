import { randomUUID } from 'node:crypto'

import { ALIYUN_ASR_REALTIME_MODEL, ALIYUN_ASR_SYNC_MODEL } from '../../../shared/aiSettings'
import { buildBailianVocabulary } from './geographyHotwords'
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
  AsrTranscriptResult,
  AsrWebSocket,
  AsrWebSocketFactory,
  RealtimeAsrSession,
  RealtimeAsrSessionOptions
} from './types'
import { ASR_SAMPLE_RATE_HZ, encodePcm16WavChunks } from './wav'

const DEFAULT_DASHSCOPE_API_BASE = 'https://dashscope.aliyuncs.com/api/v1'
const MAX_DURATION_MS = 300_000
const MAX_ENCODED_AUDIO_BYTES = 10 * 1024 * 1024
const FALLBACK_SEGMENT_MAX_PCM_BYTES = 3_840_000
const MAX_PENDING_REALTIME_BYTES = 2 * 1024 * 1024
const REALTIME_START_TIMEOUT_MS = 10_000
const REALTIME_WS_FINISH_GRACE_MS = 8000
const REALTIME_FINISH_TIMEOUT_MS = 20_000

export function splitPcmChunksByMaxBytes(
  chunks: readonly Uint8Array[],
  maxPcmBytes = FALLBACK_SEGMENT_MAX_PCM_BYTES
): Uint8Array[][] {
  const safeMax = Math.max(2, maxPcmBytes - (maxPcmBytes % 2))
  const groups: Uint8Array[][] = []
  let current: Uint8Array[] = []
  let currentBytes = 0
  let carryByte: number | null = null

  const pushAligned = (slice: Uint8Array): void => {
    let offset = 0
    while (offset < slice.byteLength) {
      if (currentBytes >= safeMax) {
        groups.push(current)
        current = []
        currentBytes = 0
      }
      const remaining = safeMax - currentBytes
      const take = Math.min(remaining, slice.byteLength - offset)
      const evenTake = take - (take % 2)
      if (evenTake <= 0) {
        break
      }
      current.push(slice.subarray(offset, offset + evenTake))
      currentBytes += evenTake
      offset += evenTake
    }
  }

  for (const rawChunk of chunks) {
    if (rawChunk.byteLength === 0) {
      continue
    }
    let chunk = rawChunk
    if (carryByte !== null) {
      const merged = new Uint8Array(1 + rawChunk.byteLength)
      merged[0] = carryByte
      merged.set(rawChunk, 1)
      carryByte = null
      chunk = merged
    }
    if (chunk.byteLength % 2 !== 0) {
      carryByte = chunk[chunk.byteLength - 1] ?? null
      chunk = chunk.subarray(0, chunk.byteLength - 1)
    }
    if (chunk.byteLength > 0) {
      pushAligned(chunk)
    }
  }
  if (current.length > 0) {
    groups.push(current)
  }
  return groups
}

interface AliyunSpeechResponse {
  output?: {
    text?: string
    sentence?: { text?: string }
    output?: { sentence?: { text?: string } }
  }
}

export function normalizeBailianHttpBaseUrl(rawBaseUrl: string): string {
  const normalized = normalizeAsrBaseUrl(rawBaseUrl || DEFAULT_DASHSCOPE_API_BASE)
  const parsed = new URL(normalized)
  parsed.pathname = parsed.pathname.replace(/\/compatible-mode\/v1\/?$/i, '/api/v1')
  if (parsed.pathname === '' || parsed.pathname === '/') {
    parsed.pathname = '/api/v1'
  }
  return parsed.toString().replace(/\/$/, '')
}

export function bailianRealtimeWsUrl(httpBaseUrl: string): string {
  const parsed = new URL(normalizeBailianHttpBaseUrl(httpBaseUrl))
  parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:'
  const prefix = parsed.pathname.replace(/\/api\/v1\/?$/i, '').replace(/\/$/, '')
  parsed.pathname = `${prefix}/api-ws/v1/inference`
  parsed.search = ''
  parsed.hash = ''
  return parsed.toString()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function audioFormatFromMime(mimeType: string): string {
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

function extractBailianText(payload: unknown): string {
  if (!isRecord(payload)) {
    throw new AsrProviderError('REQUEST_FAILED', '阿里云百炼返回了无效的响应格式')
  }
  const output = (payload as AliyunSpeechResponse).output
  for (const candidate of [output?.text, output?.sentence?.text, output?.output?.sentence?.text]) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim()
    }
  }
  throw new AsrProviderError('EMPTY_RESULT', '未识别到有效语音内容')
}

function decodeWsMessage(data: unknown): string | undefined {
  if (typeof data === 'string') {
    return data
  }
  if (data instanceof ArrayBuffer) {
    return new TextDecoder().decode(data)
  }
  if (ArrayBuffer.isView(data)) {
    return new TextDecoder().decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
  }
  return undefined
}

function languageHint(language: AsrTranscribeOptions['language']): string[] {
  if (language === 'en') {
    return ['en']
  }
  return ['zh']
}

class AliyunBailianRealtimeSession implements RealtimeAsrSession {
  private readonly socket: AsrWebSocket
  private readonly taskId = randomUUID()
  private readonly recordedPcmChunks: Uint8Array[] = []
  private readonly pendingChunks: Uint8Array[] = []
  private readonly sentences = new Map<number, string>()
  private readonly finalizedIds = new Set<number>()
  private pendingBytes = 0
  private started = false
  private finished = false
  private finishRequested = false
  private sentFinish = false
  private failure?: Error
  private startTimer?: NodeJS.Timeout
  private finishTimer?: NodeJS.Timeout
  private finishSignal?: AbortSignal
  private detachFinishAbort?: () => void
  private finishDeadlineExceeded = false
  private finishPromise?: Promise<AsrTranscriptResult>
  private finishResolve?: (value: AsrTranscriptResult) => void
  private finishReject?: (error: Error) => void
  private audioDurationMs = 0
  private usageDurationMs?: number

  private readonly options: RealtimeAsrSessionOptions & {
    apiKey: string
    wsUrl: string
    model: string
    webSocketFactory: AsrWebSocketFactory
    fallbackTranscribe: (
      audio: AsrAudioPayload,
      signal?: AbortSignal
    ) => Promise<AsrTranscriptResult>
    allowEmpty?: boolean
  }

  constructor(
    options: RealtimeAsrSessionOptions & {
      apiKey: string
      wsUrl: string
      model: string
      webSocketFactory: AsrWebSocketFactory
      fallbackTranscribe: (
        audio: AsrAudioPayload,
        signal?: AbortSignal
      ) => Promise<AsrTranscriptResult>
      allowEmpty?: boolean
    }
  ) {
    this.options = options
    this.socket = options.webSocketFactory(options.wsUrl, {
      Authorization: `Bearer ${options.apiKey}`
    })
    this.socket.onOpen(() => {
      const vocabulary = buildBailianVocabulary(options.hotwords)
      this.sendJson({
        header: {
          action: 'run-task',
          streaming: 'duplex',
          task_id: this.taskId
        },
        payload: {
          function: 'recognition',
          input: {},
          model: options.model,
          parameters: {
            format: 'pcm',
            language_hints: languageHint(options.language),
            sample_rate: ASR_SAMPLE_RATE_HZ,
            ...(Object.keys(vocabulary).length > 0 ? { vocabulary } : {})
          },
          task: 'asr',
          task_group: 'audio'
        }
      })
    })
    this.socket.onMessage(raw => {
      this.handleMessage(raw)
    })
    this.socket.onError(() => {
      this.fail(new AsrProviderError('REQUEST_FAILED', '阿里云百炼实时语音连接失败'))
    })
    this.socket.onClose(() => {
      if (!this.finished && !this.failure) {
        this.fail(new AsrProviderError('REQUEST_FAILED', '阿里云百炼实时语音连接意外断开'))
      }
    })
    this.startTimer = setTimeout(() => {
      this.fail(new AsrProviderError('REQUEST_FAILED', '阿里云百炼实时语音连接超时'))
    }, REALTIME_START_TIMEOUT_MS)
    if (options.signal?.aborted) {
      this.abort()
    } else {
      options.signal?.addEventListener('abort', this.handleAbort, { once: true })
    }
  }

  private readonly handleAbort = (): void => {
    this.abort()
  }

  appendPcm16(chunk: Uint8Array): void {
    if (chunk.byteLength === 0 || this.finishRequested || this.finished) {
      return
    }
    const copy = Uint8Array.from(chunk)
    this.recordedPcmChunks.push(copy)
    if (this.failure) {
      return
    }
    if (this.started) {
      this.sendRaw(copy)
      return
    }
    if (this.pendingBytes + copy.byteLength > MAX_PENDING_REALTIME_BYTES) {
      this.fail(new AsrProviderError('REQUEST_FAILED', '阿里云百炼实时语音连接启动过慢'))
      return
    }
    this.pendingChunks.push(copy)
    this.pendingBytes += copy.byteLength
  }

  finish(durationMs: number, signal?: AbortSignal): Promise<AsrTranscriptResult> {
    if (this.finishPromise) {
      return this.finishPromise
    }
    this.audioDurationMs = Math.max(0, Math.round(durationMs))
    this.finishRequested = true
    const signals: AbortSignal[] = [AbortSignal.timeout(REALTIME_FINISH_TIMEOUT_MS)]
    if (this.options.signal) {
      signals.push(this.options.signal)
    }
    if (signal) {
      signals.push(signal)
    }
    const finishSignal = signals.length === 1 ? signals[0] : AbortSignal.any(signals)
    this.finishSignal = finishSignal

    this.finishPromise = new Promise<AsrTranscriptResult>((resolve, reject) => {
      this.finishResolve = resolve
      this.finishReject = reject
      const onFinishAbort = (): void => {
        this.finishDeadlineExceeded = true
        const cancelled = Boolean(this.options.signal?.aborted)
        const error = new AsrProviderError(
          cancelled ? 'ABORTED' : 'REQUEST_FAILED',
          cancelled ? '语音识别已取消' : '阿里云百炼实时识别结果超时'
        )
        if (!this.failure && !this.finished) {
          this.fail(error)
          return
        }
        if (this.finishReject) {
          const pendingReject = this.finishReject
          this.finishResolve = undefined
          this.finishReject = undefined
          this.recordedPcmChunks.length = 0
          pendingReject(error)
        }
      }
      if (finishSignal.aborted) {
        onFinishAbort()
        return
      }
      finishSignal.addEventListener('abort', onFinishAbort, { once: true })
      this.detachFinishAbort = () => {
        finishSignal.removeEventListener('abort', onFinishAbort)
      }
      if (this.failure || this.finished) {
        void this.settle()
        return
      }
      this.finishTimer = setTimeout(() => {
        this.fail(new AsrProviderError('REQUEST_FAILED', '阿里云百炼实时识别结果超时'))
      }, REALTIME_WS_FINISH_GRACE_MS)
      if (this.started) {
        this.sendFinish()
      }
    })
    return this.finishPromise
  }

  abort(): void {
    this.fail(new AsrProviderError('ABORTED', '语音识别已取消'))
  }

  private handleMessage(raw: unknown): void {
    if (this.failure || this.finished) {
      return
    }
    const text = decodeWsMessage(raw)
    if (!text) {
      return
    }
    let message: unknown
    try {
      message = JSON.parse(text)
    } catch {
      this.fail(new AsrProviderError('REQUEST_FAILED', '阿里云百炼返回了无法解析的实时事件'))
      return
    }
    if (!isRecord(message)) {
      return
    }
    const header = isRecord(message.header) ? message.header : undefined
    const taskId = header?.task_id
    if (typeof taskId === 'string' && taskId !== this.taskId) {
      return
    }
    const event = header?.event
    if (event === 'task-started') {
      this.started = true
      if (this.startTimer) {
        clearTimeout(this.startTimer)
        this.startTimer = undefined
      }
      for (const chunk of this.pendingChunks) {
        this.sendRaw(chunk)
      }
      this.pendingChunks.length = 0
      this.pendingBytes = 0
      if (this.finishRequested) {
        this.sendFinish()
      }
      return
    }
    if (event === 'result-generated') {
      this.captureResult(message)
      return
    }
    if (event === 'task-failed') {
      const code = typeof header?.error_code === 'string' ? header.error_code : ''
      const detail =
        typeof header?.error_message === 'string'
          ? extractAsrErrorMessage(header.error_message, this.options.apiKey)
          : ''
      this.fail(
        new AsrProviderError(
          'REQUEST_FAILED',
          `阿里云百炼实时识别失败${code ? `（${code}）` : ''}${detail ? `：${detail}` : ''}`
        )
      )
      return
    }
    if (event === 'task-finished') {
      this.finished = true
      this.cleanup()
      this.closeSocket()
      void this.settle()
    }
  }

  private captureResult(message: Record<string, unknown>): void {
    const payload = isRecord(message.payload) ? message.payload : undefined
    const output = isRecord(payload?.output) ? payload.output : undefined
    const sentence = isRecord(output?.sentence) ? output.sentence : undefined
    if (sentence?.heartbeat === true) {
      return
    }
    const sentenceId = sentence?.sentence_id
    const text = sentence?.text
    if (
      typeof sentenceId === 'number' &&
      Number.isInteger(sentenceId) &&
      sentenceId > 0 &&
      typeof text === 'string' &&
      text.trim()
    ) {
      this.sentences.set(sentenceId, text.trim())
      if (sentence?.sentence_end === true) {
        this.finalizedIds.add(sentenceId)
      }
      const snapshot = this.buildSnapshot()
      this.options.onTranscript(snapshot)
    }
    const usage = isRecord(payload?.usage) ? payload.usage : undefined
    if (
      typeof usage?.duration === 'number' &&
      Number.isFinite(usage.duration) &&
      usage.duration >= 0
    ) {
      this.usageDurationMs = Math.round(usage.duration * 1000)
    }
  }

  private buildSnapshot(): { committedText: string; partialText: string } {
    const ordered = [...this.sentences.entries()].sort(([a], [b]) => a - b)
    const committed: string[] = []
    const partial: string[] = []
    for (const [id, value] of ordered) {
      if (this.finalizedIds.has(id)) {
        committed.push(value)
      } else {
        partial.push(value)
      }
    }
    const joiner = this.options.language === 'en' ? ' ' : ''
    return {
      committedText: committed.join(joiner).trim(),
      partialText: partial.join(joiner).trim()
    }
  }

  private fullTranscript(): string {
    const joiner = this.options.language === 'en' ? ' ' : ''
    return [...this.sentences.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, value]) => value)
      .join(joiner)
      .trim()
  }

  private sendFinish(): void {
    if (this.sentFinish || this.failure || this.finished) {
      return
    }
    this.sentFinish = true
    this.sendJson({
      header: {
        action: 'finish-task',
        streaming: 'duplex',
        task_id: this.taskId
      },
      payload: { input: {} }
    })
  }

  private sendJson(payload: unknown): void {
    this.sendRaw(JSON.stringify(payload))
  }

  private sendRaw(data: string | Uint8Array): void {
    if (this.failure || this.finished) {
      return
    }
    try {
      this.socket.send(data)
    } catch (error) {
      this.fail(
        error instanceof Error
          ? new AsrProviderError('REQUEST_FAILED', error.message)
          : new AsrProviderError('REQUEST_FAILED', '发送实时语音数据失败')
      )
    }
  }

  private async transcribeFallbackSegments(
    fallbackSignal: AbortSignal | undefined
  ): Promise<AsrTranscriptResult> {
    const segmentGroups = splitPcmChunksByMaxBytes(this.recordedPcmChunks)
    const texts: string[] = []
    let totalDurationMs = 0
    for (const group of segmentGroups) {
      const pcmBytes = group.reduce((sum, item) => sum + item.byteLength, 0)
      const segDurationMs = Math.max(1, Math.round((pcmBytes / (ASR_SAMPLE_RATE_HZ * 2)) * 1000))
      const wav = encodePcm16WavChunks(group, ASR_SAMPLE_RATE_HZ)
      try {
        const part = await this.options.fallbackTranscribe(
          {
            bytes: wav,
            channels: 1,
            durationMs: segDurationMs,
            mimeType: 'audio/wav',
            sampleRateHz: ASR_SAMPLE_RATE_HZ
          },
          fallbackSignal
        )
        if (part.text.trim()) {
          texts.push(part.text.trim())
        }
        totalDurationMs += part.durationMs
      } catch (segmentError) {
        if (segmentError instanceof AsrProviderError && segmentError.code === 'EMPTY_RESULT') {
          totalDurationMs += segDurationMs
          continue
        }
        throw segmentError
      }
    }
    const joiner = this.options.language === 'en' ? ' ' : ''
    const mergedText = texts.join(joiner).trim()
    if (!mergedText) {
      throw new AsrProviderError('EMPTY_RESULT', '未识别到有效语音内容')
    }
    return {
      text: mergedText,
      durationMs: totalDurationMs || this.audioDurationMs
    }
  }

  private async settle(): Promise<void> {
    if (!this.finishResolve || !this.finishReject) {
      return
    }
    const resolve = this.finishResolve
    const reject = this.finishReject
    this.finishResolve = undefined
    this.finishReject = undefined
    const failure = this.failure
    if (failure) {
      const fallbackSignal = this.finishSignal ?? this.options.signal
      const isAbort =
        (failure instanceof AsrProviderError && failure.code === 'ABORTED') ||
        this.finishDeadlineExceeded ||
        Boolean(fallbackSignal?.aborted)
      if (!isAbort && this.recordedPcmChunks.length > 0 && !this.options.allowEmpty) {
        try {
          const fallbackResult = await this.transcribeFallbackSegments(fallbackSignal)
          this.detachFinishAbort?.()
          this.detachFinishAbort = undefined
          this.recordedPcmChunks.length = 0
          resolve(fallbackResult)
          return
        } catch (fallbackError) {
          this.detachFinishAbort?.()
          this.detachFinishAbort = undefined
          this.recordedPcmChunks.length = 0
          if (fallbackError instanceof AsrProviderError && fallbackError.code === 'EMPTY_RESULT') {
            reject(fallbackError)
            return
          }
          if (this.finishDeadlineExceeded || fallbackSignal?.aborted) {
            reject(
              fallbackError instanceof AsrProviderError
                ? fallbackError
                : new AsrProviderError('REQUEST_FAILED', '阿里云百炼实时识别结果超时')
            )
            return
          }
          const fallbackMessage =
            fallbackError instanceof Error ? fallbackError.message : String(fallbackError)
          reject(
            fallbackError instanceof AsrProviderError
              ? fallbackError
              : new AsrProviderError('REQUEST_FAILED', `阿里云百炼识别失败：${fallbackMessage}`)
          )
          return
        }
      }
      this.detachFinishAbort?.()
      this.detachFinishAbort = undefined
      this.recordedPcmChunks.length = 0
      reject(failure)
      return
    }
    this.detachFinishAbort?.()
    this.detachFinishAbort = undefined
    this.recordedPcmChunks.length = 0
    const text = this.fullTranscript()
    if (!text && !this.options.allowEmpty) {
      reject(new AsrProviderError('EMPTY_RESULT', '未识别到有效语音内容'))
      return
    }
    resolve({
      text,
      durationMs: this.usageDurationMs ?? this.audioDurationMs
    })
  }

  private fail(error: Error): void {
    if (this.failure || this.finished) {
      return
    }
    this.failure = error
    this.pendingChunks.length = 0
    this.pendingBytes = 0
    this.cleanup()
    this.closeSocket()
    void this.settle()
  }

  private cleanup(): void {
    if (this.startTimer) {
      clearTimeout(this.startTimer)
      this.startTimer = undefined
    }
    if (this.finishTimer) {
      clearTimeout(this.finishTimer)
      this.finishTimer = undefined
    }
    this.options.signal?.removeEventListener('abort', this.handleAbort)
  }

  private closeSocket(): void {
    try {
      this.socket.close()
    } catch {
      void 0
    }
  }
}

export interface AliyunBailianAsrConfig {
  id: string
  apiKey: string
  baseUrl?: string
  modelId?: string
  realtimeStreaming: boolean
  fetchImpl?: typeof fetch
  webSocketFactory?: AsrWebSocketFactory
}

export class AliyunBailianAsrProvider implements AsrSpeechProvider {
  readonly id: string
  readonly supportsRealtime: boolean
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly modelId: string
  private readonly httpModelId: string
  private readonly fetchImpl: typeof fetch
  private readonly webSocketFactory?: AsrWebSocketFactory

  constructor(config: AliyunBailianAsrConfig) {
    if (!config.apiKey.trim()) {
      throw new AsrProviderError('INVALID_CONFIG', '请先配置阿里云百炼 API Key')
    }
    this.id = config.id
    this.apiKey = config.apiKey.trim()
    this.baseUrl = normalizeBailianHttpBaseUrl(config.baseUrl || DEFAULT_DASHSCOPE_API_BASE)
    this.supportsRealtime =
      config.realtimeStreaming && typeof config.webSocketFactory === 'function'
    const fallbackModel = config.realtimeStreaming
      ? ALIYUN_ASR_REALTIME_MODEL
      : ALIYUN_ASR_SYNC_MODEL
    this.modelId = config.modelId?.trim() || fallbackModel
    this.httpModelId =
      this.modelId === ALIYUN_ASR_REALTIME_MODEL ? ALIYUN_ASR_SYNC_MODEL : this.modelId
    this.fetchImpl = config.fetchImpl ?? fetch
    this.webSocketFactory = config.webSocketFactory
  }

  createRealtimeSession(options: RealtimeAsrSessionOptions): RealtimeAsrSession {
    if (!this.supportsRealtime || !this.webSocketFactory) {
      throw new AsrProviderError('INVALID_CONFIG', '阿里云百炼实时流式识别不可用')
    }
    return new AliyunBailianRealtimeSession({
      ...options,
      apiKey: this.apiKey,
      wsUrl: bailianRealtimeWsUrl(this.baseUrl),
      model: this.modelId,
      webSocketFactory: this.webSocketFactory,
      fallbackTranscribe: (audio, signal) =>
        this.transcribe(audio, { hotwords: options.hotwords, language: options.language, signal })
    })
  }

  async testConnection(audio: AsrAudioPayload, signal?: AbortSignal): Promise<void> {
    if (this.supportsRealtime && this.webSocketFactory) {
      const session = new AliyunBailianRealtimeSession({
        apiKey: this.apiKey,
        wsUrl: bailianRealtimeWsUrl(this.baseUrl),
        model: this.modelId,
        webSocketFactory: this.webSocketFactory,
        hotwords: [],
        language: 'zh',
        signal,
        allowEmpty: true,
        fallbackTranscribe: () => Promise.resolve({ text: '', durationMs: 0 }),
        onTranscript: () => {}
      })
      session.appendPcm16(new Uint8Array(3200))
      await session.finish(100)
      return
    }
    try {
      await this.transcribe(audio, { hotwords: [], language: 'zh', signal })
    } catch (error) {
      if (error instanceof AsrProviderError && error.code === 'EMPTY_RESULT') {
        return
      }
      throw error
    }
  }

  async transcribe(
    audio: AsrAudioPayload,
    options: AsrTranscribeOptions
  ): Promise<AsrTranscriptResult> {
    if (audio.durationMs > MAX_DURATION_MS) {
      throw new AsrProviderError('INVALID_AUDIO', '阿里云百炼单段音频不能超过 5 分钟')
    }
    const base64 = Buffer.from(audio.bytes).toString('base64')
    const mediaType = audio.mimeType.split(';', 1)[0]?.trim().toLowerCase() || 'audio/wav'
    const dataUri = `data:${mediaType};base64,${base64}`
    if (Buffer.byteLength(dataUri, 'utf8') > MAX_ENCODED_AUDIO_BYTES) {
      throw new AsrProviderError('INVALID_AUDIO', '阿里云百炼音频大小超过 10 MiB 限制')
    }
    const vocabulary = buildBailianVocabulary(options.hotwords)
    const response = await this.fetchImpl(
      `${this.baseUrl}/services/aigc/multimodal-generation/generation`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
          'X-DashScope-SSE': 'disable'
        },
        body: JSON.stringify({
          model: this.httpModelId,
          input: {
            messages: [
              {
                role: 'user',
                content: [{ type: 'input_audio', input_audio: { data: dataUri } }]
              }
            ]
          },
          parameters: {
            format: audioFormatFromMime(audio.mimeType),
            language_hints: languageHint(options.language),
            sample_rate: String(audio.sampleRateHz),
            ...(Object.keys(vocabulary).length > 0 ? { vocabulary } : {})
          }
        }),
        signal: options.signal
      }
    )
    const raw = await readResponseText(response, options.signal)
    if (!response.ok) {
      const detail = extractAsrErrorMessage(raw, this.apiKey)
      throw new AsrProviderError(
        'REQUEST_FAILED',
        `阿里云百炼识别失败（HTTP ${response.status}）${detail ? `：${detail}` : ''}`
      )
    }
    let payload: unknown
    try {
      payload = JSON.parse(raw)
    } catch {
      throw new AsrProviderError('REQUEST_FAILED', '阿里云百炼返回了无效的 JSON 响应')
    }
    return {
      text: extractBailianText(payload),
      durationMs: audio.durationMs
    }
  }
}
