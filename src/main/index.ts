import { execFileSync, spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import {
  access,
  constants,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rename as renameFile,
  stat,
  rm,
  writeFile
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { inflate } from 'node:zlib'

import * as Sentry from '@sentry/electron/main'
import {
  app,
  shell,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeTheme,
  net,
  protocol,
  session
} from 'electron'
import type { NativeImage } from 'electron'

import icon from '../../resources/icon.png?asset'
import { attachConsoleLogTee, logger } from '../common/logger'
import { normalizeNetworkProxy } from '../common/networkProxy'
import {
  clampPrewarmQuality,
  isPerformanceMode,
  normalizePerformanceMode
} from '../common/performanceBudget'
import type { PerformanceMode } from '../common/performanceBudget'
import { DEFAULT_PRIVACY_SETTINGS, resolvePrivacySettings } from '../common/privacy'
import { TERRAIN_PROVIDER_ID_SET } from '../common/terrainProviders'
import { THEMATIC_LAYER_ID_SET } from '../common/thematicLayers'
import {
  ENSO_PHASE_SET,
  HSR_END_YEAR,
  HSR_START_YEAR,
  SEA_LEVEL_SCENARIOS
} from '../common/thematicState'
import type { EnsoPhase } from '../common/thematicState'
import { isThemeMode, normalizeThemeMode } from '../common/themeMode'
import type { ThemeMode } from '../common/themeMode'
import {
  describeTiandituHttpFailure,
  detectTiandituElevationFormat,
  isTiandituBasemapProviderId,
  isTiandituKeyType,
  isValidTiandituRefererInput,
  normalizeTiandituKeyType,
  normalizeTiandituReferer,
  TIANDITU_CREDENTIAL_ID,
  TIANDITU_DEFAULT_KEY_TYPE,
  TIANDITU_TERRAIN_MAX_LEVEL,
  TIANDITU_TERRAIN_MIN_LEVEL,
  TIANDITU_TERRAIN_MIN_PAYLOAD_BYTES,
  TIANDITU_TERRAIN_PROVIDER_ID,
  tiandituLayerSpec,
  tiandituRequestHeaders,
  tiandituTerrainTileUrl,
  tiandituWmtsTileUrl
} from '../common/tianditu'
import type { TiandituKeyType } from '../common/tianditu'
import {
  hasLegacyTileMirrorSetting,
  isMirrorCoverageNotFound,
  isMirrorEndpointPreference,
  isTileMirrorMode,
  MIRROR_ENDPOINT_PROBE_TIMEOUT_MS,
  mirrorCacheStyleId,
  mirrorEligibleProviders,
  mirrorEndpointIds,
  mirrorEndpointLabel,
  mirrorEndpointShortLabel,
  MirrorEndpointManager,
  mirrorProbeUrl,
  mirrorTileUrl,
  normalizeMirrorEndpointPreference,
  originProbeReachable,
  resolveStoredTileMirrorSettings,
  TileMirrorRouter
} from '../common/tileMirror'
import type {
  MirrorEndpointId,
  MirrorEndpointPreference,
  MirrorEndpointProbeResult,
  MirrorTileKind,
  TileMirrorMode,
  TileSource
} from '../common/tileMirror'
import {
  describeTileFetchError,
  fetchTilePayloadWithRetry,
  isRetryableTileStatus,
  sanitizeTileUrlForLog,
  serveTileResponse,
  TILE_FETCH_TIMEOUT_MS
} from '../common/tileProtocol'
import type { FetchedTilePayload } from '../common/tileProtocol'
import { isTouchInteractionMode, normalizeTouchInteractionMode } from '../common/touchInteraction'
import type { TouchInteractionMode } from '../common/touchInteraction'
import { viirsCacheStyleId, viirsGranuleDate } from '../common/viirs'
import type {
  AnnotationDocument,
  AnnotationEntry,
  GeoPosition,
  GuEarthSettings,
  GuEarthSettingsPatch,
  NetworkProxyTestResult,
  OffscreenRecordingProbeResult,
  OffscreenRecordingScript,
  PlaceSearchProvider,
  ProviderCredentialStatus,
  RecordingSaveResult,
  SceneCamera,
  SceneDocument,
  SceneSnapshot,
  SceneSimTime,
  StoredShape,
  TeachingScene,
  TileCacheEntry,
  TileCacheStats,
  TileKey,
  TileMirrorStatus,
  TiandituKeyTestResult,
  WindowControlsState
} from '../preload'
import { initAccount, shutdownAccount } from './account'
import { registerAiIpcHandlers } from './ai/agent'
import { poiStatistics, searchPlaces } from './ai/amap'
import { ASR_STANDALONE_CREDENTIAL_ID, AsrSessionManager } from './ai/asr/sessionManager'
import { searchBaiduPlaces } from './ai/baidu'
import { AiChatHistoryStore } from './ai/chatHistoryStore'
import { EoqHawdbClient } from './ai/hawdb/client'
import { findHawdbBinary } from './ai/hawdb/paths'
import { getAllKnowledgeEntries, knowledgeDatasetHash } from './ai/knowledge'
import { AiMemoryStore } from './ai/memoryStore'
import { setModelsDevMirrorEndpoint } from './ai/modelImporter'
import { setAiPosthogEnabled, shutdownPosthog } from './ai/posthog'
import { beginPlacesRequest } from './ai/searchThrottle'
import { AiSettingsStore } from './ai/settingsStore'
import {
  initDatasets,
  loadHighResLandGeometry,
  loadProvinceGeometry,
  loadYangtzeCoastlineGeometry,
  setDatasetMirrorEndpoint
} from './datasets'
import {
  assertOffscreenRecordingSupported,
  offscreenVideoEncoderArgs,
  resolveFfmpegBinary
} from './ffmpeg'
import { baiduLngLatToTile, tileCenter, wgs84ToBd09 } from './geo'
import { flushJsonWrites, readJson, serialQueue, writeAtomic, writeJson } from './jsonStore'
import {
  assertSafeId,
  clearProviderKey,
  hasProviderKey,
  initKeyVault,
  readProviderKey,
  writeProviderKey
} from './keyVault'
import {
  listLaboratoryProviders,
  removeLaboratoryProvider,
  saveLaboratoryProvider
} from './laboratory'
import { writeRawVideoFrame } from './offscreenFrames'
import {
  deliverMacOffscreenVideo,
  deliverMacOffscreenVideoComplete,
  encodeMacOffscreenRecording,
  noteMacOffscreenFrameAck
} from './offscreenMac'
import type { OffscreenMacSessionHost } from './offscreenMac'
import { resolveOffscreenEntry } from './offscreenPaths'
import {
  createOffscreenMotionTracker,
  offscreenFrameRate,
  offscreenFrameSlots,
  offscreenMotionFrameRate,
  offscreenScriptDurationMs,
  offscreenTailSlots
} from './offscreenTiming'
import {
  ensureTyphoons,
  getOnlineData,
  getStartupEarthquakes,
  invalidateTyphoons,
  refreshEarthquakes,
  startOnlineData
} from './onlineData'
import { capturePosthogLog, setPosthogLogsEnabled, shutdownPosthogLogs } from './posthogLogs'
import { storageChildPath } from './storagePath'
import { listTileFiles, pruneTileFiles } from './tileCacheFiles'
import { initUpdater } from './updater'

attachConsoleLogTee('main')

function readInitialErrorReportingEnabled(): boolean {
  try {
    const raw = readFileSync(join(app.getPath('userData'), 'settings.json'), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return DEFAULT_PRIVACY_SETTINGS.errorReportingEnabled
    }
    return resolvePrivacySettings(parsed as Record<string, unknown>).errorReportingEnabled
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (code === 'ENOENT') {
      return DEFAULT_PRIVACY_SETTINGS.errorReportingEnabled
    }
    return false
  }
}

let errorReportingEnabled = readInitialErrorReportingEnabled()
let sentryIntegrationsInstalled = errorReportingEnabled

Sentry.init({
  dsn: 'https://28239780e3a5ede424bde1114849f448@o4509333304573952.ingest.us.sentry.io/4512192370769920',
  enabled: errorReportingEnabled,
  sendClientReports: false,
  beforeSend(event) {
    if (!errorReportingEnabled) {
      return null
    }
    event.extra = { ...event.extra, mainProcessLogs: logger.dump(80) }
    return event
  }
})

const inflateAsync = promisify(inflate)

interface PersistedSettings {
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
  recordingDirectory: string | null
}

const defaultSettings: PersistedSettings = {
  selectedImageryProviderId: 'osm',
  selectedTerrainProviderId: 'arcgis-terrain',
  terrainExaggeration: 2,
  terrainLighting: false,
  tileCacheEnabled: true,
  tileMirrorMode: 'off',
  tileMirrorSource: 'auto',
  mirrorConsentPrompted: false,
  touchInteractionMode: 'auto',
  themeMode: 'light',
  networkProxy: '',
  providerStyles: {
    osm: 'standard',
    'esri-imagery': 'satellite',
    opentopomap: 'topo',
    baidu: 'road',
    'tianditu-vec': 'base',
    'tianditu-img': 'base',
    'tianditu-ter': 'base'
  },
  categoryProviders: {},
  tiandituAnnotations: true,
  tiandituBoundaries: true,
  tiandituKeyType: TIANDITU_DEFAULT_KEY_TYPE,
  tiandituReferer: '',
  providerCredentials: {},
  sceneMode: '3D',
  performanceMode: 'balanced',
  setupGuideDismissed: null,
  ...DEFAULT_PRIVACY_SETTINGS,
  recordingDirectory: null
}

const TILE_TTL_MS = 86_400_000

const TILE_CACHE_MAX_BYTES = 512 * 1024 * 1024
const TILE_CACHE_PRUNE_INTERVAL_MS = 10 * 60 * 1000
const OFFSCREEN_TEMP_PREFIX = '.guearth-offscreen-'
const OFFSCREEN_OWNER_FILE = '.owner'
const OFFSCREEN_SWEEP_GRACE_MS = 900_000
const OFFSCREEN_PLAY_TIMEOUT_MARGIN_MS = 90_000
const OFFSCREEN_PREPARE_TIMEOUT_MS = 180_000
const OFFSCREEN_MIN_FLUENT_FPS = 24
const OFFSCREEN_MAX_PENDING_RAW_FRAMES = 6
const OFFSCREEN_BOOTSTRAP_WIDTH = 640
const OFFSCREEN_BOOTSTRAP_HEIGHT = 360

let settingsPath = ''
let tileCachePath = ''
let annotationsPath = ''
let scenesPath = ''
let tileCacheNamespaceStale = false
let mainWindow: BrowserWindow | null = null
let offscreenRecordingWindow: BrowserWindow | null = null
let offscreenRecordingPerformanceMode: PerformanceMode | null = null
let offscreenRecordRequester: Electron.WebContents | null = null
let offscreenPrewarmWarned = false
let cancelOffscreenRecording: (() => void) | null = null
let teardownOffscreenRecording: (() => void) | null = null
let offscreenMotionListener: ((moving: boolean) => void) | null = null
let offscreenPaintStartedAt = 0
let offscreenPaintFrames = 0
let settings: PersistedSettings = { ...defaultSettings, providerCredentials: {} }
let annotations: AnnotationDocument = { shapes: [], entries: [] }
let scenes: SceneDocument = { scenes: [] }
const aiSettings = new AiSettingsStore()
const aiChatHistory = new AiChatHistoryStore()
const aiMemories = new AiMemoryStore()
const eoqHawdb = new EoqHawdbClient()
let asrManager: AsrSessionManager | null = null

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'guearth-tile',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true
    }
  }
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const safeId = assertSafeId

async function readSettings(): Promise<PersistedSettings> {
  try {
    const parsed: unknown = await readJson(settingsPath)
    if (!isRecord(parsed)) {
      return { ...defaultSettings, providerCredentials: {} }
    }
    const credentials = isRecord(parsed.providerCredentials) ? parsed.providerCredentials : {}
    const providerCredentials: Record<string, ProviderCredentialStatus> = {}
    for (const [providerId, value] of Object.entries(credentials)) {
      if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(providerId)) {
        continue
      }
      if (!isRecord(value)) {
        continue
      }
      providerCredentials[providerId] = {
        configured: value.configured === true,
        updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : null
      }
    }
    const providerStyles = isRecord(parsed.providerStyles) ? parsed.providerStyles : {}
    const normalizedStyles: Record<string, string> = { ...defaultSettings.providerStyles }
    for (const [providerId, styleId] of Object.entries(providerStyles)) {
      if (
        /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(providerId) &&
        typeof styleId === 'string' &&
        /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(styleId)
      ) {
        normalizedStyles[providerId] = styleId
      }
    }
    const rawCategoryProviders = isRecord(parsed.categoryProviders) ? parsed.categoryProviders : {}
    const normalizedCategoryProviders: Record<string, string> = {}
    for (const [categoryId, providerId] of Object.entries(rawCategoryProviders)) {
      if (
        /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(categoryId) &&
        typeof providerId === 'string' &&
        /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(providerId)
      ) {
        normalizedCategoryProviders[categoryId] = providerId
      }
    }
    const legacyTerrain = parsed.terrainExaggeration === undefined
    const storedTerrainProviderId =
      typeof parsed.selectedTerrainProviderId === 'string'
        ? parsed.selectedTerrainProviderId
        : defaultSettings.selectedTerrainProviderId
    const terrainProviderId =
      storedTerrainProviderId === 'mapbox-terrain'
        ? 'cesium-world-terrain'
        : storedTerrainProviderId
    const resolvedMirror = resolveStoredTileMirrorSettings(
      parsed.tileMirrorMode,
      parsed.tileMirrorEnabled,
      parsed.mirrorConsentPrompted
    )
    const resolvedPrivacy = resolvePrivacySettings(parsed)
    tileCacheNamespaceStale = hasLegacyTileMirrorSetting(
      parsed.tileMirrorMode,
      parsed.tileMirrorEnabled
    )
    return {
      selectedImageryProviderId:
        typeof parsed.selectedImageryProviderId === 'string'
          ? parsed.selectedImageryProviderId
          : defaultSettings.selectedImageryProviderId,
      selectedTerrainProviderId:
        legacyTerrain && terrainProviderId === 'ellipsoid'
          ? defaultSettings.selectedTerrainProviderId
          : terrainProviderId,
      terrainExaggeration:
        typeof parsed.terrainExaggeration === 'number' &&
        Number.isFinite(parsed.terrainExaggeration)
          ? Math.min(5, Math.max(1, parsed.terrainExaggeration))
          : defaultSettings.terrainExaggeration,
      terrainLighting: parsed.terrainLighting === true,
      tileCacheEnabled: parsed.tileCacheEnabled !== false,
      tileMirrorMode: resolvedMirror.tileMirrorMode,
      tileMirrorSource: normalizeMirrorEndpointPreference(parsed.tileMirrorSource),
      mirrorConsentPrompted: resolvedMirror.mirrorConsentPrompted,
      touchInteractionMode: normalizeTouchInteractionMode(parsed.touchInteractionMode),
      themeMode: normalizeThemeMode(parsed.themeMode),
      networkProxy: normalizeNetworkProxy(parsed.networkProxy),
      providerStyles: normalizedStyles,
      categoryProviders: normalizedCategoryProviders,
      tiandituAnnotations: parsed.tiandituAnnotations !== false,
      tiandituBoundaries: parsed.tiandituBoundaries !== false,
      tiandituKeyType: normalizeTiandituKeyType(parsed.tiandituKeyType),
      tiandituReferer: normalizeTiandituReferer(parsed.tiandituReferer),
      providerCredentials,
      sceneMode: parsed.sceneMode === '2D' ? '2D' : '3D',
      performanceMode: normalizePerformanceMode(parsed.performanceMode),
      setupGuideDismissed:
        typeof parsed.setupGuideDismissed === 'boolean' ? parsed.setupGuideDismissed : null,
      ...resolvedPrivacy,
      recordingDirectory:
        typeof parsed.recordingDirectory === 'string' && parsed.recordingDirectory.trim()
          ? parsed.recordingDirectory
          : null
    }
  } catch (error) {
    logger.error('settings', '读取设置失败，已使用默认设置', error)
    return { ...defaultSettings, providerCredentials: {} }
  }
}

const enqueueSettings = serialQueue()

function saveSettings(update: (current: PersistedSettings) => PersistedSettings): Promise<void> {
  return enqueueSettings(async () => {
    const next = update(structuredClone(settings))
    await writeJson(settingsPath, next)
    settings = next
  })
}

function proxyConfig(proxy: string): Parameters<Electron.Session['setProxy']>[0] {
  if (proxy === '') {
    return { mode: 'system' }
  }
  if (proxy === 'direct') {
    return { mode: 'direct' }
  }
  return { mode: 'fixed_servers', proxyRules: proxy, proxyBypassRules: '<local>' }
}

async function applyNetworkProxy(): Promise<void> {
  try {
    await session.defaultSession.setProxy(proxyConfig(normalizeNetworkProxy(settings.networkProxy)))
  } catch (error) {
    logger.warn('settings', '应用网络代理失败', error)
  }
}

function credentialStatus(providerId: string): ProviderCredentialStatus {
  const configured = hasProviderKey(providerId)
  const saved = settings.providerCredentials[providerId]
  if (!configured) {
    return { configured: false, updatedAt: saved?.updatedAt ?? null }
  }
  return { configured: true, updatedAt: saved?.updatedAt ?? null }
}

async function usableRecordingDirectory(): Promise<string | null> {
  const directory = settings.recordingDirectory
  if (!directory) {
    return null
  }
  try {
    const info = await stat(directory)
    if (!info.isDirectory()) {
      return null
    }
    await access(directory, constants.W_OK)
    return directory
  } catch {
    return null
  }
}

function applyPrivacySettings(current: PersistedSettings): void {
  errorReportingEnabled = current.errorReportingEnabled
  const sentryClient = Sentry.getClient()
  if (sentryClient) {
    sentryClient.getOptions().enabled = current.errorReportingEnabled
    if (current.errorReportingEnabled && !sentryIntegrationsInstalled) {
      sentryIntegrationsInstalled = true
      sentryClient.init()
    }
  }
  setPosthogLogsEnabled(current.errorReportingEnabled)
  setAiPosthogEnabled(current.aiTelemetryEnabled)
}

function settingsSnapshot(): GuEarthSettings {
  const providerCredentials: Record<string, ProviderCredentialStatus> = {}
  const providerIds = new Set([
    ...Object.keys(settings.providerCredentials),
    'amap',
    'baidu',
    TIANDITU_CREDENTIAL_ID
  ])
  for (const providerId of providerIds) {
    providerCredentials[providerId] = credentialStatus(providerId)
  }
  return { ...settings, providerCredentials }
}

function pathPart(value: number): string {
  if (!Number.isInteger(value)) {
    throw new TypeError('无效的瓦片坐标')
  }
  return value < 0 ? `n${Math.abs(value)}` : String(value)
}

function tileBasePath(key: TileKey): string {
  return storageChildPath(
    tileCachePath,
    safeId(key.providerId),
    safeId(key.styleId),
    pathPart(key.level),
    pathPart(key.x),
    pathPart(key.y)
  )
}

function tileDataPath(key: TileKey): string {
  return `${tileBasePath(key)}.bin`
}

function tileMetaPath(key: TileKey): string {
  return `${tileBasePath(key)}.json`
}

function toArrayBuffer(data: Buffer): ArrayBuffer {
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
}

async function readTile(key: TileKey, allowExpired = false): Promise<TileCacheEntry | null> {
  const dataPath = tileDataPath(key)
  const metaPath = tileMetaPath(key)
  try {
    const [metadataText, data] = await Promise.all([readFile(metaPath, 'utf8'), readFile(dataPath)])
    const metadata: unknown = JSON.parse(metadataText)
    if (!isRecord(metadata) || typeof metadata.contentType !== 'string') {
      return null
    }
    const expiresAt = typeof metadata.expiresAt === 'number' ? metadata.expiresAt : null
    if (expiresAt !== null && expiresAt <= Date.now() && !allowExpired) {
      return null
    }
    return { ...key, data: toArrayBuffer(data), contentType: metadata.contentType, expiresAt }
  } catch {
    return null
  }
}

async function cachedTileResponse(key: TileKey, allowExpired: boolean): Promise<Response | null> {
  if (!settings.tileCacheEnabled) {
    return null
  }
  const cached = await readTile(key, allowExpired)
  if (!cached) {
    return null
  }
  const expired = cached.expiresAt !== null && cached.expiresAt <= Date.now()
  return new Response(cached.data, {
    headers: { 'content-type': cached.contentType, 'x-guearth-cache': expired ? 'stale' : 'hit' }
  })
}

let tilePruneAt = 0
let tilePrunePromise: Promise<void> | undefined

async function enforceTileCacheLimit(): Promise<void> {
  if (tilePrunePromise) {
    return tilePrunePromise
  }
  const now = Date.now()
  if (now - tilePruneAt < TILE_CACHE_PRUNE_INTERVAL_MS) {
    return
  }
  tilePruneAt = now
  tilePrunePromise = (async () => {
    await pruneTileFiles(tileCachePath, TILE_CACHE_MAX_BYTES)
  })().finally(() => {
    tilePrunePromise = undefined
  })
  return tilePrunePromise
}

const enqueueTileMutation = serialQueue()
let quitting = false

function writeTile(entry: TileCacheEntry): Promise<void> {
  if (quitting) {
    return Promise.resolve()
  }
  return enqueueTileMutation(async () => {
    const key: TileKey = {
      providerId: entry.providerId,
      styleId: entry.styleId,
      level: entry.level,
      x: entry.x,
      y: entry.y
    }
    const basePath = tileBasePath(key)
    try {
      await mkdir(dirname(basePath), { recursive: true })
      await writeAtomic(`${basePath}.bin`, Buffer.from(entry.data))
      await writeJson(`${basePath}.json`, {
        contentType: entry.contentType,
        expiresAt: entry.expiresAt
      })
      void enqueueTileMutation(enforceTileCacheLimit).catch(() => {})
    } catch {
      void 0
    }
  })
}

async function cacheStats(): Promise<TileCacheStats> {
  const files = await listTileFiles(tileCachePath)
  return files.reduce<TileCacheStats>(
    (result, file) => {
      if (file.path.endsWith('.bin')) {
        result.files += 1
      }
      result.bytes += file.size
      return result
    },
    { files: 0, bytes: 0 }
  )
}

function computeBaiduSn(path: string, queryString: string, sk: string): string {
  const plaintext = encodeURIComponent(`${path}?${queryString}${sk}`)
  return createHash('md5').update(plaintext).digest('hex')
}

function tileRemoteUrl(
  providerId: string,
  styleId: string,
  level: number,
  x: number,
  y: number,
  granuleDate?: string
): string | undefined {
  if (providerId === 'osm') {
    return `https://tile.openstreetmap.org/${level}/${x}/${y}.png`
  }
  if (providerId === 'viirs-night') {
    if (level > 8) {
      return undefined
    }
    return `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_SNPP_DayNightBand_AtSensor_M15/default/${granuleDate ?? viirsGranuleDate()}/GoogleMapsCompatible_Level8/${level}/${y}/${x}.jpeg`
  }
  if (providerId === 'esri-imagery') {
    return `https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${level}/${y}/${x}`
  }
  if (providerId === 'opentopomap') {
    return `https://${['a', 'b', 'c'][((x % 3) + 3) % 3]}.tile.opentopomap.org/${level}/${x}/${y}.png`
  }
  if (isTiandituBasemapProviderId(providerId)) {
    const spec = tiandituLayerSpec(providerId, styleId)
    if (!spec || level < spec.minLevel || level > spec.maxLevel) {
      return undefined
    }
    const key = readProviderKey(TIANDITU_CREDENTIAL_ID)
    if (!key) {
      return undefined
    }
    return tiandituWmtsTileUrl(spec.code, level, x, y, key)
  }
  if (providerId === TIANDITU_TERRAIN_PROVIDER_ID) {
    if (
      styleId !== 'elv' ||
      level < TIANDITU_TERRAIN_MIN_LEVEL ||
      level > TIANDITU_TERRAIN_MAX_LEVEL
    ) {
      return undefined
    }
    const key = readProviderKey(TIANDITU_CREDENTIAL_ID)
    if (!key) {
      return undefined
    }
    return tiandituTerrainTileUrl(level, x, y, key)
  }
  if (providerId === 'baidu') {
    const key = readProviderKey(providerId)
    if (!key) {
      return undefined
    }
    const subdomain = String(((x % 4) + 4) % 4)
    const [translatedX, translatedY] = baiduLngLatToTile(
      level,
      ...wgs84ToBd09(...tileCenter(level, x, y))
    )
    const ak = key
    const sk = readProviderKey(`${providerId}-sk`)
    if (styleId === 'satellite') {
      const baseQueryString = `qt=satepc&x=${translatedX}&y=${translatedY}&z=${level}&udt=20230101&ak=${encodeURIComponent(ak)}`
      if (!sk) {
        return `https://maponline${subdomain}.bdimg.com/tile/?${baseQueryString}`
      }
      const sn = computeBaiduSn('/tile/', baseQueryString, sk)
      return `https://maponline${subdomain}.bdimg.com/tile/?${baseQueryString}&sn=${sn}`
    }
    const baseQueryString = `x=${translatedX}&y=${translatedY}&z=${level}&ak=${encodeURIComponent(ak)}`
    if (!sk) {
      return `https://online${subdomain}.map.bdimg.com/onlinelabel/?qt=tile&${baseQueryString}&styles=pl&scaler=1&udt=20230101`
    }
    const pathWithQuery = `/onlinelabel/?qt=tile&${baseQueryString}&styles=pl&scaler=1&udt=20230101`
    const sn = computeBaiduSn(
      '/onlinelabel/',
      `qt=tile&${baseQueryString}&styles=pl&scaler=1&udt=20230101`,
      sk
    )
    return `https://online${subdomain}.map.bdimg.com${pathWithQuery}&sn=${sn}`
  }
  return undefined
}

const TILE_FETCH_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Accept: 'image/webp,image/apng,image/*,*/*;q=0.8'
}
const TILE_ERROR_LOG_INTERVAL_MS = 5000
const tileErrorLogTimestamps = new Map<string, number>()

function shouldLogTileFailure(key: string): boolean {
  const now = Date.now()
  const last = tileErrorLogTimestamps.get(key) ?? 0
  if (now - last < TILE_ERROR_LOG_INTERVAL_MS) {
    return false
  }
  tileErrorLogTimestamps.set(key, now)
  return true
}

function describeTileTarget(key: TileKey, url: string): string {
  return `z=${key.level} x=${key.x} y=${key.y} url=${sanitizeTileUrlForLog(url)}`
}

function fetchTilePayload(
  url: string,
  headers: Record<string, string> = TILE_FETCH_HEADERS
): Promise<FetchedTilePayload> {
  return fetchTilePayloadWithRetry(signal => net.fetch(url, { headers, signal }))
}

function activeTiandituHeaders(): Record<string, string> {
  return tiandituRequestHeaders(
    settings.tiandituKeyType,
    settings.tiandituReferer,
    app.getVersion()
  )
}

function isTiandituProvider(providerId: string): boolean {
  return isTiandituBasemapProviderId(providerId) || providerId === TIANDITU_TERRAIN_PROVIDER_ID
}

async function inflatedTiandituTerrainResponse(
  compressed: ArrayBuffer,
  cacheHeader: string
): Promise<Response | null> {
  if (compressed.byteLength < TIANDITU_TERRAIN_MIN_PAYLOAD_BYTES) {
    return null
  }
  try {
    const inflated = await inflateAsync(Buffer.from(compressed))
    const format = detectTiandituElevationFormat(inflated.byteLength)
    if (!format) {
      return null
    }
    return new Response(toArrayBuffer(inflated), {
      headers: {
        'content-type': 'application/octet-stream',
        'x-guearth-cache': cacheHeader,
        'x-guearth-elevation-format': format
      }
    })
  } catch {
    return null
  }
}

async function serveTiandituTerrainTile(key: TileKey, remoteUrl: string): Promise<Response> {
  if (settings.tileCacheEnabled) {
    const cached = await readTile(key, false)
    if (cached) {
      const response = await inflatedTiandituTerrainResponse(cached.data, 'hit')
      if (response) {
        return response
      }
    }
  }
  try {
    const payload = await fetchTilePayload(remoteUrl, activeTiandituHeaders())
    if (payload.ok && payload.data) {
      const response = await inflatedTiandituTerrainResponse(payload.data, 'miss')
      if (!response) {
        return new Response('Tile unavailable', { status: 404 })
      }
      if (settings.tileCacheEnabled) {
        void writeTile({
          ...key,
          data: payload.data,
          contentType: 'application/octet-stream',
          expiresAt: Date.now() + TILE_TTL_MS
        })
      }
      return response
    }
    if (shouldLogTileFailure(`origin:${key.providerId}`)) {
      logger.warn(
        'tiles',
        `天地图三维地形瓦片请求失败`,
        `HTTP ${payload.status} ${describeTileTarget(key, remoteUrl)}`
      )
    }
    if (isRetryableTileStatus(payload.status) && settings.tileCacheEnabled) {
      const stale = await readTile(key, true)
      if (stale) {
        const response = await inflatedTiandituTerrainResponse(stale.data, 'stale')
        if (response) {
          return response
        }
      }
    }
    return new Response(`Tile request failed: ${payload.status}`, { status: payload.status })
  } catch (error) {
    if (shouldLogTileFailure(`origin:${key.providerId}`)) {
      logger.warn(
        'tiles',
        '天地图三维地形瓦片请求异常',
        `${describeTileFetchError(error)} ${describeTileTarget(key, remoteUrl)}`
      )
    }
    if (settings.tileCacheEnabled) {
      const stale = await readTile(key, true)
      if (stale) {
        const response = await inflatedTiandituTerrainResponse(stale.data, 'stale')
        if (response) {
          return response
        }
      }
    }
    return new Response('Tile unavailable', { status: 502 })
  }
}

const mirrorLoggedProviders = new Set<string>()
const mirrorFallenBackProviders = new Set<string>()
const tileMirrorRouter = new TileMirrorRouter()
const mirrorEndpointManager = new MirrorEndpointManager()

const MIRROR_PROBE_TIMEOUT_MS = 4000
const MIRROR_PROBE_INTERVAL_MS = 10 * 60 * 1000
const STARTUP_MIRROR_PROBE_BUDGET_MS = 1500

let mirrorEndpointProbing = false
let mirrorEndpointProbeSeq = 0
let mirrorRouteGeneration = 0
let mirrorFallbackExpiryTimer: NodeJS.Timeout | undefined

function advanceMirrorRouteGeneration(): number {
  mirrorRouteGeneration += 1
  return mirrorRouteGeneration
}

function scheduleMirrorFallbackExpirySync(): void {
  if (mirrorFallbackExpiryTimer) {
    clearTimeout(mirrorFallbackExpiryTimer)
    mirrorFallbackExpiryTimer = undefined
  }
  const nextExpiryAt = tileMirrorRouter.nextMirrorFallbackExpiryAt()
  if (nextExpiryAt === null) {
    return
  }
  const delayMs = Math.max(1, nextExpiryAt - Date.now() + 20)
  mirrorFallbackExpiryTimer = setTimeout(() => {
    mirrorFallbackExpiryTimer = undefined
    const activeFallbacks = new Set(
      tileMirrorRouter.fallenBackProviders(mirrorEligibleProviderIds())
    )
    for (const providerId of [...mirrorFallenBackProviders]) {
      if (!activeFallbacks.has(providerId)) {
        mirrorFallenBackProviders.delete(providerId)
      }
    }
    broadcastMirrorStatus('')
    scheduleMirrorFallbackExpirySync()
  }, delayMs)
  mirrorFallbackExpiryTimer.unref()
}

function activeMirrorConsumerEndpoint(): MirrorEndpointId | null {
  return settings.tileMirrorMode === 'on' ? mirrorEndpointManager.getActive() : null
}

function syncMirrorConsumers(): void {
  const endpoint = activeMirrorConsumerEndpoint()
  setDatasetMirrorEndpoint(endpoint)
  setModelsDevMirrorEndpoint(endpoint)
}

function mirrorEligibleProviderIds(): string[] {
  return Object.keys(mirrorEligibleProviders)
}

function mirrorSource(providerId: string): TileSource {
  return mirrorEligibleProviders[providerId] ? tileMirrorRouter.sourceFor(providerId) : 'origin'
}

function mirrorStatus(notice = ''): TileMirrorStatus {
  const eligible = mirrorEligibleProviderIds()
  return {
    mode: settings.tileMirrorMode,
    sourcePreference: mirrorEndpointManager.getPreference(),
    activeEndpoint: mirrorEndpointManager.getActive(),
    probingEndpoints: mirrorEndpointProbing,
    endpointProbes: mirrorEndpointManager.getProbeResults(),
    mirroredProviders: tileMirrorRouter.mirroredProviders(eligible),
    fallenBackProviders: tileMirrorRouter.fallenBackProviders(eligible),
    notice
  }
}

function broadcastMirrorStatus(notice = ''): void {
  const status = mirrorStatus(notice)
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send('tiles:mirror-status', status)
  }
}

function formatMirrorProbeSummary(probes: readonly MirrorEndpointProbeResult[]): string {
  return probes
    .map(probe =>
      probe.ok
        ? `${mirrorEndpointShortLabel(probe.endpoint)}=${probe.latencyMs}ms`
        : `${mirrorEndpointShortLabel(probe.endpoint)}=失败(${probe.error ?? '未知错误'})`
    )
    .join(', ')
}

async function probeSingleMirrorEndpoint(
  endpoint: MirrorEndpointId
): Promise<MirrorEndpointProbeResult> {
  const url = mirrorProbeUrl(endpoint)
  const startedAt = Date.now()
  try {
    const response = await net.fetch(url, {
      headers: TILE_FETCH_HEADERS,
      cache: 'no-store',
      signal: AbortSignal.timeout(MIRROR_ENDPOINT_PROBE_TIMEOUT_MS)
    })
    if (!response.ok) {
      void response.body?.cancel().catch(() => {})
      return {
        endpoint,
        ok: false,
        latencyMs: null,
        error: `HTTP ${response.status}`,
        checkedAt: startedAt
      }
    }
    const buffer = await response.arrayBuffer()
    if (buffer.byteLength === 0) {
      return { endpoint, ok: false, latencyMs: null, error: '空响应', checkedAt: startedAt }
    }
    return {
      endpoint,
      ok: true,
      latencyMs: Math.max(1, Date.now() - startedAt),
      checkedAt: startedAt
    }
  } catch (error) {
    return {
      endpoint,
      ok: false,
      latencyMs: null,
      error: describeTileFetchError(error),
      checkedAt: startedAt
    }
  }
}

async function probeMirrorEndpoints(
  reason: 'startup' | 'settings' | 'network' | 'manual',
  onFirstReachable?: () => void
): Promise<void> {
  if (
    reason !== 'manual' &&
    (settings.tileMirrorMode !== 'on' || settings.tileMirrorSource !== 'auto')
  ) {
    return
  }
  const seq = ++mirrorEndpointProbeSeq
  mirrorEndpointProbing = true
  broadcastMirrorStatus('')
  let resolvedFirst = false
  const roundProbes: MirrorEndpointProbeResult[] = []
  const probePromises = mirrorEndpointIds.map(endpoint =>
    probeSingleMirrorEndpoint(endpoint).then(result => {
      if (seq !== mirrorEndpointProbeSeq) {
        return result
      }
      roundProbes.push(result)
      const outcome = mirrorEndpointManager.applyProbeResult(result, roundProbes)
      if (outcome.changed) {
        advanceMirrorRouteGeneration()
        mirrorLoggedProviders.clear()
        mirrorFallenBackProviders.clear()
        tileMirrorRouter.resetMirrorFallback()
        scheduleMirrorFallbackExpirySync()
        syncMirrorConsumers()
        broadcastMirrorStatus('')
      }
      if (result.ok && !resolvedFirst) {
        resolvedFirst = true
        onFirstReachable?.()
      }
      return result
    })
  )
  const results = await Promise.all(probePromises)
  if (seq !== mirrorEndpointProbeSeq) {
    return
  }
  mirrorEndpointProbing = false
  logger.info(
    'tiles',
    `镜像源测速（${reason}）完成，当前使用 ${mirrorEndpointLabel(mirrorEndpointManager.getActive())}`,
    formatMirrorProbeSummary(results)
  )
  broadcastMirrorStatus('')
}

async function clearProviderTileCache(providerId: string): Promise<void> {
  const target = storageChildPath(tileCachePath, safeId(providerId))
  await enqueueTileMutation(() => rm(target, { recursive: true, force: true }))
}

async function clearMirrorProviderTileCaches(): Promise<void> {
  for (const providerId of mirrorEligibleProviderIds()) {
    await clearProviderTileCache(providerId)
  }
}

function mirrorRouteNotice(previous: readonly string[], next: readonly string[]): string {
  if (next.length === 0) {
    return '已恢复直连原地图源'
  }
  if (previous.length === 0) {
    return '已自动切换到国内加速地图源'
  }
  return `已自动优化 ${next.length} 个地图源的网络线路`
}

function mirrorFallbackNotice(): string {
  return settings.tileMirrorMode === 'on'
    ? '镜像线路异常，已临时切回原地图源，稍后将自动重试'
    : '加速线路异常，已恢复直连原地图源'
}

function mirrorModeNotice(mode: TileMirrorMode): string {
  if (mode === 'off') {
    return '国内地图加速已关闭'
  }
  if (mode === 'on') {
    return '国内地图加速已开启'
  }
  return '国内地图加速已设为自动'
}

function notifyMirrorRouteChange(previous: readonly string[]): void {
  const next = tileMirrorRouter.mirroredProviders(mirrorEligibleProviderIds())
  broadcastMirrorStatus(mirrorRouteNotice(previous, next))
}

function originProbeUrl(providerId: string): string | undefined {
  const styleId = settings.providerStyles[providerId] ?? 'standard'
  const url = tileRemoteUrl(providerId, styleId, 0, 0, 0)
  if (!url) {
    return undefined
  }
  return `${url}${url.includes('?') ? '&' : '?'}guearth-probe=${Date.now()}`
}

async function probeOriginProvider(providerId: string): Promise<boolean | null> {
  const url = originProbeUrl(providerId)
  if (!url) {
    return null
  }
  try {
    const response = await net.fetch(url, {
      headers: TILE_FETCH_HEADERS,
      signal: AbortSignal.timeout(MIRROR_PROBE_TIMEOUT_MS)
    })
    await response.arrayBuffer()
    return originProbeReachable(response.status)
  } catch {
    return false
  }
}

let mirrorProbePromise: Promise<void> | undefined
let mirrorProbeQueued = false
let mirrorProbeTimer: NodeJS.Timeout | undefined

async function refreshMirrorRoutes(
  reason: 'startup' | 'settings' | 'probe' | 'network'
): Promise<void> {
  if (settings.tileMirrorMode !== 'auto') {
    return
  }
  if (mirrorProbePromise) {
    mirrorProbeQueued = true
    return mirrorProbePromise
  }
  mirrorProbePromise = (async () => {
    const previous = tileMirrorRouter.mirroredProviders(mirrorEligibleProviderIds())
    const probes = await Promise.all(
      mirrorEligibleProviderIds().map(
        async providerId => [providerId, await probeOriginProvider(providerId)] as const
      )
    )
    for (const [providerId, reachable] of probes) {
      if (reachable === null) {
        continue
      }
      tileMirrorRouter.noteProbeResult(providerId, reachable)
    }
    if (settings.tileMirrorMode !== 'auto') {
      return
    }
    const next = tileMirrorRouter.mirroredProviders(mirrorEligibleProviderIds())
    if (previous.join(',') === next.join(',')) {
      return
    }
    logger.info(
      'tiles',
      `网络环境检测（${reason}）完成，镜像瓦片源：${next.join('、') || '未启用'}`
    )
    notifyMirrorRouteChange(previous)
  })().finally(() => {
    mirrorProbePromise = undefined
    if (!mirrorProbeQueued) {
      return
    }
    mirrorProbeQueued = false
    void refreshMirrorRoutes(reason)
  })
  return mirrorProbePromise
}

function scheduleMirrorRefresh(reason: 'startup' | 'settings' | 'probe' | 'network'): void {
  if (settings.tileMirrorMode !== 'auto') {
    return
  }
  void refreshMirrorRoutes(reason)
}

function startMirrorProbeTimer(): void {
  if (mirrorProbeTimer) {
    return
  }
  mirrorProbeTimer = setInterval(() => scheduleMirrorRefresh('probe'), MIRROR_PROBE_INTERVAL_MS)
  mirrorProbeTimer.unref()
}

type MirrorTileOutcome =
  | { response: Response }
  | { failure: 'coverage' }
  | { failure: 'network'; detail: string }

async function mirrorTileResponse(
  providerId: string,
  key: TileKey,
  granuleDate: string,
  endpoint: MirrorEndpointId
): Promise<MirrorTileOutcome> {
  const url = mirrorTileUrl(providerId, key.level, key.x, key.y, granuleDate, endpoint)
  if (!url) {
    return { failure: 'coverage' }
  }
  try {
    const payload = await fetchTilePayload(url)
    if (!payload.ok || !payload.data) {
      if (isMirrorCoverageNotFound(payload.status, payload.headers)) {
        return { failure: 'coverage' }
      }
      return {
        failure: 'network',
        detail: `HTTP ${payload.status} ${describeTileTarget(key, url)}`
      }
    }
    const contentType =
      payload.headers.get('content-type') ??
      (providerId === 'viirs-night' ? 'image/jpeg' : 'image/png')
    if (settings.tileCacheEnabled) {
      void writeTile({
        ...key,
        data: payload.data,
        contentType,
        expiresAt: Date.now() + TILE_TTL_MS
      })
    }
    return {
      response: new Response(payload.data, {
        headers: {
          'content-type': contentType,
          'x-guearth-cache': 'miss',
          'x-guearth-mirror': endpoint
        }
      })
    }
  } catch (error) {
    return {
      failure: 'network',
      detail: `${describeTileFetchError(error)} ${describeTileTarget(key, url)}`
    }
  }
}

async function serveMirrorTile(
  providerId: string,
  _kind: MirrorTileKind,
  key: TileKey,
  granuleDate: string,
  modeGeneration: number,
  routeGeneration: number,
  endpoint: MirrorEndpointId
): Promise<Response | null> {
  const logKey = `${endpoint}:${providerId}`
  if (!mirrorLoggedProviders.has(logKey)) {
    mirrorLoggedProviders.add(logKey)
    logger.info(
      'tiles',
      `镜像瓦片源已启用，${providerId} 使用 ${mirrorEndpointLabel(endpoint)} 镜像服务`
    )
  }
  const outcome = await mirrorTileResponse(providerId, key, granuleDate, endpoint)
  if ('response' in outcome) {
    if (
      routeGeneration === mirrorRouteGeneration &&
      modeGeneration === tileMirrorRouter.currentModeGeneration() &&
      endpoint === mirrorEndpointManager.getActive()
    ) {
      tileMirrorRouter.noteMirrorSuccess(providerId, modeGeneration)
      mirrorEndpointManager.noteEndpointSuccess(endpoint)
      if (mirrorFallenBackProviders.delete(providerId)) {
        logger.info(
          'tiles',
          `镜像瓦片源已恢复，${providerId} 重新使用 ${mirrorEndpointLabel(endpoint)} 镜像服务`
        )
        broadcastMirrorStatus('')
      }
      scheduleMirrorFallbackExpirySync()
    }
    return outcome.response
  }
  if (outcome.failure !== 'network') {
    return null
  }
  if (
    routeGeneration !== mirrorRouteGeneration ||
    modeGeneration !== tileMirrorRouter.currentModeGeneration() ||
    endpoint !== mirrorEndpointManager.getActive()
  ) {
    return null
  }
  if (tileMirrorRouter.recordMirrorFailure(providerId, modeGeneration)) {
    const failoverEndpoint =
      settings.tileMirrorMode === 'on' || settings.tileMirrorMode === 'auto'
        ? mirrorEndpointManager.tryFailover(endpoint)
        : null
    if (failoverEndpoint) {
      const failoverRouteGeneration = advanceMirrorRouteGeneration()
      tileMirrorRouter.resetMirrorFallback()
      mirrorFallenBackProviders.clear()
      mirrorLoggedProviders.clear()
      scheduleMirrorFallbackExpirySync()
      syncMirrorConsumers()
      logger.warn(
        'tiles',
        `镜像源 ${mirrorEndpointLabel(endpoint)} 连续失败，已自动切换至 ${mirrorEndpointLabel(failoverEndpoint)}`,
        outcome.detail
      )
      broadcastMirrorStatus(
        `镜像源 ${mirrorEndpointShortLabel(endpoint)} 异常，已自动切换至 ${mirrorEndpointShortLabel(failoverEndpoint)}`
      )
      const retryOutcome = await mirrorTileResponse(providerId, key, granuleDate, failoverEndpoint)
      if ('response' in retryOutcome) {
        if (
          failoverRouteGeneration === mirrorRouteGeneration &&
          modeGeneration === tileMirrorRouter.currentModeGeneration() &&
          failoverEndpoint === mirrorEndpointManager.getActive()
        ) {
          tileMirrorRouter.noteMirrorSuccess(providerId, modeGeneration)
          mirrorEndpointManager.noteEndpointSuccess(failoverEndpoint)
        }
        return retryOutcome.response
      }
      return null
    }
    if (tileMirrorRouter.commitMirrorFallback(providerId, modeGeneration)) {
      if (settings.tileMirrorMode === 'on') {
        mirrorFallenBackProviders.add(providerId)
      }
      scheduleMirrorFallbackExpirySync()
      logger.warn(
        'tiles',
        `镜像瓦片源（${mirrorEndpointLabel(endpoint)}）连续失败，${providerId} 已临时回退到原影像源`,
        outcome.detail
      )
      broadcastMirrorStatus(mirrorFallbackNotice())
    }
    return null
  }
  if (shouldLogTileFailure(`mirror:${endpoint}:${providerId}`)) {
    logger.warn(
      'tiles',
      `镜像瓦片请求失败（${mirrorEndpointShortLabel(endpoint)}），${providerId} 本次改用原影像源`,
      outcome.detail
    )
  }
  return null
}

async function serveOriginTile(
  providerId: string,
  key: TileKey,
  remoteUrl: string
): Promise<Response> {
  const previous = tileMirrorRouter.mirroredProviders(mirrorEligibleProviderIds())
  const headers = isTiandituProvider(providerId) ? activeTiandituHeaders() : TILE_FETCH_HEADERS
  try {
    const payload = await fetchTilePayload(remoteUrl, headers)
    if (payload.ok && payload.data) {
      const contentType = payload.headers.get('content-type') ?? 'image/png'
      if (
        isTiandituBasemapProviderId(providerId) &&
        !contentType.toLowerCase().startsWith('image/')
      ) {
        if (shouldLogTileFailure(`origin:${providerId}`)) {
          logger.warn(
            'tiles',
            `天地图瓦片返回非图像内容，${providerId}`,
            `contentType=${contentType} ${describeTileTarget(key, remoteUrl)}`
          )
        }
        return new Response('Tile rejected', { status: 403 })
      }
      if (settings.tileCacheEnabled) {
        void writeTile({
          ...key,
          data: payload.data,
          contentType,
          expiresAt: Date.now() + TILE_TTL_MS
        })
      }
      if (tileMirrorRouter.noteOriginSuccess(providerId)) {
        notifyMirrorRouteChange(previous)
      }
      return new Response(payload.data, {
        headers: { 'content-type': contentType, 'x-guearth-cache': 'miss' }
      })
    }
    if (shouldLogTileFailure(`origin:${providerId}`)) {
      logger.warn(
        'tiles',
        `原影像瓦片请求失败，${providerId}`,
        `HTTP ${payload.status} ${describeTileTarget(key, remoteUrl)}`
      )
    }
    if (isRetryableTileStatus(payload.status)) {
      if (tileMirrorRouter.noteOriginFailure(providerId)) {
        notifyMirrorRouteChange(previous)
      }
      const stale = await cachedTileResponse(key, true)
      if (stale) {
        return stale
      }
    } else if (tileMirrorRouter.noteOriginSuccess(providerId)) {
      notifyMirrorRouteChange(previous)
    }
    return new Response(`Tile request failed: ${payload.status}`, { status: payload.status })
  } catch (error) {
    if (shouldLogTileFailure(`origin:${providerId}`)) {
      logger.warn(
        'tiles',
        `原影像瓦片请求异常，${providerId}`,
        `${describeTileFetchError(error)} ${describeTileTarget(key, remoteUrl)}`
      )
    }
    if (tileMirrorRouter.noteOriginFailure(providerId)) {
      notifyMirrorRouteChange(previous)
    }
    const stale = await cachedTileResponse(key, true)
    if (stale) {
      return stale
    }
    return new Response('Tile unavailable', { status: 502 })
  }
}

async function handleTileProtocol(request: Request): Promise<Response> {
  const parsed = new URL(request.url)
  const providerId = safeId(parsed.hostname)
  const parts = parsed.pathname.split('/').filter(Boolean)
  if (parts.length !== 4) {
    return new Response('Bad tile path', { status: 400 })
  }
  const coordinates = parts.slice(1).map(Number)
  if (
    !Number.isInteger(coordinates[0]) ||
    coordinates[0] < 0 ||
    !Number.isInteger(coordinates[1]) ||
    !Number.isInteger(coordinates[2])
  ) {
    return new Response('Bad tile path', { status: 400 })
  }
  const [level, x, y] = coordinates
  const granuleDate = viirsGranuleDate()
  const requestStyleId =
    providerId === 'viirs-night'
      ? viirsCacheStyleId(safeId(parts[0]), granuleDate)
      : safeId(parts[0])
  const kind = mirrorEligibleProviders[providerId]
  const mirrorKey: TileKey = {
    providerId,
    styleId: mirrorCacheStyleId(requestStyleId),
    level,
    x,
    y
  }
  const originKey: TileKey = { providerId, styleId: requestStyleId, level, x, y }
  if (providerId === TIANDITU_TERRAIN_PROVIDER_ID) {
    if (!readProviderKey(TIANDITU_CREDENTIAL_ID)) {
      return new Response('Missing Tianditu key', { status: 401 })
    }
    const remoteUrl = tileRemoteUrl(providerId, requestStyleId, level, x, y, granuleDate)
    if (!remoteUrl) {
      return new Response('Tile out of range', { status: 404 })
    }
    return serveTiandituTerrainTile(originKey, remoteUrl)
  }
  if (isTiandituBasemapProviderId(providerId) && !readProviderKey(TIANDITU_CREDENTIAL_ID)) {
    return new Response('Missing Tianditu key', { status: 401 })
  }
  const modeGeneration = tileMirrorRouter.currentModeGeneration()
  const routeGeneration = mirrorRouteGeneration
  const endpoint = mirrorEndpointManager.getActive()
  const mirrored =
    Boolean(kind) &&
    Boolean(mirrorTileUrl(providerId, level, x, y, granuleDate, endpoint)) &&
    mirrorSource(providerId) === 'mirror'
  const key = mirrored ? mirrorKey : originKey
  const cached = await cachedTileResponse(key, false)
  if (cached) {
    return cached
  }
  const remoteUrl = tileRemoteUrl(providerId, requestStyleId, level, x, y, granuleDate)
  if (!remoteUrl) {
    return new Response('Unknown provider', { status: 404 })
  }
  if (kind && mirrored) {
    const mirror = await serveMirrorTile(
      providerId,
      kind,
      mirrorKey,
      granuleDate,
      modeGeneration,
      routeGeneration,
      endpoint
    )
    if (mirror) {
      return mirror
    }
  }
  return serveOriginTile(providerId, originKey, remoteUrl)
}

function normalizeShape(value: unknown): StoredShape {
  if (!isRecord(value)) {
    throw new Error('无效的标注数据')
  }
  const id = safeId(value.id)
  if (
    value.kind !== 'point' &&
    value.kind !== 'polyline' &&
    value.kind !== 'polygon' &&
    value.kind !== 'arrow' &&
    value.kind !== 'text'
  ) {
    throw new Error('无效的标注类型')
  }
  if (!Array.isArray(value.positions)) {
    throw new TypeError('无效的标注坐标')
  }
  const positions: GeoPosition[] = value.positions.map(item => {
    if (!isRecord(item)) {
      throw new Error('无效的标注坐标')
    }
    const { longitude, latitude, height } = item
    if (
      typeof longitude !== 'number' ||
      !Number.isFinite(longitude) ||
      longitude < -180 ||
      longitude > 180
    ) {
      throw new Error('无效的标注坐标')
    }
    if (
      typeof latitude !== 'number' ||
      !Number.isFinite(latitude) ||
      latitude < -90 ||
      latitude > 90
    ) {
      throw new Error('无效的标注坐标')
    }
    if (
      typeof height !== 'number' ||
      !Number.isFinite(height) ||
      height < -11_000 ||
      height > 20_000
    ) {
      throw new Error('无效的标注坐标')
    }
    return { longitude, latitude, height }
  })
  const minimum =
    value.kind === 'point' || value.kind === 'text' ? 1 : value.kind === 'polygon' ? 3 : 2
  if (positions.length < minimum || positions.length > 500) {
    throw new Error('无效的标注坐标')
  }
  const validColor = (color: unknown, fallback: string): string =>
    typeof color === 'string' && /^#[\da-f]{6}$/i.test(color) ? color.toLowerCase() : fallback
  const fontFamily =
    typeof value.fontFamily === 'string' &&
    value.fontFamily.length <= 128 &&
    /^[\p{L}\p{N} .,'()&_-]+$/u.test(value.fontFamily)
      ? value.fontFamily
      : 'Arial'
  const fontSize =
    typeof value.fontSize === 'number' && Number.isFinite(value.fontSize)
      ? Math.min(72, Math.max(8, value.fontSize))
      : 13
  const lineWidth =
    typeof value.lineWidth === 'number' && Number.isFinite(value.lineWidth)
      ? Math.min(12, Math.max(1, value.lineWidth))
      : 3
  return {
    id,
    kind: value.kind,
    positions,
    annotation: typeof value.annotation === 'string' ? value.annotation.slice(0, 200) : '',
    color: validColor(value.color, '#1677ff'),
    textColor: validColor(value.textColor, '#1f1f1f'),
    fontFamily,
    fontSize,
    textFrame: typeof value.textFrame === 'boolean' ? value.textFrame : false,
    lineWidth,
    createdAt:
      typeof value.createdAt === 'number' && Number.isFinite(value.createdAt)
        ? value.createdAt
        : Date.now()
  }
}

function normalizeAnnotations(value: unknown): AnnotationDocument {
  if (!isRecord(value) || !Array.isArray(value.shapes) || !Array.isArray(value.entries)) {
    throw new Error('无效的标注目录')
  }
  const shapes = value.shapes.map(normalizeShape)
  const shapeIds = new Set(shapes.map(shape => shape.id))
  if (shapeIds.size !== shapes.length) {
    throw new Error('重复的标注')
  }
  const referenced = new Set<string>()
  const folderIds = new Set<string>()
  function normalizeEntries(items: unknown[], depth: number): AnnotationEntry[] {
    if (items.length > 10_000) {
      throw new Error('标注目录过大')
    }
    return items.map(item => {
      if (!isRecord(item)) {
        throw new Error('无效的目录项')
      }
      const id = safeId(item.id)
      if (item.type === 'shape') {
        if (!shapeIds.has(id) || referenced.has(id)) {
          throw new Error('无效的标注引用')
        }
        referenced.add(id)
        return { type: 'shape', id }
      }
      if (
        item.type !== 'folder' ||
        depth > 5 ||
        !Array.isArray(item.children) ||
        typeof item.name !== 'string'
      ) {
        throw new Error('无效的文件夹')
      }
      if (folderIds.has(id) || shapeIds.has(id)) {
        throw new Error('重复的文件夹')
      }
      folderIds.add(id)
      const name = item.name.trim().slice(0, 80)
      if (!name) {
        throw new Error('文件夹名称不能为空')
      }
      return { type: 'folder', id, name, children: normalizeEntries(item.children, depth + 1) }
    })
  }
  const entries = normalizeEntries(value.entries, 1)
  if (referenced.size !== shapeIds.size) {
    throw new Error('缺少标注引用')
  }
  return { shapes, entries }
}

async function readAnnotations(): Promise<AnnotationDocument> {
  try {
    const parsed: unknown = await readJson(annotationsPath)
    if (!Array.isArray(parsed)) {
      return normalizeAnnotations(parsed)
    }
    const shapes = parsed.flatMap(item => {
      try {
        return [normalizeShape(item)]
      } catch {
        return []
      }
    })
    return { shapes, entries: shapes.map(shape => ({ type: 'shape' as const, id: shape.id })) }
  } catch (error) {
    logger.warn('annotations', '读取标注失败，已按空目录处理', error)
    return { shapes: [], entries: [] }
  }
}

const enqueueAnnotations = serialQueue()

function saveAnnotations(): Promise<void> {
  const snapshot = annotations
  return enqueueAnnotations(() => writeJson(annotationsPath, snapshot))
}

const MOTION_PANEL_IDS = new Set(['solar-path', 'obliquity', 'rotation-speed'])
const SCENE_MAX = 200

function normalizeNumber(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback
}

function normalizeSceneCamera(value: unknown): SceneCamera {
  if (!isRecord(value)) {
    throw new Error('无效的场景视角')
  }
  const longitude = Number(value.longitude)
  const latitude = Number(value.latitude)
  const height = Number(value.height)
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    throw new Error('无效的场景视角')
  }
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
    throw new Error('无效的场景视角')
  }
  if (!Number.isFinite(height) || height <= 0 || height > 20_000_000) {
    throw new Error('无效的场景视角')
  }
  const heading = normalizeNumber(value.heading, -360, 360, 0)
  const pitch = normalizeNumber(value.pitch, -90, 90, -90)
  return { longitude, latitude, height, heading, pitch }
}

function normalizeSceneSimTime(value: unknown): SceneSimTime | null {
  if (value === null || value === undefined) {
    return null
  }
  if (
    !isRecord(value) ||
    typeof value.date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value.date)
  ) {
    throw new Error('无效的模拟时间')
  }
  return { date: value.date, hour: normalizeNumber(value.hour, 0, 24, 12) }
}

function normalizeSeaLevelRise(value: unknown): number {
  const rise = Number(value)
  return (SEA_LEVEL_SCENARIOS as readonly number[]).includes(rise) ? rise : 1
}

function normalizeEnsoPhase(value: unknown): EnsoPhase {
  return typeof value === 'string' && ENSO_PHASE_SET.has(value) ? (value as EnsoPhase) : 'normal'
}

const STYLE_ID_PATTERN = /^[a-z0-9-]{1,32}$/

function normalizeStyleId(value: unknown): string | undefined {
  return typeof value === 'string' && STYLE_ID_PATTERN.test(value) ? value : undefined
}

function normalizeSceneSnapshot(value: unknown): SceneSnapshot {
  if (!isRecord(value)) {
    throw new Error('无效的场景快照')
  }
  const overlays = Array.isArray(value.overlays)
    ? [
        ...new Set(
          value.overlays.filter(
            (item): item is string => typeof item === 'string' && THEMATIC_LAYER_ID_SET.has(item)
          )
        )
      ]
    : []
  const motionPanel =
    typeof value.motionPanel === 'string' && MOTION_PANEL_IDS.has(value.motionPanel)
      ? value.motionPanel
      : null
  return {
    camera: normalizeSceneCamera(value.camera),
    basemapId: safeId(value.basemapId ?? 'osm'),
    styleId: normalizeStyleId(value.styleId),
    overlays,
    month: Math.round(normalizeNumber(value.month, 1, 12, 7)),
    simTime: normalizeSceneSimTime(value.simTime),
    motionPanel,
    ensoPhase: normalizeEnsoPhase(value.ensoPhase),
    seaLevelRise: normalizeSeaLevelRise(value.seaLevelRise),
    transportYear: Math.round(
      normalizeNumber(value.transportYear, HSR_START_YEAR, HSR_END_YEAR, HSR_END_YEAR)
    )
  }
}

function normalizeTeachingScene(value: unknown): TeachingScene {
  if (!isRecord(value)) {
    throw new Error('无效的教学场景')
  }
  const id = safeId(value.id)
  const name = typeof value.name === 'string' ? value.name.trim().slice(0, 80) : ''
  if (!name) {
    throw new Error('场景名称不能为空')
  }
  return {
    id,
    name,
    narration: typeof value.narration === 'string' ? value.narration.slice(0, 500) : '',
    dwellMs: Math.round(normalizeNumber(value.dwellMs, 1000, 60_000, 6000)),
    flyDurationMs: Math.round(normalizeNumber(value.flyDurationMs, 500, 15_000, 3500)),
    snapshot: normalizeSceneSnapshot(value.snapshot),
    createdAt:
      typeof value.createdAt === 'number' && Number.isFinite(value.createdAt)
        ? value.createdAt
        : Date.now()
  }
}

function normalizeSceneDocument(value: unknown): SceneDocument {
  if (!isRecord(value) || !Array.isArray(value.scenes)) {
    throw new Error('无效的场景目录')
  }
  if (value.scenes.length > SCENE_MAX) {
    throw new Error('场景目录过大')
  }
  const scenes = value.scenes.map(normalizeTeachingScene)
  if (new Set(scenes.map(scene => scene.id)).size !== scenes.length) {
    throw new Error('重复的场景')
  }
  return { scenes }
}

async function readScenes(): Promise<SceneDocument> {
  try {
    return normalizeSceneDocument(await readJson(scenesPath))
  } catch (error) {
    logger.warn('scenes', '读取教学场景失败，已按空目录处理', error)
    return { scenes: [] }
  }
}

const enqueueScenes = serialQueue()

function saveScenes(): Promise<void> {
  const snapshot = scenes
  return enqueueScenes(() => writeJson(scenesPath, snapshot))
}

function ffmpegPath(): string {
  return resolveFfmpegBinary(app.getAppPath(), process.resourcesPath, app.isPackaged)
}

const macRecordingHost: OffscreenMacSessionHost = {
  setCancelHook: hook => {
    cancelOffscreenRecording = hook
  },
  clearCancelHook: hook => {
    if (cancelOffscreenRecording === hook) {
      cancelOffscreenRecording = null
    }
  },
  setTeardownHook: hook => {
    teardownOffscreenRecording = hook
  },
  clearTeardownHook: hook => {
    if (teardownOffscreenRecording === hook) {
      teardownOffscreenRecording = null
    }
  },
  setMotionListener: listener => {
    offscreenMotionListener = listener
  },
  clearMotionListener: listener => {
    if (offscreenMotionListener === listener) {
      offscreenMotionListener = null
    }
  },
  setSessionPerformanceMode: mode => {
    offscreenRecordingPerformanceMode = mode ?? null
  },
  adoptWindow: window => {
    offscreenRecordingWindow = window
  },
  dropWindow: stopOffscreenRecordingWindow,
  notePaintFrame: () => {
    offscreenPaintFrames += 1
  },
  resetPaintStats: () => {
    offscreenPaintStartedAt = Date.now()
    offscreenPaintFrames = 0
  },
  resetPrewarnWarned: () => {
    offscreenPrewarmWarned = false
  },
  usableDirectory: usableRecordingDirectory,
  sweepStaleDirectories: removeStaleOffscreenDirectories
}

function windowBackgroundColor(): string {
  return nativeTheme.shouldUseDarkColors ? '#171717' : '#ffffff'
}

function syncMainWindowBackground(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setBackgroundColor(windowBackgroundColor())
  }
}

function readWindowControlsState(win: BrowserWindow | null): WindowControlsState {
  return {
    maximized: win ? win.isMaximized() : false,
    fullScreen: win ? win.isFullScreen() : false,
    platform: process.platform
  }
}

function registerIpcHandlers(): void {
  ipcMain.on('app:initial-theme', (event): void => {
    event.returnValue = {
      themeMode: settings.themeMode,
      resolvedTheme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
    }
  })
  ipcMain.handle('window:get-state', (event): WindowControlsState => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow
    return readWindowControlsState(win)
  })
  ipcMain.handle('window:minimize', (event): void => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow
    if (win && !win.isDestroyed()) {
      win.minimize()
    }
  })
  ipcMain.handle('window:toggle-maximize', (event): void => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow
    if (!win || win.isDestroyed()) {
      return
    }
    if (win.isFullScreen()) {
      win.setFullScreen(false)
    } else if (win.isMaximized()) {
      win.unmaximize()
    } else {
      win.maximize()
    }
  })
  ipcMain.handle('window:close', (event): void => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow
    if (win && !win.isDestroyed()) {
      win.close()
    }
  })
  ipcMain.handle('system:fonts', (): string[] => {
    const families = new Set(
      process.platform === 'linux'
        ? [
            'Arial',
            'Noto Sans',
            'Noto Sans CJK SC',
            'Noto Sans SC',
            'WenQuanYi Micro Hei',
            'DejaVu Sans'
          ]
        : ['Arial', 'Segoe UI', 'Microsoft YaHei']
    )
    const registryKeys = [
      String.raw`HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts`,
      String.raw`HKCU\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts`
    ]
    if (process.platform === 'win32') {
      for (const key of registryKeys) {
        try {
          const result = execFileSync('reg.exe', ['query', key], {
            encoding: 'utf8',
            windowsHide: true,
            timeout: 5000
          })
          for (const line of result.split(/\r?\n/)) {
            const match = /^\s+(.+?)\s+REG_\w+\s+/.exec(line)
            if (!match) {
              continue
            }
            for (const family of match[1].replace(/\s*\([^)]*\)\s*$/, '').split(/\s*&\s*/)) {
              const name = family.trim()
              // oxlint-disable-next-line eslint/max-depth -- one level per registry line and font family
              if (name && name.length <= 128) {
                families.add(name)
              }
            }
          }
        } catch {
          continue
        }
      }
    } else {
      try {
        const result = execFileSync('fc-list', ['--format', '%{family}\n'], {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 5000
        })
        for (const line of result.split(/\r?\n/)) {
          for (const family of line.split(',')) {
            const name = family.trim()
            if (name && name.length <= 128) {
              families.add(name)
            }
          }
        }
      } catch {
        void 0
      }
    }
    return [...families].sort((first, second) => first.localeCompare(second))
  })
  ipcMain.handle('settings:get', () => settingsSnapshot())
  ipcMain.handle(
    'settings:update',
    async (_event, patch: GuEarthSettingsPatch): Promise<GuEarthSettings> => {
      if (!isRecord(patch)) {
        throw new Error('无效的设置')
      }
      let tileMirrorModeChanged = false
      let tileMirrorModeNow: TileMirrorMode = settings.tileMirrorMode
      let tileMirrorSourceChanged = false
      let tileMirrorSourceNow: MirrorEndpointPreference = settings.tileMirrorSource
      let networkProxyChanged = false
      await saveSettings(settings => {
        const nextSettings: PersistedSettings = {
          ...settings,
          providerCredentials: settings.providerCredentials
        }
        if (patch.selectedImageryProviderId !== undefined) {
          nextSettings.selectedImageryProviderId = safeId(patch.selectedImageryProviderId)
        }
        if (patch.selectedTerrainProviderId !== undefined) {
          nextSettings.selectedTerrainProviderId = safeId(patch.selectedTerrainProviderId)
        }
        if (patch.terrainExaggeration !== undefined) {
          if (
            typeof patch.terrainExaggeration !== 'number' ||
            !Number.isFinite(patch.terrainExaggeration)
          ) {
            throw new TypeError('无效的地形夸张设置')
          }
          nextSettings.terrainExaggeration = Math.min(5, Math.max(1, patch.terrainExaggeration))
        }
        if (patch.terrainLighting !== undefined) {
          if (typeof patch.terrainLighting !== 'boolean') {
            throw new TypeError('无效的光照设置')
          }
          nextSettings.terrainLighting = patch.terrainLighting
        }
        if (patch.tileCacheEnabled !== undefined) {
          if (typeof patch.tileCacheEnabled !== 'boolean') {
            throw new TypeError('无效的缓存设置')
          }
          nextSettings.tileCacheEnabled = patch.tileCacheEnabled
        }
        if (patch.tileMirrorMode !== undefined) {
          if (!isTileMirrorMode(patch.tileMirrorMode)) {
            throw new Error('无效的镜像瓦片设置')
          }
          tileMirrorModeChanged = patch.tileMirrorMode !== nextSettings.tileMirrorMode
          tileMirrorModeNow = patch.tileMirrorMode
          nextSettings.tileMirrorMode = patch.tileMirrorMode
        }
        if (patch.tileMirrorSource !== undefined) {
          if (!isMirrorEndpointPreference(patch.tileMirrorSource)) {
            throw new Error('无效的镜像源设置')
          }
          tileMirrorSourceChanged = patch.tileMirrorSource !== nextSettings.tileMirrorSource
          tileMirrorSourceNow = patch.tileMirrorSource
          nextSettings.tileMirrorSource = patch.tileMirrorSource
        }
        if (patch.mirrorConsentPrompted !== undefined) {
          if (typeof patch.mirrorConsentPrompted !== 'boolean') {
            throw new TypeError('无效的镜像协议确认设置')
          }
          nextSettings.mirrorConsentPrompted = patch.mirrorConsentPrompted
        }
        if (patch.touchInteractionMode !== undefined) {
          if (!isTouchInteractionMode(patch.touchInteractionMode)) {
            throw new Error('无效的触摸操作设置')
          }
          nextSettings.touchInteractionMode = patch.touchInteractionMode
        }
        if (patch.performanceMode !== undefined) {
          if (!isPerformanceMode(patch.performanceMode)) {
            throw new Error('无效的性能模式')
          }
          nextSettings.performanceMode = patch.performanceMode
        }
        if (patch.themeMode !== undefined) {
          if (!isThemeMode(patch.themeMode)) {
            throw new Error('无效的外观主题设置')
          }
          nextSettings.themeMode = patch.themeMode
        }
        if (patch.networkProxy !== undefined) {
          if (typeof patch.networkProxy !== 'string') {
            throw new TypeError('无效的代理设置')
          }
          const normalized = normalizeNetworkProxy(patch.networkProxy)
          if (normalized === '' && patch.networkProxy.trim() !== '') {
            throw new Error('无效的代理地址')
          }
          networkProxyChanged = normalized !== nextSettings.networkProxy
          nextSettings.networkProxy = normalized
        }
        if (patch.providerStyles !== undefined) {
          if (!isRecord(patch.providerStyles)) {
            throw new Error('无效的影像样式')
          }
          const providerStyles = { ...settings.providerStyles }
          for (const [providerId, styleId] of Object.entries(patch.providerStyles)) {
            providerStyles[safeId(providerId)] = safeId(styleId)
          }
          nextSettings.providerStyles = providerStyles
        }
        if (patch.categoryProviders !== undefined) {
          if (!isRecord(patch.categoryProviders)) {
            throw new Error('无效的地图源设置')
          }
          const categoryProviders = { ...settings.categoryProviders }
          for (const [categoryId, providerId] of Object.entries(patch.categoryProviders)) {
            categoryProviders[safeId(categoryId)] = safeId(providerId)
          }
          nextSettings.categoryProviders = categoryProviders
        }
        if (patch.tiandituAnnotations !== undefined) {
          if (typeof patch.tiandituAnnotations !== 'boolean') {
            throw new TypeError('无效的中文地名设置')
          }
          nextSettings.tiandituAnnotations = patch.tiandituAnnotations
        }
        if (patch.tiandituBoundaries !== undefined) {
          if (typeof patch.tiandituBoundaries !== 'boolean') {
            throw new TypeError('无效的国界线设置')
          }
          nextSettings.tiandituBoundaries = patch.tiandituBoundaries
        }
        if (patch.tiandituKeyType !== undefined) {
          if (!isTiandituKeyType(patch.tiandituKeyType)) {
            throw new Error('无效的天地图密钥类型')
          }
          nextSettings.tiandituKeyType = patch.tiandituKeyType
        }
        if (patch.tiandituReferer !== undefined) {
          if (typeof patch.tiandituReferer !== 'string') {
            throw new TypeError('无效的来源网址设置')
          }
          if (!isValidTiandituRefererInput(patch.tiandituReferer)) {
            throw new Error('无效的来源网址')
          }
          nextSettings.tiandituReferer = normalizeTiandituReferer(patch.tiandituReferer)
        }
        if (patch.setupGuideDismissed !== undefined) {
          if (typeof patch.setupGuideDismissed !== 'boolean') {
            throw new TypeError('无效的向导设置')
          }
          nextSettings.setupGuideDismissed = patch.setupGuideDismissed
        }
        if (patch.errorReportingEnabled !== undefined) {
          if (typeof patch.errorReportingEnabled !== 'boolean') {
            throw new TypeError('无效的错误报告设置')
          }
          nextSettings.errorReportingEnabled = patch.errorReportingEnabled
        }
        if (patch.telemetryEnabled !== undefined) {
          if (typeof patch.telemetryEnabled !== 'boolean') {
            throw new TypeError('无效的遥测设置')
          }
          nextSettings.telemetryEnabled = patch.telemetryEnabled
        }
        if (patch.aiTelemetryEnabled !== undefined) {
          if (typeof patch.aiTelemetryEnabled !== 'boolean') {
            throw new TypeError('无效的 AI 使用信息上报设置')
          }
          nextSettings.aiTelemetryEnabled = patch.aiTelemetryEnabled
        }
        return nextSettings
      })
      if (
        patch.errorReportingEnabled !== undefined ||
        patch.telemetryEnabled !== undefined ||
        patch.aiTelemetryEnabled !== undefined
      ) {
        applyPrivacySettings(settings)
      }
      if (patch.themeMode !== undefined) {
        nativeTheme.themeSource = settings.themeMode
        syncMainWindowBackground()
      }
      if (networkProxyChanged) {
        void applyNetworkProxy().then(() => {
          advanceMirrorRouteGeneration()
          const recovered = tileMirrorRouter.resetMirrorFallback()
          mirrorFallenBackProviders.clear()
          mirrorEndpointManager.clearFailures()
          scheduleMirrorFallbackExpirySync()
          if (settings.tileMirrorMode === 'on' && settings.tileMirrorSource === 'auto') {
            void probeMirrorEndpoints('network')
          } else if (recovered) {
            broadcastMirrorStatus('')
          }
          scheduleMirrorRefresh('network')
        })
      }
      if (tileMirrorModeChanged || tileMirrorSourceChanged) {
        if (tileMirrorSourceChanged) {
          mirrorEndpointProbeSeq += 1
          mirrorEndpointProbing = false
          mirrorEndpointManager.setPreference(tileMirrorSourceNow)
        }
        if (tileMirrorModeChanged) {
          tileMirrorRouter.setMode(tileMirrorModeNow)
          if (tileMirrorModeNow !== 'on') {
            mirrorEndpointProbeSeq += 1
            mirrorEndpointProbing = false
          }
        }
        advanceMirrorRouteGeneration()
        mirrorLoggedProviders.clear()
        mirrorFallenBackProviders.clear()
        mirrorEndpointManager.clearFailures()
        tileMirrorRouter.resetMirrorFallback()
        scheduleMirrorFallbackExpirySync()
        syncMirrorConsumers()
        if (tileMirrorModeChanged) {
          logger.info('tiles', `镜像瓦片源模式已切换为「${tileMirrorModeNow}」`)
        }
        if (tileMirrorSourceChanged) {
          const sourceDesc =
            tileMirrorSourceNow === 'auto' ? '自动匹配' : mirrorEndpointLabel(tileMirrorSourceNow)
          logger.info(
            'tiles',
            `镜像服务源已切换为「${sourceDesc}」，当前使用 ${mirrorEndpointLabel(mirrorEndpointManager.getActive())}`
          )
        }
        broadcastMirrorStatus(tileMirrorModeChanged ? mirrorModeNotice(tileMirrorModeNow) : '')
        if (tileMirrorModeChanged) {
          scheduleMirrorRefresh('settings')
        }
        if (settings.tileMirrorMode === 'on' && settings.tileMirrorSource === 'auto') {
          void probeMirrorEndpoints('settings')
        }
        if (tileMirrorModeChanged && tileMirrorModeNow === 'on') {
          void refreshEarthquakes().catch(() => {})
        }
      }
      return settingsSnapshot()
    }
  )
  ipcMain.handle(
    'settings:set-provider-api-key',
    async (event, providerId: string, apiKey: string): Promise<ProviderCredentialStatus> => {
      if (event.sender.isDestroyed() || event.sender.id !== mainWindow?.webContents.id) {
        throw new Error('当前窗口无权修改密钥')
      }
      const id = safeId(providerId)
      if (id === ASR_STANDALONE_CREDENTIAL_ID) {
        throw new Error('请通过语音输入专用接口保存密钥')
      }
      writeProviderKey(id, apiKey)
      const status = { configured: true, updatedAt: Date.now() }
      await saveSettings(current => ({
        ...current,
        providerCredentials: { ...current.providerCredentials, [id]: status }
      }))
      return status
    }
  )
  ipcMain.handle(
    'settings:clear-provider-api-key',
    async (event, providerId: string): Promise<ProviderCredentialStatus> => {
      if (event.sender.isDestroyed() || event.sender.id !== mainWindow?.webContents.id) {
        throw new Error('当前窗口无权修改密钥')
      }
      const id = safeId(providerId)
      if (id === ASR_STANDALONE_CREDENTIAL_ID) {
        throw new Error('请通过语音输入专用接口清除密钥')
      }
      clearProviderKey(id)
      const status = { configured: false, updatedAt: null }
      await saveSettings(current => ({
        ...current,
        providerCredentials: { ...current.providerCredentials, [id]: status }
      }))
      return status
    }
  )
  ipcMain.handle(
    'settings:has-provider-api-key',
    (_event, providerId: string): ProviderCredentialStatus => credentialStatus(safeId(providerId))
  )
  ipcMain.handle(
    'settings:test-network-proxy',
    async (_event, proxy: unknown): Promise<NetworkProxyTestResult> => {
      const raw = typeof proxy === 'string' ? proxy : ''
      const normalized = normalizeNetworkProxy(raw)
      if (normalized === '' && raw.trim() !== '') {
        return { ok: false, elapsedMs: 0, error: '无效的代理地址' }
      }
      const startedAt = Date.now()
      try {
        const testSession = session.fromPartition('guearth-network-test')
        await testSession.setProxy(proxyConfig(normalized))
        const response = await testSession.fetch(
          'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/0/0/0',
          { headers: TILE_FETCH_HEADERS, signal: AbortSignal.timeout(TILE_FETCH_TIMEOUT_MS) }
        )
        if (!response.ok) {
          return { ok: false, elapsedMs: Date.now() - startedAt, error: `HTTP ${response.status}` }
        }
        await response.arrayBuffer()
        return { ok: true, elapsedMs: Date.now() - startedAt, error: '' }
      } catch (error) {
        return {
          ok: false,
          elapsedMs: Date.now() - startedAt,
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )
  ipcMain.handle(
    'settings:test-tianditu-key',
    async (_event, options?: unknown): Promise<TiandituKeyTestResult> => {
      const record = isRecord(options) ? options : {}
      const draftKey = typeof record.apiKey === 'string' ? record.apiKey.trim() : ''
      const token = draftKey || readProviderKey(TIANDITU_CREDENTIAL_ID) || ''
      if (!token) {
        return { ok: false, elapsedMs: 0, error: '请先输入天地图密钥' }
      }
      const keyType =
        record.keyType === undefined
          ? settings.tiandituKeyType
          : normalizeTiandituKeyType(record.keyType)
      const rawReferer =
        typeof record.referer === 'string' ? record.referer : settings.tiandituReferer
      if (keyType === 'browser' && !isValidTiandituRefererInput(rawReferer)) {
        return { ok: false, elapsedMs: 0, error: '请输入有效的来源网址' }
      }
      const referer = normalizeTiandituReferer(rawReferer)
      const startedAt = Date.now()
      try {
        const response = await net.fetch(tiandituWmtsTileUrl('vec', 1, 1, 0, token), {
          headers: tiandituRequestHeaders(keyType, referer, app.getVersion()),
          cache: 'no-store',
          signal: AbortSignal.timeout(TILE_FETCH_TIMEOUT_MS)
        })
        const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
        if (!response.ok) {
          const bodyText = await response.text().catch(() => '')
          return {
            ok: false,
            elapsedMs: Date.now() - startedAt,
            error: describeTiandituHttpFailure(response.status, bodyText.slice(0, 512))
          }
        }
        if (!contentType.startsWith('image/')) {
          const bodyText = await response.text().catch(() => '')
          return {
            ok: false,
            elapsedMs: Date.now() - startedAt,
            error: describeTiandituHttpFailure(403, bodyText.slice(0, 512))
          }
        }
        const buffer = await response.arrayBuffer()
        if (buffer.byteLength === 0) {
          return {
            ok: false,
            elapsedMs: Date.now() - startedAt,
            error: '返回内容为空，请稍后重试'
          }
        }
        return { ok: true, elapsedMs: Math.max(1, Date.now() - startedAt), error: '' }
      } catch {
        return {
          ok: false,
          elapsedMs: Date.now() - startedAt,
          error: '网络连接失败，请检查网络或代理设置'
        }
      }
    }
  )
  ipcMain.handle('places:search', async (_event, keyword: unknown, provider: unknown) => {
    if (typeof keyword !== 'string') {
      throw new TypeError('无效的搜索关键词')
    }
    if (provider !== undefined && provider !== 'amap' && provider !== 'baidu') {
      throw new Error('无效的搜索源')
    }
    const preferred: PlaceSearchProvider =
      provider ?? (hasProviderKey('amap') ? 'amap' : hasProviderKey('baidu') ? 'baidu' : 'amap')
    const requestId = beginPlacesRequest()
    const primary =
      preferred === 'baidu'
        ? await searchBaiduPlaces(keyword, requestId)
        : await searchPlaces(keyword, undefined, requestId)
    if (primary.superseded || !primary.error) {
      return { ...primary, source: preferred }
    }
    const alternative: PlaceSearchProvider = preferred === 'baidu' ? 'amap' : 'baidu'
    if (!hasProviderKey(alternative)) {
      return { ...primary, source: preferred }
    }
    const fallback =
      alternative === 'baidu' ? await searchBaiduPlaces(keyword) : await searchPlaces(keyword)
    if (fallback.error || fallback.superseded) {
      return { ...primary, source: preferred }
    }
    return { ...fallback, source: alternative, fellBackFrom: preferred }
  })
  ipcMain.handle('places:poi-statistics', async (_event, request: unknown) => {
    if (!isRecord(request)) {
      throw new Error('无效的 POI 统计请求')
    }
    const numberArg = (value: unknown): number | undefined =>
      typeof value === 'number' && Number.isFinite(value) ? value : undefined
    const stringArg = (value: unknown): string | undefined =>
      typeof value === 'string' && value.trim() ? value : undefined
    return poiStatistics({
      centerName: stringArg(request.centerName),
      longitude: numberArg(request.longitude),
      latitude: numberArg(request.latitude),
      city: stringArg(request.city),
      radiusMeters: numberArg(request.radiusMeters),
      types: stringArg(request.types),
      keywords: stringArg(request.keywords),
      maxSamples: numberArg(request.maxSamples)
    })
  })
  ipcMain.handle('laboratory:list-providers', () => listLaboratoryProviders())
  ipcMain.handle('laboratory:save-provider', (_event, input) => {
    const providers = saveLaboratoryProvider(input)
    invalidateTyphoons(true)
    return providers
  })
  ipcMain.handle('laboratory:remove-provider', (_event, provider) => {
    const providers = removeLaboratoryProvider(provider)
    invalidateTyphoons(false)
    return providers
  })
  ipcMain.handle('datasets:online-data', () => getOnlineData())
  ipcMain.handle('datasets:ensure-typhoons', (_event, retry) => ensureTyphoons(retry === true))
  ipcMain.handle('datasets:earthquakes', (_event, refresh) =>
    refresh === true ? refreshEarthquakes() : getStartupEarthquakes()
  )
  ipcMain.handle('datasets:provinces', () => loadProvinceGeometry())
  ipcMain.handle('datasets:highres-land', () => loadHighResLandGeometry())
  ipcMain.handle('datasets:yangtze-coastline', () => loadYangtzeCoastlineGeometry())
  ipcMain.handle('tiles:get', (_event, key: TileKey) => readTile(key))
  ipcMain.handle('tiles:put', (_event, entry: TileCacheEntry) => writeTile(entry))
  ipcMain.handle('tiles:mirror-status', (): TileMirrorStatus => mirrorStatus())
  ipcMain.handle(
    'tiles:reset-mirror-fallback',
    (_event, providerId?: unknown, notify = true): TileMirrorStatus => {
      const id =
        typeof providerId === 'string' && providerId.trim() ? safeId(providerId) : undefined
      advanceMirrorRouteGeneration()
      const recovered = tileMirrorRouter.resetMirrorFallback(id)
      mirrorEndpointManager.clearFailures()
      if (id) {
        mirrorFallenBackProviders.delete(id)
      } else {
        mirrorFallenBackProviders.clear()
      }
      scheduleMirrorFallbackExpirySync()
      if (recovered) {
        logger.info('tiles', `已重置镜像回退状态，${id ?? '全部底图源'} 重新尝试镜像服务`)
        if (notify !== false) {
          broadcastMirrorStatus('')
        }
      }
      return mirrorStatus()
    }
  )
  ipcMain.handle('tiles:probe-mirror-endpoints', async (): Promise<TileMirrorStatus> => {
    mirrorEndpointManager.clearFailures()
    await probeMirrorEndpoints('manual')
    return mirrorStatus()
  })
  ipcMain.handle('tiles:clear', (_event, providerId?: string) => {
    const target =
      providerId === undefined ? tileCachePath : storageChildPath(tileCachePath, safeId(providerId))
    return enqueueTileMutation(async () => {
      if (tilePrunePromise) {
        await tilePrunePromise
      }
      await rm(target, { recursive: true, force: true })
      await mkdir(tileCachePath, { recursive: true })
      tilePruneAt = 0
    })
  })
  ipcMain.handle('tiles:stats', () => cacheStats())
  ipcMain.handle('annotations:load', (): AnnotationDocument => annotations)
  ipcMain.handle('annotations:save', async (_event, document: unknown): Promise<void> => {
    annotations = normalizeAnnotations(document)
    await saveAnnotations()
  })
  ipcMain.handle('scenes:load', (): SceneDocument => scenes)
  ipcMain.handle('scenes:save', async (_event, document: unknown): Promise<void> => {
    try {
      scenes = normalizeSceneDocument(document)
      await saveScenes()
    } catch (error) {
      console.error('[scenes] save failed:', error)
      throw error instanceof Error ? error : new Error(String(error))
    }
  })
  ipcMain.handle('recordings:get-directory', (): Promise<string | null> =>
    usableRecordingDirectory()
  )
  ipcMain.handle('recordings:choose-directory', async (event): Promise<string | null> => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: '选择视频保存文件夹',
      properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[]
    }
    const result = owner
      ? await dialog.showOpenDialog(owner, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) {
      return null
    }
    const directory = result.filePaths[0]
    try {
      const info = await stat(directory)
      if (!info.isDirectory()) {
        throw new Error('请选择文件夹')
      }
      await access(directory, constants.W_OK)
    } catch {
      throw new Error('所选文件夹不可写，请选择其他文件夹')
    }
    await saveSettings(current => ({ ...current, recordingDirectory: directory }))
    return directory
  })
  ipcMain.handle(
    'recordings:offscreen-probe',
    async (_event, script: unknown): Promise<OffscreenRecordingProbeResult> => {
      assertOffscreenRecordingIdle()
      if (script === undefined) {
        return startOffscreenRecordingWindow()
      }
      return startOffscreenRecordingWindow(normalizeOffscreenRecordingScript(script))
    }
  )
  ipcMain.handle(
    'recordings:offscreen-encode',
    async (event, script: unknown): Promise<RecordingSaveResult> => {
      if (process.platform === 'darwin') {
        assertOffscreenRecordingIdle()
        const requester = event.sender
        offscreenRecordRequester = requester
        try {
          return await encodeMacOffscreenRecording(
            normalizeOffscreenRecordingScript(script),
            macRecordingHost
          )
        } finally {
          if (offscreenRecordRequester === requester) {
            offscreenRecordRequester = null
          }
        }
      }
      assertOffscreenRecordingSupported(process.platform)
      assertOffscreenRecordingIdle()
      const requester = event.sender
      offscreenRecordRequester = requester
      try {
        return await encodeOffscreenRecording(normalizeOffscreenRecordingScript(script))
      } finally {
        if (offscreenRecordRequester === requester) {
          offscreenRecordRequester = null
        }
      }
    }
  )
  ipcMain.on('recordings:offscreen-progress', (event, payload: unknown): void => {
    const target = offscreenRecordRequester
    if (!target || target.isDestroyed() || event.sender !== offscreenRecordingWindow?.webContents) {
      return
    }
    if (!isRecord(payload)) {
      return
    }
    if (payload.phase === 'motion') {
      offscreenMotionListener?.(payload.moving === true)
      return
    }
    const sceneIndex = normalizeNumber(payload.sceneIndex, 0, 1000, 0)
    const totalScenes = normalizeNumber(payload.totalScenes, 0, 1000, 0)
    const preparing = payload.phase === 'preparing'
    const timedOut = payload.timedOut === true
    if (preparing) {
      logger.info(
        'recording',
        `预热视角 ${Math.round(sceneIndex)}/${Math.round(totalScenes)}${timedOut ? '（已有视角超出预加载预算）' : ''}`
      )
      if (timedOut && !offscreenPrewarmWarned) {
        offscreenPrewarmWarned = true
        logger.warn('recording', '部分录制视角的高清瓦片未在预加载预算内完成')
      }
    }
    target.send('recordings:offscreen-progress', {
      phase: preparing ? 'preparing' : 'recording',
      sceneIndex: Math.round(sceneIndex),
      totalScenes: Math.round(totalScenes),
      timedOut
    })
  })
  ipcMain.on('recordings:offscreen-notice', (event, message: unknown): void => {
    const target = offscreenRecordRequester
    if (!target || target.isDestroyed() || event.sender !== offscreenRecordingWindow?.webContents) {
      return
    }
    if (typeof message !== 'string' || !message.trim()) {
      return
    }
    target.send('recordings:offscreen-notice', message.trim().slice(0, 200))
  })
  ipcMain.on('recordings:offscreen-next', (event): void => {
    forwardOffscreenCommand(event, 'window.guEarthOffscreenRecorder.next()')
  })
  ipcMain.on('recordings:offscreen-skip-prewarm', (event): void => {
    forwardOffscreenCommand(event, 'window.guEarthOffscreenRecorder.skipPrewarm()')
  })
  ipcMain.on('recordings:offscreen-prewarm-quality', (event, quality: unknown): void => {
    const value = clampPrewarmQuality(offscreenRecordingPerformanceMode ?? 'balanced', quality)
    forwardOffscreenCommand(event, `window.guEarthOffscreenRecorder.setPrewarmQuality('${value}')`)
  })
  ipcMain.handle('recordings:offscreen-cancel', (): void => {
    cancelOffscreenRecording?.()
  })
  ipcMain.handle('recordings:offscreen-stats', (): OffscreenRecordingProbeResult =>
    offscreenRecordingStats()
  )
  ipcMain.handle('logging:copy-report', async (_event, rendererDump: unknown): Promise<void> => {
    if (typeof rendererDump !== 'string') {
      throw new TypeError('无效的日志数据')
    }
    await clipboard.writeText(
      [
        '=== 咕咕地球诊断日志 ===',
        `版本 ${app.getVersion()} | Electron ${process.versions.electron} | Chrome ${process.versions.chrome} | Node ${process.versions.node} | ${process.platform} ${process.getSystemVersion()}`,
        `生成时间 ${new Date().toLocaleString()}`,
        '',
        '== 渲染进程 ==',
        rendererDump || '（无日志）',
        '',
        '== 主进程 ==',
        logger.dump() || '（无日志）'
      ].join('\n')
    )
  })
  ipcMain.on('recordings:offscreen-frame-ack', (event, count: unknown): void => {
    if (event.sender !== offscreenRecordingWindow?.webContents) {
      return
    }
    noteMacOffscreenFrameAck(count)
  })
  ipcMain.on(
    'recordings:offscreen-video-chunk',
    (event, bytes: unknown, position: unknown): void => {
      if (event.sender !== offscreenRecordingWindow?.webContents) {
        return
      }
      deliverMacOffscreenVideo(bytes, position)
    }
  )
  ipcMain.on('recordings:offscreen-video-complete', (event): void => {
    if (event.sender !== offscreenRecordingWindow?.webContents) {
      return
    }
    deliverMacOffscreenVideoComplete()
  })
}

function assertOffscreenRecordingIdle(): void {
  if (
    !offscreenRecordingWindow &&
    !cancelOffscreenRecording &&
    !teardownOffscreenRecording &&
    !offscreenRecordRequester
  ) {
    return
  }
  throw new Error('已有离屏录制任务正在进行，请稍后再试')
}

function stopOffscreenRecordingWindow(): void {
  const window = offscreenRecordingWindow
  offscreenRecordingWindow = null
  offscreenRecordingPerformanceMode = null
  if (!window || window.isDestroyed()) {
    return
  }
  if (!window.webContents.isDestroyed()) {
    window.webContents.stopPainting()
  }
  window.destroy()
}

function taskkillProcessTree(pid: number): boolean {
  try {
    execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore'
    })
    return true
  } catch {
    return false
  }
}

function terminateOffscreenEncoder(encoder: ReturnType<typeof spawn> | null): void {
  if (!encoder) {
    return
  }
  if (process.platform === 'win32' && encoder.pid && taskkillProcessTree(encoder.pid)) {
    return
  }
  try {
    encoder.kill()
  } catch {
    // Best effort, so the failure is ignored.
  }
}

async function startOffscreenRecordingWindow(
  script?: OffscreenRecordingScript
): Promise<OffscreenRecordingProbeResult> {
  stopOffscreenRecordingWindow()
  offscreenRecordingPerformanceMode = script?.performanceMode ?? null
  const targetWidth = script?.width ?? 1280
  const targetHeight = script?.height ?? 720
  const targetFps = script?.fps ?? 30
  let created: BrowserWindow | null = null
  try {
    created = createRecorderWindowSizedForOutput(targetWidth, targetHeight)
    const window = created
    offscreenRecordingWindow = window
    offscreenPaintStartedAt = Date.now()
    offscreenPaintFrames = 0
    window.webContents.on('paint', () => {
      offscreenPaintFrames += 1
    })
    window.webContents.setFrameRate(targetFps)
    const ready = new Promise<void>((resolve, reject) => {
      window.webContents.once('did-finish-load', () => resolve())
      window.webContents.once('did-fail-load', (_event, code, description) =>
        reject(new Error(`${code}: ${description}`))
      )
    })
    const loading = process.env.ELECTRON_RENDERER_URL
      ? window.loadURL(`${process.env.ELECTRON_RENDERER_URL}/offscreen.html`)
      : window.loadFile(join(__dirname, '../renderer/offscreen.html'))
    await Promise.all([loading, ready])
    if (script) {
      const serialized = JSON.stringify(script).replaceAll('<', String.raw`\u003c`)
      await window.webContents.executeJavaScript(
        `window.guEarthOffscreenRecorder.prepare(${serialized})`
      )
    }
    offscreenPaintStartedAt = Date.now()
    offscreenPaintFrames = 0
    window.webContents.startPainting()
    if (script) {
      const serialized = JSON.stringify(script).replaceAll('<', String.raw`\u003c`)
      await window.webContents.executeJavaScript(
        `window.guEarthOffscreenRecorder.play(${serialized})`
      )
    } else {
      await new Promise(resolve => {
        setTimeout(resolve, 1000)
      })
    }
    const elapsed = Math.max(1, Date.now() - offscreenPaintStartedAt)
    return {
      fps: Math.round((offscreenPaintFrames * 1000) / elapsed),
      frames: offscreenPaintFrames
    }
  } finally {
    if (created && offscreenRecordingWindow === created) {
      stopOffscreenRecordingWindow()
    }
  }
}

function offscreenRecordingStats(): { fps: number; frames: number } {
  const elapsed = Math.max(1, Date.now() - offscreenPaintStartedAt)
  return { fps: Math.round((offscreenPaintFrames * 1000) / elapsed), frames: offscreenPaintFrames }
}

function normalizeOffscreenTerrain(value: unknown): OffscreenRecordingScript['terrain'] {
  if (!isRecord(value)) {
    return { providerId: 'ellipsoid', exaggeration: 1, lighting: false }
  }
  return {
    providerId:
      typeof value.providerId === 'string' && TERRAIN_PROVIDER_ID_SET.has(value.providerId)
        ? value.providerId
        : 'ellipsoid',
    exaggeration: normalizeNumber(value.exaggeration, 1, 5, 1),
    lighting: value.lighting === true
  }
}

function normalizeOffscreenRecordingScript(value: unknown): OffscreenRecordingScript {
  if (!isRecord(value) || !Array.isArray(value.scenes)) {
    throw new Error('无效的离屏录制脚本')
  }
  const sceneDocument = normalizeSceneDocument({ scenes: value.scenes })
  return {
    title: typeof value.title === 'string' ? value.title.slice(0, 120) : '',
    scenes: sceneDocument.scenes,
    annotations: Array.isArray(value.annotations)
      ? value.annotations.flatMap(entry => {
          if (
            !isRecord(entry) ||
            typeof entry.sceneId !== 'string' ||
            typeof entry.name !== 'string' ||
            !Array.isArray(entry.positions)
          ) {
            return []
          }
          if (entry.kind !== 'point' && entry.kind !== 'polyline' && entry.kind !== 'polygon') {
            return []
          }
          const positions = entry.positions.flatMap(position =>
            isRecord(position)
              ? [
                  {
                    longitude: normalizeNumber(position.longitude, -180, 180, 0),
                    latitude: normalizeNumber(position.latitude, -90, 90, 0),
                    height: normalizeNumber(position.height, -10_000, 100_000_000, 0)
                  }
                ]
              : []
          )
          if (positions.length === 0) {
            return []
          }
          return [
            {
              sceneId: entry.sceneId,
              kind: entry.kind,
              name: entry.name.slice(0, 120),
              positions,
              color: typeof entry.color === 'string' ? entry.color.slice(0, 32) : '#1677ff',
              textColor:
                typeof entry.textColor === 'string' ? entry.textColor.slice(0, 32) : '#1f1f1f',
              fontFamily:
                typeof entry.fontFamily === 'string' ? entry.fontFamily.slice(0, 120) : 'Arial',
              fontSize: normalizeNumber(entry.fontSize, 8, 72, 13),
              textFrame: entry.textFrame === true,
              lineWidth: normalizeNumber(entry.lineWidth, 1, 20, 3)
            }
          ]
        })
      : [],
    terrain: normalizeOffscreenTerrain(value.terrain),
    seaLevelHeights: Array.isArray(value.seaLevelHeights)
      ? value.seaLevelHeights
          .slice(0, 4096)
          .map(height =>
            typeof height === 'number' && Number.isFinite(height)
              ? Math.round(height * 100) / 100
              : null
          )
      : [],
    performanceMode: normalizePerformanceMode(value.performanceMode),
    prewarmQuality: clampPrewarmQuality(value.performanceMode, value.prewarmQuality),
    centerTarget: value.centerTarget === true,
    width: Math.min(1920, Math.max(320, Math.round(normalizeNumber(value.width, 320, 1920, 1280)))),
    height: Math.min(
      1080,
      Math.max(240, Math.round(normalizeNumber(value.height, 240, 1080, 720)))
    ),
    fps: Math.min(60, Math.max(1, Math.round(normalizeNumber(value.fps, 1, 60, 30))))
  }
}

function offscreenSceneDurationMs(script: OffscreenRecordingScript): number {
  return offscreenScriptDurationMs(script.scenes)
}

async function readFileSize(path: string): Promise<number> {
  return (await stat(path)).size
}

function withOffscreenTimeout<T>(task: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return Promise.race([
    task,
    new Promise<T>((_resolveTimeout, rejectTimeout) => {
      const timer = setTimeout(() => rejectTimeout(new Error(message)), timeoutMs)
      timer.unref?.()
    })
  ])
}

function forwardOffscreenCommand(event: Electron.IpcMainEvent, expression: string): void {
  if (event.sender !== offscreenRecordRequester) {
    return
  }
  const window = offscreenRecordingWindow
  if (!window || window.isDestroyed() || window.webContents.isDestroyed()) {
    return
  }
  void window.webContents.executeJavaScript(expression).catch(() => {})
}

async function offscreenFrameDirectoryActive(
  directory: string,
  entryName: string
): Promise<boolean> {
  const path = resolveOffscreenEntry(directory, entryName)
  if (!path) {
    return true
  }
  try {
    const owner = Number.parseInt(
      (await readFile(join(path, OFFSCREEN_OWNER_FILE), 'utf8')).trim(),
      10
    )
    if (!Number.isInteger(owner) || owner <= 0) {
      return false
    }
    if (owner === process.pid) {
      return true
    }
    process.kill(owner, 0)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ESRCH') {
      return false
    }
    if (code !== 'ENOENT') {
      return true
    }
    try {
      const info = await stat(path)
      return Date.now() - info.mtimeMs < OFFSCREEN_SWEEP_GRACE_MS
    } catch {
      return true
    }
  }
}

async function removeStaleOffscreenDirectories(directory: string): Promise<void> {
  try {
    const entries = await readdir(directory, { withFileTypes: true })
    await Promise.all(
      entries
        .filter(entry => entry.isDirectory() && entry.name.startsWith(OFFSCREEN_TEMP_PREFIX))
        .map(async entry => {
          if (await offscreenFrameDirectoryActive(directory, entry.name)) {
            return
          }
          const path = resolveOffscreenEntry(directory, entry.name)
          if (!path) {
            return
          }
          await rm(path, { recursive: true, force: true }).catch(() => {})
        })
    )
  } catch {
    // Best effort, so the failure is ignored.
  }
}

function createRecorderWindowSizedForOutput(width: number, height: number): BrowserWindow {
  const window = new BrowserWindow({
    show: false,
    frame: false,
    width: OFFSCREEN_BOOTSTRAP_WIDTH,
    height: OFFSCREEN_BOOTSTRAP_HEIGHT,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      offscreen: true,
      backgroundThrottling: false,
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  window.setContentSize(width, height)
  return window
}

function encodeOffscreenRecording(script: OffscreenRecordingScript): Promise<RecordingSaveResult> {
  return new Promise((resolve, reject) => {
    let settled = false
    let tempDir: string | null = null
    let ffmpeg: ReturnType<typeof spawn> | null = null
    let recorderWindow: BrowserWindow | null = null
    const motionTracker = createOffscreenMotionTracker()
    const onMotion = (moving: boolean): void => {
      motionTracker.setMoving(moving)
    }
    const release = (): void => {
      if (cancelOffscreenRecording === cancel) {
        cancelOffscreenRecording = null
      }
      if (teardownOffscreenRecording === teardown) {
        teardownOffscreenRecording = null
      }
      stopOffscreenRecordingWindow()
      if (offscreenMotionListener === onMotion) {
        offscreenMotionListener = null
      }
      terminateOffscreenEncoder(ffmpeg)
      ffmpeg = null
      if (tempDir) {
        void rm(tempDir, { recursive: true, force: true }).catch(() => {})
      }
    }
    const teardown = (): void => {
      const pending = !settled
      settled = true
      if (cancelOffscreenRecording === cancel) {
        cancelOffscreenRecording = null
      }
      if (teardownOffscreenRecording === teardown) {
        teardownOffscreenRecording = null
      }
      stopOffscreenRecordingWindow()
      if (offscreenMotionListener === onMotion) {
        offscreenMotionListener = null
      }
      terminateOffscreenEncoder(ffmpeg)
      ffmpeg = null
      const directory = tempDir
      tempDir = null
      if (directory) {
        rmSync(directory, { recursive: true, force: true })
      }
      logger.info(
        'recording',
        pending ? '应用退出，已中止离屏录制并清理临时文件' : '应用退出，已清理离屏录制临时文件'
      )
      if (pending) {
        resolve({ path: '', bytes: 0, cancelled: true })
      }
    }
    teardownOffscreenRecording = teardown
    const fail = (error: unknown): void => {
      if (settled) {
        return
      }
      settled = true
      release()
      reject(error instanceof Error ? error : new Error(String(error)))
    }
    const cancel = (): void => {
      if (settled) {
        return
      }
      settled = true
      release()
      logger.info('recording', '离屏录制已取消，未生成视频文件')
      resolve({ path: '', bytes: 0, cancelled: true })
    }
    offscreenPrewarmWarned = false
    cancelOffscreenRecording = cancel
    offscreenMotionListener = onMotion
    void (async () => {
      stopOffscreenRecordingWindow()
      offscreenRecordingPerformanceMode = script.performanceMode ?? null
      const directory = await usableRecordingDirectory()
      if (settled) {
        return
      }
      if (!directory) {
        throw new Error('请先选择可用的视频保存文件夹')
      }
      const encoderBinary = ffmpegPath()
      await removeStaleOffscreenDirectories(directory)
      if (settled) {
        return
      }
      const createdTempDir = await mkdtemp(join(directory, OFFSCREEN_TEMP_PREFIX))
      if (settled) {
        void rm(createdTempDir, { recursive: true, force: true }).catch(() => {})
        return
      }
      tempDir = createdTempDir
      await writeFile(join(tempDir, OFFSCREEN_OWNER_FILE), String(process.pid), 'utf8')
      if (settled) {
        return
      }
      const temporaryPath = join(createdTempDir, 'recording.mp4.part')
      const now = new Date()
      const pad = (value: number): string => String(value).padStart(2, '0')
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
      const outputPath = join(directory, `GuEarth-${stamp}-${randomUUID().slice(0, 8)}.mp4`)
      const targetFps = script.fps
      recorderWindow = createRecorderWindowSizedForOutput(script.width, script.height)
      const window = recorderWindow
      logger.info(
        'recording',
        `离屏录制窗口内容区 ${window.getContentSize().join('x')}，目标输出 ${script.width}x${script.height}`
      )
      offscreenRecordingWindow = window
      window.webContents.on('render-process-gone', (_event, details) => {
        fail(new Error(`离屏录制渲染进程异常退出（${details.reason}）`))
      })
      window.on('unresponsive', () => {
        fail(new Error('离屏录制渲染进程无响应，已中止录制'))
      })
      offscreenPaintStartedAt = Date.now()
      offscreenPaintFrames = 0
      const outputFps = Math.min(60, Math.max(1, Math.round(script.fps)))
      let capturing = false
      let captureLogged = false
      let capturedWidth = 0
      let capturedHeight = 0
      let sizeVariedFrames = 0
      let recordingStartedAt = 0
      let frameIndex = 0
      let emittedSlots = 0
      let lastFrame: Buffer | null = null
      let encoder: ChildProcess | null = null
      let encoderExit: Promise<number | null> | null = null
      const activeEncoder = (): ChildProcess | null => encoder
      const stderr: Buffer[] = []
      let frameWrite: Promise<void> = Promise.resolve()
      let pendingFrames = 0
      let deferredFrame: { image: NativeImage; captureTimeMs: number; moving: boolean } | null =
        null
      let droppedFrames = 0
      const startRawVideoEncoder = (width: number, height: number): void => {
        const resamplesToOutput = width !== script.width || height !== script.height
        const videoFilters = resamplesToOutput
          ? [
              `scale=${script.width}:${script.height}:force_original_aspect_ratio=decrease:flags=lanczos`,
              `pad=${script.width}:${script.height}:(ow-iw)/2:(oh-ih)/2:color=black`
            ]
          : []
        const child = spawn(
          encoderBinary,
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-y',
            '-f',
            'rawvideo',
            '-pixel_format',
            'bgra',
            '-video_size',
            `${width}x${height}`,
            '-framerate',
            String(outputFps),
            '-i',
            'pipe:0',
            ...(videoFilters.length > 0 ? ['-vf', videoFilters.join(',')] : []),
            '-an',
            ...offscreenVideoEncoderArgs(
              normalizePerformanceMode(script.performanceMode),
              outputFps
            ),
            '-pix_fmt',
            'yuv420p',
            '-movflags',
            '+faststart',
            '-f',
            'mp4',
            temporaryPath
          ],
          { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] }
        )
        child.stdin.once('error', error => {
          fail(error)
        })
        child.stderr.on('data', (chunk: Buffer) => {
          stderr.push(chunk)
        })
        encoder = child
        ffmpeg = child
        encoderExit = new Promise<number | null>((resolveClose, rejectClose) => {
          child.once('close', resolveClose)
          child.once('error', rejectClose)
        })
        void encoderExit.catch(error => {
          fail(error)
        })
      }
      const queueRawFrame = (
        image: NativeImage,
        captureTimeMs: number,
        movingAtCapture: boolean
      ): void => {
        const size = image.getSize()
        if (captureLogged && (size.width !== capturedWidth || size.height !== capturedHeight)) {
          sizeVariedFrames += 1
          return
        }
        const bitmap = image.toBitmap()
        if (bitmap.length !== size.width * size.height * 4) {
          fail(
            new Error(
              `离屏帧位图尺寸异常：${bitmap.length} 字节，应为 ${size.width * size.height * 4} 字节`
            )
          )
          return
        }
        if (!captureLogged) {
          captureLogged = true
          capturedWidth = size.width
          capturedHeight = size.height
          logger.info(
            'recording',
            `离屏采集 ${size.width}x${size.height}，输出 ${script.width}x${script.height}`
          )
          if (Math.abs(size.width / size.height - script.width / script.height) > 0.02) {
            logger.warn('recording', '离屏采集比例与输出比例不一致，将以补边方式适配')
          }
          startRawVideoEncoder(size.width, size.height)
        }
        const gapSlots = offscreenFrameSlots(captureTimeMs, emittedSlots, outputFps)
        const previousFrame = lastFrame
        emittedSlots += gapSlots + 1
        frameIndex += 1
        lastFrame = bitmap
        pendingFrames += 1
        motionTracker.recordFrame(movingAtCapture)
        const gapFrame = previousFrame ?? bitmap
        frameWrite = frameWrite
          .then(async () => {
            if (gapSlots > 0) {
              await writeRawVideoFrame(activeEncoder(), gapFrame, gapSlots)
            }
            await writeRawVideoFrame(activeEncoder(), bitmap, 1)
          })
          .catch(error => {
            fail(error)
          })
          .finally(() => {
            pendingFrames -= 1
            if (settled) {
              deferredFrame = null
              return
            }
            if (deferredFrame && pendingFrames < OFFSCREEN_MAX_PENDING_RAW_FRAMES) {
              const waiting = deferredFrame
              deferredFrame = null
              queueRawFrame(waiting.image, waiting.captureTimeMs, waiting.moving)
            }
          })
      }
      window.webContents.on('paint', (_event, _dirty, image) => {
        offscreenPaintFrames += 1
        if (settled || !capturing || image.isEmpty()) {
          return
        }
        const captureTimeMs = Date.now() - recordingStartedAt
        const movingAtCapture = motionTracker.isMoving()
        if (pendingFrames >= OFFSCREEN_MAX_PENDING_RAW_FRAMES) {
          droppedFrames += 1
          deferredFrame = {
            image,
            captureTimeMs,
            moving: movingAtCapture
          }
          return
        }
        queueRawFrame(image, captureTimeMs, movingAtCapture)
      })
      const ready = new Promise<void>((resolveReady, rejectReady) => {
        window.webContents.once('did-finish-load', () => resolveReady())
        window.webContents.once('did-fail-load', (_event, code, description) =>
          rejectReady(new Error(`${code}: ${description}`))
        )
      })
      const loading = process.env.ELECTRON_RENDERER_URL
        ? window.loadURL(`${process.env.ELECTRON_RENDERER_URL}/offscreen.html`)
        : window.loadFile(join(__dirname, '../renderer/offscreen.html'))
      await Promise.all([loading, ready])
      if (settled) {
        return
      }
      window.webContents.setFrameRate(targetFps)
      const serialized = JSON.stringify(script).replaceAll('<', String.raw`\u003c`)
      offscreenPaintStartedAt = Date.now()
      window.webContents.startPainting()
      const prepareStartedAt = Date.now()
      await withOffscreenTimeout(
        window.webContents.executeJavaScript(
          `window.guEarthOffscreenRecorder.prepare(${serialized})`
        ),
        OFFSCREEN_PREPARE_TIMEOUT_MS,
        '离屏渲染初始化超时，已中止录制'
      )
      logger.info(
        'recording',
        `离屏渲染准备完成，耗时 ${((Date.now() - prepareStartedAt) / 1000).toFixed(1)} 秒`
      )
      if (settled) {
        return
      }
      const captureBudgetMs = offscreenSceneDurationMs(script) + OFFSCREEN_PLAY_TIMEOUT_MARGIN_MS
      offscreenPaintStartedAt = Date.now()
      offscreenPaintFrames = 0
      recordingStartedAt = Date.now()
      capturing = true
      await withOffscreenTimeout(
        window.webContents.executeJavaScript(`window.guEarthOffscreenRecorder.play(${serialized})`),
        captureBudgetMs,
        '离屏渲染超时，已中止录制'
      )
      const recordingElapsedMs = Math.max(1, Date.now() - recordingStartedAt)
      capturing = false
      if (settled) {
        return
      }
      window.webContents.stopPainting()
      await frameWrite
      let pending = pendingFrames
      while (pending > 0) {
        await frameWrite
        pending = pendingFrames
      }
      if (settled) {
        return
      }
      const tailFrame = lastFrame as Buffer | null
      const tailSlots = offscreenTailSlots(recordingElapsedMs, emittedSlots, outputFps)
      if (tailFrame && tailSlots > 0) {
        frameWrite = frameWrite.then(() =>
          writeRawVideoFrame(activeEncoder(), tailFrame, tailSlots)
        )
        await frameWrite
      }
      if (settled) {
        return
      }
      if (frameIndex === 0) {
        fail(new Error('离屏渲染未产生有效视频帧'))
        return
      }
      const measuredFps = offscreenFrameRate(frameIndex, recordingElapsedMs)
      logger.info(
        'recording',
        `离屏录制 ${frameIndex} 帧 / ${(recordingElapsedMs / 1000).toFixed(1)} 秒，实测约 ${measuredFps.toFixed(1)} FPS`
      )
      const motionStats = motionTracker.finish()
      const motionFps = offscreenMotionFrameRate(motionStats)
      if (motionFps !== null && motionFps < OFFSCREEN_MIN_FLUENT_FPS) {
        logger.warn(
          'recording',
          `离屏运动段帧率偏低（${motionFps.toFixed(1)} FPS），画面可能不够流畅`
        )
      }
      if (droppedFrames > 0) {
        logger.warn('recording', `离屏编码跟不上采集，丢弃 ${droppedFrames} 帧并以重复帧补齐时长`)
      }
      if (sizeVariedFrames > 0) {
        logger.warn('recording', '离屏采集尺寸在录制中发生变化，已丢弃尺寸不一致的帧')
      }
      activeEncoder()?.stdin?.end()
      const code = await (
        (encoderExit as Promise<number | null> | null) ?? Promise.resolve(null)
      ).catch(error => {
        throw error instanceof Error ? error : new Error(String(error))
      })
      if (settled) {
        return
      }
      if (code !== 0) {
        const detail = Buffer.concat(stderr).toString('utf8').trim()
        fail(
          new Error(
            `离屏视频编码失败（FFmpeg 退出码 ${code ?? '未知'}）${detail ? `：${detail.slice(-1000)}` : ''}`
          )
        )
        return
      }
      const bytes = await readFileSize(temporaryPath)
      if (settled) {
        return
      }
      if (bytes === 0) {
        fail(new Error('未能生成离屏视频数据'))
        return
      }
      await renameFile(temporaryPath, outputPath)
      if (settled) {
        return
      }
      await rm(createdTempDir, { recursive: true, force: true }).catch(() => {})
      if (settled) {
        return
      }
      settled = true
      if (cancelOffscreenRecording === cancel) {
        cancelOffscreenRecording = null
      }
      if (teardownOffscreenRecording === teardown) {
        teardownOffscreenRecording = null
      }
      if (offscreenMotionListener === onMotion) {
        offscreenMotionListener = null
      }
      ffmpeg = null
      tempDir = null
      stopOffscreenRecordingWindow()
      logger.info(
        'recording',
        `离屏录制完成：${outputPath}`,
        `${(bytes / 1024 / 1024).toFixed(1)} MB`
      )
      shell.showItemInFolder(outputPath)
      resolve({ path: outputPath, bytes, fps: motionFps ?? undefined })
    })().catch(error => fail(error))
  })
}

function displayAppName(): string {
  return app.getLocale().toLowerCase().startsWith('zh') ? '咕咕地球' : 'GuEarth'
}

function createWindow(): void {
  const isMac = process.platform === 'darwin'
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 992,
    minHeight: 600,
    ...(isMac
      ? {
          titleBarStyle: 'hidden',
          trafficLightPosition: { x: 16, y: 20 }
        }
      : {
          frame: false
        }),
    hasShadow: true,
    backgroundColor: windowBackgroundColor(),
    show: false,
    autoHideMenuBar: true,
    title: displayAppName(),
    icon,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })

  mainWindow = win
  const emitWindowState = (): void => {
    if (!win.isDestroyed()) {
      win.webContents.send('window:state-changed', readWindowControlsState(win))
    }
  }
  win.on('maximize', emitWindowState)
  win.on('unmaximize', emitWindowState)
  win.on('enter-full-screen', emitWindowState)
  win.on('leave-full-screen', emitWindowState)
  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null
    }
  })

  win.on('ready-to-show', () => win.show())
  win.on('page-title-updated', event => event.preventDefault())
  win.on('close', () => {
    cancelOffscreenRecording?.()
  })

  win.webContents.setWindowOpenHandler(details => {
    if (/^https?:\/\//i.test(details.url)) {
      void shell.openExternal(details.url)
    }
    return { action: 'deny' }
  })

  win.webContents.on('render-process-gone', (_event, details) => {
    logger.error('window', `渲染进程退出（${details.reason}）`, `exitCode=${details.exitCode}`)
    if (errorReportingEnabled) {
      Sentry.captureMessage(`渲染进程退出：${details.reason}`, {
        level: 'fatal',
        extra: { exitCode: details.exitCode }
      })
    }
  })

  win.webContents.on(
    'did-fail-load',
    (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) {
        return
      }
      logger.error('window', '页面加载失败', `${errorCode} ${errorDescription} ${validatedURL}`)
      if (errorReportingEnabled) {
        Sentry.captureMessage('渲染页面加载失败', {
          level: 'error',
          extra: { errorCode, errorDescription, url: validatedURL }
        })
      }
    }
  )

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) {
  console.warn('[app] 已有实例在运行，本次启动直接退出')
  app.quit()
}

app.on('second-instance', () => {
  const window = mainWindow
  if (!window || window.isDestroyed()) {
    return
  }
  if (window.isMinimized()) {
    window.restore()
  }
  window.focus()
})

function isTrustedMainMediaUrl(url: string | undefined): boolean {
  if (!url) {
    return false
  }
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) {
    try {
      return new URL(url).origin === new URL(devUrl).origin
    } catch {
      return false
    }
  }
  return url.startsWith('file://')
}

function registerMainMediaPermissionHandlers(): void {
  session.defaultSession.setPermissionCheckHandler(
    (webContents, permission, requestingOrigin, details) =>
      (permission === 'clipboard-sanitized-write' ||
        (permission === 'media' && details.mediaType !== 'video')) &&
      webContents?.id === mainWindow?.webContents.id &&
      isTrustedMainMediaUrl(details.requestingUrl ?? requestingOrigin)
  )
  session.defaultSession.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
      const mediaTypes = 'mediaTypes' in details ? details.mediaTypes : undefined
      const audioOnly =
        mediaTypes === undefined || (mediaTypes.includes('audio') && !mediaTypes.includes('video'))
      const allowed =
        (permission === 'clipboard-sanitized-write' || (permission === 'media' && audioOnly)) &&
        webContents?.id === mainWindow?.webContents.id &&
        isTrustedMainMediaUrl(webContents.getURL())
      callback(allowed)
    }
  )
}

void app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) {
    return
  }
  logger.info('app', '应用启动', `version=${app.getVersion()} packaged=${app.isPackaged}`)
  const userDataPath = app.getPath('userData')
  settingsPath = join(userDataPath, 'settings.json')
  tileCachePath = join(userDataPath, 'tile-cache')
  annotationsPath = join(userDataPath, 'annotations.json')
  scenesPath = join(userDataPath, 'scenes.json')
  initKeyVault(join(userDataPath, 'credentials'))
  initDatasets(userDataPath)
  await mkdir(tileCachePath, { recursive: true })
  settings = await readSettings()
  nativeTheme.themeSource = settings.themeMode
  nativeTheme.on('updated', syncMainWindowBackground)
  applyPrivacySettings(settings)
  tileMirrorRouter.setMode(settings.tileMirrorMode)
  mirrorEndpointManager.setPreference(settings.tileMirrorSource)
  syncMirrorConsumers()
  if (tileCacheNamespaceStale) {
    tileCacheNamespaceStale = false
    logger.info('tiles', '镜像瓦片源设置已升级为模式选择，正在重建底图瓦片缓存命名空间')
    await clearMirrorProviderTileCaches()
    await saveSettings(current => current)
  }
  await applyNetworkProxy()
  let startupMirrorProbeReady: Promise<void> | undefined
  if (settings.tileMirrorMode === 'on' && settings.tileMirrorSource === 'auto') {
    let resolveReady: (() => void) | undefined
    const firstOrAllReady = new Promise<void>(resolve => {
      resolveReady = resolve
    })
    void probeMirrorEndpoints('startup', () => resolveReady?.()).finally(() => resolveReady?.())
    startupMirrorProbeReady = Promise.race([
      firstOrAllReady,
      new Promise<void>(resolve => {
        setTimeout(resolve, STARTUP_MIRROR_PROBE_BUDGET_MS)
      })
    ])
  }
  const legacyHistoryPath = join(userDataPath, 'ai-chat-history.json')
  const legacyMemoriesPath = join(userDataPath, 'ai-memories.json')
  const initEoqStores = async (): Promise<void> => {
    const libraryPath = findHawdbBinary(app.getAppPath(), process.resourcesPath, app.isPackaged)
    if (libraryPath) {
      try {
        const opened = await eoqHawdb.open({
          libraryPath,
          dbRoot: join(userDataPath, 'eoq-hawdb'),
          legacyMemoriesPath,
          legacyHistoryPath,
          knowledgeEntries: getAllKnowledgeEntries(),
          knowledgeHash: knowledgeDatasetHash()
        })
        aiMemories.attachHawdb(eoqHawdb, opened.memories)
        aiChatHistory.attachHawdb(eoqHawdb, opened.conversations)
        logger.info(
          'ai',
          'EOQ HawDB 引擎已就绪',
          `mode=${opened.status.storageMode} version=${opened.status.hawdbVersion} knowledge=${opened.status.knowledgeCount} memories=${opened.status.memoryCount} conversations=${opened.status.conversationCount}`
        )
        return
      } catch (error) {
        logger.warn('ai', 'EOQ HawDB 初始化失败，已降级为 JSON 存储', error)
        // oxlint-disable-next-line promise/no-nesting -- closing is best effort while falling back to JSON storage
        await eoqHawdb.close().catch(() => {})
      }
    } else {
      logger.warn('ai', '未找到内置 HawDB 引擎库，已降级为 JSON 存储')
    }
    await Promise.all([aiChatHistory.init(legacyHistoryPath), aiMemories.init(legacyMemoriesPath)])
  }
  const loaded = await Promise.all([
    readAnnotations(),
    readScenes(),
    aiSettings.init(join(userDataPath, 'ai-settings.json')),
    initEoqStores()
  ])
  if (startupMirrorProbeReady) {
    await startupMirrorProbeReady
  }
  void startOnlineData(userDataPath, snapshot => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
        window.webContents.send('datasets:online-data-changed', snapshot)
      }
    }
  })
  ;[annotations, scenes] = loaded
  asrManager = new AsrSessionManager(
    aiSettings,
    userDataPath,
    sender => !sender.isDestroyed() && sender.id === mainWindow?.webContents.id
  )
  registerMainMediaPermissionHandlers()
  registerIpcHandlers()
  registerAiIpcHandlers(aiSettings, aiChatHistory, aiMemories, eoqHawdb, asrManager)
  initUpdater(join(userDataPath, 'updates'))
  initAccount()
  logger.info('app', '主进程服务就绪')
  capturePosthogLog('info', 'main_process_ready')
  protocol.handle('guearth-tile', async request => {
    const response = await serveTileResponse(
      () => handleTileProtocol(request),
      error => logger.warn('tiles', '瓦片请求处理异常，已返回降级响应', error)
    )
    response.headers.set('Access-Control-Allow-Origin', '*')
    return response
  })
  createWindow()
  startMirrorProbeTimer()
  scheduleMirrorRefresh('startup')

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('before-quit', event => {
  if (quitting) {
    return
  }
  event.preventDefault()
  quitting = true
  void Promise.all([
    shutdownPosthog(),
    shutdownPosthogLogs(),
    asrManager ? asrManager.dispose() : Promise.resolve()
  ])
    .catch(() => {})
    .then(() => flushJsonWrites())
    .then(() => eoqHawdb.close())
    .catch(() => {})
    .finally(() => app.quit())
})

app.on('will-quit', () => {
  try {
    teardownOffscreenRecording?.()
  } catch {
    // Best effort, so the failure is ignored.
  } finally {
    shutdownAccount()
    if (mirrorFallbackExpiryTimer) {
      clearTimeout(mirrorFallbackExpiryTimer)
      mirrorFallbackExpiryTimer = undefined
    }
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

let gpuCrashReportedAt = 0

app.on('child-process-gone', (_event, details) => {
  if (details.type !== 'GPU') {
    return
  }
  logger.error('gpu', `GPU 进程退出（${details.reason}）`, `exitCode=${details.exitCode}`)
  capturePosthogLog('error', 'gpu_process_exited', {
    exit_code: details.exitCode,
    reason: details.reason
  })
  if (!errorReportingEnabled) {
    return
  }
  if (Date.now() - gpuCrashReportedAt < 60_000) {
    return
  }
  gpuCrashReportedAt = Date.now()
  Sentry.captureMessage(`GPU 进程退出：${details.reason}`, {
    level: 'error',
    extra: { exitCode: details.exitCode }
  })
})
