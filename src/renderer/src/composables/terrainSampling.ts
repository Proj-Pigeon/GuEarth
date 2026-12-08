import * as Cesium from 'cesium'

export type TerrainSampleSource =
  | 'arcgis-world-elevation-3d'
  | 'cesium-world-terrain'
  | 'ellipsoid'
  | 'loaded-tiles'
  | 'other-provider'

export interface TerrainSample {
  /** 高度（米）；null 表示所有可用数据源都取不到可信值 */
  height: number | null
  source: TerrainSampleSource
  sourceName: string
  /** ArcGIS 采样实际命中的瓦片层级；其余数据源为 undefined */
  tileLevel?: number
  /** 采样点的近似地面分辨率（米/像素），仅 ArcGIS 可给出 */
  resolutionM?: number
  /** 粗层、回退值或平滑球面为 true */
  isApproximate: boolean
  unit: string
}

/**
 * 地形高度的物理可信区间。陆地最低点约 -430 m，最高点约 8849 m；
 * 越界值（例如 Cesium 占位网格的 -40278 m、LERC 的 no-data 哨兵）一律视为无效。
 */
export const TERRAIN_HEIGHT_MIN_M = -500
export const TERRAIN_HEIGHT_MAX_M = 9000

/** ArcGIS WorldElevation3D 的瓦片层级；显式采样必须绕开 availability，因为它的 level 0 树从不自动展开。 */
export const ARCGIS_SAMPLE_LEVELS = [16, 14, 12, 10, 8, 6, 4, 2, 0] as const

const WEB_MERCATOR_LEVEL0_RESOLUTION_M = (2 * Math.PI * 6_378_137) / 256

const SOURCE_NAMES: Record<TerrainSampleSource, string> = {
  'arcgis-world-elevation-3d': 'ArcGIS WorldElevation3D',
  'cesium-world-terrain': 'Cesium World Terrain',
  ellipsoid: '平滑球面',
  'loaded-tiles': '已加载地形瓦片',
  'other-provider': '其他地形数据源'
}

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
    (WEB_MERCATOR_LEVEL0_RESOLUTION_M / 2 ** safeLevel) *
    Math.cos(Cesium.Math.toRadians(latitude))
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
  return '米（已加载地形瓦片近似值）'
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
  /** ArcGIS 采样的最高层级；密集网格可调低以控制瓦片请求数 */
  maxLevel?: number
  /** 注入采样实现，便于离线测试 */
  sampleAtLevel?: SampleAtLevel
  /** 注入 most-detailed 采样实现，便于离线测试 */
  sampleMostDetailed?: SampleMostDetailed
  /** 最后兜底：读取渲染端已经加载的瓦片高度 */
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
  return false
}

/**
 * 统一高程采样。关键约束：ArcGIS provider 的 availability 树只登记了 level 0，
 * 且 Cesium 的 loadTileDataAvailability 对它返回 undefined，所以
 * sampleTerrainMostDetailed 永远只会采 level 0。必须显式指定瓦片层级采样。
 */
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

  if (kind === 'ellipsoid') {
    return positions.map(() => ({
      height: 0,
      source: primarySource,
      sourceName: SOURCE_NAMES[primarySource],
      isApproximate: true,
      unit: terrainSampleUnit(primarySource)
    }))
  }

  const sampleAtLevel = options.sampleAtLevel ?? defaultSampleAtLevel
  const sampleMostDetailed = options.sampleMostDetailed ?? defaultSampleMostDetailed
  const heights: (number | null)[] = positions.map(() => null)
  const levels: (number | null)[] = positions.map(() => null)
  const sources: (TerrainSampleSource | null)[] = positions.map(() => null)
  let pending = positions.map((_, index) => index)

  if (kind === 'arcgis') {
    const maxLevel = Math.max(0, Math.min(16, options.maxLevel ?? 16))
    const levelsToTry = ARCGIS_SAMPLE_LEVELS.filter(level => level <= maxLevel)
    pending = await fillByLevels(
      provider,
      pending,
      positions,
      heights,
      levels,
      sources,
      primarySource,
      levelsToTry,
      sampleAtLevel
    )
  } else {
    // Most-detailed mutates the passed Cartographic objects, so clones carry the results.
    if (pending.length > 0) {
      const clones = pending.map(index => positions[index].clone())
      try {
        await sampleMostDetailed(provider, clones)
        const remaining: number[] = []
        for (let offset = 0; offset < clones.length; offset += 1) {
          const height = clones[offset].height
          if (isPlausibleTerrainHeight(height)) {
            const index = pending[offset]
            heights[index] = rounded(height)
            sources[index] = primarySource
          } else {
            remaining.push(pending[offset])
          }
        }
        pending = remaining
      } catch {
        void 0
      }
    }
    if (pending.length > 0) {
      const maxLevel = Math.max(0, Math.min(16, options.maxLevel ?? 14))
      const levelsToTry = [14, 12, 10, 8, 6, 4, 2, 0].filter(level => level <= maxLevel)
      pending = await fillByLevels(
        provider,
        pending,
        positions,
        heights,
        levels,
        sources,
        primarySource,
        levelsToTry,
        sampleAtLevel
      )
    }
  }

  if (pending.length > 0 && options.loadedHeight) {
    for (const index of pending) {
      const fallback = options.loadedHeight(positions[index])
      if (isPlausibleTerrainHeight(fallback)) {
        heights[index] = rounded(fallback)
        sources[index] = 'loaded-tiles'
      }
    }
  }

  return positions.map((position, index) => {
    const height = heights[index]
    const source = sources[index] ?? primarySource
    const level = levels[index] ?? undefined
    return {
      height,
      source,
      sourceName: SOURCE_NAMES[source],
      tileLevel: level,
      resolutionM: source === 'arcgis-world-elevation-3d' && level !== undefined
        ? Math.round(arcGisResolutionM(level, Cesium.Math.toDegrees(position.latitude)) * 100) / 100
        : undefined,
      isApproximate: height === null || isApproximateSample(source, level),
      unit: terrainSampleUnit(source)
    }
  })
}

async function fillByLevels(
  provider: Cesium.TerrainProvider,
  indices: readonly number[],
  positions: readonly Cesium.Cartographic[],
  heights: (number | null)[],
  levels: (number | null)[],
  sources: (TerrainSampleSource | null)[],
  primarySource: TerrainSampleSource,
  levelsToTry: readonly number[],
  sampleAtLevel: SampleAtLevel
): Promise<number[]> {
  let pending = [...indices]
  for (const level of levelsToTry) {
    if (pending.length === 0) {
      break
    }
    const clones = pending.map(index => positions[index].clone())
    try {
      await sampleAtLevel(provider, level, clones)
    } catch {
      continue
    }
    const remaining: number[] = []
    for (let offset = 0; offset < clones.length; offset += 1) {
      const height = clones[offset].height
      if (isPlausibleTerrainHeight(height)) {
        const index = pending[offset]
        heights[index] = rounded(height)
        levels[index] = level
        sources[index] = primarySource
      } else {
        remaining.push(pending[offset])
      }
    }
    pending = remaining
  }
  return pending
}
