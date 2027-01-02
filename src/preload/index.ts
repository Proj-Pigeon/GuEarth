import '@sentry/electron/preload'
import { contextBridge, ipcRenderer } from 'electron'

import type {
  LaboratoryProvider,
  LaboratoryProviderInput,
  OnlineDataSnapshot
} from '../common/onlineData'
import type { PerformanceMode } from '../common/performanceBudget'
import type {
  AccountPhase,
  AccountProfile,
  AccountRole,
  AccountState
} from '../common/pigeonCloudAuth'
import type { PoiStatisticsRequest, PoiStatisticsResult } from '../common/poiStatistics'
import type { EnsoPhase } from '../common/thematicState'
import { isThemeMode } from '../common/themeMode'
import type { ResolvedTheme, ThemeMode } from '../common/themeMode'
import type { TiandituKeyType } from '../common/tianditu'
import type {
  MirrorEndpointId,
  MirrorEndpointPreference,
  MirrorEndpointProbeResult,
  TileMirrorMode
} from '../common/tileMirror'
import type { TouchInteractionMode } from '../common/touchInteraction'
import type {
  ConversationSearchHit,
  HawdbStatusInfo,
  MemoryRecallMatch
} from '../main/ai/hawdb/protocol'

export interface ProviderCredentialStatus {
  configured: boolean
  updatedAt: number | null
}

export interface GuEarthSettings {
  selectedImageryProviderId: string
  selectedTerrainProviderId: string
  terrainExaggeration: number
  terrainLighting: boolean
  tileCacheEnabled: boolean
  tileMirrorMode: TileMirrorMode
  tileMirrorSource: MirrorEndpointPreference
  mirrorConsentPrompted: boolean
  touchInteractionMode: TouchInteractionMode
  themeMode: ThemeMode
  networkProxy: string
  providerStyles: Record<string, string>
  categoryProviders: Record<string, string>
  tiandituAnnotations: boolean
  tiandituBoundaries: boolean
  tiandituKeyType: TiandituKeyType
  tiandituReferer: string
  providerCredentials: Record<string, ProviderCredentialStatus>
  sceneMode: '2D' | '3D'
  performanceMode: PerformanceMode
  setupGuideDismissed: boolean | null
  errorReportingEnabled: boolean
  telemetryEnabled: boolean
  aiTelemetryEnabled: boolean
}

export interface GuEarthSettingsPatch {
  selectedImageryProviderId?: string
  selectedTerrainProviderId?: string
  terrainExaggeration?: number
  terrainLighting?: boolean
  tileCacheEnabled?: boolean
  tileMirrorMode?: TileMirrorMode
  tileMirrorSource?: MirrorEndpointPreference
  mirrorConsentPrompted?: boolean
  touchInteractionMode?: TouchInteractionMode
  themeMode?: ThemeMode
  networkProxy?: string
  providerStyles?: Record<string, string>
  categoryProviders?: Record<string, string>
  tiandituAnnotations?: boolean
  tiandituBoundaries?: boolean
  tiandituKeyType?: TiandituKeyType
  tiandituReferer?: string
  sceneMode?: '2D' | '3D'
  performanceMode?: PerformanceMode
  setupGuideDismissed?: boolean
  errorReportingEnabled?: boolean
  telemetryEnabled?: boolean
  aiTelemetryEnabled?: boolean
}

export interface TileMirrorStatus {
  mode: TileMirrorMode
  sourcePreference?: MirrorEndpointPreference
  activeEndpoint?: MirrorEndpointId
  probingEndpoints?: boolean
  endpointProbes?: MirrorEndpointProbeResult[]
  mirroredProviders: string[]
  fallenBackProviders?: string[]
  notice: string
}

export interface NetworkProxyTestResult {
  ok: boolean
  elapsedMs: number
  error: string
}

export interface TiandituKeyTestOptions {
  apiKey?: string
  keyType?: TiandituKeyType
  referer?: string
}

export interface TiandituKeyTestResult {
  ok: boolean
  elapsedMs: number
  error: string
}

export interface TileKey {
  providerId: string
  styleId: string
  level: number
  x: number
  y: number
}

export interface TileCacheEntry extends TileKey {
  data: ArrayBuffer
  contentType: string
  expiresAt: number | null
}

export interface TileCacheStats {
  files: number
  bytes: number
}

export interface GeoPosition {
  longitude: number
  latitude: number
  height: number
}

export interface StoredShape {
  id: string
  kind: 'point' | 'polyline' | 'polygon' | 'arrow' | 'text'
  positions: GeoPosition[]
  annotation: string
  color: string
  textColor: string
  fontFamily: string
  fontSize: number
  textFrame: boolean
  lineWidth: number
  createdAt: number
}

export type AnnotationEntry =
  | { type: 'folder'; id: string; name: string; children: AnnotationEntry[] }
  | { type: 'shape'; id: string }

export interface AnnotationDocument {
  shapes: StoredShape[]
  entries: AnnotationEntry[]
}

export type AiProtocol = 'openai' | 'anthropic'
export type AiThinkingLevel = 'low' | 'medium' | 'high'

export interface AiModelConfig {
  id: string
  label: string
  contextWindow: number
  streaming: boolean
  vision: boolean
  thinking: boolean
  thinkingLevel: AiThinkingLevel
  enabled: boolean
}

export interface AiProviderConfig {
  id: string
  name: string
  protocol: AiProtocol
  baseUrl: string
  models: AiModelConfig[]
  promptCaching?: boolean
}

export interface AiModelImportRequest {
  id: string
  name: string
  protocol: AiProtocol
  baseUrl: string
  models: AiModelConfig[]
  ids?: string[]
  modelGroupCompat?: boolean
}

export interface AiModelImportRow extends AiModelConfig {
  matched: boolean
  failureReason?: string
  existing: boolean
}

export interface AiModelImportResult {
  models: AiModelImportRow[]
  source: string
}

export interface AiModelTestRequest {
  id: string
  name: string
  protocol: AiProtocol
  baseUrl: string
  modelId: string
}

export interface AiModelTestResult {
  latencyMs: number
}

export interface AiSearchProviderConfig {
  id: string
  name: string
  kind: 'baidu'
}

export interface AiSearchReference {
  title: string
  url: string
  content: string
  website: string
  date: string
}

export type AiAsrMode = 'cloud' | 'local'
export type AiAsrProtocol = 'aliyun-bailian' | 'openai-compatible' | 'deepseek-asr'
export type AiAsrCredentialSource = 'reuse' | 'standalone'
export type AiLocalAsrModelId =
  | 'zipformer-zh-en-streaming'
  | 'sense-voice-int8'
  | 'whisper-base-int8'
  | 'whisper-small-int8'

export interface AiAsrSettings {
  mode: AiAsrMode
  credentialSource: AiAsrCredentialSource
  reuseProviderId: string
  protocol: AiAsrProtocol
  baseUrl: string
  modelId: string
  realtimeStreaming: boolean
  localModelId: AiLocalAsrModelId
  microphoneDeviceId: string
  microphoneLabel: string
}

export interface AiAsrStandaloneKeyRequest {
  apiKey: string
  protocol: AiAsrProtocol
  baseUrl: string
}

export interface AiAsrTestRequest {
  credentialSource: AiAsrCredentialSource
  reuseProviderId: string
  protocol: AiAsrProtocol
  baseUrl: string
  modelId: string
  realtimeStreaming: boolean
  apiKey?: string
}

export interface AiAsrTestResult {
  latencyMs: number
}

export interface AiAsrSessionStartResult {
  sessionId: string
  streaming: boolean
}

export type AiLocalAsrDownloadPhase = 'downloading' | 'verifying' | 'extracting'

export interface AiLocalAsrActiveDownload {
  modelId: AiLocalAsrModelId
  phase: AiLocalAsrDownloadPhase
  receivedBytes: number
  totalBytes: number
}

export interface AiLocalAsrModelStatus {
  id: AiLocalAsrModelId
  label: string
  description: string
  sizeBytes: number
  streaming: boolean
  installed: boolean
}

export interface AiLocalAsrStatus {
  supported: boolean
  platformKey: string
  runtimeInstalled: boolean
  models: AiLocalAsrModelStatus[]
  activeDownload?: AiLocalAsrActiveDownload | null
}

export type AiAsrEvent =
  | {
      sessionId: string
      type: 'transcript'
      committedText: string
      partialText: string
    }
  | { sessionId: string; type: 'done'; text: string; noSpeech?: boolean }
  | { sessionId: string; type: 'error'; message: string }
  | {
      type: 'local-download-progress'
      modelId: AiLocalAsrModelId
      phase: AiLocalAsrDownloadPhase
      receivedBytes: number
      totalBytes: number
    }
  | {
      type: 'local-download-done'
      modelId: AiLocalAsrModelId
      ok: boolean
    }

export interface AiSettings {
  providers: AiProviderConfig[]
  activeProviderId: string
  activeModelId: string
  searchProviders: AiSearchProviderConfig[]
  activeSearchProviderId: string
  skipDeleteConversationConfirm: boolean
  memoryEnabled: boolean
  socraticEnabled: boolean
  asr: AiAsrSettings
}

export interface AgentMemory {
  id: string
  content: string
  source: 'user' | 'agent'
  createdAt: number
}

export interface AiChatTurn {
  role: 'user' | 'assistant'
  content: string
}

export interface AiContextEntry {
  role: 'user' | 'assistant' | 'tool'
  content: string
  callId?: string
  name?: string
  isError?: boolean
}

export interface AiContextCategory {
  key: 'system' | 'user' | 'assistant' | 'tool'
  label: string
  tokens: number
  ratio: number
}

export interface AiTokenUsage {
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  cacheWriteTokens: number
}

export interface AiContextStats {
  usedTokens: number
  contextWindow: number
  usagePercent: number
  categories: AiContextCategory[]
  lastUsage?: AiTokenUsage | null
}

export interface AiContextCompressionResult {
  summary: string
  retainedTurns: AiChatTurn[]
  stats: AiContextStats
  beforeTokens: number
  afterTokens: number
}

export interface AiToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export type AiChatEvent =
  | { sessionId: string; type: 'reasoning-delta'; text: string }
  | { sessionId: string; type: 'text-delta'; text: string }
  | { sessionId: string; type: 'tool-start'; callId: string; name: string; args: unknown }
  | {
      sessionId: string
      type: 'tool-end'
      callId: string
      ok: boolean
      summary: string
      result: string
      references?: AiSearchReference[]
    }
  | { sessionId: string; type: 'execute-tool'; callId: string; name: string; args: unknown }
  | { sessionId: string; type: 'context-stats'; stats: AiContextStats }
  | { sessionId: string; type: 'context-compression-start' }
  | {
      sessionId: string
      type: 'context-compressed'
      summary: string
      retainedTurns: AiChatTurn[]
      stats: AiContextStats
      beforeTokens: number
      afterTokens: number
    }
  | { sessionId: string; type: 'context-compression-error'; message: string }
  | { sessionId: string; type: 'model-retry'; attempt: number; maxRetries: number; reason: string }
  | { sessionId: string; type: 'done' }
  | { sessionId: string; type: 'error'; message: string }

export interface StoredAiToolStep {
  callId: string
  name: string
  args: Record<string, unknown>
  status: 'running' | 'ok' | 'error'
  summary: string
  result: string
  references: AiSearchReference[]
}

export type StoredAiPart =
  | { kind: 'reasoning'; id: string; text: string; ms: number; startedAt: number }
  | { kind: 'text'; text: string }
  | { kind: 'tool'; step: StoredAiToolStep }

export interface StoredAiMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  parts: StoredAiPart[]
  status: 'done' | 'error'
  error: string
}

export interface StoredAiCompression {
  summary: string
  coveredMessageIds: string[]
}

export interface StoredAiConversationSummary {
  id: string
  title: string
  createdAt: number
  updatedAt: number
}

export interface StoredAiConversation extends StoredAiConversationSummary {
  messages: StoredAiMessage[]
  compression?: StoredAiCompression
}

export type {
  ConversationSearchHit as AiConversationSearchHit,
  HawdbStatusInfo as AiHawdbStatus,
  MemoryRecallMatch as AiMemoryRecallMatch
}

type AiConversationSearchHit = ConversationSearchHit
type AiMemoryRecallMatch = MemoryRecallMatch
type AiHawdbStatus = HawdbStatusInfo

export interface PlaceSuggestion {
  name: string
  province: string
  city: string
  district: string
  address: string
  type: string
  longitude: number
  latitude: number
}

export interface PlaceSearchResult {
  query: string
  places: PlaceSuggestion[]
  note?: string
  error?: string
  source?: PlaceSearchProvider
  fellBackFrom?: PlaceSearchProvider
  superseded?: boolean
}

export interface EarthquakeEvent {
  magnitude: number
  longitude: number
  latitude: number
  depthKm: number
  place: string
  time: number
}

export interface EarthquakeFeed {
  fetchedAt: number
  events: EarthquakeEvent[]
  stale?: boolean
}

export interface ProvinceFeature {
  name: string
  adcode: number
  center: [number, number]
  centroid: [number, number]
  polygons: number[][][][]
}

export interface ProvinceGeoDocument {
  features: ProvinceFeature[]
}

export interface HighResLandFeature {
  name: string
  polygons: number[][][][]
}

export interface HighResLandGeoDocument {
  features: HighResLandFeature[]
}

export interface YangtzeCoastlineDocument {
  bbox: [number, number, number, number]
  lines: number[][][]
}

export type PlaceSearchProvider = 'amap' | 'baidu'

export type {
  PoiCategoryCount,
  PoiStatisticsRequest,
  PoiStatisticsResult
} from '../common/poiStatistics'

export interface SceneCamera {
  longitude: number
  latitude: number
  height: number
  heading: number
  pitch: number
}

export interface SceneSimTime {
  date: string
  hour: number
}

export interface SceneSnapshot {
  camera: SceneCamera
  basemapId: string
  styleId?: string
  overlays: string[]
  month: number
  simTime: SceneSimTime | null
  motionPanel: string | null
  ensoPhase: EnsoPhase
  seaLevelRise: number
  transportYear: number
}

export interface TeachingScene {
  id: string
  name: string
  narration: string
  dwellMs: number
  flyDurationMs: number
  snapshot: SceneSnapshot
  createdAt: number
}

export interface SceneDocument {
  scenes: TeachingScene[]
}

export interface RecordingSaveResult {
  path: string
  bytes: number
  fps?: number
  cancelled?: boolean
}

export interface OffscreenRecordingAnnotation {
  sceneId: string
  kind: 'point' | 'polyline' | 'polygon'
  name: string
  positions: GeoPosition[]
  color: string
  textColor: string
  fontFamily: string
  fontSize: number
  textFrame: boolean
  lineWidth: number
}

export interface OffscreenRecordingTerrain {
  providerId: string
  exaggeration: number
  lighting: boolean
}

export type OffscreenPrewarmQuality = 'standard' | 'high' | 'ultra'

export interface OffscreenRecordingScript {
  title: string
  scenes: TeachingScene[]
  annotations: OffscreenRecordingAnnotation[]
  terrain: OffscreenRecordingTerrain
  seaLevelHeights?: (number | null)[]
  prewarmQuality: OffscreenPrewarmQuality
  performanceMode?: PerformanceMode
  centerTarget: boolean
  width: number
  height: number
  fps: number
}

export interface OffscreenRecordingProbeResult {
  fps: number
  frames: number
}

export interface OffscreenRecordingProgress {
  phase: 'preparing' | 'recording' | 'motion'
  sceneIndex: number
  totalScenes: number
  timedOut?: boolean
  moving?: boolean
}

export type UpdatePackageKind = 'nsis' | 'appimage' | 'deb'

export interface UpdateState {
  status: 'idle' | 'available' | 'downloading' | 'ready'
  currentVersion: string
  version: string
  received: number
  total: number
  notes: string
  packageKind: UpdatePackageKind | ''
}

export type UpdateCheckOutcome = 'available' | 'latest' | 'failed' | 'disabled'

export interface WindowControlsState {
  maximized: boolean
  fullScreen: boolean
  platform: string
}

export interface InitialThemeBootstrap {
  themeMode: ThemeMode
  resolvedTheme: ResolvedTheme
}

function readInitialThemeBootstrap(): InitialThemeBootstrap {
  try {
    const raw = ipcRenderer.sendSync('app:initial-theme') as
      | Partial<InitialThemeBootstrap>
      | undefined
    if (
      raw &&
      isThemeMode(raw.themeMode) &&
      (raw.resolvedTheme === 'dark' || raw.resolvedTheme === 'light')
    ) {
      return {
        themeMode: raw.themeMode,
        resolvedTheme: raw.resolvedTheme
      }
    }
  } catch {
    void 0
  }
  return { themeMode: 'light', resolvedTheme: 'light' }
}

const initialTheme = readInitialThemeBootstrap()

interface PreloadDocumentElement {
  classList: { toggle: (token: string, force?: boolean) => boolean }
  style: { colorScheme: string }
  dataset: Record<string, string | undefined>
}

interface PreloadGlobal {
  document?: { documentElement?: PreloadDocumentElement | null }
  addEventListener?: (type: string, listener: () => void, options?: { once?: boolean }) => void
}

function applyInitialDocumentAttributes(): void {
  const host = globalThis as unknown as PreloadGlobal
  const root = host.document?.documentElement
  if (!root) {
    return
  }
  root.classList.toggle('dark', initialTheme.resolvedTheme === 'dark')
  root.style.colorScheme = initialTheme.resolvedTheme
  root.dataset.platform = process.platform
}

applyInitialDocumentAttributes()
const preloadHost = globalThis as unknown as PreloadGlobal
if (!preloadHost.document?.documentElement && typeof preloadHost.addEventListener === 'function') {
  preloadHost.addEventListener('DOMContentLoaded', applyInitialDocumentAttributes, { once: true })
}

export type { AccountPhase, AccountProfile, AccountRole, AccountState }

export type UpdaterEvent =
  | { type: 'available'; version: string; notes: string; packageKind: UpdatePackageKind }
  | { type: 'progress'; received: number; total: number }
  | { type: 'downloaded'; version: string; packageKind: UpdatePackageKind }
  | { type: 'error'; message: string }

const api = {
  platform: process.platform,
  initialTheme,
  versions: {
    electron: process.versions.electron,
    node: process.versions.node,
    chrome: process.versions.chrome
  },
  settings: {
    get: (): Promise<GuEarthSettings> => ipcRenderer.invoke('settings:get'),
    update: (patch: GuEarthSettingsPatch): Promise<GuEarthSettings> =>
      ipcRenderer.invoke('settings:update', patch),
    setProviderApiKey: (providerId: string, apiKey: string): Promise<ProviderCredentialStatus> =>
      ipcRenderer.invoke('settings:set-provider-api-key', providerId, apiKey),
    clearProviderApiKey: (providerId: string): Promise<ProviderCredentialStatus> =>
      ipcRenderer.invoke('settings:clear-provider-api-key', providerId),
    hasProviderApiKey: (providerId: string): Promise<ProviderCredentialStatus> =>
      ipcRenderer.invoke('settings:has-provider-api-key', providerId),
    testNetworkProxy: (proxy: string): Promise<NetworkProxyTestResult> =>
      ipcRenderer.invoke('settings:test-network-proxy', proxy),
    testTiandituKey: (options?: TiandituKeyTestOptions): Promise<TiandituKeyTestResult> =>
      ipcRenderer.invoke('settings:test-tianditu-key', options)
  },
  tiles: {
    get: (key: TileKey): Promise<TileCacheEntry | null> => ipcRenderer.invoke('tiles:get', key),
    put: (entry: TileCacheEntry): Promise<void> => ipcRenderer.invoke('tiles:put', entry),
    clear: (providerId?: string): Promise<void> => ipcRenderer.invoke('tiles:clear', providerId),
    stats: (): Promise<TileCacheStats> => ipcRenderer.invoke('tiles:stats'),
    getMirrorStatus: (): Promise<TileMirrorStatus> => ipcRenderer.invoke('tiles:mirror-status'),
    resetMirrorFallback: (providerId?: string, notify?: boolean): Promise<TileMirrorStatus> =>
      ipcRenderer.invoke('tiles:reset-mirror-fallback', providerId, notify),
    probeMirrorEndpoints: (): Promise<TileMirrorStatus> =>
      ipcRenderer.invoke('tiles:probe-mirror-endpoints'),
    onMirrorStatus: (listener: (status: TileMirrorStatus) => void): (() => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: TileMirrorStatus): void =>
        listener(payload)
      ipcRenderer.on('tiles:mirror-status', wrapped)
      return () => {
        ipcRenderer.removeListener('tiles:mirror-status', wrapped)
      }
    }
  },
  annotations: {
    load: (): Promise<AnnotationDocument> => ipcRenderer.invoke('annotations:load'),
    save: (document: AnnotationDocument): Promise<void> =>
      ipcRenderer.invoke('annotations:save', document)
  },
  scenes: {
    load: (): Promise<SceneDocument> => ipcRenderer.invoke('scenes:load'),
    save: (document: SceneDocument): Promise<void> => ipcRenderer.invoke('scenes:save', document)
  },
  recordings: {
    getDirectory: (): Promise<string | null> => ipcRenderer.invoke('recordings:get-directory'),
    chooseDirectory: (): Promise<string | null> =>
      ipcRenderer.invoke('recordings:choose-directory'),
    offscreenProbe: (script?: OffscreenRecordingScript): Promise<OffscreenRecordingProbeResult> =>
      ipcRenderer.invoke('recordings:offscreen-probe', script),
    offscreenEncode: (script: OffscreenRecordingScript): Promise<RecordingSaveResult> =>
      ipcRenderer.invoke('recordings:offscreen-encode', script),
    offscreenCancel: (): Promise<void> => ipcRenderer.invoke('recordings:offscreen-cancel'),
    offscreenProgress: (progress: OffscreenRecordingProgress): void =>
      ipcRenderer.send('recordings:offscreen-progress', progress),
    onOffscreenProgress: (
      listener: (progress: OffscreenRecordingProgress) => void
    ): (() => void) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        payload: OffscreenRecordingProgress
      ): void => listener(payload)
      ipcRenderer.on('recordings:offscreen-progress', wrapped)
      return () => {
        ipcRenderer.removeListener('recordings:offscreen-progress', wrapped)
      }
    },
    offscreenNotice: (message: string): void =>
      ipcRenderer.send('recordings:offscreen-notice', message),
    onOffscreenNotice: (listener: (message: string) => void): (() => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: string): void =>
        listener(payload)
      ipcRenderer.on('recordings:offscreen-notice', wrapped)
      return () => {
        ipcRenderer.removeListener('recordings:offscreen-notice', wrapped)
      }
    },
    offscreenNext: (): void => ipcRenderer.send('recordings:offscreen-next'),
    offscreenSkipPrewarm: (): void => ipcRenderer.send('recordings:offscreen-skip-prewarm'),
    offscreenPrewarmQuality: (quality: OffscreenPrewarmQuality): void =>
      ipcRenderer.send('recordings:offscreen-prewarm-quality', quality),
    offscreenStats: (): Promise<OffscreenRecordingProbeResult> =>
      ipcRenderer.invoke('recordings:offscreen-stats'),
    onOffscreenFrame: (
      listener: (index: number, captureTimeMs: number, jpeg: Uint8Array) => void
    ): (() => void) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        index: number,
        captureTimeMs: number,
        jpeg: Uint8Array
      ): void => listener(index, captureTimeMs, jpeg)
      ipcRenderer.on('recordings:offscreen-frame', wrapped)
      return () => {
        ipcRenderer.removeListener('recordings:offscreen-frame', wrapped)
      }
    },
    sendOffscreenFrameAck: (count: number): void =>
      ipcRenderer.send('recordings:offscreen-frame-ack', count),
    sendOffscreenVideoChunk: (bytes: Uint8Array, position: number): void =>
      ipcRenderer.send('recordings:offscreen-video-chunk', bytes, position),
    sendOffscreenVideoComplete: (): void => ipcRenderer.send('recordings:offscreen-video-complete')
  },
  system: {
    fonts: (): Promise<string[]> => ipcRenderer.invoke('system:fonts')
  },
  windowControls: {
    getState: (): Promise<WindowControlsState> => ipcRenderer.invoke('window:get-state'),
    minimize: (): Promise<void> => ipcRenderer.invoke('window:minimize'),
    toggleMaximize: (): Promise<void> => ipcRenderer.invoke('window:toggle-maximize'),
    close: (): Promise<void> => ipcRenderer.invoke('window:close'),
    onStateChange: (listener: (state: WindowControlsState) => void): (() => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: WindowControlsState): void =>
        listener(payload)
      ipcRenderer.on('window:state-changed', wrapped)
      return () => {
        ipcRenderer.removeListener('window:state-changed', wrapped)
      }
    }
  },
  account: {
    getState: (): Promise<AccountState> => ipcRenderer.invoke('account:get-state'),
    login: (): Promise<AccountState> => ipcRenderer.invoke('account:login'),
    cancelLogin: (): Promise<AccountState> => ipcRenderer.invoke('account:cancel-login'),
    signOut: (): Promise<AccountState> => ipcRenderer.invoke('account:sign-out'),
    dismissRevocationWarning: (): Promise<AccountState> =>
      ipcRenderer.invoke('account:dismiss-revocation-warning'),
    openLoginPage: (): Promise<void> => ipcRenderer.invoke('account:open-login-page'),
    copyLoginUrl: (): Promise<void> => ipcRenderer.invoke('account:copy-login-url'),
    openAccountCenter: (): Promise<void> => ipcRenderer.invoke('account:open-account-center'),
    openRevocationPage: (): Promise<void> => ipcRenderer.invoke('account:open-revocation-page'),
    openAkarinAccount: (): Promise<void> => ipcRenderer.invoke('account:open-akarin-account'),
    onState: (listener: (state: AccountState) => void): (() => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: AccountState): void =>
        listener(payload)
      ipcRenderer.on('account:event', wrapped)
      return () => {
        ipcRenderer.removeListener('account:event', wrapped)
      }
    }
  },
  logs: {
    copy: (rendererDump: string): Promise<void> =>
      ipcRenderer.invoke('logging:copy-report', rendererDump)
  },
  places: {
    search: (keyword: string, provider?: PlaceSearchProvider): Promise<PlaceSearchResult> =>
      ipcRenderer.invoke('places:search', keyword, provider),
    poiStatistics: (request: PoiStatisticsRequest): Promise<PoiStatisticsResult> =>
      ipcRenderer.invoke('places:poi-statistics', request)
  },
  laboratory: {
    listProviders: (): Promise<LaboratoryProvider[]> =>
      ipcRenderer.invoke('laboratory:list-providers'),
    saveProvider: (input: LaboratoryProviderInput): Promise<LaboratoryProvider[]> =>
      ipcRenderer.invoke('laboratory:save-provider', input),
    removeProvider: (provider: 'qweather'): Promise<LaboratoryProvider[]> =>
      ipcRenderer.invoke('laboratory:remove-provider', provider)
  },
  datasets: {
    getOnlineData: (): Promise<OnlineDataSnapshot> => ipcRenderer.invoke('datasets:online-data'),
    ensureTyphoons: (retry = false): Promise<OnlineDataSnapshot> =>
      ipcRenderer.invoke('datasets:ensure-typhoons', retry),
    onOnlineData: (listener: (snapshot: OnlineDataSnapshot) => void): (() => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: OnlineDataSnapshot): void =>
        listener(payload)
      ipcRenderer.on('datasets:online-data-changed', wrapped)
      return () => {
        ipcRenderer.removeListener('datasets:online-data-changed', wrapped)
      }
    },
    getEarthquakes: (refresh = false): Promise<EarthquakeFeed> =>
      ipcRenderer.invoke('datasets:earthquakes', refresh),
    getProvinces: (): Promise<ProvinceGeoDocument> => ipcRenderer.invoke('datasets:provinces'),
    getHighResLand: (): Promise<HighResLandGeoDocument> =>
      ipcRenderer.invoke('datasets:highres-land'),
    getYangtzeCoastline: (): Promise<YangtzeCoastlineDocument> =>
      ipcRenderer.invoke('datasets:yangtze-coastline')
  },
  updater: {
    getState: (): Promise<UpdateState> => ipcRenderer.invoke('updater:get-state'),
    download: (): Promise<void> => ipcRenderer.invoke('updater:download'),
    install: (): Promise<void> => ipcRenderer.invoke('updater:install'),
    check: (): Promise<UpdateCheckOutcome> => ipcRenderer.invoke('updater:check'),
    onEvent: (listener: (event: UpdaterEvent) => void): (() => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: UpdaterEvent): void =>
        listener(payload)
      ipcRenderer.on('updater:event', wrapped)
      return () => {
        ipcRenderer.removeListener('updater:event', wrapped)
      }
    }
  },
  ai: {
    getSettings: (): Promise<AiSettings> => ipcRenderer.invoke('ai:get-settings'),
    updateSettings: (settings: AiSettings): Promise<AiSettings> =>
      ipcRenderer.invoke('ai:update-settings', settings),
    importModels: (request: AiModelImportRequest): Promise<AiModelImportResult> =>
      ipcRenderer.invoke('ai:import-models', request),
    testModel: (request: AiModelTestRequest): Promise<AiModelTestResult> =>
      ipcRenderer.invoke('ai:test-model', request),
    chat: (
      sessionId: string,
      turns: AiChatTurn[],
      tools: AiToolDefinition[],
      conversationId: string,
      distinctId: string
    ): Promise<void> =>
      ipcRenderer.invoke('ai:chat', sessionId, turns, tools, conversationId, distinctId),
    getContextStats: (entries: AiContextEntry[]): Promise<AiContextStats> =>
      ipcRenderer.invoke('ai:context-stats', entries),
    compressContext: (
      entries: AiContextEntry[],
      conversationId: string,
      distinctId: string
    ): Promise<AiContextCompressionResult> =>
      ipcRenderer.invoke('ai:compress-context', entries, conversationId, distinctId),
    stop: (sessionId: string): Promise<void> => ipcRenderer.invoke('ai:stop', sessionId),
    toolResult: (sessionId: string, callId: string, ok: boolean, result: unknown): Promise<void> =>
      ipcRenderer.invoke('ai:tool-result', sessionId, callId, ok, result),
    chatHistory: {
      list: (): Promise<StoredAiConversationSummary[]> => ipcRenderer.invoke('ai:history-list'),
      get: (id: string): Promise<StoredAiConversation | null> =>
        ipcRenderer.invoke('ai:history-get', id),
      save: (conversation: StoredAiConversation): Promise<StoredAiConversationSummary[]> =>
        ipcRenderer.invoke('ai:history-save', conversation),
      delete: (id: string): Promise<StoredAiConversationSummary[]> =>
        ipcRenderer.invoke('ai:history-delete', id),
      search: (
        query: string,
        limit?: number,
        excludeId?: string
      ): Promise<AiConversationSearchHit[]> =>
        ipcRenderer.invoke('ai:history-search', query, limit, excludeId)
    },
    memory: {
      list: (): Promise<AgentMemory[]> => ipcRenderer.invoke('ai:memory-list'),
      add: (content: string): Promise<AgentMemory[]> =>
        ipcRenderer.invoke('ai:memory-add', content),
      delete: (id: string): Promise<AgentMemory[]> => ipcRenderer.invoke('ai:memory-delete', id),
      recall: (query: string, limit?: number): Promise<AiMemoryRecallMatch[]> =>
        ipcRenderer.invoke('ai:memory-recall', query, limit)
    },
    hawdbStatus: (): Promise<AiHawdbStatus> => ipcRenderer.invoke('ai:hawdb-status'),
    asr: {
      startSession: (): Promise<AiAsrSessionStartResult> => ipcRenderer.invoke('ai:asr-start'),
      pushAudio: (sessionId: string, pcm16: Uint8Array): void =>
        ipcRenderer.send('ai:asr-push-audio', sessionId, pcm16),
      commitSegment: (
        sessionId: string,
        segmentIndex: number,
        wavBytes: Uint8Array
      ): Promise<void> =>
        ipcRenderer.invoke('ai:asr-commit-segment', sessionId, segmentIndex, wavBytes),
      stopSession: (
        sessionId: string,
        tailWavBytes?: Uint8Array,
        voiceDetected?: boolean
      ): Promise<string> =>
        ipcRenderer.invoke('ai:asr-stop', sessionId, tailWavBytes, voiceDetected),
      cancelSession: (sessionId: string): Promise<void> =>
        ipcRenderer.invoke('ai:asr-cancel', sessionId),
      testConnection: (request: AiAsrTestRequest): Promise<AiAsrTestResult> =>
        ipcRenderer.invoke('ai:asr-test', request),
      getStandaloneKeyStatus: (): Promise<ProviderCredentialStatus> =>
        ipcRenderer.invoke('ai:asr-standalone-key-status'),
      setStandaloneKey: (request: AiAsrStandaloneKeyRequest): Promise<ProviderCredentialStatus> =>
        ipcRenderer.invoke('ai:asr-standalone-set-key', request),
      clearStandaloneKey: (): Promise<ProviderCredentialStatus> =>
        ipcRenderer.invoke('ai:asr-standalone-clear-key'),
      getLocalStatus: (): Promise<AiLocalAsrStatus> => ipcRenderer.invoke('ai:asr-local-status'),
      downloadLocalModel: (modelId: AiLocalAsrModelId): Promise<AiLocalAsrStatus> =>
        ipcRenderer.invoke('ai:asr-local-download', modelId),
      cancelLocalDownload: (): Promise<void> => ipcRenderer.invoke('ai:asr-local-cancel-download'),
      deleteLocalModel: (modelId: AiLocalAsrModelId): Promise<AiLocalAsrStatus> =>
        ipcRenderer.invoke('ai:asr-local-delete', modelId),
      onEvent: (listener: (event: AiAsrEvent) => void): (() => void) => {
        const wrapped = (_event: Electron.IpcRendererEvent, payload: AiAsrEvent): void =>
          listener(payload)
        ipcRenderer.on('ai:asr-event', wrapped)
        return () => {
          ipcRenderer.removeListener('ai:asr-event', wrapped)
        }
      }
    },
    onEvent: (listener: (event: AiChatEvent) => void): (() => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: AiChatEvent): void =>
        listener(payload)
      ipcRenderer.on('ai:event', wrapped)
      return () => {
        ipcRenderer.removeListener('ai:event', wrapped)
      }
    }
  }
}

export type GuEarthApi = typeof api

contextBridge.exposeInMainWorld('guEarth', api)
