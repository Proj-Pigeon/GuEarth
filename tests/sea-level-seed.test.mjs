import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import * as Cesium from 'cesium'
import { test } from 'vite-plus/test'

import {
  cacheKeyOf,
  coastalZones,
  gridPointsOf,
  heightCache,
  recordSamples,
  resetSeaLevelStore,
  SEA_LEVEL_SCENARIOS,
  seaLevelGridPoints,
  seaSamplingStatus,
  seedSampleHeights,
  setHighResLandMask,
  setLandMask,
  setYangtzeLandMask,
  subgridSamplingTargets
} from '../src/renderer/src/thematic/seaLevelRise.ts'

const terrainSamplingStubUrl = `data:text/javascript,${encodeURIComponent(`
export function sampleTerrainHeights(provider, cartographics) {
  return globalThis.__seaLevelTerrainSampling.sample(provider, cartographics)
}
`)}`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@renderer/composables/terrainSampling') {
      return { url: terrainSamplingStubUrl, shortCircuit: true }
    }
    if (specifier.startsWith('@renderer/')) {
      return nextResolve(
        pathToFileURL(resolve('src/renderer/src', `${specifier.slice(10)}.ts`)).href,
        context
      )
    }
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
        return nextResolve(`${specifier}.ts`, context)
      }
      throw error
    }
  }
})

const { ensureSeaLevelSamples } =
  await import('../src/renderer/src/composables/seaLevelSampling.ts')

const mainSource = await readFile(new URL('../src/main/index.ts', import.meta.url), 'utf8')
const offscreenSource = await readFile(
  new URL('../src/renderer/src/offscreen.tsx', import.meta.url),
  'utf8'
)
const samplingSource = await readFile(
  new URL('../src/renderer/src/composables/seaLevelSampling.ts', import.meta.url),
  'utf8'
)
const scenePlayerSource = await readFile(
  new URL('../src/renderer/src/composables/useScenePlayer.ts', import.meta.url),
  'utf8'
)

test('seeded heights fill the canonical grid points and skip gaps', () => {
  const points = seaLevelGridPoints()
  assert.equal(
    points.length,
    coastalZones.reduce((total, zone) => total + gridPointsOf(zone).length, 0)
  )
  const heights = points.map(() => null)
  heights[0] = 1.5
  heights[3] = -2.25
  assert.equal(seedSampleHeights(heights), 2)
  assert.equal(heightCache.get(cacheKeyOf(points[0][0], points[0][1])), 1.5)
  assert.equal(heightCache.get(cacheKeyOf(points[3][0], points[3][1])), -2.25)
  assert.equal(heightCache.size, 2)
})

test('seeded heights ignore non finite entries and short arrays', () => {
  assert.equal(seedSampleHeights([Number.NaN, Number.POSITIVE_INFINITY]), 0)
  assert.equal(seedSampleHeights([2]), 1)
})

test('the main window hands its sampled heights to the offscreen recorder', () => {
  assert.match(
    scenePlayerSource,
    /seaLevelHeights: recordsSeaLevel\r?\n\s+\? seaLevelGridPoints\(\)\.map/
  )
  assert.match(mainSource, /seaLevelHeights: Array\.isArray\(value\.seaLevelHeights\)/)
})

test('the offscreen recorder seeds heights and resolves the land mask before recording', () => {
  assert.match(
    offscreenSource,
    /const seeded = seedSampleHeights\(script\.seaLevelHeights \?\? \[\]\)/
  )
  assert.match(offscreenSource, /await prepareSeaLevel\(script\)/)
  assert.match(offscreenSource, /reportNotice\(`淹没模拟地形采样失败/)
})

test('mask resolution happens before the main-completeness short circuit', () => {
  assert.match(
    samplingSource,
    /await Promise\.all\(\[ensureLandMask\(\), ensureHighResLandMask\(\), ensureYangtzeMask\(\)\]\)\r?\n\s+const mainComplete = allPointsCached\(\)/
  )
})

test('one shared promise owns the sampling flow so concurrent callers reuse it', () => {
  const assignIndex = samplingSource.indexOf('samplePromise ??=')
  const maskIndex = samplingSource.indexOf('await Promise.all([ensureLandMask()')
  const cacheIndex = samplingSource.indexOf('const mainComplete = allPointsCached()')
  assert.ok(assignIndex !== -1 && maskIndex > assignIndex && cacheIndex > maskIndex)
  assert.ok(samplingSource.includes('})().finally(() => {'))
  assert.ok(samplingSource.includes('samplePromise = undefined'))
  assert.ok(!samplingSource.includes('if (samplePromise) return samplePromise'))
  assert.ok(!samplingSource.includes('await samplePromise'))
})

test('main-grid sampling discards stale results and resamples when the terrain provider switches', async () => {
  resetSeaLevelStore()
  setLandMask(() => true)
  setHighResLandMask(() => true)
  setYangtzeLandMask(() => true)
  const calls = []
  globalThis.__seaLevelTerrainSampling = {
    sample(provider, cartographics) {
      return new Promise(resolveSamples => {
        calls.push({
          provider,
          release: height => resolveSamples(cartographics.map(() => ({ height })))
        })
      })
    }
  }
  const waitForCalls = async count => {
    while (calls.length < count) {
      await new Promise(resolveWait => {
        setTimeout(resolveWait, 0)
      })
    }
  }
  const originalProvider = { id: 'original' }
  const replacementProvider = { id: 'replacement' }
  const viewer = {
    terrainProvider: originalProvider,
    isDestroyed: () => false,
    scene: {
      terrainProvider: originalProvider,
      globe: { getHeight: () => undefined }
    }
  }
  const pending = ensureSeaLevelSamples(viewer)
  await waitForCalls(1)
  viewer.terrainProvider = replacementProvider
  viewer.scene.terrainProvider = replacementProvider
  calls[0].release(5)
  await waitForCalls(2)
  calls[1].release(7)
  const outcome = await pending
  assert.equal(outcome, 'ready')
  assert.equal(seaSamplingStatus.value, 'ready')
  assert.deepEqual(
    calls.map(call => call.provider),
    [originalProvider, replacementProvider]
  )
  const points = seaLevelGridPoints()
  assert.equal(heightCache.size, points.length)
  assert.ok(points.every(([lon, lat]) => heightCache.get(cacheKeyOf(lon, lat)) === 7))
  resetSeaLevelStore()
})

test('complete main grid with ellipsoid terrain resolves ready without subgrid sampling', async () => {
  resetSeaLevelStore()
  setLandMask(() => true)
  setHighResLandMask(() => true)
  setYangtzeLandMask(() => true)
  const points = seaLevelGridPoints()
  recordSamples(
    points,
    points.map((_, index) => (index < points.length / 2 ? 0.5 : 8))
  )
  assert.ok(subgridSamplingTargets(SEA_LEVEL_SCENARIOS).length > 0)
  const sampledProviders = []
  globalThis.__seaLevelTerrainSampling = {
    sample(provider, cartographics) {
      sampledProviders.push(provider)
      return Promise.resolve(cartographics.map(() => ({ height: 0 })))
    }
  }
  const ellipsoid = new Cesium.EllipsoidTerrainProvider()
  const viewer = {
    terrainProvider: ellipsoid,
    isDestroyed: () => false,
    scene: {
      terrainProvider: ellipsoid,
      globe: { getHeight: () => undefined }
    }
  }
  const outcome = await ensureSeaLevelSamples(viewer)
  assert.equal(outcome, 'ready')
  assert.equal(seaSamplingStatus.value, 'ready')
  assert.deepEqual(sampledProviders, [])
  resetSeaLevelStore()
})

test('subgrid targets are reseeded even when the main grid is already cached', () => {
  const seedIndex = samplingSource.indexOf('await seedSubgridSamples(viewer, subgridTargets)')
  assert.ok(seedIndex !== -1, 'subgrid seeding must use the precomputed target list')
  const providerCheckIndex = samplingSource.indexOf(
    'viewer.terrainProvider !== terrainProvider',
    seedIndex
  )
  assert.ok(providerCheckIndex > seedIndex, 'provider must be revalidated after subgrid seeding')
  const readyIndex = samplingSource.indexOf("seaSamplingStatus.value = 'ready'", seedIndex)
  assert.ok(readyIndex > providerCheckIndex, 'ready status must come after the provider check')
  const earlyReady = samplingSource.indexOf("seaSamplingStatus.value = 'ready'")
  assert.ok(
    earlyReady < seedIndex &&
      samplingSource.includes(
        'if (mainComplete && subgridSamplingTargets(SEA_LEVEL_SCENARIOS).length === 0)'
      ),
    'the early ready path must require both complete main grid and empty subgrid targets'
  )
})

test('subgrid targets are recomputed after main-grid sampling writes heights', () => {
  const recordMatch =
    /recordSamples\(\s*points,\s*sampled\.map\(sample => sample\.height \?\? Number\.NaN\)\s*\)/.exec(
      samplingSource
    )
  assert.ok(recordMatch, 'main-grid samples must be recorded')
  const recordIndex = recordMatch.index
  const targetsIndex = samplingSource.indexOf(
    'const subgridTargets = subgridSamplingTargets(SEA_LEVEL_SCENARIOS)'
  )
  assert.ok(
    targetsIndex > recordIndex,
    'band cells need recorded heights before subgrid targets can be derived'
  )
  const seedIndex = samplingSource.indexOf('await seedSubgridSamples(viewer, subgridTargets)')
  assert.ok(seedIndex > targetsIndex, 'seeding must consume the refreshed target list')
})
