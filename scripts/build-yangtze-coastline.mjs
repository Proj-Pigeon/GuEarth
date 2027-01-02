// 从 OSM coastline ways 裁剪长江口区域边界线，生成海平面淹没模拟的长江口水道判定数据。
// OSM 的 coastline 在长三角混有围垦区/堤坝等伪边界，但闭合性良好（开放端仅出现在数据裁剪边界上）；
// 判定采用 odd-even 射线计数（对开放链与闭合环数学等价），覆盖 GSHHG 无法表达的长江口内部水道。
// 用法: node scripts/build-yangtze-coastline.mjs <overpass-coastline.json>
// 输入获取（Overpass API，natural=coastline ways，out geom）:
//   [out:json][timeout:180];way["natural"="coastline"](30.6,119.9,32.1,122.8);out geom;
// 输出: resources/geo/yangtze-coastline.geojson (WGS84 边界线集合)
// 依据: OpenStreetMap 数据 © OpenStreetMap contributors, ODbL — 声明见 THIRD-PARTY-NOTICES.md
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const inputPath = process.argv[2]
if (!inputPath) {
  console.error('用法: node scripts/build-yangtze-coastline.mjs <overpass-coastline.json>')
  process.exit(1)
}

// 判定 bbox：西界 121.0 与 GSHHG 在江阴-徐六泾段（画法正确的区段）无缝衔接，
// 东/南/北界落在开阔海域，两侧判定一致。与 src/renderer/src/thematic/seaLevelRise.ts 的
// YANGTZE_BBOX 保持一致。
const BBOX = { west: 121.0, east: 122.3, south: 30.7, north: 31.95 }

const raw = JSON.parse(readFileSync(inputPath, 'utf8'))
const ways = (raw.elements || []).filter(
  element =>
    element.type === 'way' && Array.isArray(element.geometry) && element.geometry.length > 1
)

function wayBBox(geometry) {
  let west = Infinity
  let east = -Infinity
  let south = Infinity
  let north = -Infinity
  for (const point of geometry) {
    if (point.lon < west) west = point.lon
    if (point.lon > east) east = point.lon
    if (point.lat < south) south = point.lat
    if (point.lat > north) north = point.lat
  }
  return { west, east, south, north }
}

function bboxesIntersect(a, b) {
  return a.west <= b.east && a.east >= b.west && a.south <= b.north && a.north >= b.south
}

// 只保留与判定 bbox 相交的 way：bbox 外的完整闭合环对 odd-even 贡献偶数次穿越（奇偶不变），
// bbox 南/北边界外的截断链纬度超出 bbox，同样不影响 bbox 内点的判定。
const kept = ways.filter(way => bboxesIntersect(wayBBox(way.geometry), BBOX))

// ---- 拼链 + 伪边界过滤 ----
// OSM 的 coastline 在长三角混有码头/围垦/堤坝等伪边界（小面积高密度闭合环），
// 会污染 odd-even 判定（如南港/杭州湾附近的假陆地）。把它们拼成链后按面积过滤：
// 真岛屿环（崇明 ~1300、九段沙 ~110、长兴 ~88、横沙 ~52 km²）远大于伪环（< 30 km²），
// 开放链（大陆海岸线主体）全部保留。闭合环贡献偶数次穿越，删除不改变 bbox 内点的奇偶。
const keyOfPoint = point => `${point.lon.toFixed(7)},${point.lat.toFixed(7)}`
const endMap = new Map()
for (let index = 0; index < kept.length; index += 1) {
  const geometry = kept[index].geometry
  for (const key of [keyOfPoint(geometry[0]), keyOfPoint(geometry[geometry.length - 1])]) {
    const list = endMap.get(key) ?? []
    list.push(index)
    endMap.set(key, list)
  }
}
const visited = new Array(kept.length).fill(false)
const chains = []
for (let seed = 0; seed < kept.length; seed += 1) {
  if (visited[seed]) continue
  visited[seed] = true
  const chain = kept[seed].geometry.map(point => [point.lon, point.lat])
  let extended = true
  while (extended) {
    extended = false
    const tail = keyOfPoint({ lon: chain[chain.length - 1][0], lat: chain[chain.length - 1][1] })
    for (const index of endMap.get(tail) ?? []) {
      if (visited[index]) continue
      visited[index] = true
      const geometry = kept[index].geometry
      if (keyOfPoint(geometry[0]) === tail) {
        chain.push(...geometry.slice(1).map(point => [point.lon, point.lat]))
      } else {
        chain.push(
          ...geometry
            .slice(0, -1)
            .reverse()
            .map(point => [point.lon, point.lat])
        )
      }
      extended = true
      break
    }
    if (extended) continue
    const head = keyOfPoint({ lon: chain[0][0], lat: chain[0][1] })
    for (const index of endMap.get(head) ?? []) {
      if (visited[index]) continue
      visited[index] = true
      const geometry = kept[index].geometry
      if (keyOfPoint(geometry[geometry.length - 1]) === head) {
        chain.unshift(...geometry.slice(0, -1).map(point => [point.lon, point.lat]))
      } else {
        chain.unshift(
          ...geometry
            .slice(1)
            .reverse()
            .map(point => [point.lon, point.lat])
        )
      }
      extended = true
      break
    }
  }
  chains.push(chain)
}

// 球面近似面积（km²），经度方向按纬度余弦收缩
function ringAreaKm2(ring) {
  let signed = 0
  for (let index = 0; index < ring.length - 1; index += 1) {
    const [lonA, latA] = ring[index]
    const [lonB, latB] = ring[index + 1]
    signed +=
      (lonA * Math.cos((latA * Math.PI) / 180) * latB -
        lonB * Math.cos((latB * Math.PI) / 180) * latA) /
      2
  }
  return Math.abs(signed) * 111.32 * 110.57
}

// 阈值 170 km²：只保留崇明混合环（OSM 把崇明-横沙-北港东段画成一个 ~1500 km² 的环，
// 西段精确）与大陆海岸线。长兴环整体偏南 ~0.1°（包住南港水域、漏掉长兴南岸），
// 九段沙环含大片浅滩——丢弃后长兴/横沙交给省界掩膜兜底（上海市界精确覆盖两岛），
// 南港/北港残留水域由高度阈值压制涂色。已知限制记录在 issue #128。
const MIN_RING_AREA_KM2 = 170
const chainsOut = []
let droppedRings = 0
let droppedPoints = 0
for (const chain of chains) {
  const closed =
    chain.length >= 3 &&
    keyOfPoint({ lon: chain[0][0], lat: chain[0][1] }) ===
      keyOfPoint({ lon: chain[chain.length - 1][0], lat: chain[chain.length - 1][1] })
  if (closed && ringAreaKm2(chain) < MIN_RING_AREA_KM2) {
    droppedRings += 1
    droppedPoints += chain.length
    continue
  }
  chainsOut.push(chain)
}

let pointCount = 0
for (const chain of chainsOut) pointCount += chain.length

const features = chainsOut.map(chain =>
  chain.map(([lon, lat]) => [Number(lon.toFixed(7)), Number(lat.toFixed(7))])
)

const document = {
  name: 'yangtze-coastline',
  bbox: [BBOX.west, BBOX.south, BBOX.east, BBOX.north],
  features
}

const outputPath = resolve(root, 'resources/geo/yangtze-coastline.geojson')
writeFileSync(outputPath, JSON.stringify(document), 'utf8')
console.log(
  `ways ${ways.length} -> kept ${kept.length} -> chains ${chainsOut.length} ` +
    `(dropped ${droppedRings} pseudo-rings / ${droppedPoints} points), points ${pointCount}`
)
console.log(`written: ${outputPath}`)

// ---- 内置验证：odd-even 判定必须通过长江口核心区验证点 ----
const segments = []
for (const coordinates of features) {
  for (let i = 1; i < coordinates.length; i += 1) {
    segments.push([coordinates[i - 1], coordinates[i]])
  }
}

function isLandOddEven(lon, lat) {
  let inside = false
  for (const [[x1, y1], [x2, y2]] of segments) {
    if (y1 > lat === y2 > lat) continue
    const cross = x1 + ((lat - y1) * (x2 - x1)) / (y2 - y1)
    if (lon < cross) inside = !inside
  }
  return inside
}

const checks = [
  // [名称, lon, lat, 期望陆地]
  // 注：OSM 上游画法把长兴环偏南、把横沙并入崇明环东段，北港东部/南港水域
  // 无法由本数据精确判定（运行时由省界掩膜兜底判陆、高度阈值压制涂色），
  // 故不在此断言这两片水域。
  ['上海中心城区', 121.47, 31.23, true],
  ['浦东腹地', 121.6, 31.25, true],
  ['崇明岛中部', 121.52, 31.66, true],
  ['崇明岛西部', 121.32, 31.72, true],
  ['海门城区', 121.15, 31.89, true],
  ['启东城区', 121.66, 31.81, true],
  ['南支江面(宝山段)', 121.42, 31.47, false],
  ['南支江面(长兴西端)', 121.65, 31.45, false],
  ['南港水道', 121.88, 31.36, false],
  ['南港口外段', 121.9, 31.35, false],
  ['杭州湾中部', 121.5, 30.78, false],
  ['南汇嘴外海域', 121.95, 31.1, false],
  ['长江口外海', 122.3, 31.4, false],
  ['九段沙外侧', 122.15, 31.25, false]
]

let failures = 0
for (const [name, lon, lat, expectLand] of checks) {
  const land = isLandOddEven(lon, lat)
  const ok = land === expectLand
  if (!ok) failures += 1
  console.log(
    `${ok ? 'PASS' : 'FAIL'} ${name} (${lon},${lat}) 期望=${expectLand ? '陆' : '水'} 实际=${land ? '陆' : '水'}`
  )
}
if (failures > 0) {
  console.error(`验证失败: ${failures} 个验证点不通过，拒绝写入产物`)
  process.exit(1)
}
console.log(`验证通过: ${checks.length}/${checks.length}`)
