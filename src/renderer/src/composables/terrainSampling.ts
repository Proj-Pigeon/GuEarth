import * as Cesium from 'cesium'

export type TerrainSampleSource =
  | 'arcgis-world-elevation-3d'
  | 'cesium-world-terrain'
  | 'ellipsoid'
  | 'loaded-tiles'
  | 'other-provider'

export interface TerrainSample {
  height: number | null
  source: TerrainSampleSource
  sourceName: string
  tileLevel?: number
  resolutionM?: number
  isApproximate: boolean
  unit: string
}

export const TERRAIN_HEIGHT_MIN_M = -500
export const TERRAIN_HEIGHT_MAX_M = 9000

export const ARCGIS_SAMPLE_LEVELS = [16, 14, 12, 10, 8, 6, 4, 2, 0] as const

const WEB_MERCATOR_LEVEL0_RESOLUTION_M = (2 * Math.PI * 6_378_137) / 256

export function isPlausibleTerrainHeight(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= TERRAIN_HEIGHT_MIN_M &&
    value <= TERRAIN_HEIGHT_MAX_M
  )
}

export function arcGisResolutionM(level: number, latitude = 0): number {
  const safeLevel = Math.max(0, Math.min(20, level))
  return (
    (WEB_MERCATOR_LEVEL0_RESOLUTION_M / 2 ** safeLevel) * Math.cos(Cesium.Math.toRadians(latitude))
  )
}

export function terrainSampleUnit(source: TerrainSampleSource): string {
  if (source === 'arcgis-world-elevation-3d') {
    return '米（正高，ArcGIS WorldElevation3D）'
  }
  if (source === 'cesium-world-terrain') {
    return '米（椭球高，Cesium World Terrain）'
  }
  if (source === 'ellipsoid') {
    return '米（WGS-84 椭球高）'
  }
  if (source === 'loaded-tiles') {
    return '米（已加载地形瓦片近似值）'
  }
  return '米（其他地形数据源）'
}

function sourceNameOf(source: TerrainSampleSource): string {
  switch (source) {
    case 'arcgis-world-elevation-3d': {
      return 'ArcGIS WorldElevation3D'
    }
    case 'cesium-world-terrain': {
      return 'Cesium World Terrain'
    }
    case 'ellipsoid': {
      return '平滑球面'
    }
    case 'loaded-tiles': {
      return '已加载地形瓦片'
    }
    default: {
      return '其他地形数据源'
    }
  }
}

export type TerrainProviderKind = 'arcgis' | 'cesium' | 'ellipsoid' | 'other'

export function terrainProviderKind(provider: Cesium.TerrainProvider): TerrainProviderKind {
  if (provider instanceof Cesium.EllipsoidTerrainProvider) {
    return 'ellipsoid'
  }
  if (provider instanceof Cesium.ArcGISTiledElevationTerrainProvider) {
    return 'arcgis'
  }
  if (provider instanceof Cesium.CesiumTerrainProvider) {
    return 'cesium'
  }
  return 'other'
}

type SampleAtLevel = (
  provider: Cesium.TerrainProvider,
  level: number,
  positions: Cesium.Cartographic[]
) => Promise<void>

type SampleMostDetailed = (
  provider: Cesium.TerrainProvider,
  positions: Cesium.Cartographic[]
) => Promise<void>

export interface TerrainSamplingOptions {
  maxLevel?: number
  sampleAtLevel?: SampleAtLevel
  sampleMostDetailed?: SampleMostDetailed
  loadedHeight?: (cartographic: Cesium.Cartographic) => number | undefined
}

const defaultSampleAtLevel: SampleAtLevel = async (provider, level, positions) => {
  await Cesium.sampleTerrain(provider, level, positions, false)
}

const defaultSampleMostDetailed: SampleMostDetailed = async (provider, positions) => {
  await Cesium.sampleTerrainMostDetailed(provider, positions, false)
}

function rounded(value: number): number {
  return Math.round(value * 100) / 100
}

function isApproximateSample(source: TerrainSampleSource, level: number | undefined): boolean {
  if (source === 'ellipsoid' || source === 'loaded-tiles') {
    return true
  }
  if (level === undefined) {
    return true
  }
  if (source === 'arcgis-world-elevation-3d') {
    return level < 12
  }
  if (source === 'cesium-world-terrain') {
    return level < 10
  }
  return level < 12
}

interface SampleDraft {
  height: number | null
  tileLevel: number | null
  source: TerrainSampleSource | null
  mostDetailed: boolean
}

interface PendingSample {
  position: Cesium.Cartographic
  draft: SampleDraft
}

interface SampleAttempt {
  sample: PendingSample
  clone: Cesium.Cartographic
}

function freshDraft(): SampleDraft {
  return { height: null, tileLevel: null, source: null, mostDetailed: false }
}

function cloneForSampling(position: Cesium.Cartographic): Cesium.Cartographic {
  const clone = position.clone()
  clone.height = Number.NaN
  return clone
}

function recordHeight(
  sample: PendingSample,
  height: number,
  tileLevel: number | null,
  source: TerrainSampleSource,
  mostDetailed = false
): void {
  sample.draft.height = rounded(height)
  sample.draft.tileLevel = tileLevel
  sample.draft.source = source
  sample.draft.mostDetailed = mostDetailed
}

async function fillByLevels(
  provider: Cesium.TerrainProvider,
  pending: readonly PendingSample[],
  primarySource: TerrainSampleSource,
  levelsToTry: readonly number[],
  sampleAtLevel: SampleAtLevel
): Promise<PendingSample[]> {
  let remaining = [...pending]
  for (const level of levelsToTry) {
    if (remaining.length === 0) {
      break
    }
    const attempts: SampleAttempt[] = remaining.map(sample => ({
      sample,
      clone: cloneForSampling(sample.position)
    }))
    try {
      await sampleAtLevel(
        provider,
        level,
        attempts.map(attempt => attempt.clone)
      )
    } catch {
      continue
    }
    remaining = []
    for (const attempt of attempts) {
      const height = attempt.clone.height
      if (isPlausibleTerrainHeight(height)) {
        recordHeight(attempt.sample, height, level, primarySource)
      } else {
        remaining.push(attempt.sample)
      }
    }
  }
  return remaining
}

async function sampleMostDetailedHeights(
  provider: Cesium.TerrainProvider,
  pending: readonly PendingSample[],
  primarySource: TerrainSampleSource,
  sampleMostDetailed: SampleMostDetailed
): Promise<PendingSample[]> {
  if (pending.length === 0) {
    return [...pending]
  }
  const attempts: SampleAttempt[] = pending.map(sample => ({
    sample,
    clone: cloneForSampling(sample.position)
  }))
  try {
    await sampleMostDetailed(
      provider,
      attempts.map(attempt => attempt.clone)
    )
    const remaining: PendingSample[] = []
    for (const attempt of attempts) {
      const height = attempt.clone.height
      if (isPlausibleTerrainHeight(height)) {
        recordHeight(attempt.sample, height, null, primarySource, true)
      } else {
        remaining.push(attempt.sample)
      }
    }
    return remaining
  } catch {
    return [...pending]
  }
}

export async function sampleTerrainHeights(
  provider: Cesium.TerrainProvider,
  positions: readonly Cesium.Cartographic[],
  options: TerrainSamplingOptions = {}
): Promise<TerrainSample[]> {
  const kind = terrainProviderKind(provider)
  const primarySource: TerrainSampleSource =
    kind === 'arcgis'
      ? 'arcgis-world-elevation-3d'
      : kind === 'cesium'
        ? 'cesium-world-terrain'
        : kind === 'ellipsoid'
          ? 'ellipsoid'
          : 'other-provider'

  const allSamples: PendingSample[] = positions.map(position => ({
    position,
    draft: freshDraft()
  }))

  if (kind === 'ellipsoid') {
    for (const sample of allSamples) {
      sample.draft.height = 0
      sample.draft.source = 'ellipsoid'
    }
  } else {
    const sampleAtLevel = options.sampleAtLevel ?? defaultSampleAtLevel
    const sampleMostDetailed = options.sampleMostDetailed ?? defaultSampleMostDetailed
    let pending = [...allSamples]

    if (kind === 'arcgis') {
      const maxLevel = Math.max(0, Math.min(16, options.maxLevel ?? 16))
      const levelsToTry = ARCGIS_SAMPLE_LEVELS.filter(level => level <= maxLevel)
      pending = await fillByLevels(provider, pending, primarySource, levelsToTry, sampleAtLevel)
    } else {
      pending = await sampleMostDetailedHeights(
        provider,
        pending,
        primarySource,
        sampleMostDetailed
      )
      if (pending.length > 0) {
        const maxLevel = Math.max(0, Math.min(16, options.maxLevel ?? 14))
        const levelsToTry = [14, 12, 10, 8, 6, 4, 2, 0].filter(level => level <= maxLevel)
        pending = await fillByLevels(provider, pending, primarySource, levelsToTry, sampleAtLevel)
      }
    }

    const loadedHeight = options.loadedHeight
    if (pending.length > 0 && loadedHeight) {
      for (const sample of pending) {
        let fallback: number | undefined
        try {
          fallback = loadedHeight(sample.position)
        } catch {
          continue
        }
        if (isPlausibleTerrainHeight(fallback)) {
          sample.draft.height = rounded(fallback)
          sample.draft.source = 'loaded-tiles'
        }
      }
    }
  }

  return allSamples.map(sample => {
    const draft = sample.draft
    const source = draft.source ?? primarySource
    const tileLevel = draft.tileLevel ?? undefined
    const height = draft.height
    const resolutionM =
      source === 'arcgis-world-elevation-3d' && tileLevel !== undefined
        ? Math.round(
            arcGisResolutionM(tileLevel, Cesium.Math.toDegrees(sample.position.latitude)) * 100
          ) / 100
        : undefined
    return {
      height,
      source,
      sourceName: sourceNameOf(source),
      tileLevel,
      resolutionM,
      isApproximate:
        height === null || (!draft.mostDetailed && isApproximateSample(source, tileLevel)),
      unit: terrainSampleUnit(source)
    }
  })
}
