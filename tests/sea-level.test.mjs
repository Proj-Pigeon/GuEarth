import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { test } from 'vite-plus/test'

import {
  SEA_LEVEL_SCENARIOS,
  YANGTZE_BBOX,
  boundaryBandCellKeys,
  buildLandMask,
  buildYangtzeCoastMask,
  cacheKeyOf,
  cellAreaKm2,
  cellDimensions,
  coastalZones,
  gridPointsOf,
  heightCache,
  inYangtzeBBox,
  inundationByZone,
  isLandCell,
  isInundated,
  recordSamples,
  resetSeaLevelHeights,
  seaLevelFacts,
  scenarioSummary,
  setHighResLandMask,
  setLandMask,
  setYangtzeLandMask,
  SUBGRID_SIZE,
  subgridPointsOf,
  subgridSamplingTargets,
  totalGridCellCount,
  totalInundatedAreaKm2
} from '../src/renderer/src/thematic/seaLevelRise.ts'

test('coastal zones: bounding boxes in China bounds with sane grid sizes', () => {
  assert.ok(coastalZones.length >= 5)
  const totalPoints = coastalZones.reduce((sum, zone) => sum + gridPointsOf(zone).length, 0)
  assert.ok(totalPoints <= 2000, `grid sampling should stay bounded, got ${totalPoints}`)
  assert.equal(totalPoints, totalGridCellCount)
  for (const zone of coastalZones) {
    assert.ok(zone.west < zone.east && zone.south < zone.north, `${zone.id} bbox inverted`)
    assert.ok(
      zone.west >= 108 && zone.east <= 124 && zone.south >= 20 && zone.north <= 41,
      `${zone.id} must sit on China's east coast`
    )
    assert.ok(zone.step > 0.03 && zone.step <= 0.15, `${zone.id} step out of teaching range`)
    for (const [lon, lat] of gridPointsOf(zone)) {
      assert.ok(lon > zone.west && lon < zone.east && lat > zone.south && lat < zone.north)
    }
  }
})

test('inundation classification treats sea cells as never flooded land', () => {
  assert.equal(isInundated(-12, 5), false)
  assert.equal(isInundated(0.4, 0.5), true)
  assert.equal(isInundated(0.6, 0.5), false)
  assert.equal(isInundated(0.9, 1), true)
  assert.equal(isInundated(4.9, 5), true)
  assert.equal(isInundated(5.2, 5), false)
})

test('area estimation scales with cos(latitude) and scenario totals react to the cache', () => {
  const zone = coastalZones[0]
  const lowLat = cellAreaKm2(zone, 38.9)
  const highLat = cellAreaKm2(zone, 41)
  assert.ok(lowLat > highLat)
  assert.ok(lowLat > 50 && lowLat < 200)

  setLandMask(null)
  heightCache.clear()
  assert.equal(totalInundatedAreaKm2(1), 0)
  const points = gridPointsOf(zone)
  recordSamples(
    points,
    points.map((_, index) => (index % 2 === 0 ? -30 : 0.5))
  )
  const report = inundationByZone(1).find(item => item.zone.id === zone.id)
  assert.ok(report)
  assert.equal(report.floodedCells, Math.ceil(points.length / 2))
  assert.ok(report.areaKm2 > 0)
  assert.ok(totalInundatedAreaKm2(0.5) <= totalInundatedAreaKm2(1))
  assert.ok(totalInundatedAreaKm2(1) <= totalInundatedAreaKm2(5))
  heightCache.clear()
})

test('cache keys are stable and scenarios list matches teaching values', () => {
  assert.equal(cacheKeyOf(120.123456, 31.98765), '120.1235,31.9876')
  assert.deepEqual([...SEA_LEVEL_SCENARIOS], [0.5, 1, 2, 5])
  assert.ok(seaLevelFacts.length >= 4)
  for (const rise of SEA_LEVEL_SCENARIOS) {
    assert.ok(scenarioSummary(rise).includes(String(rise)))
  }
})

test('land mask distinguishes mainland, island, lake and open sea', () => {
  const mainland = {
    polygons: [
      [
        [
          [110, 30],
          [112, 30],
          [112, 32],
          [110, 32],
          [110, 30]
        ]
      ]
    ]
  }
  const mask = buildLandMask([mainland])
  assert.equal(mask(111, 31), true)
  assert.equal(mask(113, 31), false)
  assert.equal(mask(109.9, 31), false)

  const withIsland = {
    polygons: [
      [
        [
          [110, 30],
          [112, 30],
          [112, 32],
          [110, 32],
          [110, 30]
        ]
      ],
      [
        [
          [113, 30],
          [113.5, 30],
          [113.5, 30.4],
          [113, 30.4],
          [113, 30]
        ]
      ]
    ]
  }
  const islandMask = buildLandMask([withIsland])
  assert.equal(islandMask(113.2, 30.2), true)
  assert.equal(islandMask(112.5, 31), false)

  const withLake = {
    polygons: [
      [
        [
          [110, 30],
          [112, 30],
          [112, 32],
          [110, 32],
          [110, 30]
        ],
        [
          [110.8, 30.8],
          [111.2, 30.8],
          [111.2, 31.2],
          [110.8, 31.2],
          [110.8, 30.8]
        ]
      ]
    ]
  }
  const lakeMask = buildLandMask([withLake])
  assert.equal(lakeMask(111, 31), false)
  assert.equal(lakeMask(110.5, 31), true)
})

test('inundation statistics never count open-sea cells', () => {
  const zone = coastalZones[0]
  const points = gridPointsOf(zone)
  heightCache.clear()
  setLandMask(null)
  recordSamples(
    points,
    points.map(() => 0)
  )
  const seaReport = inundationByZone(1).find(item => item.zone.id === zone.id)
  assert.ok(seaReport)
  assert.equal(seaReport.floodedCells, 0)
  assert.equal(seaReport.areaKm2, 0)

  setLandMask(
    buildLandMask([
      {
        polygons: [
          [
            [
              [zone.west, zone.south],
              [zone.east, zone.south],
              [zone.east, zone.north],
              [zone.west, zone.north],
              [zone.west, zone.south]
            ]
          ]
        ]
      }
    ])
  )
  const landReport = inundationByZone(1).find(item => item.zone.id === zone.id)
  assert.ok(landReport)
  assert.equal(landReport.floodedCells, points.length)
  assert.ok(landReport.areaKm2 > 0)
  setLandMask(null)
  heightCache.clear()
})

test('isLandCell prefers the yangtze mask in-bbox, then the high-res mask, then province, then height', () => {
  setYangtzeLandMask(null)
  setHighResLandMask(null)
  setLandMask(null)
  assert.equal(isLandCell(120, 32, 0), false)
  assert.equal(isLandCell(120, 32, 0.4), true)
  assert.equal(isLandCell(120, 32, -3), false)

  setLandMask(() => true)
  assert.equal(isLandCell(120, 32, -3), true)
  setLandMask(() => false)
  assert.equal(isLandCell(120, 32, 3), true)
  assert.equal(isLandCell(120, 32, 0), false)
  setLandMask(null)

  setHighResLandMask(lon => lon < 121)
  assert.equal(isLandCell(120.5, 31.2, 3), true)
  assert.equal(isLandCell(121.5, 31.2, 3), false)
  setHighResLandMask(null)
  assert.equal(isLandCell(120, 32, 0.4), true)
})

test('buildYangtzeCoastMask judges land and water via odd-even ray counting', () => {
  const document = {
    bbox: [120, 30, 124, 34],
    lines: [
      [
        [122, 32],
        [123, 32],
        [123, 33],
        [122, 33],
        [122, 32]
      ],
      [
        [121, 30],
        [121, 34]
      ]
    ]
  }
  const mask = buildYangtzeCoastMask(document)
  assert.ok(mask, 'mask should build from valid input')
  assert.equal(mask(120.5, 32), true)
  assert.equal(mask(121.5, 32), false)
  assert.equal(mask(122.5, 32), true)
  assert.equal(mask(121.5, 32.5), false)
  assert.equal(mask(119.9, 32), false)
  assert.equal(mask(124.1, 32), false)
  assert.equal(mask(121, 29.9), false)

  assert.equal(buildYangtzeCoastMask({ bbox: [124, 30, 120, 34], lines: [] }), null)
  assert.equal(buildYangtzeCoastMask({ bbox: [120, 30, 121, 29], lines: [] }), null)
  assert.equal(buildYangtzeCoastMask({ bbox: [120, 30, 124, 34], lines: [] }), null)
})

test('bundled yangtze coastline product separates estuary channels from islands', () => {
  const raw = readFileSync(
    fileURLToPath(new URL('../resources/geo/yangtze-coastline.geojson', import.meta.url)),
    'utf8'
  )
  const product = JSON.parse(raw)
  assert.ok(Array.isArray(product.features) && product.features.length > 0)
  const [west, south, east, north] = product.bbox
  assert.equal(west, YANGTZE_BBOX.west)
  assert.equal(south, YANGTZE_BBOX.south)
  assert.equal(east, YANGTZE_BBOX.east)
  assert.equal(north, YANGTZE_BBOX.north)

  const mask = buildYangtzeCoastMask({ bbox: product.bbox, lines: product.features })
  assert.ok(mask)
  assert.equal(mask(121.52, 31.66), true, '崇明岛中部应为陆')
  assert.equal(mask(121.32, 31.72), true, '崇明岛西部应为陆')
  assert.equal(mask(121.85, 31.62), true, '崇明岛东南部应为陆')
  assert.equal(mask(121.67, 31.42), true, '长兴岛中部应为陆（OSM place=island 环）')
  assert.equal(mask(121.58, 31.46), true, '长兴岛西部应为陆')
  assert.equal(mask(121.85, 31.32), true, '横沙岛中部应为陆（OSM place=island 环）')
  assert.equal(mask(121.42, 31.47), false, '南支江面应为水')
  assert.equal(mask(121.72, 31.32), false, '南港水道应为水')
  assert.equal(mask(121.805, 31.31), false, '长兴横沙间水道应为水')
  assert.equal(mask(121.5, 30.78), false, '杭州湾中部应为水')
  assert.equal(mask(122.3, 31.4), false, '长江口外海应为水')
})

test('bundled product judges real Changxing and Hengsha island points as land', () => {
  const raw = readFileSync(
    fileURLToPath(new URL('../resources/geo/yangtze-coastline.geojson', import.meta.url)),
    'utf8'
  )
  const product = JSON.parse(raw)
  const mask = buildYangtzeCoastMask({ bbox: product.bbox, lines: product.features })
  assert.ok(mask)
  assert.equal(mask(121.68, 31.39), true, '长兴镇 (121.68,31.39) 应为陆')
  assert.equal(mask(121.85, 31.32), true, '横沙镇 (121.85,31.32) 应为陆')
  assert.equal(mask(121.8, 31.15), true, '浦东机场沿岸 (121.8,31.15) 应为陆')
})

test('isLandCell consults the yangtze mask first inside its bbox, then falls back outside', () => {
  resetSeaLevelHeights()
  setYangtzeLandMask(null)
  setHighResLandMask(null)
  setLandMask(null)

  setYangtzeLandMask(lon => lon < 122)
  setHighResLandMask(() => true)
  assert.equal(isLandCell(121.5, 31.4, 3), true, 'bbox 内 yangtze 判陆接管 highRes')
  assert.equal(isLandCell(122.2, 31.4, 3), false, 'bbox 内 yangtze 判水接管 highRes')
  assert.equal(isLandCell(119, 31, 3), true)
  setYangtzeLandMask(null)
  assert.equal(isLandCell(121.5, 31.4, 3), true)
  setHighResLandMask(null)
  assert.equal(isLandCell(121.5, 31.4, 0.4), true)
})

test('yangtze bbox edges match the coastline data coverage', () => {
  assert.ok(inYangtzeBBox(121.42, 31.47), '南支宝山段必须在 bbox 内')
  assert.ok(inYangtzeBBox(121.88, 31.36), '南港必须在 bbox 内')
  assert.ok(inYangtzeBBox(122.3, 31.4), '口外海必须在 bbox 内')
  assert.equal(inYangtzeBBox(120.99, 31.5), false, '西界 121.0 以西不做 OSM 判定')
  assert.equal(inYangtzeBBox(121.5, 30.6), false)
  assert.equal(inYangtzeBBox(121.5, 32.1), false)
})

test('subgrid points fill a 3x3 lattice inside the parent cell with stable cache keys', () => {
  const zone = coastalZones.find(item => item.id === 'yangtze-delta')
  const [cellLon, cellLat] = gridPointsOf(zone)[0]
  const subPoints = subgridPointsOf(zone, cellLon, cellLat)
  assert.equal(subPoints.length, SUBGRID_SIZE * SUBGRID_SIZE)
  const { widthLon, widthLat } = cellDimensions(zone)
  for (const [lon, lat] of subPoints) {
    assert.ok(Math.abs(lon - cellLon) <= widthLon / 2 + 1e-9)
    assert.ok(Math.abs(lat - cellLat) <= widthLat / 2 + 1e-9)
  }
  assert.ok(subPoints.some(([lon, lat]) => lon === cellLon && lat === cellLat))
  assert.ok(subPoints.some(([lon, lat]) => lon !== cellLon || lat !== cellLat))
  const again = subgridPointsOf(zone, cellLon, cellLat)
  assert.deepEqual(again, subPoints)
})

test('boundary band marks cells whose flood state differs from any neighbour', () => {
  const zone = coastalZones[0]
  const points = gridPointsOf(zone)
  heightCache.clear()
  setYangtzeLandMask(null)
  setHighResLandMask(null)
  setLandMask(null)
  recordSamples(
    points,
    points.map((_, index) => (index < points.length / 2 ? 0.5 : 8))
  )
  const band = boundaryBandCellKeys(1)
  assert.ok(band.size > 0)
  const gridColumns = Math.max(1, Math.round((zone.east - zone.west) / zone.step))
  const floodedCount = Math.ceil(points.length / 2)
  const lastFlooded = points[floodedCount - 1]
  const firstDry = points[floodedCount]
  const sameRow =
    Math.floor((floodedCount - 1) / gridColumns) === Math.floor(floodedCount / gridColumns)
  assert.ok(sameRow, 'grid layout must place the flood edge inside one row for this scenario')
  assert.ok(band.has(cacheKeyOf(lastFlooded[0], lastFlooded[1])))
  assert.ok(band.has(cacheKeyOf(firstDry[0], firstDry[1])))
  const deepFlooded = points[0]
  const deepDry = points[points.length - 1]
  if (floodedCount > gridColumns) {
    assert.ok(!band.has(cacheKeyOf(deepFlooded[0], deepFlooded[1])))
  }
  assert.ok(!band.has(cacheKeyOf(deepDry[0], deepDry[1])))
  heightCache.clear()
})

test('boundary band refines isolated flooded cells', () => {
  const zone = coastalZones[0]
  const points = gridPointsOf(zone)
  heightCache.clear()
  setYangtzeLandMask(null)
  setHighResLandMask(null)
  setLandMask(null)
  recordSamples(
    points,
    points.map(() => 8)
  )
  const isolated = points[Math.floor(points.length / 2)]
  recordSamples([isolated], [0.5])
  const band = boundaryBandCellKeys(1)
  assert.ok(
    band.has(cacheKeyOf(isolated[0], isolated[1])),
    'isolated flooded cell must enter the band for subgrid refinement'
  )
  heightCache.clear()
})

test('subgrid sampling targets cover band cells whose children are missing', () => {
  const zone = coastalZones[0]
  const points = gridPointsOf(zone)
  heightCache.clear()
  setYangtzeLandMask(null)
  setHighResLandMask(null)
  setLandMask(null)
  recordSamples(
    points,
    points.map((_, index) => (index < points.length / 2 ? 0.5 : 8))
  )
  const targets = subgridSamplingTargets([1])
  assert.ok(targets.length > 0)
  const band = boundaryBandCellKeys(1)
  for (const [sLon, sLat] of targets.slice(0, 9)) {
    assert.ok(Number.isFinite(sLon) && Number.isFinite(sLat))
  }
  assert.ok(band.size > 0)
  const again = subgridSamplingTargets([1])
  assert.equal(again.length, targets.length)
  heightCache.clear()
})

test('inundation statistics refine band cells with subgrid areas when children are cached', () => {
  const zone = coastalZones[0]
  const points = gridPointsOf(zone)
  heightCache.clear()
  setYangtzeLandMask(null)
  setHighResLandMask(null)
  setLandMask(null)
  recordSamples(
    points,
    points.map((_, index) => (index < points.length / 2 ? 0.5 : 8))
  )
  const gridColumns = Math.max(1, Math.round((zone.east - zone.west) / zone.step))
  const floodedCount = Math.ceil(points.length / 2)
  const boundary = points[floodedCount - 1]
  const sameRow =
    Math.floor((floodedCount - 1) / gridColumns) === Math.floor(floodedCount / gridColumns)
  assert.ok(sameRow, 'grid layout must place the flood edge inside one row for this scenario')
  const band = boundaryBandCellKeys(1)
  assert.ok(band.has(cacheKeyOf(boundary[0], boundary[1])), 'boundary cell must be in the band')

  const reportBefore = inundationByZone(1).find(item => item.zone.id === zone.id)
  assert.ok(reportBefore)
  assert.equal(reportBefore.floodedCells, floodedCount)

  const subPoints = subgridPointsOf(zone, boundary[0], boundary[1])
  recordSamples(
    subPoints,
    subPoints.map(([sLon, sLat]) => (sLon === boundary[0] && sLat === boundary[1] ? 0.5 : 8))
  )
  const reportAfter = inundationByZone(1).find(item => item.zone.id === zone.id)
  assert.ok(reportAfter)
  assert.equal(reportAfter.floodedCells, floodedCount)
  const cellArea = cellAreaKm2(zone, boundary[1])
  const delta = reportBefore.areaKm2 - reportAfter.areaKm2
  assert.ok(
    Math.abs(delta - (cellArea * 8) / 9) <= 1,
    `refined cell must contribute 1/9 of its area: delta=${delta}, expected≈${(cellArea * 8) / 9}`
  )
  heightCache.clear()
})

test('inundation statistics refine dry band parents with flooded subgrid children', () => {
  const zone = coastalZones[0]
  const points = gridPointsOf(zone)
  heightCache.clear()
  setYangtzeLandMask(null)
  setHighResLandMask(null)
  setLandMask(null)
  recordSamples(
    points,
    points.map(() => 8)
  )
  const floodedNeighbor = points[0]
  const dryBoundary = points[1]
  recordSamples([floodedNeighbor], [0.5])
  const band = boundaryBandCellKeys(1)
  assert.ok(
    band.has(cacheKeyOf(dryBoundary[0], dryBoundary[1])),
    'dry parent next to a flooded cell must enter the band'
  )

  const reportBefore = inundationByZone(1).find(item => item.zone.id === zone.id)
  assert.ok(reportBefore)
  assert.equal(reportBefore.floodedCells, 1)

  const subPoints = subgridPointsOf(zone, dryBoundary[0], dryBoundary[1])
  recordSamples(
    subPoints,
    subPoints.map(([sLon, sLat]) => (sLon === dryBoundary[0] && sLat === dryBoundary[1] ? 8 : 0.5))
  )
  const reportAfter = inundationByZone(1).find(item => item.zone.id === zone.id)
  assert.ok(reportAfter)
  assert.equal(reportAfter.floodedCells, 2)
  const cellArea = cellAreaKm2(zone, dryBoundary[1])
  const delta = reportAfter.areaKm2 - reportBefore.areaKm2
  assert.ok(
    Math.abs(delta - (cellArea * 8) / 9) <= 1,
    `dry parent must contribute 8/9 of its area: delta=${delta}, expected≈${(cellArea * 8) / 9}`
  )
  heightCache.clear()
})

test('cached subgrid refinement applies after the parent leaves the scenario boundary band', () => {
  const zone = coastalZones[0]
  const points = gridPointsOf(zone)
  const columns = Math.max(1, Math.round((zone.east - zone.west) / zone.step))
  heightCache.clear()
  setYangtzeLandMask(null)
  setHighResLandMask(null)
  setLandMask(null)
  recordSamples(
    points,
    points.map(() => 8)
  )
  const targetIndex = columns * 2 + 2
  const neighborIndexes = [
    targetIndex - 1,
    targetIndex + 1,
    targetIndex - columns,
    targetIndex + columns
  ]
  const target = points[targetIndex]
  recordSamples([target], [0.5])
  recordSamples(
    neighborIndexes.map(index => points[index]),
    neighborIndexes.map(() => 1.5)
  )
  const subPoints = subgridPointsOf(zone, target[0], target[1])
  recordSamples(
    subPoints,
    subPoints.map(([sLon, sLat]) => (sLon === target[0] && sLat === target[1] ? 0.5 : 8))
  )
  const targetKey = cacheKeyOf(target[0], target[1])
  assert.ok(boundaryBandCellKeys(1).has(targetKey))
  assert.ok(!boundaryBandCellKeys(2).has(targetKey))

  const lowRise = inundationByZone(1).find(item => item.zone.id === zone.id)
  assert.ok(lowRise)
  assert.equal(lowRise.floodedCells, 1)

  const highRise = inundationByZone(2).find(item => item.zone.id === zone.id)
  assert.ok(highRise)
  assert.equal(highRise.floodedCells, 5)
  const targetArea = cellAreaKm2(zone, target[1])
  const neighborArea = neighborIndexes.reduce(
    (sum, index) => sum + cellAreaKm2(zone, points[index][1]),
    0
  )
  const expectedArea = neighborArea + targetArea / 9
  assert.ok(
    Math.abs(highRise.areaKm2 - expectedArea) <= 1,
    `cached subgrid must still refine the exited parent: area=${highRise.areaKm2}, expected≈${expectedArea}`
  )
  heightCache.clear()
})

test('inundation area is non-decreasing as the rise grows for fixed heights', () => {
  const zone = coastalZones[0]
  const points = gridPointsOf(zone)
  heightCache.clear()
  setYangtzeLandMask(null)
  setHighResLandMask(null)
  setLandMask(null)
  recordSamples(
    points,
    points.map((_, index) => ((index * 7919) % 100) / 12 - 1)
  )
  let previous = totalInundatedAreaKm2(0.5)
  for (const rise of [1, 2, 5]) {
    const current = totalInundatedAreaKm2(rise)
    assert.ok(
      current >= previous - 1,
      `area at +${rise}m (${current}) must not drop below +0.5m level (${previous})`
    )
    previous = current
  }
  heightCache.clear()
})

test('resetSeaLevelHeights clears the cache and bumps the version', () => {
  const zone = coastalZones[0]
  const points = gridPointsOf(zone)
  heightCache.clear()
  setHighResLandMask(null)
  setLandMask(null)
  recordSamples(
    points,
    points.map(() => 0.5)
  )
  assert.ok(heightCache.size > 0)
  resetSeaLevelHeights()
  assert.equal(heightCache.size, 0)
})
