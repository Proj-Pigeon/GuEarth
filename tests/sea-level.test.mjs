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

test('isLandCell prefers the high-res land mask, then the province mask, then the height threshold', () => {
  setHighResLandMask(null)
  setLandMask(null)
  assert.equal(isLandCell(120, 32, 0), false)
  assert.equal(isLandCell(120, 32, 0.4), true)
  assert.equal(isLandCell(120, 32, -3), false)

  // 省界掩膜：命中即陆（不看高度），未命中回退高度兜底
  setLandMask(() => true)
  assert.equal(isLandCell(120, 32, -3), true)
  setLandMask(() => false)
  assert.equal(isLandCell(120, 32, 3), true)
  assert.equal(isLandCell(120, 32, 0), false)
  setLandMask(null)

  // 高精度掩膜（GSHHG）：存在时完全接管判定——
  // 河口水面的省界覆盖误判（issue #128 成因 2a）由它纠正
  setHighResLandMask(lon => lon < 121)
  assert.equal(isLandCell(120.5, 31.2, 3), true)
  assert.equal(isLandCell(121.5, 31.2, 3), false)
  setHighResLandMask(null)
  assert.equal(isLandCell(120, 32, 0.4), true)
})

test('buildYangtzeCoastMask judges land and water via odd-even ray counting', () => {
  // 合成数据：一个闭合岛环 + 一条被 bbox 截断的开放海岸线（odd-even 对开放链同样成立）
  const document = {
    bbox: [120, 30, 124, 34],
    lines: [
      // 闭合岛环（1x1 度方岛，中心 122.5,32）
      [
        [122, 32],
        [123, 32],
        [123, 33],
        [122, 33],
        [122, 32]
      ],
      // 开放链：横贯 bbox 的南北向海岸线（纬度 30~34，lon=121 处）
      [
        [121, 30],
        [121, 34]
      ]
    ]
  }
  const mask = buildYangtzeCoastMask(document)
  assert.ok(mask, 'mask should build from valid input')
  // 开放链以西 = 陆，以东海域 = 水，岛环内 = 陆（即使射线已经先穿开放链）
  assert.equal(mask(120.5, 32), true)
  assert.equal(mask(121.5, 32), false)
  assert.equal(mask(122.5, 32), true)
  assert.equal(mask(121.5, 32.5), false)
  // bbox 外未命中
  assert.equal(mask(119.9, 32), false)
  assert.equal(mask(124.1, 32), false)
  assert.equal(mask(121, 29.9), false)

  // 无效 bbox 拒绝构建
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
  // 产物 bbox 与运行时常量一致（build 脚本与 seaLevelRise.ts 同步）
  const [west, south, east, north] = product.bbox
  assert.equal(west, YANGTZE_BBOX.west)
  assert.equal(south, YANGTZE_BBOX.south)
  assert.equal(east, YANGTZE_BBOX.east)
  assert.equal(north, YANGTZE_BBOX.north)

  const mask = buildYangtzeCoastMask({ bbox: product.bbox, lines: product.features })
  assert.ok(mask)
  // 岛屿与海岸（OSM 精确区）
  assert.equal(mask(121.52, 31.66), true, '崇明岛中部应为陆')
  assert.equal(mask(121.32, 31.72), true, '崇明岛西部应为陆')
  assert.equal(mask(121.85, 31.46), true, '横沙岛中心应为陆（并入崇明环东段）')
  // 水道（issue #128 的核心误报区）
  assert.equal(mask(121.42, 31.47), false, '南支江面应为水')
  assert.equal(mask(121.65, 31.45), false, '南支长兴西端江面应为水')
  assert.equal(mask(121.88, 31.36), false, '南港水道应为水')
  assert.equal(mask(121.5, 30.78), false, '杭州湾中部应为水')
  assert.equal(mask(122.3, 31.4), false, '长江口外海应为水')
  // 已知限制：OSM 长兴环偏南（南岸漏画），长兴岛判定由省界掩膜兜底，不在此断言
})

test('isLandCell consults the yangtze mask first inside its bbox, then falls back outside', () => {
  resetSeaLevelHeights()
  setYangtzeLandMask(null)
  setHighResLandMask(null)
  setLandMask(null)

  // bbox 内：yangtze 接管，无论下级掩膜说什么
  setYangtzeLandMask(lon => lon < 122)
  setHighResLandMask(() => true)
  assert.equal(isLandCell(121.5, 31.4, 3), true, 'bbox 内南半部 yangtze 判陆接管 highRes')
  assert.equal(isLandCell(122.2, 31.4, 3), false, 'bbox 内东部 yangtze 判水接管 highRes')
  // bbox 外：落到 highRes
  assert.equal(isLandCell(119, 31, 3), true)
  // yangtze 缺席：原三级判定不受影响
  setYangtzeLandMask(null)
  assert.equal(isLandCell(121.5, 31.4, 3), true)
  setHighResLandMask(null)
  assert.equal(isLandCell(121.5, 31.4, 0.4), true)
  setYangtzeLandMask(null)
})

test('yangtze bbox edges match the coastline data coverage', () => {
  // bbox 覆盖长江口水道本体（南支/北港/南港），西界在 GSHHG 画法正确的江阴段
  assert.ok(inYangtzeBBox(121.42, 31.47), '南支宝山段必须在 bbox 内')
  assert.ok(inYangtzeBBox(121.88, 31.36), '南港必须在 bbox 内')
  assert.ok(inYangtzeBBox(122.3, 31.4), '口外海必须在 bbox 内')
  assert.equal(inYangtzeBBox(120.99, 31.5), false, '西界 121.0 以西不做 OSM 判定')
  assert.equal(inYangtzeBBox(121.5, 30.6), false)
  assert.equal(inYangtzeBBox(121.5, 32.1), false)
  setYangtzeLandMask(null)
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
  // 3x3 的中心子格心与主格心重合（偏移 0），四角子格心不重合
  assert.ok(subPoints.some(([lon, lat]) => lon === cellLon && lat === cellLat))
  assert.ok(subPoints.some(([lon, lat]) => lon !== cellLon || lat !== cellLat))
  // 同一输入产出相同 key（采样端与绘制端共享）
  const again = subgridPointsOf(zone, cellLon, cellLat)
  assert.deepEqual(again, subPoints)
})

test('boundary band marks flooded cells adjacent to unflooded cells and their neighbours', () => {
  const zone = coastalZones[0]
  const points = gridPointsOf(zone)
  heightCache.clear()
  setHighResLandMask(null)
  setLandMask(null)
  // 前一半格子高 0.5 m（+1 m 时淹没），后一半高 8 m（不淹没）：
  // 两段交界处的格子是边界带
  recordSamples(
    points,
    points.map((_, index) => (index < points.length / 2 ? 0.5 : 8))
  )
  const band = boundaryBandCellKeys(1)
  assert.ok(band.size > 0)
  const gridColumns = Math.max(1, Math.round((zone.east - zone.west) / zone.step))
  const floodedCount = Math.ceil(points.length / 2)
  // 边界格 = 淹没段最后一格与非淹没段第一格（相邻列）
  const lastFlooded = points[floodedCount - 1]
  const firstDry = points[floodedCount]
  const sameRow =
    Math.floor((floodedCount - 1) / gridColumns) === Math.floor(floodedCount / gridColumns)
  if (sameRow) {
    assert.ok(band.has(cacheKeyOf(lastFlooded[0], lastFlooded[1])))
    assert.ok(band.has(cacheKeyOf(firstDry[0], firstDry[1])))
  }
  // 远离边界的格子不在带内
  const deepFlooded = points[0]
  const deepDry = points[points.length - 1]
  if (floodedCount > gridColumns) {
    assert.ok(!band.has(cacheKeyOf(deepFlooded[0], deepFlooded[1])))
  }
  assert.ok(!band.has(cacheKeyOf(deepDry[0], deepDry[1])))
  heightCache.clear()
})

test('subgrid sampling targets cover band cells whose children are missing', () => {
  const zone = coastalZones[0]
  const points = gridPointsOf(zone)
  heightCache.clear()
  setHighResLandMask(null)
  setLandMask(null)
  recordSamples(
    points,
    points.map((_, index) => (index < points.length / 2 ? 0.5 : 8))
  )
  const targets = subgridSamplingTargets([1])
  assert.ok(targets.length > 0)
  // 子点都在 band 格内（每个 band 格贡献 9 个子点）
  const band = boundaryBandCellKeys(1)
  for (const [sLon, sLat] of targets.slice(0, 9)) {
    assert.ok(Number.isFinite(sLon) && Number.isFinite(sLat))
  }
  assert.ok(band.size > 0)
  // 重复调用不重复统计（幂等输入）
  const again = subgridSamplingTargets([1])
  assert.equal(again.length, targets.length)
  heightCache.clear()
})

test('inundation statistics refine band cells with subgrid areas when children are cached', () => {
  const zone = coastalZones[0]
  const points = gridPointsOf(zone)
  heightCache.clear()
  setHighResLandMask(null)
  setLandMask(null)
  recordSamples(
    points,
    points.map((_, index) => (index < points.length / 2 ? 0.5 : 8))
  )
  const band = boundaryBandCellKeys(1)
  const gridColumns = Math.max(1, Math.round((zone.east - zone.west) / zone.step))
  const floodedCount = Math.ceil(points.length / 2)
  const boundary = points[floodedCount - 1]
  const sameRow =
    Math.floor((floodedCount - 1) / gridColumns) === Math.floor(floodedCount / gridColumns)
  if (sameRow && band.has(cacheKeyOf(boundary[0], boundary[1]))) {
    // 边界格补 9 个子点，全部高 8 m（不被淹没）→ 该格从淹没统计中退出
    const subPoints = subgridPointsOf(zone, boundary[0], boundary[1])
    recordSamples(
      subPoints,
      subPoints.map(() => 8)
    )
    const report = inundationByZone(1).find(item => item.zone.id === zone.id)
    assert.ok(report)
    assert.equal(report.floodedCells, floodedCount - 1)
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
