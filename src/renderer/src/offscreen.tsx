import * as Cesium from 'cesium'

import 'cesium/Build/Cesium/Widgets/widgets.css'
// Components load after Cesium's widget styles, so their styles override them.
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'

import { normalizePerformanceMode, performanceBudget } from '../../common/performanceBudget'
import type { PerformanceMode } from '../../common/performanceBudget'
import {
  overlayRasterScale,
  recordingGeometryScale,
  scaledRecordingFontSize
} from '../../common/recordingAnnotationScale'
import type {
  OffscreenPrewarmQuality,
  OffscreenRecordingProgress,
  OffscreenRecordingScript,
  SceneCamera,
  TeachingScene
} from '../../preload'
import FrontalCyclone from './components/FrontalCyclone'
import HuLineOverlay from './components/HuLineOverlay'
import TyphoonOverlay from './components/TyphoonOverlay'
import WalkerCirculationOverlay from './components/WalkerCirculationOverlay'
import WindParticles from './components/WindParticles'
import {
  createBasemapCompanionProviders,
  createBasemapImageryProvider
} from './composables/basemapImagery'
import type { BasemapCompanionKind } from './composables/basemapImagery'
import { ensureSeaLevelSamples } from './composables/seaLevelSampling'
import { useThematicLayers } from './composables/useThematicLayers'
import { visibleThematicLayers } from './lib/nightBasemap'
import {
  RECORD_PREWARM_QUALITY_CONFIG,
  recordingPrewarmViews,
  sceneCameraView
} from './lib/sceneCamera'
import type { PrewarmView, SceneCameraView } from './lib/sceneCamera'
import {
  centroidOf,
  pointGraphics,
  polygonGraphics,
  polylineOptions,
  ringOf,
  sanitizePositions,
  shapeColorOf,
  shapeLabelOptions,
  surfacePosition,
  terrainSurfacePositions,
  toCartesian
} from './lib/shapeGraphics'
import type { ShapeVisual } from './lib/shapeGraphics'
import { wrapText } from './offscreenText'
import { thematicLayerCatalog, useClimateStore } from './stores/climate'
import { styleFor } from './stores/globe'
import { useSolarStore } from './stores/solar'
import { useTransportStore } from './stores/transport'
import { terrainProviderFactory, terrainRegistry } from './terrain/terrainRegistry'
import { seedSampleHeights } from './thematic/seaLevelRise'
import './offscreenEncoder'

const container = document.getElementById('cesium-container')
if (!container) {
  throw new Error('Offscreen Cesium 容器不存在')
}

const overlayLayer = document.getElementById('recording-overlays')
if (!overlayLayer) {
  throw new Error('Offscreen 叠加层容器不存在')
}

const viewer = new Cesium.Viewer(container, {
  baseLayer: false,
  baseLayerPicker: false,
  terrainProvider: new Cesium.EllipsoidTerrainProvider(),
  geocoder: false,
  animation: false,
  timeline: false,
  sceneModePicker: false,
  navigationHelpButton: false,
  fullscreenButton: false,
  homeButton: false,
  infoBox: false,
  selectionIndicator: false,
  requestRenderMode: true,
  maximumRenderTimeChange: Number.POSITIVE_INFINITY,
  useBrowserRecommendedResolution: true,
  contextOptions: { webgl: { preserveDrawingBuffer: false, antialias: false } }
})
viewer.scene.msaaSamples = 1

let recordingPerformanceMode: PerformanceMode = 'balanced'
let recordingOverlaysPaused = false
let setRecordingPerformanceMode: (mode: PerformanceMode) => void = () => {}
let setRecordingOverlaysPaused: (paused: boolean) => void = () => {}

function applyRecordingOverlaysPaused(paused: boolean): void {
  recordingOverlaysPaused = paused
  setRecordingOverlaysPaused(paused)
  overlayLayer?.classList.toggle('overlays-paused', paused)
}

function OffscreenOverlays({ viewer: cesiumViewer }: { viewer: Cesium.Viewer }) {
  const overlays = useClimateStore(state => state.overlays)
  const ensoPhase = useClimateStore(state => state.ensoPhase)
  const [performanceMode, setPerformanceMode] = useState<PerformanceMode>(recordingPerformanceMode)
  const [overlaysPaused, setOverlaysPaused] = useState(recordingOverlaysPaused)
  useThematicLayers(cesiumViewer, { autoFocus: false, animationPaused: overlaysPaused })
  useEffect(() => {
    setRecordingPerformanceMode = setPerformanceMode
    setRecordingOverlaysPaused = setOverlaysPaused
    setPerformanceMode(recordingPerformanceMode)
    setOverlaysPaused(recordingOverlaysPaused)
    return () => {
      setRecordingPerformanceMode = () => {}
      setRecordingOverlaysPaused = () => {}
    }
  }, [])

  return (
    <>
      {overlays['wind-particles'] && (
        <WindParticles
          viewer={cesiumViewer}
          performanceMode={performanceMode}
          paused={overlaysPaused}
        />
      )}
      {overlays['frontal-cyclone'] && <FrontalCyclone viewer={cesiumViewer} />}
      {overlays.typhoon && <TyphoonOverlay viewer={cesiumViewer} />}
      {overlays.enso && <WalkerCirculationOverlay viewer={cesiumViewer} phase={ensoPhase} />}
      {overlays['hu-line'] && <HuLineOverlay viewer={cesiumViewer} />}
    </>
  )
}

const overlayRoot = createRoot(overlayLayer)
overlayRoot.render(<OffscreenOverlays viewer={viewer} />)

const imageryLayers = new Map<string, Cesium.ImageryLayer>()
const companionImageryLayers = new Map<
  string,
  { kind: BasemapCompanionKind; layer: Cesium.ImageryLayer }[]
>()
const failedImageryKeys = new Set<string>()
let tiandituAnnotationsEnabled = true
let tiandituBoundariesEnabled = true
let visibleAnnotations: Cesium.Entity[] = []
const drapedAnnotations = new Map<Cesium.Entity, Cesium.Cartographic[]>()
let drapeRefreshTimer: number | undefined
const overlayCanvas = document.getElementById('recording-overlay') as HTMLCanvasElement | null
const overlayContext = overlayCanvas?.getContext('2d') ?? null
const OFFSCREEN_PREPARE_TILE_TIMEOUT_MS = 15_000
const OFFSCREEN_STABLE_SURFACE_MS = 400
const OFFSCREEN_DRAPE_REFRESH_MS = 500
let centerTarget = false
let prewarmSkipped = false
let prewarmTimedOut = false
let prewarmQuality: OffscreenPrewarmQuality = 'high'
let prewarmRevision = 0
let advancePending = false
let advanceResolve: (() => void) | null = null
let currentTitle = ''
let currentNarration = ''
let terrainLighting = false
let recordingOutputHeight = 0

function requestSkipPrewarm(): void {
  prewarmSkipped = true
  advanceResolve?.()
}

function applyRecordingBudget(script: OffscreenRecordingScript): void {
  const mode = normalizePerformanceMode(script.performanceMode)
  recordingPerformanceMode = mode
  setRecordingPerformanceMode(mode)
  const budget = performanceBudget(mode)
  viewer.resolutionScale = budget.resolutionScale
  viewer.scene.globe.maximumScreenSpaceError = budget.screenSpaceError
  viewer.scene.globe.tileCacheSize = budget.tileCacheSize
  viewer.scene.globe.depthTestAgainstTerrain = budget.depthTestAgainstTerrain
  viewer.scene.msaaSamples = 1
  viewer.scene.requestRender()
}

function drawnFrameHeight(): number {
  return Math.max(2, viewer.canvas.clientHeight || window.innerHeight)
}

function applyRecordingAnnotationScale(outputHeight: number): void {
  recordingOutputHeight = outputHeight
  viewer.scene.requestRender()
}

function setPrewarmQuality(quality: OffscreenPrewarmQuality): void {
  if (prewarmQuality === quality) {
    return
  }
  prewarmQuality = quality
  prewarmRevision += 1
}

function next(): void {
  advancePending = true
  const resolve = advanceResolve
  advanceResolve = null
  resolve?.()
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve()
  }
  return new Promise(resolve => {
    const finish = (): void => {
      window.clearTimeout(timer)
      if (advanceResolve === finish) {
        advanceResolve = null
      }
      resolve()
    }
    const timer = window.setTimeout(finish, ms)
    advanceResolve = finish
  })
}

async function holdWhileWaiting(ms: number): Promise<void> {
  const deadline = Date.now() + ms
  // oxlint-disable-next-line eslint/no-unmodified-loop-condition -- `prewarmSkipped` changes from IPC events while the loop awaits
  while (!prewarmSkipped && Date.now() < deadline) {
    await sleep(Math.max(1, Math.min(120, deadline - Date.now())))
  }
}

async function holdScene(ms: number): Promise<void> {
  const deadline = Date.now() + Math.max(0, ms)
  // oxlint-disable-next-line eslint/no-unmodified-loop-condition -- `advancePending` changes from IPC events while the loop awaits
  while (!advancePending && Date.now() < deadline) {
    await sleep(Math.max(1, Math.min(200, deadline - Date.now())))
  }
  advancePending = false
}

function resizeOverlay(): void {
  if (!overlayCanvas) {
    return
  }
  const cssWidth = Math.max(2, viewer.canvas.clientWidth || window.innerWidth)
  const cssHeight = drawnFrameHeight()
  const rasterScale = overlayRasterScale(recordingOutputHeight, cssHeight)
  const width = Math.max(2, Math.round(cssWidth * rasterScale))
  const height = Math.max(2, Math.round(cssHeight * rasterScale))
  if (overlayCanvas.width !== width || overlayCanvas.height !== height) {
    overlayCanvas.width = width
    overlayCanvas.height = height
  }
}

function drawOverlay(): void {
  resizeOverlay()
  if (!overlayContext || !overlayCanvas) {
    return
  }
  const { width, height } = overlayCanvas
  overlayContext.clearRect(0, 0, width, height)
  if (currentTitle) {
    const size = Math.max(18, Math.round(height * 0.026))
    overlayContext.font = `600 ${size}px "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Noto Sans SC", "WenQuanYi Micro Hei", sans-serif`
    overlayContext.textBaseline = 'top'
    overlayContext.textAlign = 'left'
    overlayContext.lineWidth = Math.max(3, size * 0.16)
    overlayContext.strokeStyle = 'rgba(0, 0, 0, 0.75)'
    overlayContext.fillStyle = 'rgba(255, 255, 255, 0.95)'
    overlayContext.strokeText(currentTitle, width * 0.04, height * 0.045)
    overlayContext.fillText(currentTitle, width * 0.04, height * 0.045)
  }
  if (!currentNarration) {
    return
  }
  const size = Math.max(22, Math.round(height * 0.036))
  overlayContext.font = `600 ${size}px "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Noto Sans SC", "WenQuanYi Micro Hei", sans-serif`
  overlayContext.textBaseline = 'bottom'
  overlayContext.textAlign = 'center'
  const lines = wrapText(overlayContext, currentNarration, width * 0.82)
  const lineHeight = size * 1.4
  const boxHeight = lines.length * lineHeight + size * 0.7
  const boxTop = height - height * 0.05 - boxHeight
  const gradient = overlayContext.createLinearGradient(0, boxTop - lineHeight, 0, height)
  gradient.addColorStop(0, 'rgba(0, 0, 0, 0)')
  gradient.addColorStop(0.45, 'rgba(0, 0, 0, 0.62)')
  gradient.addColorStop(1, 'rgba(0, 0, 0, 0.72)')
  overlayContext.fillStyle = gradient
  overlayContext.fillRect(0, boxTop - lineHeight, width, height - boxTop + lineHeight)
  overlayContext.lineWidth = Math.max(3, size * 0.14)
  overlayContext.strokeStyle = 'rgba(0, 0, 0, 0.85)'
  overlayContext.fillStyle = 'rgba(255, 255, 255, 0.97)'
  lines.forEach((line, index) => {
    const y = boxTop + (index + 1) * lineHeight
    overlayContext.strokeText(line, width / 2, y)
    overlayContext.fillText(line, width / 2, y)
  })
}

function clearAnnotations(): void {
  if (drapeRefreshTimer !== undefined) {
    window.clearTimeout(drapeRefreshTimer)
    drapeRefreshTimer = undefined
  }
  for (const entity of visibleAnnotations) {
    viewer.entities.remove(entity)
  }
  visibleAnnotations = []
  drapedAnnotations.clear()
}

function scheduleDrapeRefresh(): void {
  if (drapedAnnotations.size === 0 || drapeRefreshTimer !== undefined) {
    return
  }
  drapeRefreshTimer = window.setTimeout(() => {
    drapeRefreshTimer = undefined
    for (const [entity, path] of drapedAnnotations) {
      const polyline = entity.polyline
      if (polyline) {
        polyline.positions = new Cesium.ConstantProperty(terrainSurfacePositions(viewer, path))
      }
    }
    viewer.scene.requestRender()
  }, OFFSCREEN_DRAPE_REFRESH_MS)
}

function addAnnotations(script: OffscreenRecordingScript, sceneId: string): void {
  clearAnnotations()
  const entities: Cesium.Entity[] = []
  const frameHeight = drawnFrameHeight()
  const annotationScale = recordingGeometryScale(frameHeight)
  for (const annotation of script.annotations.filter(entry => entry.sceneId === sceneId)) {
    const shape: ShapeVisual = {
      kind: annotation.kind,
      positions: annotation.positions,
      annotation: annotation.name,
      color: annotation.color,
      textColor: annotation.textColor,
      fontFamily: annotation.fontFamily,
      fontSize: scaledRecordingFontSize(annotation.fontSize, frameHeight),
      textFrame: annotation.textFrame,
      lineWidth: annotation.lineWidth * annotationScale
    }
    const cartesians = shape.positions.map(toCartesian)
    if (cartesians.length === 0) {
      continue
    }
    const color = shapeColorOf(shape)
    const options: Cesium.Entity.ConstructorOptions = {}
    let drapedPath: Cesium.Cartographic[] | undefined
    if (shape.kind === 'point') {
      options.position = surfacePosition(cartesians[0])
      options.point = pointGraphics(color, annotationScale)
    } else {
      options.position = surfacePosition(centroidOf(cartesians))
      if (shape.kind === 'polygon') {
        const hierarchy = sanitizePositions(cartesians)
        if (hierarchy.length >= 3) {
          options.polygon = polygonGraphics(color, hierarchy)
        }
      }
      const polyline = polylineOptions(
        viewer,
        shape.kind === 'polygon' ? ringOf(cartesians) : cartesians,
        shape.lineWidth,
        color
      )
      if (polyline) {
        options.polyline = polyline.graphics
        drapedPath = polyline.drapedPath
      }
    }
    const label = shapeLabelOptions(shape, cartesians, undefined, annotationScale)
    if (label) {
      options.label = label
    }
    const entity = viewer.entities.add(options)
    entities.push(entity)
    if (drapedPath) {
      drapedAnnotations.set(entity, drapedPath)
    }
  }
  visibleAnnotations = entities
  scheduleDrapeRefresh()
}

function reportNotice(message: string): void {
  window.guEarth?.recordings?.offscreenNotice?.(message)
}

async function applySnapshot(snapshot: TeachingScene['snapshot']): Promise<void> {
  const basemapId = snapshot.basemapId || 'osm'
  const styleId = styleFor(basemapId, snapshot.styleId ?? '')
  const imageryKey = `${basemapId}/${styleId}`
  if (!imageryLayers.has(imageryKey) && !failedImageryKeys.has(imageryKey)) {
    try {
      const provider = createBasemapImageryProvider(basemapId, styleId)
      const baseLayer = viewer.imageryLayers.addImageryProvider(provider, 0)
      imageryLayers.set(imageryKey, baseLayer)
      const companionSpecs = createBasemapCompanionProviders(basemapId)
      if (companionSpecs.length > 0) {
        const added = companionSpecs.map((spec, offset) => ({
          kind: spec.kind,
          layer: viewer.imageryLayers.addImageryProvider(spec.provider, offset + 1)
        }))
        companionImageryLayers.set(imageryKey, added)
      }
    } catch {
      failedImageryKeys.add(imageryKey)
      reportNotice(`录制画面的底图“${basemapId}”加载失败，成片可能缺少地图底图`)
    }
  }
  imageryLayers.forEach((layer, id) => {
    layer.show = id === imageryKey
  })
  companionImageryLayers.forEach((companions, id) => {
    const active = id === imageryKey
    for (const entry of companions) {
      entry.layer.show =
        active &&
        (entry.kind === 'boundary' ? tiandituBoundariesEnabled : tiandituAnnotationsEnabled)
    }
  })
  const climateStore = useClimateStore.getState()
  const solarStore = useSolarStore.getState()
  const transportStore = useTransportStore.getState()
  climateStore.setEnsoPhase(snapshot.ensoPhase)
  climateStore.setSeaLevelRise(snapshot.seaLevelRise)
  transportStore.setYear(snapshot.transportYear)
  const overlays = visibleThematicLayers(basemapId, snapshot.overlays)
  for (const layer of thematicLayerCatalog) {
    climateStore.setOverlay(layer.id, overlays.includes(layer.id))
  }
  climateStore.setMonth(snapshot.month)
  if (snapshot.simTime) {
    solarStore.setDate(snapshot.simTime.date)
    solarStore.setHour(snapshot.simTime.hour)
    solarStore.setActive(true)
  } else {
    solarStore.setActive(false)
  }
  solarStore.setMotionPanel(
    (snapshot.motionPanel as Parameters<typeof solarStore.setMotionPanel>[0]) ?? null
  )
  viewer.scene.requestRender()
}

function applySceneState(snapshot: TeachingScene['snapshot']): void {
  viewer.scene.globe.enableLighting = terrainLighting || snapshot.simTime !== null
  if (snapshot.simTime) {
    viewer.clock.currentTime = Cesium.JulianDate.fromDate(new Date(useSolarStore.getState().utcMs))
  }
  viewer.scene.requestRender()
}

let pitchClampReported = false

function reportCameraClamp(view: SceneCameraView): void {
  if (!view.pitchClamped || pitchClampReported) {
    return
  }
  pitchClampReported = true
  reportNotice('录制相机俯角超出该高度可用的取景范围，已自动调整俯角以保证教学目标居中')
}

function setCamera(camera: SceneCamera): void {
  const view = sceneCameraView(camera, centerTarget)
  reportCameraClamp(view)
  viewer.camera.cancelFlight()
  viewer.camera.setView({ destination: view.destination, orientation: view.orientation })
  viewer.scene.requestRender()
}

function flyCamera(camera: SceneCamera, durationMs: number): Promise<void> {
  const view = sceneCameraView(camera, centerTarget)
  reportCameraClamp(view)
  return new Promise(resolve => {
    viewer.camera.flyTo({
      destination: view.destination,
      orientation: view.orientation,
      duration: Math.max(0.1, durationMs / 1000),
      complete: () => resolve(),
      cancel: () => resolve()
    })
  })
}

async function applyTerrain(terrain: OffscreenRecordingScript['terrain']): Promise<void> {
  const create = terrainProviderFactory(terrain.providerId)
  try {
    viewer.terrainProvider = await create()
  } catch {
    reportNotice(`录制画面使用的地形「${terrain.providerId}」不可用，成片为平滑球面`)
    viewer.terrainProvider = await terrainRegistry.ellipsoid()
  }
  viewer.scene.verticalExaggeration = Math.min(5, Math.max(1, terrain.exaggeration))
  viewer.scene.globe.enableLighting = terrainLighting
  viewer.scene.requestRender()
}

function reportProgress(
  phase: OffscreenRecordingProgress['phase'],
  sceneIndex: number,
  totalScenes: number,
  timedOut = false
): void {
  window.guEarth?.recordings?.offscreenProgress?.({ phase, sceneIndex, totalScenes, timedOut })
}

function reportMotion(sceneIndex: number, totalScenes: number, moving: boolean): void {
  window.guEarth.recordings.offscreenProgress({
    phase: 'motion',
    sceneIndex,
    totalScenes,
    moving
  })
}

async function waitTilesLoaded(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  let stableSince = 0
  while (Date.now() < deadline) {
    if (prewarmSkipped) {
      return false
    }
    viewer.scene.requestRender()
    await holdWhileWaiting(120)
    if (viewer.scene.globe.tilesLoaded) {
      if (!stableSince) {
        stableSince = Date.now()
      }
      if (Date.now() - stableSince >= OFFSCREEN_STABLE_SURFACE_MS) {
        return true
      }
    } else {
      stableSince = 0
    }
  }
  return false
}

async function prewarmScene(script: OffscreenRecordingScript, sceneIndex: number): Promise<void> {
  const scene = script.scenes[sceneIndex]
  await applySnapshot(scene.snapshot)
  applySceneState(scene.snapshot)
  addAnnotations(script, scene.id)
  currentTitle = script.title
  currentNarration = scene.narration
  drawOverlay()
  setCamera(scene.snapshot.camera)
  viewer.scene.requestRender()
}

async function prewarm(script: OffscreenRecordingScript, views: PrewarmView[]): Promise<void> {
  const startedAt = Date.now()
  let timedOut = false
  for (let index = 0; index < views.length; index += 1) {
    if (prewarmSkipped) {
      break
    }
    await prewarmScene(script, views[index].sceneIndex)
    setCamera(views[index].camera)
    reportProgress('preparing', index + 1, views.length, timedOut)
    const viewStartedAt = Date.now()
    let loaded: boolean
    let revision: number
    do {
      revision = prewarmRevision
      const config = RECORD_PREWARM_QUALITY_CONFIG[prewarmQuality]
      viewer.scene.globe.maximumScreenSpaceError = config.screenSpaceError
      const remainingBudget = config.totalTimeoutMs - (Date.now() - startedAt)
      loaded = await waitTilesLoaded(Math.max(0, Math.min(config.viewTimeoutMs, remainingBudget)))
      if (prewarmSkipped) {
        break
      }
    } while (
      revision !== prewarmRevision &&
      Date.now() - viewStartedAt < RECORD_PREWARM_QUALITY_CONFIG[prewarmQuality].viewTimeoutMs
    )
    if (!loaded && !prewarmSkipped) {
      timedOut = true
    }
  }
  prewarmTimedOut = timedOut
}

async function prepareSeaLevel(script: OffscreenRecordingScript): Promise<void> {
  if (!script.scenes.some(scene => scene.snapshot.overlays.includes('sea-level-rise'))) {
    return
  }
  const seeded = seedSampleHeights(script.seaLevelHeights ?? [])
  const outcome = await ensureSeaLevelSamples(viewer)
  if (outcome === 'terrain-required') {
    reportNotice('当前地形为平滑球面，淹没模拟无法按真实高程判定，成片淹没范围仅供参考')
    return
  }
  if (outcome === 'failed') {
    reportNotice(`淹没模拟地形采样失败（已预置 ${seeded} 个高程点），成片可能缺少淹没格网`)
    return
  }
  if (outcome === 'partial') {
    reportNotice(`淹没模拟地形采样不完整（已预置 ${seeded} 个高程点），成片可能缺少部分淹没格网`)
  }
}

async function prepare(script: OffscreenRecordingScript): Promise<void> {
  document.title = script.title || 'GuEarth Offscreen Recorder'
  viewer.resize()
  applyRecordingOverlaysPaused(false)
  applyRecordingBudget(script)
  applyRecordingAnnotationScale(script.height)
  if (typeof window.guEarth?.settings?.get === 'function') {
    try {
      const currentSettings = await window.guEarth.settings.get()
      tiandituAnnotationsEnabled = currentSettings.tiandituAnnotations !== false
      tiandituBoundariesEnabled = currentSettings.tiandituBoundaries !== false
    } catch {
      tiandituAnnotationsEnabled = true
      tiandituBoundariesEnabled = true
    }
  }
  const views = recordingPrewarmViews(script.scenes)
  const originalScreenSpaceError = viewer.scene.globe.maximumScreenSpaceError
  centerTarget = script.centerTarget
  prewarmQuality = script.prewarmQuality
  terrainLighting = script.terrain.lighting
  failedImageryKeys.clear()
  prewarmTimedOut = false
  prewarmSkipped = false
  prewarmRevision = 0
  advancePending = false
  try {
    await applyTerrain(script.terrain)
    await prepareSeaLevel(script)
    await prewarm(script, views)
  } finally {
    viewer.scene.globe.maximumScreenSpaceError = originalScreenSpaceError
  }
  if (script.scenes[0]) {
    await prewarmScene(script, 0)
    reportProgress('preparing', views.length, views.length, prewarmTimedOut)
  }
  viewer.scene.requestRender()
  await waitTilesLoaded(OFFSCREEN_PREPARE_TILE_TIMEOUT_MS)
}

async function play(script: OffscreenRecordingScript): Promise<void> {
  document.title = script.title || 'GuEarth Offscreen Recorder'
  advancePending = false
  viewer.resize()
  applyRecordingAnnotationScale(script.height)
  try {
    for (const [index, scene] of script.scenes.entries()) {
      reportProgress('recording', index, script.scenes.length)
      currentTitle = script.title
      currentNarration = scene.narration
      applyRecordingOverlaysPaused(false)
      await applySnapshot(scene.snapshot)
      applySceneState(scene.snapshot)
      addAnnotations(script, scene.id)
      drawOverlay()
      viewer.scene.requestRender()
      if (index === 0) {
        setCamera(scene.snapshot.camera)
      } else {
        reportMotion(index, script.scenes.length, true)
        try {
          await flyCamera(scene.snapshot.camera, scene.flyDurationMs)
        } finally {
          reportMotion(index, script.scenes.length, false)
        }
      }
      applyRecordingOverlaysPaused(true)
      drawOverlay()
      await holdScene(Math.max(0, scene.dwellMs))
    }
    currentNarration = ''
    drawOverlay()
  } finally {
    applyRecordingOverlaysPaused(false)
  }
}

viewer.scene.backgroundColor = Cesium.Color.BLACK
viewer.camera.setView({ destination: Cesium.Cartesian3.fromDegrees(105, 35, 15_000_000) })
window.addEventListener('beforeunload', () => {
  overlayRoot.unmount()
  viewer.destroy()
})

Object.assign(window, {
  guEarthOffscreenRecorder: {
    play,
    prepare,
    next,
    skipPrewarm: requestSkipPrewarm,
    setPrewarmQuality
  }
})
