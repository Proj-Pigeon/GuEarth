import { randomUUID } from 'node:crypto'

import { net, systemPreferences } from 'electron'
import type { WebContents } from 'electron'

import type {
  AiAsrEvent,
  AiAsrSessionStartResult,
  AiAsrSettings,
  AiAsrTestRequest,
  AiAsrTestResult,
  AiLocalAsrModelId,
  AiLocalAsrStatus,
  AiSettings
} from '../../../preload'
import { inferAsrDefaultsForProvider } from '../../../shared/aiSettings'
import { readProviderKey } from '../../keyVault'
import type { AiSettingsStore } from '../settingsStore'
import { AliyunBailianAsrProvider } from './aliyunBailianProvider'
import { DeepSeekAsrProvider } from './deepseekAsrProvider'
import { GEOGRAPHY_HOTWORDS } from './geographyHotwords'
import { LocalAsrAssetManager } from './localAssets'
import { OpenAiCompatibleAsrProvider } from './openaiCompatibleProvider'
import { AsrProviderError } from './types'
import type { AsrSpeechProvider, AsrWebSocketFactory, RealtimeAsrSession } from './types'
import { ASR_SAMPLE_RATE_HZ, createTestToneWav, readWavLayout, wavDurationMs } from './wav'
import { AsrWorkerClient } from './workerClient'

export const ASR_STANDALONE_CREDENTIAL_ID = 'ai-asr-standalone'
const MAX_AUDIO_BUFFER_BYTES = 25 * 1024 * 1024
const SEGMENT_TIMEOUT_MS = 60_000
const TEST_TIMEOUT_MS = 20_000

const createElectronWebSocket: AsrWebSocketFactory = (url, headers) => {
  const socket = new net.WebSocket(url, { headers: { ...headers } })
  return {
    send: data => socket.send(data),
    close: () => socket.close(),
    onOpen: listener =>
      socket.addEventListener('open', () => {
        listener()
      }),
    onMessage: listener =>
      socket.addEventListener('message', event => {
        if ('data' in event) {
          listener(event.data)
        }
      }),
    onError: listener =>
      socket.addEventListener('error', () => {
        listener()
      }),
    onClose: listener =>
      socket.addEventListener('close', () => {
        listener()
      })
  }
}

interface ResolvedCloudConfig {
  id: string
  protocol: AiAsrSettings['protocol']
  baseUrl: string
  modelId: string
  apiKey: string
  realtimeStreaming: boolean
}

function resolveCloudConfig(
  settings: AiSettings,
  override?: Partial<
    Pick<
      AiAsrSettings,
      | 'credentialSource'
      | 'reuseProviderId'
      | 'protocol'
      | 'baseUrl'
      | 'modelId'
      | 'realtimeStreaming'
    >
  >
): ResolvedCloudConfig {
  const asr = { ...settings.asr, ...override }
  if (asr.credentialSource === 'reuse') {
    const provider: AiSettings['providers'][number] | undefined =
      settings.providers.find(item => item.id === asr.reuseProviderId) ?? settings.providers[0]
    if (!provider) {
      throw new AsrProviderError('INVALID_CONFIG', '尚未配置可复用的 AI 服务商，请先在设置中配置')
    }
    const inferred = inferAsrDefaultsForProvider(provider)
    const apiKey = readProviderKey(`ai-${provider.id}`) ?? ''
    if (!apiKey) {
      throw new AsrProviderError('INVALID_CONFIG', `服务商「${provider.name}」尚未保存 API Key`)
    }
    const { protocol } = asr
    const baseUrl =
      protocol === 'aliyun-bailian'
        ? asr.baseUrl.trim() || inferred?.baseUrl || 'https://dashscope.aliyuncs.com/api/v1'
        : asr.baseUrl.trim() || provider.baseUrl || inferred?.baseUrl || ''
    const modelId = asr.modelId.trim() || inferred?.modelId || ''
    return {
      id: provider.id,
      protocol,
      baseUrl,
      modelId,
      apiKey,
      realtimeStreaming: protocol === 'aliyun-bailian' && asr.realtimeStreaming
    }
  }
  const apiKey = readProviderKey(ASR_STANDALONE_CREDENTIAL_ID) ?? ''
  return {
    id: 'asr-standalone',
    protocol: asr.protocol,
    baseUrl: asr.baseUrl.trim(),
    modelId: asr.modelId.trim(),
    apiKey,
    realtimeStreaming: asr.protocol === 'aliyun-bailian' && asr.realtimeStreaming
  }
}

function buildCloudProvider(config: ResolvedCloudConfig): AsrSpeechProvider {
  const fetchImpl: typeof fetch = (input, init) => net.fetch(String(input), init)
  if (config.protocol === 'aliyun-bailian') {
    return new AliyunBailianAsrProvider({
      id: config.id,
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      modelId: config.modelId,
      realtimeStreaming: config.realtimeStreaming,
      fetchImpl,
      webSocketFactory: createElectronWebSocket
    })
  }
  if (config.protocol === 'deepseek-asr') {
    return new DeepSeekAsrProvider({
      id: config.id,
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      fetchImpl
    })
  }
  return new OpenAiCompatibleAsrProvider({
    id: config.id,
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    modelId: config.modelId,
    fetchImpl
  })
}

function joinTranscriptParts(parts: readonly string[]): string {
  return parts
    .map(part => part.trim())
    .filter(Boolean)
    .join('')
}

function toUint8Array(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) {
    return value
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value)
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  return null
}

function extractPcmFromWav(bytes: Uint8Array): { pcm16: Uint8Array; sampleRateHz: number } {
  const layout = readWavLayout(bytes)
  if (layout?.format !== 1 || layout.bitsPerSample !== 16 || layout.channels !== 1) {
    throw new AsrProviderError('INVALID_AUDIO', '音频分段必须为 16-bit 单声道 PCM WAV')
  }
  return {
    pcm16: bytes.subarray(layout.dataOffset, layout.dataOffset + layout.dataBytes),
    sampleRateHz: layout.sampleRateHz
  }
}

interface ActiveSession {
  id: string
  sender: WebContents
  mode: 'cloud' | 'local'
  streaming: boolean
  startedAt: number
  abortController: AbortController
  receivedBytes: number
  realtimeSession?: RealtimeAsrSession
  cloudProvider?: AsrSpeechProvider
  localStreamingQueue: Promise<void>
  segmentTexts: Map<number, string>
  segmentTasks: Set<Promise<void>>
  nextAutoSegmentIndex: number
  committedText: string
  partialText: string
  cancelled: boolean
  stopping: boolean
}

function emitEvent(sender: WebContents, event: AiAsrEvent): void {
  if (!sender.isDestroyed()) {
    sender.send('ai:asr-event', event)
  }
}

export class AsrSessionManager {
  private readonly settingsStore: AiSettingsStore
  private readonly assets: LocalAsrAssetManager
  private readonly workerClient = new AsrWorkerClient()
  private active: ActiveSession | null = null

  constructor(settingsStore: AiSettingsStore, userDataPath: string) {
    this.settingsStore = settingsStore
    this.assets = new LocalAsrAssetManager(userDataPath)
  }

  getLocalStatus(): Promise<AiLocalAsrStatus> {
    return this.assets.status()
  }

  async downloadLocalModel(
    sender: WebContents,
    modelId: AiLocalAsrModelId
  ): Promise<AiLocalAsrStatus> {
    let ok = false
    try {
      const nextStatus = await this.assets.downloadModel(modelId, progress => {
        emitEvent(sender, {
          type: 'local-download-progress',
          modelId: progress.modelId,
          phase: progress.phase,
          receivedBytes: progress.receivedBytes,
          totalBytes: progress.totalBytes
        })
      })
      ok = true
      return {
        ...nextStatus,
        activeDownload: null
      }
    } finally {
      emitEvent(sender, {
        type: 'local-download-done',
        modelId,
        ok
      })
    }
  }

  cancelLocalDownload(): void {
    this.assets.cancelDownload()
  }

  async deleteLocalModel(modelId: AiLocalAsrModelId): Promise<AiLocalAsrStatus> {
    if (this.active?.mode === 'local') {
      await this.cancelSession(this.active.id)
    }
    await this.workerClient.unload()
    return this.assets.deleteModel(modelId)
  }

  async testConnection(request: AiAsrTestRequest): Promise<AiAsrTestResult> {
    const config = resolveCloudConfig(this.settingsStore.snapshot(), request)
    const provider = buildCloudProvider(config)
    const wav = createTestToneWav(500, ASR_SAMPLE_RATE_HZ)
    const audio = {
      bytes: wav,
      channels: 1,
      durationMs: 500,
      mimeType: 'audio/wav',
      sampleRateHz: ASR_SAMPLE_RATE_HZ
    }
    const signal = AbortSignal.timeout(TEST_TIMEOUT_MS)
    const startedAt = Date.now()
    if (provider instanceof AliyunBailianAsrProvider) {
      await provider.testConnection(audio, signal)
      return { latencyMs: Date.now() - startedAt }
    }
    try {
      await provider.transcribe(audio, { hotwords: [], language: 'zh', signal })
    } catch (error) {
      if (error instanceof AsrProviderError && error.code === 'EMPTY_RESULT') {
        return { latencyMs: Date.now() - startedAt }
      }
      throw error
    }
    return { latencyMs: Date.now() - startedAt }
  }

  private static async ensureMacMicrophoneAccess(): Promise<void> {
    if (process.platform !== 'darwin') {
      return
    }
    const status = systemPreferences.getMediaAccessStatus('microphone')
    if (status === 'granted') {
      return
    }
    const granted = await systemPreferences.askForMediaAccess('microphone')
    if (!granted) {
      throw new AsrProviderError('INVALID_CONFIG', '请在系统设置中允许咕咕地球访问麦克风')
    }
  }

  async startSession(sender: WebContents): Promise<AiAsrSessionStartResult> {
    if (this.active) {
      await this.cancelSession(this.active.id)
    }
    await AsrSessionManager.ensureMacMicrophoneAccess()
    const settings = this.settingsStore.snapshot()
    const sessionId = randomUUID()
    const abortController = new AbortController()

    if (settings.asr.mode === 'local') {
      const paths = await this.assets.resolveReadyPaths(settings.asr.localModelId)
      await this.workerClient.ensureLoaded(settings.asr.localModelId, {
        runtimeDir: paths.runtimeDir,
        cApiLibraryPath: paths.cApiLibraryPath,
        onnxRuntimePrefix: paths.onnxRuntimePrefix,
        modelDir: paths.modelDir,
        family: paths.spec.family,
        requiredFiles: paths.spec.requiredFiles
      })
      if (paths.spec.streaming) {
        await this.workerClient.startStream()
      }
      this.active = {
        id: sessionId,
        sender,
        mode: 'local',
        streaming: paths.spec.streaming,
        startedAt: Date.now(),
        abortController,
        receivedBytes: 0,
        localStreamingQueue: Promise.resolve(),
        segmentTexts: new Map(),
        segmentTasks: new Set(),
        nextAutoSegmentIndex: 0,
        committedText: '',
        partialText: '',
        cancelled: false,
        stopping: false
      }
      return { sessionId, streaming: paths.spec.streaming }
    }

    const config = resolveCloudConfig(settings)
    const provider = buildCloudProvider(config)
    const session: ActiveSession = {
      id: sessionId,
      sender,
      mode: 'cloud',
      streaming: provider.supportsRealtime,
      startedAt: Date.now(),
      abortController,
      receivedBytes: 0,
      cloudProvider: provider,
      localStreamingQueue: Promise.resolve(),
      segmentTexts: new Map(),
      segmentTasks: new Set(),
      nextAutoSegmentIndex: 0,
      committedText: '',
      partialText: '',
      cancelled: false,
      stopping: false
    }
    if (provider.supportsRealtime && provider.createRealtimeSession) {
      session.realtimeSession = provider.createRealtimeSession({
        hotwords: GEOGRAPHY_HOTWORDS,
        language: 'zh',
        signal: abortController.signal,
        onTranscript: snapshot => {
          if (session.cancelled || this.active?.id !== sessionId) {
            return
          }
          session.committedText = snapshot.committedText
          session.partialText = snapshot.partialText
          emitEvent(sender, {
            sessionId,
            type: 'transcript',
            committedText: snapshot.committedText,
            partialText: snapshot.partialText
          })
        }
      })
    }
    this.active = session
    return { sessionId, streaming: session.streaming }
  }

  pushAudio(sender: WebContents, sessionId: string, rawPcm: unknown): void {
    const session = this.active
    if (
      !session ||
      session.id !== sessionId ||
      session.sender.id !== sender.id ||
      session.stopping
    ) {
      return
    }
    const pcm16 = toUint8Array(rawPcm)
    if (!pcm16 || pcm16.byteLength === 0) {
      return
    }
    session.receivedBytes += pcm16.byteLength
    if (session.receivedBytes > MAX_AUDIO_BUFFER_BYTES) {
      emitEvent(sender, {
        sessionId,
        type: 'error',
        message: '录音时长超出内存上限，请缩短单次口述'
      })
      void this.cancelSession(sessionId)
      return
    }
    if (session.mode === 'cloud' && session.realtimeSession) {
      session.realtimeSession.appendPcm16(pcm16)
      return
    }
    if (session.mode === 'local' && session.streaming) {
      const copy = Uint8Array.from(pcm16)
      session.localStreamingQueue = session.localStreamingQueue
        .then(async () => {
          if (session.cancelled || this.active?.id !== sessionId) {
            return
          }
          const result = await this.workerClient.acceptWaveform(copy, ASR_SAMPLE_RATE_HZ)
          if (this.active?.id !== sessionId || this.active.cancelled) {
            return
          }
          if (
            result.committedText !== session.committedText ||
            result.partialText !== session.partialText
          ) {
            session.committedText = result.committedText
            session.partialText = result.partialText
            emitEvent(sender, {
              sessionId,
              type: 'transcript',
              committedText: result.committedText,
              partialText: result.partialText
            })
          }
        })
        .catch(error => {
          if (!session.cancelled && this.active?.id === sessionId) {
            emitEvent(sender, {
              sessionId,
              type: 'error',
              message: error instanceof Error ? error.message : '本地语音识别失败'
            })
          }
        })
    }
  }

  private static emitOrderedSegments(session: ActiveSession): string {
    const ordered = [...session.segmentTexts.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, value]) => value)
    const committedText = joinTranscriptParts(ordered)
    session.committedText = committedText
    session.partialText = ''
    emitEvent(session.sender, {
      sessionId: session.id,
      type: 'transcript',
      committedText,
      partialText: ''
    })
    return committedText
  }

  private enqueueSegment(
    session: ActiveSession,
    segmentIndex: number,
    wavBytes: Uint8Array
  ): Promise<void> {
    session.receivedBytes += wavBytes.byteLength
    if (session.receivedBytes > MAX_AUDIO_BUFFER_BYTES) {
      return Promise.reject(new AsrProviderError('INVALID_AUDIO', '录音数据超过上限'))
    }
    const copy = Uint8Array.from(wavBytes)
    const durationMs = Math.max(1, wavDurationMs(copy))
    const task = (async () => {
      try {
        let text = ''
        if (session.mode === 'local') {
          const { pcm16, sampleRateHz } = extractPcmFromWav(copy)
          text = await this.workerClient.transcribeOffline(pcm16, sampleRateHz)
        } else if (session.cloudProvider) {
          const signal = AbortSignal.any([
            session.abortController.signal,
            AbortSignal.timeout(SEGMENT_TIMEOUT_MS)
          ])
          const result = await session.cloudProvider.transcribe(
            {
              bytes: copy,
              channels: 1,
              durationMs,
              mimeType: 'audio/wav',
              sampleRateHz: ASR_SAMPLE_RATE_HZ
            },
            { hotwords: GEOGRAPHY_HOTWORDS, language: 'zh', signal }
          )
          text = result.text
        }
        if (session.cancelled) {
          return
        }
        if (text.trim()) {
          session.segmentTexts.set(segmentIndex, text.trim())
          AsrSessionManager.emitOrderedSegments(session)
        }
      } catch (error) {
        if (session.cancelled) {
          return
        }
        if (error instanceof AsrProviderError && error.code === 'EMPTY_RESULT') {
          return
        }
        throw error
      }
    })()
    const tracked = task.catch(error => {
      if (!session.cancelled && this.active?.id === session.id) {
        emitEvent(session.sender, {
          sessionId: session.id,
          type: 'error',
          message: error instanceof Error ? error.message : '语音转写失败'
        })
      }
    })
    session.segmentTasks.add(tracked)
    void tracked.finally(() => {
      session.segmentTasks.delete(tracked)
    })
    return tracked
  }

  async commitSegment(
    sender: WebContents,
    sessionId: string,
    segmentIndex: number,
    rawWav: unknown
  ): Promise<void> {
    const session = this.active
    if (
      !session ||
      session.id !== sessionId ||
      session.sender.id !== sender.id ||
      session.streaming
    ) {
      return
    }
    const wavBytes = toUint8Array(rawWav)
    if (!wavBytes || wavBytes.byteLength < 44) {
      return
    }
    const safeIndex =
      typeof segmentIndex === 'number' && Number.isInteger(segmentIndex) && segmentIndex >= 0
        ? segmentIndex
        : session.nextAutoSegmentIndex
    session.nextAutoSegmentIndex = Math.max(session.nextAutoSegmentIndex, safeIndex + 1)
    await this.enqueueSegment(session, safeIndex, wavBytes)
  }

  async stopSession(
    sender: WebContents,
    sessionId: string,
    rawTailWav?: unknown,
    voiceDetected = true
  ): Promise<string> {
    const session = this.active
    if (!session || session.id !== sessionId || session.sender.id !== sender.id) {
      return ''
    }
    session.stopping = true
    const durationMs = Math.max(1, Date.now() - session.startedAt)
    try {
      let finalText = ''
      if (session.mode === 'cloud' && session.realtimeSession) {
        try {
          const result = await session.realtimeSession.finish(durationMs)
          finalText = result.text.trim()
        } catch (error) {
          if (error instanceof AsrProviderError && error.code === 'EMPTY_RESULT') {
            emitEvent(sender, { sessionId, type: 'done', text: '', noSpeech: true })
            return ''
          }
          throw error
        }
      } else if (session.mode === 'local' && session.streaming) {
        await session.localStreamingQueue
        finalText = (await this.workerClient.finishStream()).trim()
      } else {
        const tailBytes = rawTailWav ? toUint8Array(rawTailWav) : null
        if (tailBytes && tailBytes.byteLength > 44 && voiceDetected) {
          await this.enqueueSegment(session, session.nextAutoSegmentIndex++, tailBytes)
        }
        await Promise.all([...session.segmentTasks])
        finalText = AsrSessionManager.emitOrderedSegments(session)
      }
      if (!session.cancelled) {
        emitEvent(sender, {
          sessionId,
          type: 'done',
          text: finalText,
          ...(finalText ? {} : { noSpeech: true })
        })
      }
      return finalText
    } catch (error) {
      if (!session.cancelled) {
        emitEvent(sender, {
          sessionId,
          type: 'error',
          message: error instanceof Error ? error.message : '语音转写失败'
        })
      }
      return session.committedText
    } finally {
      if (this.active?.id === sessionId) {
        this.active = null
      }
    }
  }

  async cancelSession(sessionId: string): Promise<void> {
    const session = this.active
    if (!session || session.id !== sessionId) {
      return
    }
    session.cancelled = true
    session.stopping = true
    session.abortController.abort()
    session.realtimeSession?.abort()
    this.active = null
    if (session.mode === 'local' && session.streaming) {
      await session.localStreamingQueue.catch(() => {})
      await this.workerClient.finishStream().catch(() => {})
    }
  }

  async dispose(): Promise<void> {
    this.assets.cancelDownload()
    if (this.active) {
      await this.cancelSession(this.active.id)
    }
    await this.workerClient.unload()
  }
}
