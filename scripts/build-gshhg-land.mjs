// 从 GSHHG 2.3.7 shapefile 裁剪中国东部陆地多边形，生成海平面淹没模拟用的高精度陆地掩膜。
// 用法: node scripts/build-gshhg-land.mjs <GSHHG_shorelines_{i|h}_L1.shp>
// 输入下载: https://github.com/GenericMappingTools/gshhg-gmt/releases/tag/2.3.7 (gshhg-shp-2.3.7.zip)
// 输出: resources/geo/gshhg-land-eastasia.geojson (WGS84, 每 ring 一个陆地 Polygon)
// 依据: Wessel & Smith (1996), GSHHG, LGPL — 许可声明见 resources/licenses/GSHHG-LGPL-2.3.7.txt
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const shpPath = process.argv[2]
if (!shpPath) {
  console.error('用法: node scripts/build-gshhg-land.mjs <GSHHG_shorelines_{i|h}_L1.shp>')
  process.exit(1)
}

// 与 src/renderer/src/thematic/seaLevelRise.ts 的 coastalZones 保持一致（外扩 2°）
const BBOX = { west: 110.7, east: 124.2, south: 19.9, north: 41.4 }
const DP_TOLERANCE = 0.005 // ≈550 m，远小于 0.1° 主格与 1/3 子格尺寸

const buffer = readFileSync(shpPath)
const rings = []

function parseShapefile(buffer) {
  let offset = 100 // 固定文件头
  while (offset < buffer.length) {
    const contentLengthWords = buffer.readInt32BE(offset + 4)
    const contentLength = contentLengthWords * 2
    const contentStart = offset + 8
    const shapeType = buffer.readInt32LE(contentStart)
    if (shapeType === 5 || shapeType === 15 || shapeType === 25) {
      const numParts = buffer.readInt32LE(contentStart + 36)
      const numPoints = buffer.readInt32LE(contentStart + 40)
      const partsOffset = contentStart + 44
      const pointsOffset = partsOffset + numParts * 4
      for (let part = 0; part < numParts; part += 1) {
        const start = buffer.readInt32LE(partsOffset + part * 4)
        const end =
          part + 1 < numParts
            ? buffer.readInt32LE(partsOffset + (part + 1) * 4)
            : numPoints
        const ring = []
        for (let point = start; point < end; point += 1) {
          const base = pointsOffset + point * 16
          ring.push([buffer.readDoubleLE(base), buffer.readDoubleLE(base + 8)])
        }
        if (ring.length >= 3) {
          rings.push(ring)
        }
      }
    }
    offset = contentStart + contentLength
  }
}

function ringBBox(ring) {
  let west = Infinity
  let east = -Infinity
  let south = Infinity
  let north = -Infinity
  for (const [lon, lat] of ring) {
    if (lon < west) west = lon
    if (lon > east) east = lon
    if (lat < south) south = lat
    if (lat > north) north = lat
  }
  return { west, east, south, north }
}

function bboxesIntersect(a, b) {
  return a.west <= b.east && a.east >= b.west && a.south <= b.north && a.north >= b.south
}

function perpendicularDistance(point, from, to) {
  const [px, py] = point
  const [fx, fy] = from
  const [tx, ty] = to
  const dx = tx - fx
  const dy = ty - fy
  const lengthSquared = dx * dx + dy * dy
  if (lengthSquared === 0) {
    return Math.hypot(px - fx, py - fy)
  }
  const t = Math.max(0, Math.min(1, ((px - fx) * dx + (py - fy) * dy) / lengthSquared))
  return Math.hypot(px - (fx + t * dx), py - (fy + t * dy))
}

function simplifyRing(ring, tolerance) {
  // 闭合环：折成首尾重复的 polyline 后做 Douglas–Peucker
  const closed = [...ring, ring[0]]
  const keep = new Array(closed.length).fill(false)
  keep[0] = true
  keep[closed.length - 1] = true
  const stack = [[0, closed.length - 1]]
  while (stack.length > 0) {
    const [first, last] = stack.pop()
    let maxDistance = -1
    let index = -1
    for (let i = first + 1; i < last; i += 1) {
      const distance = perpendicularDistance(closed[i], closed[first], closed[last])
      if (distance > maxDistance) {
        maxDistance = distance
        index = i
      }
    }
    if (maxDistance > tolerance && index > 0) {
      keep[index] = true
      stack.push([first, index], [index, last])
    }
  }
  const simplified = []
  for (let i = 0; i < closed.length - 1; i += 1) {
    if (keep[i]) simplified.push(closed[i])
  }
  return simplified.length >= 3 ? simplified : null
}

function pointInRing(lon, lat, ring) {
  let inside = false
  for (let i = 0, prev = ring.length - 1; i < ring.length; prev = i, i += 1) {
    const [currentLon, currentLat] = ring[i]
    const [previousLon, previousLat] = ring[prev]
    if (currentLat > lat === previousLat > lat) continue
    const crossingLon =
      ((previousLon - currentLon) * (lat - currentLat)) / (previousLat - currentLat) + currentLon
    if (lon < crossingLon) inside = !inside
  }
  return inside
}

parseShapefile(buffer)
console.log(`解析到 ${rings.length} 个 ring`)

const bboxRings = rings.filter(ring => bboxesIntersect(ringBBox(ring), BBOX))
console.log(`与目标 bbox 相交: ${bboxRings.length} 个`)

const kept = []
for (const ring of bboxRings) {
  const simplified = simplifyRing(ring, DP_TOLERANCE)
  if (!simplified) continue
  if (bboxesIntersect(ringBBox(simplified), BBOX)) {
    kept.push(simplified)
  }
}

const totalPoints = kept.reduce((sum, ring) => sum + ring.length, 0)
console.log(`保留 ${kept.length} 个 ring，共 ${totalPoints} 点`)

const features = kept.map(ring => ({
  type: 'Feature',
  properties: { name: 'land' },
  geometry: { type: 'Polygon', coordinates: [ring] }
}))
const document = {
  type: 'FeatureCollection',
  name: 'gshhg-land-eastasia',
  source: 'GSHHG 2.3.7 L1 (Wessel & Smith 1996), LGPL',
  bbox: [BBOX.west, BBOX.south, BBOX.east, BBOX.north],
  features
}

const checks = [
  ['长江口北支水道', 121.75, 31.72, false],
  ['长江口南港水道', 121.85, 31.35, false],
  ['长江口南支宝山段', 121.45, 31.4, false],
  ['崇明岛中心', 121.55, 31.62, true],
  ['长兴岛', 121.68, 31.38, true],
  ['横沙岛', 121.85, 31.32, true],
  ['上海中心城区', 121.47, 31.23, true],
  ['浦东机场', 121.8, 31.15, true],
  ['渤海湾海面', 118.5, 38.6, false],
  ['天津市区', 117.2, 39.12, true],
  ['珠江口伶仃洋', 113.72, 22.55, false],
  ['广州番禺', 113.38, 22.95, true],
  ['杭州湾', 121.15, 30.5, false],
  ['苏北近海', 120.8, 33.3, false],
  ['黄河三角洲近海', 119.1, 37.6, false],
  ['东营陆地', 118.7, 37.45, true]
]

let pass = 0
for (const [name, lon, lat, wantLand] of checks) {
  const isLand = kept.some(ring => pointInRing(lon, lat, ring))
  const ok = isLand === wantLand
  if (ok) pass += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} (${lon},${lat}) 期望${wantLand ? '陆' : '水'} 实际${isLand ? '陆' : '水'}`)
}
console.log(`验证 ${pass}/${checks.length} 通过`)

const outputPath = resolve(root, 'resources/geo/gshhg-land-eastasia.geojson')
writeFileSync(outputPath, JSON.stringify(document))
console.log(`已写入 ${outputPath} (${(JSON.stringify(document).length / 1024).toFixed(0)} KB)`)

if (pass < checks.length) {
  console.error('存在验证失败点：尝试更高分辨率（GSHHG_shorelines_h_L1.shp）后重新生成')
  process.exit(2)
}
