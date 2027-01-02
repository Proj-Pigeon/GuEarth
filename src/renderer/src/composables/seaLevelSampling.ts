import { sampleTerrainHeights } from '@renderer/composables/terrainSampling'
import { useFailureStore } from '@renderer/stores/failure'
import {
  buildLandMask,
  buildYangtzeCoastMask,
  cacheKeyOf,
  coastalZones,
  gridPointsOf,
  heightCache,
  landMask,
  recordSamples,
  seaSamplingStatus,
  SEA_LEVEL_SCENARIOS,
  setHighResLandMask,
  setLandMask,
  setYangtzeLandMask,
  subgridSamplingTargets,
  useSeaLevelStore
} from '@renderer/thematic/seaLevelRise'
import * as Cesium from 'cesium'

export type SeaSampleOutcome = 'ready' | 'partial' | 'terrain-required' | 'failed'

const SEA_SAMPLE_MAX_LEVEL = 10
const SEA_SAMPLE_DEADLINE_MS = 20_000
const SEA_SUBSAMPLE_MAX_LEVEL = 12
const SEA_SUBSAMPLE_DEADLINE_MS = 20_000

let provinceMaskPromise: Promise<boolean> | undefined
let highResMaskPromise: Promise<boolean> | undefined
let yangtzeMaskPromise: Promise<boolean> | undefined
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
  provinceMaskPromise ??= window.guEarth.datasets
    .getProvinces()
    .then(document => {
      setLandMask(buildLandMask(document.features))
      return true
    })
    .catch(() => {
      provinceMaskPromise = undefined
      if (!maskDegradeReported) {
        maskDegradeReported = true
        useFailureStore.getState().reportDegrade('海陆边界加载失败，淹没面积估算仅供参考')
      }
      return false
    })
  return provinceMaskPromise
}

export function ensureHighResLandMask(): Promise<boolean> {
  if (useSeaLevelStore.getState().highResLandMask) {
    return Promise.resolve(true)
  }
  highResMaskPromise ??= window.guEarth.datasets
    .getHighResLand()
    .then(document => {
      setHighResLandMask(buildLandMask(document.features))
      return true
    })
    .catch(() => {
      highResMaskPromise = undefined
      return false
    })
  return highResMaskPromise
}

export function ensureYangtzeMask(): Promise<boolean> {
  if (useSeaLevelStore.getState().yangtzeLandMask) {
    return Promise.resolve(true)
  }
  yangtzeMaskPromise ??= window.guEarth.datasets
    .getYangtzeCoastline()
    .then(document => {
      setYangtzeLandMask(buildYangtzeCoastMask(document))
      return true
    })
    .catch(() => {
      yangtzeMaskPromise = undefined
      return false
    })
  return yangtzeMaskPromise
}

export function ensureSeaLevelSamples(viewer: Cesium.Viewer): Promise<SeaSampleOutcome> {
  samplePromise ??= (async (): Promise<SeaSampleOutcome> => {
    for (;;) {
      await Promise.all([ensureLandMask(), ensureHighResLandMask(), ensureYangtzeMask()])
      const mainComplete = allPointsCached()
      if (mainComplete && subgridSamplingTargets(SEA_LEVEL_SCENARIOS).length === 0) {
        seaSamplingStatus.value = 'ready'
        return 'ready'
      }
      if (viewer.isDestroyed()) {
        seaSamplingStatus.value = 'idle'
        return 'failed'
      }
      if (viewer.scene.terrainProvider instanceof Cesium.EllipsoidTerrainProvider) {
        if (mainComplete) {
          seaSamplingStatus.value = 'ready'
          return 'ready'
        }
        seaSamplingStatus.value = 'terrain-required'
        return 'terrain-required'
      }
      seaSamplingStatus.value = 'sampling'
      const terrainProvider = viewer.terrainProvider
      if (!mainComplete) {
        const points = coastalZones.flatMap(zone => gridPointsOf(zone))
        const cartographics = points.map(([lon, lat]) => Cesium.Cartographic.fromDegrees(lon, lat))
        try {
          const sampled = await sampleTerrainHeights(terrainProvider, cartographics, {
            maxLevel: SEA_SAMPLE_MAX_LEVEL,
            deadlineMs: SEA_SAMPLE_DEADLINE_MS,
            loadedHeight: cartographic =>
              viewer.isDestroyed() ? undefined : viewer.scene.globe.getHeight(cartographic)
          })
          if (viewer.isDestroyed()) {
            seaSamplingStatus.value = 'idle'
            return 'failed'
          }
          if (viewer.terrainProvider !== terrainProvider) {
            continue
          }
          recordSamples(
            points,
            sampled.map(sample => sample.height ?? Number.NaN)
          )
        } catch {
          seaSamplingStatus.value = 'idle'
          return 'failed'
        }
      }
      if (heightCache.size === 0) {
        seaSamplingStatus.value = 'idle'
        return 'failed'
      }
      const subgridTargets = subgridSamplingTargets(SEA_LEVEL_SCENARIOS)
      if (subgridTargets.length > 0) {
        await seedSubgridSamples(viewer, subgridTargets)
        if (viewer.isDestroyed()) {
          seaSamplingStatus.value = 'idle'
          return 'failed'
        }
        if (viewer.terrainProvider !== terrainProvider) {
          continue
        }
      }
      const missing = coastalZones
        .flatMap(zone => gridPointsOf(zone))
        .filter(([lon, lat]) => !heightCache.has(cacheKeyOf(lon, lat))).length
      seaSamplingStatus.value = 'ready'
      return missing > 0 ? 'partial' : 'ready'
    }
  })().finally(() => {
    samplePromise = undefined
  })
  return samplePromise
}

async function seedSubgridSamples(
  viewer: Cesium.Viewer,
  targets: [number, number][]
): Promise<void> {
  if (viewer.isDestroyed() || targets.length === 0) {
    return
  }
  const terrainProvider = viewer.terrainProvider
  const cartographics = targets.map(([lon, lat]) => Cesium.Cartographic.fromDegrees(lon, lat))
  try {
    const sampled = await sampleTerrainHeights(terrainProvider, cartographics, {
      maxLevel: SEA_SUBSAMPLE_MAX_LEVEL,
      deadlineMs: SEA_SUBSAMPLE_DEADLINE_MS
    })
    if (viewer.isDestroyed() || viewer.terrainProvider !== terrainProvider) {
      return
    }
    recordSamples(
      targets,
      sampled.map(sample => sample.height ?? Number.NaN)
    )
  } catch {
    console.warn('sea level subgrid seeding failed')
  }
}
