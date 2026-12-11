import assert from 'node:assert/strict'

import * as Cesium from 'cesium'
import { test } from 'vite-plus/test'

import {
  arcGisResolutionM,
  arcGisSampleLevels,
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
  assert.deepEqual(requestedLevels, [11])
  assert.equal(samples[0].tileLevel, 11)
  assert.equal(samples[0].isApproximate, true)
})

test('the ArcGIS level ladder starts at the requested cap and always reaches level zero', () => {
  assert.deepEqual(arcGisSampleLevels(16), [16, 14, 12, 10, 8, 6, 4, 2, 0])
  assert.deepEqual(arcGisSampleLevels(13), [13, 11, 9, 7, 5, 3, 1, 0])
  assert.deepEqual(arcGisSampleLevels(1), [1, 0])
  assert.deepEqual(arcGisSampleLevels(0), [0])
  assert.deepEqual(arcGisSampleLevels(30), [16, 14, 12, 10, 8, 6, 4, 2, 0])
  assert.deepEqual(arcGisSampleLevels(Number.NaN), [16, 14, 12, 10, 8, 6, 4, 2, 0])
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

function cesiumTerrainLike(maximumLevel) {
  const provider = Object.create(Cesium.CesiumTerrainProvider.prototype)
  provider._availability = { computeMaximumLevelAtPosition: () => maximumLevel }
  return provider
}

function resolveAt(detail) {
  return async (_provider, cartographics) => {
    for (const cartographic of cartographics) {
      cartographic.height = detail
    }
  }
}

test('Cesium World Terrain reports the availability level it sampled at', async () => {
  const samples = await sampleTerrainHeights(
    cesiumTerrainLike(13),
    [Cesium.Cartographic.fromDegrees(86.925, 27.988)],
    { sampleMostDetailed: resolveAt(8848.86) }
  )
  assert.equal(samples[0].source, 'cesium-world-terrain')
  assert.equal(samples[0].tileLevel, 13)
  assert.equal(samples[0].isApproximate, false)
  assert.equal(samples[0].resolutionM, undefined)
})

test('a shallow Cesium availability level is flagged approximate', async () => {
  const samples = await sampleTerrainHeights(
    cesiumTerrainLike(7),
    [Cesium.Cartographic.fromDegrees(86.925, 27.988)],
    { sampleMostDetailed: resolveAt(3120) }
  )
  assert.equal(samples[0].tileLevel, 7)
  assert.equal(samples[0].isApproximate, true)
})

test('unknown providers keep an unknown level instead of trusting availability', async () => {
  const samples = await sampleTerrainHeights(
    { availability: { computeMaximumLevelAtPosition: () => 2 } },
    [Cesium.Cartographic.fromDegrees(0, 0)],
    { sampleMostDetailed: resolveAt(8848.86) }
  )
  assert.equal(samples[0].source, 'other-provider')
  assert.equal(samples[0].tileLevel, undefined)
  assert.equal(samples[0].isApproximate, false)
})

test('ArcGIS ground resolution shrinks with level and latitude', () => {
  assert.ok(arcGisResolutionM(16, 28) < arcGisResolutionM(14, 28))
  assert.ok(arcGisResolutionM(14, 60) < arcGisResolutionM(14, 0))
})

test('an exhausted budget stops the ladder and keeps the heights already sampled', async () => {
  const provider = new Cesium.ArcGISTiledElevationTerrainProvider()
  const requestedLevels = []
  const sampleAtLevel = async (_provider, level, cartographics) => {
    requestedLevels.push(level)
    if (level === 16) {
      cartographics[0].height = 8848.86
      return
    }
    return new Promise(() => {})
  }
  const samples = await sampleTerrainHeights(
    provider,
    [Cesium.Cartographic.fromDegrees(86.925, 27.988), Cesium.Cartographic.fromDegrees(12, 5)],
    { deadlineMs: 60, sampleAtLevel, loadedHeight: () => 42.5 }
  )
  assert.deepEqual(requestedLevels, [16, 14])
  assert.equal(samples[0].height, 8848.86)
  assert.equal(samples[0].tileLevel, 16)
  assert.equal(samples[0].source, 'arcgis-world-elevation-3d')
  assert.equal(samples[0].isApproximate, false)
  assert.equal(samples[1].height, 42.5)
  assert.equal(samples[1].source, 'loaded-tiles')
  assert.equal(samples[1].isApproximate, true)
})

test('a stalled most-detailed call still reports the loaded-tile fallback', async () => {
  const requestedLevels = []
  const samples = await sampleTerrainHeights(
    cesiumTerrainLike(13),
    [Cesium.Cartographic.fromDegrees(86.925, 27.988)],
    {
      deadlineMs: 60,
      sampleMostDetailed: () => new Promise(() => {}),
      sampleAtLevel: async (_provider, level, cartographics) => {
        requestedLevels.push(level)
        for (const cartographic of cartographics) {
          cartographic.height = 3120
        }
      },
      loadedHeight: () => 96
    }
  )
  assert.deepEqual(requestedLevels, [])
  assert.equal(samples[0].height, 96)
  assert.equal(samples[0].source, 'loaded-tiles')
  assert.equal(samples[0].isApproximate, true)
})

test('a slow level call keeps descending while the budget allows it', async () => {
  const provider = new Cesium.ArcGISTiledElevationTerrainProvider()
  const requestedLevels = []
  const sampleAtLevel = async (_provider, level, cartographics) => {
    requestedLevels.push(level)
    if (level > 10) {
      await new Promise(resolve => {
        setTimeout(resolve, 15)
      })
    }
    for (const cartographic of cartographics) {
      cartographic.height = level > 10 ? LERC_NO_DATA : 210
    }
  }
  const samples = await sampleTerrainHeights(
    provider,
    [Cesium.Cartographic.fromDegrees(89.3167, 42.6)],
    { maxLevel: 14, deadlineMs: 600, sampleAtLevel }
  )
  assert.deepEqual(requestedLevels, [14, 12, 10])
  assert.equal(samples[0].height, 210)
  assert.equal(samples[0].tileLevel, 10)
  assert.equal(samples[0].isApproximate, true)
})

test('a stalled level batch keeps the heights its tiles already wrote', async () => {
  const provider = new Cesium.ArcGISTiledElevationTerrainProvider()
  const sampleAtLevel = async (_provider, _level, cartographics) => {
    const first = cartographics.at(0)
    if (first) {
      first.height = 123.4
    }
    return new Promise(() => {})
  }
  const samples = await sampleTerrainHeights(
    provider,
    [Cesium.Cartographic.fromDegrees(86.925, 27.988), Cesium.Cartographic.fromDegrees(12, 5)],
    { deadlineMs: 80, sampleAtLevel, loadedHeight: () => 42.5 }
  )
  assert.equal(samples[0].height, 123.4)
  assert.equal(samples[0].tileLevel, 16)
  assert.equal(samples[0].source, 'arcgis-world-elevation-3d')
  assert.equal(samples[0].isApproximate, false)
  assert.equal(samples[1].height, 42.5)
  assert.equal(samples[1].source, 'loaded-tiles')
})

test('a timed-out most-detailed batch keeps partial heights as approximate', async () => {
  const samples = await sampleTerrainHeights(
    cesiumTerrainLike(13),
    [Cesium.Cartographic.fromDegrees(86.925, 27.988), Cesium.Cartographic.fromDegrees(20, 10)],
    {
      deadlineMs: 80,
      sampleMostDetailed: async (_provider, cartographics) => {
        const first = cartographics.at(0)
        if (first) {
          first.height = 8848.86
        }
        return new Promise(() => {})
      },
      loadedHeight: () => 11
    }
  )
  assert.equal(samples[0].height, 8848.86)
  assert.equal(samples[0].tileLevel, undefined)
  assert.equal(samples[0].isApproximate, true)
  assert.equal(samples[1].height, 11)
  assert.equal(samples[1].source, 'loaded-tiles')
})

test('a zero deadline starts no batches at all', async () => {
  const requestedLevels = []
  const samples = await sampleTerrainHeights(
    new Cesium.ArcGISTiledElevationTerrainProvider(),
    [Cesium.Cartographic.fromDegrees(0, 0)],
    {
      deadlineMs: 0,
      sampleAtLevel: async (_provider, level, cartographics) => {
        requestedLevels.push(level)
        for (const cartographic of cartographics) {
          cartographic.height = 8848.86
        }
      },
      loadedHeight: () => 5.5
    }
  )
  assert.deepEqual(requestedLevels, [])
  assert.equal(samples[0].height, 5.5)
  assert.equal(samples[0].source, 'loaded-tiles')
})

test('a batch resolving after the deadline does not start the next one', async () => {
  const requestedLevels = []
  const samples = await sampleTerrainHeights(
    new Cesium.ArcGISTiledElevationTerrainProvider(),
    [Cesium.Cartographic.fromDegrees(86.925, 27.988)],
    {
      deadlineMs: 60,
      sampleAtLevel: async (_provider, level, cartographics) => {
        requestedLevels.push(level)
        if (level === 16) {
          await new Promise(resolve => {
            setTimeout(resolve, 120)
          })
          for (const cartographic of cartographics) {
            cartographic.height = 8848.86
          }
          return
        }
        return new Promise(() => {})
      },
      loadedHeight: () => 9.9
    }
  )
  assert.deepEqual(requestedLevels, [16])
  assert.equal(samples[0].height, 9.9)
  assert.equal(samples[0].source, 'loaded-tiles')
})

test('a synchronously throwing sampler leaves no orphaned budget timer', async () => {
  const unhandled = []
  const onUnhandled = reason => {
    unhandled.push(reason)
  }
  process.on('unhandledRejection', onUnhandled)
  try {
    const samples = await sampleTerrainHeights(
      new Cesium.ArcGISTiledElevationTerrainProvider(),
      [Cesium.Cartographic.fromDegrees(0, 0)],
      {
        deadlineMs: 300,
        sampleAtLevel: () => {
          throw new Error('sync fail')
        },
        loadedHeight: () => 3.3
      }
    )
    assert.equal(samples[0].height, 3.3)
    assert.equal(samples[0].source, 'loaded-tiles')
    await new Promise(resolve => {
      setTimeout(resolve, 350)
    })
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})
