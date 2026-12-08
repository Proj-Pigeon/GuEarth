import assert from 'node:assert/strict'

import * as Cesium from 'cesium'
import { test } from 'vite-plus/test'

import {
  arcGisResolutionM,
  isPlausibleTerrainHeight,
  sampleTerrainHeights
} from '../src/renderer/src/composables/terrainSampling.ts'

const LERC_NO_DATA = -3.4027999387901484e38

test('terrain heights are bounded to physically plausible values', () => {
  assert.equal(isPlausibleTerrainHeight(8848.86), true)
  assert.equal(isPlausibleTerrainHeight(-430), true)
  assert.equal(isPlausibleTerrainHeight(0), true)
  assert.equal(isPlausibleTerrainHeight(-40_278.87), false)
  assert.equal(isPlausibleTerrainHeight(LERC_NO_DATA), false)
  assert.equal(isPlausibleTerrainHeight(Number.NaN), false)
  assert.equal(isPlausibleTerrainHeight(undefined), false)
})

test('ArcGIS sampling descends a level when the finest tile has no data', async () => {
  const provider = new Cesium.ArcGISTiledElevationTerrainProvider()
  const positions = [
    Cesium.Cartographic.fromDegrees(86.925, 27.988),
    Cesium.Cartographic.fromDegrees(89.3167, 42.6)
  ]
  const requestedLevels = []
  const sampleAtLevel = async (_provider, level, cartographics) => {
    requestedLevels.push(level)
    for (const cartographic of cartographics) {
      const longitude = Cesium.Math.toDegrees(cartographic.longitude)
      cartographic.height =
        level === 16 && longitude > 88 ? LERC_NO_DATA : longitude > 88 ? -154 : 8848.86
    }
  }

  const samples = await sampleTerrainHeights(provider, positions, { sampleAtLevel })

  assert.deepEqual(requestedLevels, [16, 14])
  assert.equal(samples[0].height, 8848.86)
  assert.equal(samples[0].tileLevel, 16)
  assert.equal(samples[0].source, 'arcgis-world-elevation-3d')
  assert.equal(samples[0].unit, '米（正高，ArcGIS WorldElevation3D）')
  assert.equal(samples[0].isApproximate, false)
  assert.equal(samples[1].height, -154)
  assert.equal(samples[1].tileLevel, 14)
  assert.equal(samples[1].isApproximate, false)
  assert.ok(samples[1].resolutionM > 0)
  assert.ok(samples[0].resolutionM < samples[1].resolutionM)
})

test('ArcGIS sampling respects the caller level cap for dense grids', async () => {
  const provider = new Cesium.ArcGISTiledElevationTerrainProvider()
  const requestedLevels = []
  const sampleAtLevel = async (_provider, level, cartographics) => {
    requestedLevels.push(level)
    for (const cartographic of cartographics) {
      cartographic.height = 12
    }
  }
  const samples = await sampleTerrainHeights(
    provider,
    [Cesium.Cartographic.fromDegrees(118.3, 38.85)],
    { maxLevel: 11, sampleAtLevel }
  )
  assert.deepEqual(requestedLevels, [10])
  assert.equal(samples[0].tileLevel, 10)
  assert.equal(samples[0].isApproximate, true)
})

test('unavailable terrain falls back to a validated loaded-tile height', async () => {
  const provider = new Cesium.ArcGISTiledElevationTerrainProvider()
  const sampleAtLevel = async (_provider, _level, cartographics) => {
    for (const cartographic of cartographics) {
      cartographic.height = undefined
    }
  }
  const samples = await sampleTerrainHeights(provider, [Cesium.Cartographic.fromDegrees(0, 0)], {
    sampleAtLevel,
    loadedHeight: () => -40_278.87
  })
  assert.equal(samples[0].height, null)
  assert.equal(samples[0].source, 'arcgis-world-elevation-3d')
  assert.equal(samples[0].isApproximate, true)

  const fallbackSamples = await sampleTerrainHeights(
    provider,
    [Cesium.Cartographic.fromDegrees(0, 0)],
    {
      sampleAtLevel,
      loadedHeight: () => 18.5
    }
  )
  assert.equal(fallbackSamples[0].height, 18.5)
  assert.equal(fallbackSamples[0].source, 'loaded-tiles')
  assert.equal(fallbackSamples[0].isApproximate, true)
})

test('ellipsoid terrain reports an explicit zero-height sample', async () => {
  const samples = await sampleTerrainHeights(new Cesium.EllipsoidTerrainProvider(), [
    Cesium.Cartographic.fromDegrees(0, 0)
  ])
  assert.equal(samples[0].height, 0)
  assert.equal(samples[0].source, 'ellipsoid')
  assert.equal(samples[0].isApproximate, true)
  assert.equal(samples[0].unit, '米（WGS-84 椭球高）')
})

test('a throwing loadedHeight fallback degrades to null instead of rejecting', async () => {
  const provider = new Cesium.ArcGISTiledElevationTerrainProvider()
  const sampleAtLevel = async (_provider, _level, cartographics) => {
    for (const cartographic of cartographics) {
      cartographic.height = undefined
    }
  }
  const samples = await sampleTerrainHeights(provider, [Cesium.Cartographic.fromDegrees(0, 0)], {
    sampleAtLevel,
    loadedHeight: () => {
      throw new Error('rendered globe unavailable')
    }
  })
  assert.equal(samples[0].height, null)
  assert.equal(samples[0].source, 'arcgis-world-elevation-3d')
})

test('positions the provider never assigns fall through instead of reporting a silent zero', async () => {
  const provider = new Cesium.ArcGISTiledElevationTerrainProvider()
  const samples = await sampleTerrainHeights(provider, [Cesium.Cartographic.fromDegrees(0, 89)], {
    sampleAtLevel: async () => {},
    loadedHeight: () => 123.4
  })
  assert.equal(samples[0].height, 123.4)
  assert.equal(samples[0].source, 'loaded-tiles')
})

test('most-detailed successes are not flagged approximate', async () => {
  const samples = await sampleTerrainHeights({}, [Cesium.Cartographic.fromDegrees(0, 0)], {
    sampleMostDetailed: async (_provider, cartographics) => {
      for (const cartographic of cartographics) {
        cartographic.height = 8848.86
      }
    }
  })
  assert.equal(samples[0].height, 8848.86)
  assert.equal(samples[0].source, 'other-provider')
  assert.equal(samples[0].isApproximate, false)
})

test('ArcGIS ground resolution shrinks with level and latitude', () => {
  assert.ok(arcGisResolutionM(16, 28) < arcGisResolutionM(14, 28))
  assert.ok(arcGisResolutionM(14, 60) < arcGisResolutionM(14, 0))
})
