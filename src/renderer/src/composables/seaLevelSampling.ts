import { sampleTerrainHeights } from '@renderer/composables/terrainSampling'
import { useFailureStore } from '@renderer/stores/failure'
import {
  buildLandMask,
  cacheKeyOf,
  coastalZones,
  gridPointsOf,
  heightCache,
  landMask,
  recordSamples,
  seaSamplingStatus,
  setLandMask
} from '@renderer/thematic/seaLevelRise'
import * as Cesium from 'cesium'

export type SeaSampleOutcome = 'ready' | 'partial' | 'terrain-required' | 'failed'

const SEA_SAMPLE_MAX_LEVEL = 10
const SEA_SAMPLE_DEADLINE_MS = 20_000

let maskPromise: Promise<boolean> | undefined
let maskDegradeReported = false
let samplePromise: Promise<SeaSampleOutcome> | undefined

const allPointsCached = (): boolean =>
  coastalZones.every(zone =>
    gridPointsOf(zone).every(([lon, lat]) => heightCache.has(cacheKeyOf(lon, lat)))
  )

export function ensureLandMask(): Promise<boolean> {
  if (landMask.value) {
    return Promise.resolve(true)
  }
  maskPromise ??= window.guEarth.datasets
    .getProvinces()
    .then(document => {
      setLandMask(buildLandMask(document.features))
      return true
    })
    .catch(() => {
      maskPromise = undefined
      if (!maskDegradeReported) {
        maskDegradeReported = true
        useFailureStore.getState().reportDegrade('海陆边界加载失败，淹没面积估算仅供参考')
      }
      return false
    })
  return maskPromise
}

export function ensureSeaLevelSamples(viewer: Cesium.Viewer): Promise<SeaSampleOutcome> {
  samplePromise ??= (async (): Promise<SeaSampleOutcome> => {
    await ensureLandMask()
    if (allPointsCached()) {
      seaSamplingStatus.value = 'ready'
      return 'ready'
    }
    seaSamplingStatus.value = 'sampling'
    if (viewer.isDestroyed()) {
      seaSamplingStatus.value = 'idle'
      return 'failed'
    }
    if (viewer.scene.terrainProvider instanceof Cesium.EllipsoidTerrainProvider) {
      seaSamplingStatus.value = 'terrain-required'
      return 'terrain-required'
    }
    const points = coastalZones.flatMap(zone => gridPointsOf(zone))
    const cartographics = points.map(([lon, lat]) => Cesium.Cartographic.fromDegrees(lon, lat))
    const loadedHeights = (): number[] =>
      cartographics.map(cartographic => viewer.scene.globe.getHeight(cartographic) ?? Number.NaN)
    try {
      const sampled = await sampleTerrainHeights(viewer.terrainProvider, cartographics, {
        maxLevel: SEA_SAMPLE_MAX_LEVEL,
        deadlineMs: SEA_SAMPLE_DEADLINE_MS,
        loadedHeight: cartographic => viewer.scene.globe.getHeight(cartographic)
      })
      recordSamples(
        points,
        sampled.map(sample => sample.height ?? Number.NaN)
      )
    } catch {
      recordSamples(points, loadedHeights())
    }
    if (heightCache.size === 0) {
      seaSamplingStatus.value = 'idle'
      return 'failed'
    }
    const missing = points.filter(([lon, lat]) => !heightCache.has(cacheKeyOf(lon, lat))).length
    seaSamplingStatus.value = 'ready'
    return missing > 0 ? 'partial' : 'ready'
  })().finally(() => {
    samplePromise = undefined
  })
  return samplePromise
}
