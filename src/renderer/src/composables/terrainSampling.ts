import * as Cesium from 'cesium'

import { TIANDITU_TERRAIN_MAX_LEVEL, TIANDITU_TERRAIN_MIN_LEVEL } from '../../../common/tianditu.ts'
import { TiandituTerrainProvider } from '../terrain/tiandituTerrain.ts'

export type TerrainSampleSource =
  | 'arcgis-world-elevation-3d'
  | 'tianditu-terrain'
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

export const ARCGIS_MAX_SAMPLE_LEVEL = 16
export const DETAILED_FALLBACK_MAX_SAMPLE_LEVEL = 14

const SAMPLE_LEVEL_STEP = 2

function descendingLevels(top: number): number[] {
  const levels: number[] = []
  for (let level = top; level > 0; level -= SAMPLE_LEVEL_STEP) {
    levels.push(level)
  }
  levels.push(0)
  return levels
}

export function arcGisSampleLevels(maxLevel: number): number[] {
  return descendingLevels(clampLevel(maxLevel, ARCGIS_MAX_SAMPLE_LEVEL))
}

function detailedFallbackLevels(maxLevel: number | undefined): number[] {
  const ceiling = clampLevel(
    maxLevel ?? DETAILED_FALLBACK_MAX_SAMPLE_LEVEL,
    DETAILED_FALLBACK_MAX_SAMPLE_LEVEL
  )
  return descendingLevels(ceiling)
}

export function tiandituFallbackLevels(maxLevel: number | undefined): number[] {
  const ceiling = clampLevel(
    Math.min(maxLevel ?? TIANDITU_TERRAIN_MAX_LEVEL, TIANDITU_TERRAIN_MAX_LEVEL),
    TIANDITU_TERRAIN_MAX_LEVEL
  )
  return descendingLevels(ceiling).filter(level => level >= TIANDITU_TERRAIN_MIN_LEVEL)
}

function clampLevel(value: number, ceiling: number): number {
  if (!Number.isFinite(value)) {
    return ceiling
  }
  return Math.max(0, Math.min(ceiling, Math.trunc(value)))
}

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
  if (source === 'tianditu-terrain') {
    return '米（天地图 3D 地形）'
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
    case 'tianditu-terrain': {
      return '天地图 3D 地形'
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

export type TerrainProviderKind = 'arcgis' | 'tianditu' | 'cesium' | 'ellipsoid' | 'other'

export function terrainProviderKind(provider: Cesium.TerrainProvider): TerrainProviderKind {
  if (provider instanceof Cesium.EllipsoidTerrainProvider) {
    return 'ellipsoid'
  }
  if (provider instanceof Cesium.ArcGISTiledElevationTerrainProvider) {
    return 'arcgis'
  }
  if (provider instanceof TiandituTerrainProvider) {
    return 'tianditu'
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
  deadlineMs?: number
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

function deadlineOf(deadlineMs: number | undefined): number {
  return Number.isFinite(deadlineMs) && deadlineMs !== undefined
    ? Date.now() + Math.max(0, deadlineMs)
    : Number.POSITIVE_INFINITY
}

const BUDGET_EXHAUSTED_MESSAGE = 'Terrain sampling budget exhausted'

function isBudgetExhausted(error: unknown): boolean {
  return error instanceof Error && error.message === BUDGET_EXHAUSTED_MESSAGE
}

function withinDeadline<T>(deadline: number, start: () => Promise<T>): Promise<T> {
  if (deadline - Date.now() <= 0) {
    return Promise.reject(new Error(BUDGET_EXHAUSTED_MESSAGE))
  }
  const remainingMs = deadline - Date.now()
  if (!Number.isFinite(remainingMs)) {
    return start()
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const guard = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(BUDGET_EXHAUSTED_MESSAGE))
    }, remainingMs)
  })
  let work: Promise<T>
  try {
    work = start()
  } catch (error) {
    clearTimeout(timer)
    work = Promise.reject(error instanceof Error ? error : new Error(String(error)))
  }
  return Promise.race([work, guard]).finally(() => {
    clearTimeout(timer)
  })
}

interface LadderOutcome {
  remaining: PendingSample[]
  budgetSpent: boolean
}

function isApproximateSample(source: TerrainSampleSource, level: number): boolean {
  if (source === 'ellipsoid' || source === 'loaded-tiles') {
    return true
  }
  if (source === 'arcgis-world-elevation-3d') {
    return level < 12
  }
  if (source === 'tianditu-terrain') {
    return level < 10
  }
  if (source === 'cesium-world-terrain') {
    return level < 10
  }
  return level < 12
}

function availabilityLevelAt(
  provider: Cesium.TerrainProvider,
  position: Cesium.Cartographic
): number | null {
  const availability = (
    provider as {
      availability?: {
        computeMaximumLevelAtPosition?: (cartographic: Cesium.Cartographic) => number
      }
    }
  ).availability
  const level = availability?.computeMaximumLevelAtPosition?.(position)
  return typeof level === 'number' && Number.isFinite(level) ? Math.round(level) : null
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

function isApproximateOutcome(draft: SampleDraft, source: TerrainSampleSource): boolean {
  if (draft.height === null) {
    return true
  }
  if (draft.tileLevel !== null) {
    return isApproximateSample(source, draft.tileLevel)
  }
  return !draft.mostDetailed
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

function settleAttempts(
  attempts: readonly SampleAttempt[],
  tileLevel: number | null,
  primarySource: TerrainSampleSource,
  mostDetailed = false
): PendingSample[] {
  const remaining: PendingSample[] = []
  for (const attempt of attempts) {
    const height = attempt.clone.height
    if (isPlausibleTerrainHeight(height)) {
      recordHeight(attempt.sample, height, tileLevel, primarySource, mostDetailed)
    } else {
      remaining.push(attempt.sample)
    }
  }
  return remaining
}

async function fillByLevels(
  provider: Cesium.TerrainProvider,
  pending: readonly PendingSample[],
  primarySource: TerrainSampleSource,
  levelsToTry: readonly number[],
  sampleAtLevel: SampleAtLevel,
  deadline: number
): Promise<LadderOutcome> {
  let remaining = [...pending]
  for (const level of levelsToTry) {
    if (remaining.length === 0 || deadline - Date.now() <= 0) {
      break
    }
    const attempts: SampleAttempt[] = remaining.map(sample => ({
      sample,
      clone: cloneForSampling(sample.position)
    }))
    try {
      await withinDeadline(deadline, () =>
        sampleAtLevel(
          provider,
          level,
          attempts.map(attempt => attempt.clone)
        )
      )
    } catch (error) {
      remaining = settleAttempts(attempts, level, primarySource)
      if (isBudgetExhausted(error)) {
        return { remaining, budgetSpent: true }
      }
      continue
    }
    remaining = settleAttempts(attempts, level, primarySource)
  }
  return { remaining, budgetSpent: false }
}

async function sampleMostDetailedHeights(
  provider: Cesium.TerrainProvider,
  pending: readonly PendingSample[],
  primarySource: TerrainSampleSource,
  sampleMostDetailed: SampleMostDetailed,
  deadline: number
): Promise<LadderOutcome> {
  if (pending.length === 0) {
    return { remaining: [...pending], budgetSpent: false }
  }
  if (deadline - Date.now() <= 0) {
    return { remaining: [...pending], budgetSpent: true }
  }
  const attempts: SampleAttempt[] = pending.map(sample => ({
    sample,
    clone: cloneForSampling(sample.position)
  }))
  try {
    await withinDeadline(deadline, () =>
      sampleMostDetailed(
        provider,
        attempts.map(attempt => attempt.clone)
      )
    )
    const remaining: PendingSample[] = []
    const reportsAvailabilityLevel =
      primarySource === 'arcgis-world-elevation-3d' ||
      primarySource === 'tianditu-terrain' ||
      primarySource === 'cesium-world-terrain'
    for (const attempt of attempts) {
      const height = attempt.clone.height
      if (isPlausibleTerrainHeight(height)) {
        recordHeight(
          attempt.sample,
          height,
          reportsAvailabilityLevel ? availabilityLevelAt(provider, attempt.sample.position) : null,
          primarySource,
          true
        )
      } else {
        remaining.push(attempt.sample)
      }
    }
    return { remaining, budgetSpent: false }
  } catch (error) {
    return {
      remaining: settleAttempts(attempts, null, primarySource),
      budgetSpent: isBudgetExhausted(error)
    }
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
      : kind === 'tianditu'
        ? 'tianditu-terrain'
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
    const deadline = deadlineOf(options.deadlineMs)
    let pending = [...allSamples]

    if (kind === 'arcgis') {
      pending = (
        await fillByLevels(
          provider,
          pending,
          primarySource,
          arcGisSampleLevels(options.maxLevel ?? ARCGIS_MAX_SAMPLE_LEVEL),
          sampleAtLevel,
          deadline
        )
      ).remaining
    } else {
      const detailed = await sampleMostDetailedHeights(
        provider,
        pending,
        primarySource,
        sampleMostDetailed,
        deadline
      )
      pending = detailed.remaining
      if (!detailed.budgetSpent && pending.length > 0) {
        const levelsToTry =
          kind === 'tianditu'
            ? tiandituFallbackLevels(options.maxLevel)
            : detailedFallbackLevels(options.maxLevel)
        if (levelsToTry.length > 0) {
          pending = (
            await fillByLevels(
              provider,
              pending,
              primarySource,
              levelsToTry,
              sampleAtLevel,
              deadline
            )
          ).remaining
        }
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
      isApproximate: isApproximateOutcome(draft, source),
      unit: terrainSampleUnit(source)
    }
  })
}
