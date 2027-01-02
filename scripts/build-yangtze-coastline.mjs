import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const coastlinePath = process.argv[2]
const islandsPath = process.argv[3]
if (!coastlinePath || !islandsPath) {
  console.error(
    'usage: node scripts/build-yangtze-coastline.mjs <overpass-coastline.json> <overpass-island-relations.json>'
  )
  console.error('see docs/sea-level-land-masks.md for how to obtain both inputs')
  process.exit(1)
}

const BBOX = { west: 121.0, east: 122.3, south: 30.7, north: 31.95 }
const ISLAND_RELATION_NAMES = new Set(['崇明岛', '长兴岛', '横沙岛'])

function keyOfPoint(point) {
  return `${point[0].toFixed(7)},${point[1].toFixed(7)}`
}

function isClosed(chain) {
  return chain.length >= 4 && keyOfPoint(chain[0]) === keyOfPoint(chain[chain.length - 1])
}

function bboxesIntersect(a, b) {
  return a.west <= b.east && a.east >= b.west && a.south <= b.north && a.north >= b.south
}

function lineBBox(line) {
  let west = Infinity
  let east = -Infinity
  let south = Infinity
  let north = -Infinity
  for (const [lon, lat] of line) {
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

function assembleChains(lines) {
  const pending = lines.map(line => line.map(([lon, lat]) => [lon, lat]))
  const endMap = new Map()
  for (let index = 0; index < pending.length; index += 1) {
    const line = pending[index]
    for (const key of [keyOfPoint(line[0]), keyOfPoint(line[line.length - 1])]) {
      const list = endMap.get(key) ?? []
      list.push(index)
      endMap.set(key, list)
    }
  }
  const visited = pending.map(() => false)
  const chains = []
  for (let seed = 0; seed < pending.length; seed += 1) {
    if (visited[seed]) {
      continue
    }
    visited[seed] = true
    const chain = [...pending[seed]]
    let extended = true
    while (extended) {
      extended = false
      const tailKey = keyOfPoint(chain[chain.length - 1])
      for (const index of endMap.get(tailKey) ?? []) {
        if (visited[index]) {
          continue
        }
        visited[index] = true
        const line = pending[index]
        if (keyOfPoint(line[0]) === tailKey) {
          chain.push(...line.slice(1))
        } else {
          chain.push(...line.slice(0, -1).reverse())
        }
        extended = true
        break
      }
      if (extended) {
        continue
      }
      const headKey = keyOfPoint(chain[0])
      for (const index of endMap.get(headKey) ?? []) {
        if (visited[index]) {
          continue
        }
        visited[index] = true
        const line = pending[index]
        if (keyOfPoint(line[line.length - 1]) === headKey) {
          chain.unshift(...line.slice(0, -1))
        } else {
          chain.unshift(...line.slice(1).reverse())
        }
        extended = true
        break
      }
    }
    chains.push(chain)
  }
  return chains
}

const coastlineDoc = JSON.parse(readFileSync(coastlinePath, 'utf8'))
const coastlineWays = (coastlineDoc.elements || []).filter(
  element =>
    element.type === 'way' && Array.isArray(element.geometry) && element.geometry.length > 1
)
const bboxWays = coastlineWays
  .map(way => way.geometry.map(point => [point.lon, point.lat]))
  .filter(line => bboxesIntersect(lineBBox(line), BBOX))
const coastlineChains = assembleChains(bboxWays)
const openChains = coastlineChains.filter(chain => !isClosed(chain))
const droppedRings = coastlineChains.length - openChains.length

const islandsDoc = JSON.parse(readFileSync(islandsPath, 'utf8'))
const islandRings = []
for (const element of islandsDoc.elements || []) {
  if (element.type !== 'relation' || !ISLAND_RELATION_NAMES.has(element.tags?.name)) {
    continue
  }
  const outerLines = (element.members || [])
    .filter(member => member.role === 'outer' && Array.isArray(member.geometry))
    .map(member => member.geometry.map(point => [point.lon, point.lat]))
  for (const ring of assembleChains(outerLines)) {
    if (isClosed(ring) && bboxesIntersect(lineBBox(ring), BBOX)) {
      islandRings.push(ring)
    }
  }
}

const features = [...openChains, ...islandRings].map(line =>
  line.map(([lon, lat]) => [Number(lon.toFixed(7)), Number(lat.toFixed(7))])
)

let pointCount = 0
for (const line of features) {
  pointCount += line.length
}

const document = {
  name: 'yangtze-coastline',
  bbox: [BBOX.west, BBOX.south, BBOX.east, BBOX.north],
  features
}

const segments = []
for (const line of features) {
  for (let index = 1; index < line.length; index += 1) {
    segments.push([line[index - 1], line[index]])
  }
}

function isLandOddEven(lon, lat) {
  let inside = false
  for (const [[x1, y1], [x2, y2]] of segments) {
    if (y1 > lat === y2 > lat) {
      continue
    }
    const cross = x1 + ((lat - y1) * (x2 - x1)) / (y2 - y1)
    if (lon < cross) {
      inside = !inside
    }
  }
  return inside
}

const checks = [
  ['上海中心城区', 121.47, 31.23, true],
  ['浦东腹地', 121.6, 31.25, true],
  ['崇明岛中部', 121.52, 31.66, true],
  ['崇明岛西部', 121.32, 31.72, true],
  ['崇明岛东南部', 121.85, 31.62, true],
  ['长兴岛中部', 121.67, 31.42, true],
  ['长兴岛西部', 121.58, 31.46, true],
  ['横沙岛中部', 121.85, 31.32, true],
  ['海门城区', 121.15, 31.89, true],
  ['启东城区', 121.66, 31.81, true],
  ['南支水道(宝山段)', 121.42, 31.47, false],
  ['南港水道', 121.72, 31.32, false],
  ['长兴横沙间水道', 121.805, 31.31, false],
  ['杭州湾中部', 121.5, 30.78, false],
  ['南汇嘴外海域', 121.95, 31.1, false],
  ['长江口外海', 122.3, 31.4, false],
  ['九段沙外侧', 122.15, 31.25, false]
]

let failures = 0
for (const [name, lon, lat, expectLand] of checks) {
  const land = isLandOddEven(lon, lat)
  const ok = land === expectLand
  if (!ok) {
    failures += 1
  }
  console.log(
    `${ok ? 'PASS' : 'FAIL'} ${name} (${lon},${lat}) 期望=${expectLand ? '陆' : '水'} 实际=${land ? '陆' : '水'}`
  )
}

console.log(
  `ways ${coastlineWays.length} -> open chains ${openChains.length} + island rings ${islandRings.length} (dropped ${droppedRings} closed chains), points ${pointCount}`
)

if (failures > 0 || islandRings.length !== 3) {
  console.error(
    `验证失败: ${failures} 个验证点不通过, island rings ${islandRings.length}/3，拒绝写入产物`
  )
  process.exit(1)
}

const outputPath = resolve(root, 'resources/geo/yangtze-coastline.geojson')
writeFileSync(outputPath, JSON.stringify(document), 'utf8')
console.log(`验证通过: ${checks.length}/${checks.length}`)
console.log(`written: ${outputPath}`)
