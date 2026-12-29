import { randomUUID } from 'node:crypto'

import { net, systemPreferences } from 'electron'
import type { WebContents } from 'electron'

import type {
  AiAsrEvent,
  AiAsrProtocol,
  AiAsrSessionStartResult,
  AiAsrSettings,
  AiAsrStandaloneKeyRequest,
  AiAsrTestRequest,
  AiAsrTestResult,
  AiLocalAsrModelId,
  AiLocalAsrStatus,
  AiSettings,
  ProviderCredentialStatus
} from '../../../preload'
import { inferAsrDefaultsForProvider } from '../../../shared/aiSettings'
import { clearProviderKey, readProviderKey, writeProviderKey } from '../../keyVault'
import type { AiSettingsStore } from '../settingsStore'
import { AliyunBailianAsrProvider, normalizeBailianHttpBaseUrl } from './aliyunBailianProvider'
import { DeepSeekAsrProvider, normalizeDeepSeekAsrBaseUrl } from './deepseekAsrProvider'
import { GEOGRAPHY_HOTWORDS } from './geographyHotwords'
import { LocalAsrAssetManager } from './localAssets'
import { findLocalAsrModelSpec } from './localCatalog'
import { OpenAiCompatibleAsrProvider } from './openaiCompatibleProvider'
import { AsrProviderError, normalizeAsrBaseUrl } from './types'
import type { AsrSpeechProvider, AsrWebSocketFactory, RealtimeAsrSession } from './types'
import { ASR_SAMPLE_RATE_HZ, createTestToneWav, readWavLayout, wavDurationMs } from './wav'
import { AsrWorkerClient } from './workerClient'

export const ASR_STANDALONE_CREDENTIAL_ID = 'asr-standalone'
const MAX_AUDIO_BUFFER_BYTES = 25 * 1024 * 1024
const SEGMENT_TIMEOUT_MS = 60_000
const STOP_FINISH_TIMEOUT_MS = 20_000
const TEST_TIMEOUT_MS = 20_000
const STANDALONE_PROTOCOLS = new Set<AiAsrProtocol>([
  'aliyun-bailian',
  'openai-compatible',
  'deepseek-asr'
])

export interface BoundStandaloneCredential {
  v: 1
  apiKey: string
  protocol: AiAsrProtocol
  baseUrl: string
  updatedAt: number
}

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

export interface ResolvedCloudConfig {
  id: string
  protocol: AiAsrSettings['protocol']
  baseUrl: string
  modelId: string
  apiKey: string
  realtimeStreaming: boolean
}

function originOfEndpoint(rawUrl: string): string {
  const normalized = normalizeAsrBaseUrl(rawUrl)
  return new URL(normalized).origin.toLowerCase()
}

function normalizeEndpointForProtocol(rawUrl: string, protocol: AiAsrSettings['protocol']): string {
  if (protocol === 'aliyun-bailian') {
    return normalizeBailianHttpBaseUrl(rawUrl)
  }
  if (protocol === 'deepseek-asr') {
    return normalizeDeepSeekAsrBaseUrl(rawUrl)
  }
  return normalizeAsrBaseUrl(rawUrl)
}

export function serializeStandaloneCredential(input: {
  apiKey: string
  protocol: AiAsrProtocol
  baseUrl: string
  updatedAt?: number
}): string {
  const key = input.apiKey.trim()
  if (!key) {
    throw new AsrProviderError('INVALID_CONFIG', '请输入 API Key')
  }
  if (!STANDALONE_PROTOCOLS.has(input.protocol)) {
    throw new AsrProviderError('INVALID_CONFIG', '不支持的语音协议')
  }
  const normalizedBaseUrl = normalizeEndpointForProtocol(input.baseUrl, input.protocol)
  const payload: BoundStandaloneCredential = {
    v: 1,
    apiKey: key,
    protocol: input.protocol,
    baseUrl: normalizedBaseUrl,
    updatedAt: input.updatedAt ?? Date.now()
  }
  return JSON.stringify(payload)
}

export function parseStandaloneCredential(
  raw: string | undefined
): BoundStandaloneCredential | null {
  if (!raw) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null
    }
    const record = parsed as Partial<BoundStandaloneCredential>
    if (
      record.v !== 1 ||
      typeof record.apiKey !== 'string' ||
      !record.apiKey.trim() ||
      typeof record.protocol !== 'string' ||
      !STANDALONE_PROTOCOLS.has(record.protocol) ||
      typeof record.baseUrl !== 'string' ||
      !record.baseUrl.trim() ||
      typeof record.updatedAt !== 'number'
    ) {
      return null
    }
    return {
      v: 1,
      apiKey: record.apiKey.trim(),
      protocol: record.protocol,
      baseUrl: normalizeEndpointForProtocol(record.baseUrl, record.protocol),
      updatedAt: record.updatedAt
    }
  } catch {
    return null
  }
}

function verifyBoundStandaloneKey(
  readKey: (id: string) => string | undefined,
  protocol: AiAsrProtocol,
  normalizedBaseUrl: string
): string {
  const bound = parseStandaloneCredential(readKey(ASR_STANDALONE_CREDENTIAL_ID))
  if (!bound) {
    // OpenAI 兼容端点可能无需鉴权（如本机 Whisper 服务），未保存密钥时以空密钥访问
    if (protocol === 'openai-compatible') {
      return ''
    }
    throw new AsrProviderError('INVALID_CONFIG', '请先输入并保存语音 API Key')
  }
  if (bound.protocol !== protocol || bound.baseUrl !== normalizedBaseUrl) {
    throw new AsrProviderError(
      'INVALID_CONFIG',
      '接口地址或协议已变更，请重新输入并保存语音 API Key'
    )
  }
  return bound.apiKey
}

function resolveReusedProviderConfig(
  settings: AiSettings,
  reuseProviderId: string,
  protocol: AiAsrSettings['protocol'],
  preferredBaseUrl: string,
  modelId: string,
  realtimeStreaming: boolean,
  readKey: (id: string) => string | undefined
): ResolvedCloudConfig {
  if (settings.providers.length === 0) {
    throw new AsrProviderError('INVALID_CONFIG', '请先添加 AI 服务商，或改用单独配置')
  }
  const targetId = reuseProviderId.trim()
  if (!targetId) {
    throw new AsrProviderError('INVALID_CONFIG', '请先在设置中选择语音输入使用的服务商')
  }
  const provider = settings.providers.find(item => item.id === targetId)
  if (!provider) {
    throw new AsrProviderError('INVALID_CONFIG', '原服务商已删除，请在设置中重新选择')
  }
  if (!provider.baseUrl.trim()) {
    throw new AsrProviderError('INVALID_CONFIG', `服务商「${provider.name}」尚未填写接口地址`)
  }
  const providerOrigin = originOfEndpoint(provider.baseUrl)
  const inferred = inferAsrDefaultsForProvider(provider)
  const candidateBaseUrl = preferredBaseUrl.trim() || inferred?.baseUrl || provider.baseUrl
  const resolvedBaseUrl = normalizeEndpointForProtocol(candidateBaseUrl, protocol)
  if (originOfEndpoint(resolvedBaseUrl) !== providerOrigin) {
    throw new AsrProviderError(
      'INVALID_CONFIG',
      `当前协议或接口地址与服务商「${provider.name}」不匹配，请切换协议或改用单独配置`
    )
  }
  const apiKey = readKey(`ai-${provider.id}`) ?? ''
  if (!apiKey) {
    throw new AsrProviderError('INVALID_CONFIG', `服务商「${provider.name}」尚未保存 API Key`)
  }
  return {
    id: provider.id,
    protocol,
    baseUrl: resolvedBaseUrl,
    modelId: modelId.trim() || inferred?.modelId || '',
    apiKey,
    realtimeStreaming: protocol === 'aliyun-bailian' && realtimeStreaming
  }
}

export function resolvePersistedCloudConfig(
  settings: AiSettings,
  readKey: (id: string) => string | undefined = readProviderKey
): ResolvedCloudConfig {
  const { asr } = settings
  if (asr.credentialSource === 'reuse') {
    return resolveReusedProviderConfig(
      settings,
      asr.reuseProviderId,
      asr.protocol,
      asr.baseUrl,
      asr.modelId,
      asr.realtimeStreaming,
      readKey
    )
  }
  const resolvedBaseUrl = normalizeEndpointForProtocol(asr.baseUrl, asr.protocol)
  const apiKey = verifyBoundStandaloneKey(readKey, asr.protocol, resolvedBaseUrl)
  return {
    id: ASR_STANDALONE_CREDENTIAL_ID,
    protocol: asr.protocol,
    baseUrl: resolvedBaseUrl,
    modelId: asr.modelId.trim(),
    apiKey,
    realtimeStreaming: asr.protocol === 'aliyun-bailian' && asr.realtimeStreaming
  }
}

export function resolveTestCloudConfig(
  settings: AiSettings,
  request: AiAsrTestRequest,
  readKey: (id: string) => string | undefined = readProviderKey
): ResolvedCloudConfig {
  if (request.credentialSource === 'reuse') {
    return resolveReusedProviderConfig(
      settings,
      request.reuseProviderId,
      request.protocol,
      request.baseUrl,
      request.modelId,
      request.realtimeStreaming,
      readKey
    )
  }
  const draftKey = typeof request.apiKey === 'string' ? request.apiKey.trim() : ''
  if (draftKey) {
    const resolvedBaseUrl = normalizeEndpointForProtocol(request.baseUrl, request.protocol)
    return {
      id: ASR_STANDALONE_CREDENTIAL_ID,
      protocol: request.protocol,
      baseUrl: resolvedBaseUrl,
      modelId: request.modelId.trim(),
      apiKey: draftKey,
      realtimeStreaming: request.protocol === 'aliyun-bailian' && request.realtimeStreaming
    }
  }
  const persisted = settings.asr
  if (persisted.credentialSource !== 'standalone') {
    throw new AsrProviderError('INVALID_CONFIG', '请先点击右下角「保存设置」，再测试已保存的密钥')
  }
  if (request.protocol !== persisted.protocol) {
    throw new AsrProviderError('INVALID_CONFIG', '协议已修改，请先点击右下角「保存设置」再测试')
  }
  let persistedBaseUrl: string
  try {
    persistedBaseUrl = normalizeEndpointForProtocol(persisted.baseUrl, persisted.protocol)
  } catch {
    throw new AsrProviderError(
      'INVALID_CONFIG',
      '请先填写接口地址并点击右下角「保存设置」，再测试已保存的密钥'
    )
  }
  const requestedBaseUrl = normalizeEndpointForProtocol(
    request.baseUrl.trim() || persisted.baseUrl,
    request.protocol
  )
  if (requestedBaseUrl !== persistedBaseUrl) {
    throw new AsrProviderError('INVALID_CONFIG', '接口地址已修改，请先点击右下角「保存设置」再测试')
  }
  const apiKey = verifyBoundStandaloneKey(readKey, persisted.protocol, persistedBaseUrl)
  return {
    id: ASR_STANDALONE_CREDENTIAL_ID,
    protocol: persisted.protocol,
    baseUrl: persistedBaseUrl,
    modelId: request.modelId.trim() || persisted.modelId.trim(),
    apiKey,
    realtimeStreaming: persisted.protocol === 'aliyun-bailian' && request.realtimeStreaming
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
  detachSender: () => void
  mode: 'cloud' | 'local'
  localModelId?: AiLocalAsrModelId
  streaming: boolean
  localStreamGen: number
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

interface PendingStartup {
  seq: number
  mode?: 'cloud' | 'local'
  localModelId?: AiLocalAsrModelId
  abortController: AbortController
  detachSender: () => void
}

function bindSenderLifecycle(sender: WebContents, onInvalidate: () => void): () => void {
  if (sender.isDestroyed()) {
    onInvalidate()
    return () => {}
  }
  let detached = false
  const detach = (): void => {
    if (detached) {
      return
    }
    detached = true
    sender.off('destroyed', onDestroyed)
    sender.off('did-start-navigation', onNavigation)
  }
  const onDestroyed = (): void => {
    detach()
    onInvalidate()
  }
  const onNavigation = (details: { isMainFrame: boolean; isSameDocument: boolean }): void => {
    if (details.isMainFrame && !details.isSameDocument) {
      detach()
      onInvalidate()
    }
  }
  sender.on('destroyed', onDestroyed)
  sender.on('did-start-navigation', onNavigation)
  return detach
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
  private readonly isAuthorizedSender: (sender: WebContents) => boolean
  private active: ActiveSession | null = null
  private pendingStartup: PendingStartup | null = null
  private startupSeq = 0
  private localEngineQueue: Promise<void> = Promise.resolve()
  private localEngineEpoch = 0
  private nextLocalStreamGen = 0
  private openLocalStreamGen = 0
  private disposed = false

  constructor(
    settingsStore: AiSettingsStore,
    userDataPath: string,
    isAuthorizedSender: (sender: WebContents) => boolean = sender => !sender.isDestroyed()
  ) {
    this.settingsStore = settingsStore
    this.assets = new LocalAsrAssetManager(userDataPath)
    this.isAuthorizedSender = isAuthorizedSender
  }

  assertSenderAuthorized(sender?: WebContents): void {
    if (sender && !this.isAuthorizedSender(sender)) {
      throw new AsrProviderError('INVALID_CONFIG', '当前窗口无权调用语音识别服务')
    }
  }

  private currentActive(): ActiveSession | null {
    return this.active
  }

  private enqueueLocalEngine<T>(operation: () => Promise<T>): Promise<T> {
    const epoch = this.localEngineEpoch
    const guarded = (): Promise<T> => {
      if (this.disposed || this.localEngineEpoch !== epoch) {
        return Promise.reject(new AsrProviderError('ABORTED', '语音识别服务已关闭'))
      }
      return operation()
    }
    const run = this.localEngineQueue.then(guarded, guarded)
    this.localEngineQueue = run.then(
      () => {},
      () => {}
    )
    return run
  }

  private async closeLocalStreamGen(streamGen: number): Promise<string> {
    if (streamGen <= 0 || this.openLocalStreamGen !== streamGen) {
      return ''
    }
    this.openLocalStreamGen = 0
    return (await this.workerClient.finishStream()).trim()
  }

  getStandaloneKeyStatus(sender?: WebContents): ProviderCredentialStatus {
    this.assertSenderAuthorized(sender)
    const bound = parseStandaloneCredential(readProviderKey(ASR_STANDALONE_CREDENTIAL_ID))
    if (!bound) {
      return { configured: false, updatedAt: null }
    }
    return { configured: true, updatedAt: bound.updatedAt }
  }

  setStandaloneKey(
    request: AiAsrStandaloneKeyRequest,
    sender?: WebContents
  ): ProviderCredentialStatus {
    this.assertSenderAuthorized(sender)
    const updatedAt = Date.now()
    const serialized = serializeStandaloneCredential({
      apiKey: request.apiKey,
      protocol: request.protocol,
      baseUrl: request.baseUrl,
      updatedAt
    })
    writeProviderKey(ASR_STANDALONE_CREDENTIAL_ID, serialized)
    return { configured: true, updatedAt }
  }

  clearStandaloneKey(sender?: WebContents): ProviderCredentialStatus {
    this.assertSenderAuthorized(sender)
    clearProviderKey(ASR_STANDALONE_CREDENTIAL_ID)
    return { configured: false, updatedAt: null }
  }

  getLocalStatus(sender?: WebContents): Promise<AiLocalAsrStatus> {
    this.assertSenderAuthorized(sender)
    return this.assets.status()
  }

  async downloadLocalModel(
    sender: WebContents,
    modelId: AiLocalAsrModelId
  ): Promise<AiLocalAsrStatus> {
    this.assertSenderAuthorized(sender)
    const spec = findLocalAsrModelSpec(modelId)
    let ok = false
    try {
      const nextStatus = await this.assets.downloadModel(spec.id, progress => {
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
        modelId: spec.id,
        ok
      })
    }
  }

  cancelLocalDownload(sender?: WebContents): void {
    this.assertSenderAuthorized(sender)
    this.assets.cancelDownload()
  }

  async deleteLocalModel(
    modelId: AiLocalAsrModelId,
    sender?: WebContents
  ): Promise<AiLocalAsrStatus> {
    this.assertSenderAuthorized(sender)
    const spec = findLocalAsrModelSpec(modelId)
    return this.assets.deleteModel(spec.id, async ({ removingLastModel }) => {
      if (
        this.pendingStartup?.mode === 'local' &&
        (removingLastModel || this.pendingStartup.localModelId === spec.id)
      ) {
        this.startupSeq += 1
        this.pendingStartup.abortController.abort()
        this.pendingStartup.detachSender()
        this.pendingStartup = null
      }
      if (
        this.active?.mode === 'local' &&
        (removingLastModel || this.active.localModelId === spec.id)
      ) {
        const activeSession = this.active
        emitEvent(activeSession.sender, {
          sessionId: activeSession.id,
          type: 'error',
          message: '当前使用的本地模型已被删除，录音已停止'
        })
        await this.cancelSession(activeSession.id)
      }
      if (removingLastModel || this.workerClient.getLoadedModelId() === spec.id) {
        await this.enqueueLocalEngine(() => this.workerClient.unload())
      }
    })
  }

  async testConnection(request: AiAsrTestRequest, sender?: WebContents): Promise<AiAsrTestResult> {
    this.assertSenderAuthorized(sender)
    const config = resolveTestCloudConfig(this.settingsStore.snapshot(), request)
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
    this.assertSenderAuthorized(sender)
    if (this.disposed || sender.isDestroyed()) {
      throw new AsrProviderError('ABORTED', '页面已关闭，语音会话已取消')
    }
    const seq = ++this.startupSeq
    if (this.pendingStartup) {
      this.pendingStartup.abortController.abort()
      this.pendingStartup.detachSender()
      this.pendingStartup = null
    }
    const initialSettings = this.settingsStore.snapshot()
    const sessionId = randomUUID()
    const abortController = new AbortController()
    const detachSender = bindSenderLifecycle(sender, () => {
      abortController.abort()
      if (this.active?.id === sessionId) {
        void this.cancelSession(sessionId)
      }
    })
    const pending: PendingStartup = {
      seq,
      mode: initialSettings.asr.mode,
      localModelId:
        initialSettings.asr.mode === 'local' ? initialSettings.asr.localModelId : undefined,
      abortController,
      detachSender
    }
    this.pendingStartup = pending

    const assertAlive = (): void => {
      if (
        this.disposed ||
        abortController.signal.aborted ||
        sender.isDestroyed() ||
        this.startupSeq !== seq
      ) {
        throw new AsrProviderError('ABORTED', '语音会话启动已取消')
      }
    }

    let promoted = false

    try {
      if (this.active) {
        await this.cancelSession(this.active.id)
      }
      assertAlive()
      await AsrSessionManager.ensureMacMicrophoneAccess()
      assertAlive()
      const settings = this.settingsStore.snapshot()
      pending.mode = settings.asr.mode
      pending.localModelId = settings.asr.mode === 'local' ? settings.asr.localModelId : undefined

      if (settings.asr.mode === 'local') {
        const targetModelId = settings.asr.localModelId
        await this.assets.resolveReadyPaths(targetModelId)
        assertAlive()
        const localStart = await this.enqueueLocalEngine(async () => {
          assertAlive()
          const readyPaths = await this.assets.resolveReadyPaths(targetModelId)
          assertAlive()
          let loaded = false
          let streamGen = 0
          try {
            await this.workerClient.ensureLoaded(targetModelId, {
              runtimeDir: readyPaths.runtimeDir,
              cApiLibraryPath: readyPaths.cApiLibraryPath,
              onnxRuntimePrefix: readyPaths.onnxRuntimePrefix,
              modelDir: readyPaths.modelDir,
              family: readyPaths.spec.family,
              requiredFiles: readyPaths.spec.requiredFiles
            })
            loaded = true
            assertAlive()
            if (readyPaths.spec.streaming) {
              await this.workerClient.startStream()
              streamGen = ++this.nextLocalStreamGen
              this.openLocalStreamGen = streamGen
              assertAlive()
            }
            return { streamGen, streaming: readyPaths.spec.streaming }
          } catch (error) {
            if (streamGen > 0) {
              await this.closeLocalStreamGen(streamGen).catch(() => '')
            }
            if (loaded && !this.currentActive()) {
              this.workerClient.releaseSession()
            }
            throw error
          }
        })
        this.active = {
          id: sessionId,
          sender,
          detachSender,
          mode: 'local',
          localModelId: targetModelId,
          streaming: localStart.streaming,
          localStreamGen: localStart.streamGen,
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
        promoted = true
        return { sessionId, streaming: localStart.streaming }
      }

      const config = resolvePersistedCloudConfig(settings)
      const provider = buildCloudProvider(config)
      const session: ActiveSession = {
        id: sessionId,
        sender,
        detachSender,
        mode: 'cloud',
        streaming: provider.supportsRealtime,
        localStreamGen: 0,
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
            if (session.cancelled || this.currentActive()?.id !== sessionId) {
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
      promoted = true
      return { sessionId, streaming: session.streaming }
    } finally {
      if (this.pendingStartup === pending) {
        this.pendingStartup = null
      }
      if (!promoted) {
        detachSender()
      }
    }
  }

  pushAudio(sender: WebContents, sessionId: string, rawPcm: unknown): void {
    if (!this.isAuthorizedSender(sender)) {
      return
    }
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
        message: '单次录音过长，请分段输入'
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
      const expectedGen = session.localStreamGen
      session.localStreamingQueue = session.localStreamingQueue
        .then(() =>
          this.enqueueLocalEngine(async () => {
            if (
              session.cancelled ||
              this.currentActive()?.id !== sessionId ||
              this.openLocalStreamGen !== expectedGen
            ) {
              return
            }
            const result = await this.workerClient.acceptWaveform(copy, ASR_SAMPLE_RATE_HZ)
            const latest = this.currentActive()
            if (
              latest?.id !== sessionId ||
              latest.cancelled ||
              this.openLocalStreamGen !== expectedGen
            ) {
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
        )
        .catch(error => {
          if (!session.cancelled && this.currentActive()?.id === sessionId) {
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
          text = await this.enqueueLocalEngine(async () => {
            if (session.cancelled || this.disposed) {
              return ''
            }
            return this.workerClient.transcribeOffline(pcm16, sampleRateHz)
          })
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
      if (!session.cancelled && this.currentActive()?.id === session.id) {
        emitEvent(session.sender, {
          sessionId: session.id,
          type: 'error',
          message: error instanceof Error ? error.message : '语音识别失败'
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
    if (!this.isAuthorizedSender(sender)) {
      return
    }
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
    this.assertSenderAuthorized(sender)
    const session = this.active
    if (!session || session.id !== sessionId || session.sender.id !== sender.id) {
      return ''
    }
    session.stopping = true
    const durationMs = Math.max(1, Date.now() - session.startedAt)
    try {
      let finalText = ''
      if (session.mode === 'cloud' && session.realtimeSession) {
        const stopSignal = AbortSignal.any([
          session.abortController.signal,
          AbortSignal.timeout(STOP_FINISH_TIMEOUT_MS)
        ])
        try {
          const result = await session.realtimeSession.finish(durationMs, stopSignal)
          finalText = result.text.trim()
        } catch (error) {
          if (error instanceof AsrProviderError && error.code === 'EMPTY_RESULT') {
            emitEvent(sender, { sessionId, type: 'done', text: '', noSpeech: true })
            return ''
          }
          throw error
        }
      } else if (session.mode === 'local' && session.streaming) {
        await session.localStreamingQueue.catch(() => {})
        finalText = await this.enqueueLocalEngine(() =>
          this.closeLocalStreamGen(session.localStreamGen)
        )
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
          message: error instanceof Error ? error.message : '语音识别失败'
        })
      }
      return session.committedText
    } finally {
      session.detachSender()
      if (this.currentActive()?.id === sessionId) {
        this.active = null
      }
      if (session.mode === 'local' && !this.currentActive() && !this.pendingStartup) {
        this.workerClient.releaseSession()
      }
    }
  }

  async cancelSession(sessionId: string, sender?: WebContents): Promise<void> {
    if (sender) {
      this.assertSenderAuthorized(sender)
    }
    const session = this.active
    if (!session || session.id !== sessionId) {
      return
    }
    if (sender && session.sender.id !== sender.id) {
      return
    }
    session.cancelled = true
    session.stopping = true
    session.detachSender()
    session.abortController.abort()
    session.realtimeSession?.abort()
    this.active = null
    if (session.mode === 'local') {
      if (session.streaming) {
        await session.localStreamingQueue.catch(() => {})
        await this.enqueueLocalEngine(() =>
          this.closeLocalStreamGen(session.localStreamGen).catch(() => '')
        ).catch(() => '')
      }
      if (!this.disposed && !this.currentActive() && !this.pendingStartup) {
        this.workerClient.releaseSession()
      }
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.startupSeq += 1
    this.localEngineEpoch += 1
    this.openLocalStreamGen = 0
    if (this.pendingStartup) {
      this.pendingStartup.abortController.abort()
      this.pendingStartup.detachSender()
      this.pendingStartup = null
    }
    this.assets.cancelDownload()
    const session = this.active
    if (session) {
      session.cancelled = true
      session.stopping = true
      session.detachSender()
      session.abortController.abort()
      session.realtimeSession?.abort()
      this.active = null
    }
    await this.workerClient.forceTerminate()
  }
}
