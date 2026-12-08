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
  if (source === 'loaded-tiles') {
    return '米（已加载地形瓦片近似值）'
  }
  return '米（其他地形数据源）'
}

function sourceNameOf(source: TerrainSampleSource): string {
  switch (source) {
    case 'arcgis-world-elevation-3d':
      return 'ArcGIS WorldElevation3D'
    case 'cesium-world-terrain':
      return 'Cesium World Terrain'
    case 'ellipsoid':
      return '平滑球面'
    case 'loaded-tiles':
      return '已加载地形瓦片'
    default:
      return '其他地形数据源'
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

/** 每个采样点的中间结果；全部通过具名属性读写，文件内不出现按变量取键的访问 */
interface SampleDraft {
  height: number | null
  tileLevel: number | null
  source: TerrainSampleSource | null
}

interface PendingSample {
  position: Cesium.Cartographic
  draft: SampleDraft
}

/** 一次层级采样的一对：结果归属点 + 供 Cesium 原地改写的克隆 */
interface SampleAttempt {
  sample: PendingSample
  clone: Cesium.Cartographic
}

function freshDraft(): SampleDraft {
  return { height: null, tileLevel: null, source: null }
}

function accept(
  sample: PendingSample,
  height: number,
  tileLevel: number | null,
  source: TerrainSampleSource
): void {
  sample.draft.height = rounded(height)
  sample.draft.tileLevel = tileLevel
  sample.draft.source = source
}

/**
 * 对一批待采点按指定层级依次降采样；无效高度（no-data 哨兵、越界值）
 * 留到下一层重试。返回仍然没有可信高度的点。
 */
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
      clone: sample.position.clone()
    }))
    try {
      await sampleAtLevel(provider, level, attempts.map(attempt => attempt.clone))
    } catch {
      continue
    }
    remaining = []
    for (const attempt of attempts) {
      const height = attempt.clone.height
      if (isPlausibleTerrainHeight(height)) {
        accept(attempt.sample, height, level, primarySource)
      } else {
        remaining.push(attempt.sample)
      }
    }
  }
  return remaining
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

  const allSamples: PendingSample[] = positions.map(position => ({
    position,
    draft: freshDraft()
  }))

  if (kind === 'ellipsoid') {
    // 平滑球面没有地形数据，显式返回 0 高度，不发起任何瓦片请求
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
      pending = await fillByLevels(
        provider,
        pending,
        primarySource,
        levelsToTry,
        sampleAtLevel
      )
    } else {
      // Most-detailed mutates the passed Cartographic objects, so clones carry the results.
      if (pending.length > 0) {
        const attempts: SampleAttempt[] = pending.map(sample => ({
          sample,
          clone: sample.position.clone()
        }))
        try {
          await sampleMostDetailed(provider, attempts.map(attempt => attempt.clone))
          pending = []
          for (const attempt of attempts) {
            const height = attempt.clone.height
            if (isPlausibleTerrainHeight(height)) {
              accept(attempt.sample, height, null, primarySource)
            } else {
              pending.push(attempt.sample)
            }
          }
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
          primarySource,
          levelsToTry,
          sampleAtLevel
        )
      }
    }

    const loadedHeight = options.loadedHeight
    if (pending.length > 0 && loadedHeight) {
      for (const sample of pending) {
        let fallback: number | undefined
        try {
          fallback = loadedHeight(sample.position)
        } catch {
          // 兜底回调只是最后的安全网；它失败绝不能让整个采样 promise reject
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
      isApproximate: height === null || isApproximateSample(source, tileLevel),
      unit: terrainSampleUnit(source)
    }
  })
}
