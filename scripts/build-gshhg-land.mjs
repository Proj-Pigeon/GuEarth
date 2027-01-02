import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const shpPath = process.argv[2]
if (!shpPath) {
  console.error('usage: node scripts/build-gshhg-land.mjs <GSHHG_shorelines_{i|h}_L1.shp>')
  console.error('see docs/sea-level-land-masks.md for the download source')
  process.exit(1)
}

const BBOX = { west: 110.7, east: 124.2, south: 19.9, north: 41.4 }
const DP_TOLERANCE = 0.005

const buffer = readFileSync(shpPath)
const rings = []

function parseShapefile(buffer) {
  let offset = 100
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
          part + 1 < numParts ? buffer.readInt32LE(partsOffset + (part + 1) * 4) : numPoints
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
    if (lon < west) {
      west = lon
    }
    if (lon > east) {
      east = lon
    }
    if (lat < south) {
      south = lat
    }
    if (lat > north) {
      north = lat
    }
  }
  return { west, east, south, north }
}

function bboxesIntersect(a, b) {
  return a.west <= b.east && a.east >= b.west && a.south <= b.north && a.north >= b.south
}

function lonAt(edgeLon, from, to) {
  const span = to[0] - from[0]
  const t = span === 0 ? 0 : (edgeLon - from[0]) / span
  return [edgeLon, from[1] + t * (to[1] - from[1])]
}

function latAt(edgeLat, from, to) {
  const span = to[1] - from[1]
  const t = span === 0 ? 0 : (edgeLat - from[1]) / span
  return [from[0] + t * (to[0] - from[0]), edgeLat]
}

function clipRingToBBox(ring, bbox) {
  const edges = [
    { inside: point => point[0] <= bbox.east, crossing: (a, b) => lonAt(bbox.east, a, b) },
    { inside: point => point[0] >= bbox.west, crossing: (a, b) => lonAt(bbox.west, a, b) },
    { inside: point => point[1] <= bbox.north, crossing: (a, b) => latAt(bbox.north, a, b) },
    { inside: point => point[1] >= bbox.south, crossing: (a, b) => latAt(bbox.south, a, b) }
  ]
  let points = ring
  for (const edge of edges) {
    const clipped = []
    for (let i = 0, prev = points.length - 1; i < points.length; prev = i, i += 1) {
      const current = points[i]
      const previous = points[prev]
      const currentInside = edge.inside(current)
      const previousInside = edge.inside(previous)
      if (currentInside !== previousInside) {
        clipped.push(edge.crossing(previous, current))
      }
      if (currentInside) {
        clipped.push(current)
      }
    }
    points = clipped
    if (points.length === 0) {
      return null
    }
  }
  return points.length >= 3 ? points : null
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
  const closed = [...ring, ring[0]]
  const keep = closed.map(() => false)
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
    if (keep[i]) {
      simplified.push(closed[i])
    }
  }
  return simplified.length >= 3 ? simplified : null
}

function pointInRing(lon, lat, ring) {
  let inside = false
  for (let i = 0, prev = ring.length - 1; i < ring.length; prev = i, i += 1) {
    const [currentLon, currentLat] = ring[i]
    const [previousLon, previousLat] = ring[prev]
    if (currentLat > lat === previousLat > lat) {
      continue
    }
    const crossingLon =
      ((previousLon - currentLon) * (lat - currentLat)) / (previousLat - currentLat) + currentLon
    if (lon < crossingLon) {
      inside = !inside
    }
  }
  return inside
}

parseShapefile(buffer)
console.log(`parsed ${rings.length} rings`)

const bboxRings = rings.filter(ring => bboxesIntersect(ringBBox(ring), BBOX))
console.log(`intersecting target bbox: ${bboxRings.length}`)

const kept = []
for (const ring of bboxRings) {
  const clipped = clipRingToBBox(ring, BBOX)
  if (!clipped) {
    continue
  }
  const simplified = simplifyRing(clipped, DP_TOLERANCE)
  if (simplified && bboxesIntersect(ringBBox(simplified), BBOX)) {
    kept.push(simplified)
  }
}

const totalPoints = kept.reduce((sum, ring) => sum + ring.length, 0)
console.log(`kept ${kept.length} rings, ${totalPoints} points`)

const ownedChecks = [
  ['上海中心城区', 121.47, 31.23, true],
  ['崇明岛中心', 121.55, 31.62, true],
  ['横沙岛', 121.85, 31.32, true],
  ['渤海湾海面', 118.5, 38.6, false],
  ['天津市区', 117.2, 39.12, true],
  ['珠江口伶仃洋', 113.72, 22.55, false],
  ['广州番禺', 113.38, 22.95, true],
  ['杭州湾', 121.15, 30.5, false],
  ['苏北近海', 120.8, 33.3, false],
  ['黄河三角洲近海', 119.1, 37.6, false],
  ['东营陆地', 118.7, 37.45, true]
]

const delegatedChecks = [
  ['浦东机场', 121.8, 31.15, true],
  ['长江口南支宝山段', 121.42, 31.47, false],
  ['长江口南港水道', 121.72, 31.32, false],
  ['长兴横沙间水道', 121.805, 31.31, false],
  ['长兴岛', 121.68, 31.39, true]
]

let ownedFailures = 0
for (const [name, lon, lat, wantLand] of ownedChecks) {
  const isLand = kept.some(ring => pointInRing(lon, lat, ring))
  const ok = isLand === wantLand
  if (!ok) {
    ownedFailures += 1
  }
  console.log(
    `${ok ? 'PASS' : 'FAIL'} ${name} (${lon},${lat}) 期望${wantLand ? '陆' : '水'} 实际${isLand ? '陆' : '水'}`
  )
}
for (const [name, lon, lat, wantLand] of delegatedChecks) {
  const isLand = kept.some(ring => pointInRing(lon, lat, ring))
  console.log(
    `INFO ${name} (${lon},${lat}) 期望${wantLand ? '陆' : '水'} 实际${isLand ? '陆' : '水'} — 由 yangtze coastline 产物接管`
  )
}

if (ownedFailures > 0) {
  console.error(`${ownedFailures} owned validation points failed; product not written`)
  process.exit(1)
}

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

const outputPath = resolve(root, 'resources/geo/gshhg-land-eastasia.geojson')
writeFileSync(outputPath, JSON.stringify(document))
console.log(`验证通过: ${ownedChecks.length}/${ownedChecks.length}，已写入 ${outputPath}`)
