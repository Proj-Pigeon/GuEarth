import { create } from 'zustand'
import { subscribeWithSelector } from 'zustand/middleware'

export interface CoastalZone {
  id: string
  name: string
  west: number
  south: number
  east: number
  north: number
  step: number
  center: [number, number, number]
  note: string
}

export const SEA_LEVEL_SCENARIOS = [0.5, 1, 2, 5] as const
export type SeaLevelScenario = (typeof SEA_LEVEL_SCENARIOS)[number]

export const SEA_COLOR = '#1677ff'

export const coastalZones: CoastalZone[] = [
  {
    id: 'bohai-ring',
    name: '环渤海沿海（天津—唐山—沧州）',
    west: 117.4,
    south: 38.3,
    east: 119.2,
    north: 39.4,
    step: 0.1,
    center: [118.3, 38.85, 420_000],
    note: '渤海湾淤泥质海岸，地势极低平，天津大部分市区海拔不足 5 米，风暴潮与地面沉降叠加放大风险'
  },
  {
    id: 'yellow-river-delta',
    name: '黄河三角洲',
    west: 118.7,
    south: 37.2,
    east: 119.7,
    north: 38.1,
    step: 0.1,
    center: [119.2, 37.65, 280_000],
    note: '黄河泥沙堆积的新生三角洲湿地，造陆与海侵并存，生态与油田设施集中'
  },
  {
    id: 'subei-coast',
    name: '苏北沿海低地',
    west: 119.4,
    south: 32.6,
    east: 120.9,
    north: 34.2,
    step: 0.1,
    center: [120.15, 33.4, 520_000],
    note: '里下河洼地与滨海平原，排水不畅，历史上频受台风风暴潮与潮灾影响'
  },
  {
    id: 'yangtze-delta',
    name: '长江三角洲（含上海）',
    west: 119.9,
    south: 30.6,
    east: 121.9,
    north: 31.9,
    step: 0.1,
    center: [121, 31.25, 480_000],
    note: '中国经济密度最高的三角洲，上海中心城区平均海拔仅约 4 米，且存在地面沉降'
  },
  {
    id: 'pearl-river-delta',
    name: '珠江三角洲',
    west: 112.7,
    south: 21.9,
    east: 114.5,
    north: 23.3,
    step: 0.1,
    center: [113.4, 22.7, 420_000],
    note: '河网密布的三角洲城市群，广州、佛山、中山沿海低地广阔，咸潮上溯加剧'
  }
]

export const gridPointsOf = (zone: CoastalZone): [number, number][] => {
  const points: [number, number][] = []
  const columns = Math.max(1, Math.round((zone.east - zone.west) / zone.step))
  const rows = Math.max(1, Math.round((zone.north - zone.south) / zone.step))
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      points.push([
        Number((zone.west + (column + 0.5) * ((zone.east - zone.west) / columns)).toFixed(4)),
        Number((zone.south + (row + 0.5) * ((zone.north - zone.south) / rows)).toFixed(4))
      ])
    }
  }
  return points
}

export const totalGridCellCount = coastalZones.reduce((sum, zone) => {
  const columns = Math.max(1, Math.round((zone.east - zone.west) / zone.step))
  const rows = Math.max(1, Math.round((zone.north - zone.south) / zone.step))
  return sum + columns * rows
}, 0)

export interface LandMaskSource {
  polygons: number[][][][]
}

export const YANGTZE_BBOX = { west: 121, east: 122.3, south: 30.7, north: 31.95 }

export function inYangtzeBBox(lon: number, lat: number): boolean {
  return (
    lon >= YANGTZE_BBOX.west &&
    lon <= YANGTZE_BBOX.east &&
    lat >= YANGTZE_BBOX.south &&
    lat <= YANGTZE_BBOX.north
  )
}

export interface YangtzeCoastlineSource {
  bbox: [number, number, number, number]
  lines: number[][][]
}

const YANGTZE_LAT_BUCKET_DEG = 0.05

export function buildYangtzeCoastMask(document: YangtzeCoastlineSource): LandMaskPredicate | null {
  const [west, south, east, north] = document.bbox
  if (
    ![west, south, east, north].every(value => Number.isFinite(value)) ||
    west >= east ||
    south >= north
  ) {
    return null
  }
  const buckets = new Map<number, [number, number][][]>()
  const bucketCount = Math.max(1, Math.ceil((north - south) / YANGTZE_LAT_BUCKET_DEG))
  for (const line of document.lines) {
    if (!Array.isArray(line) || line.length < 2) {
      continue
    }
    let previous = line[0]
    for (const current of line.slice(1)) {
      const segment: [number, number][] = [
        [previous[0], previous[1]],
        [current[0], current[1]]
      ]
      const minLat = Math.min(segment[0][1], segment[1][1])
      const maxLat = Math.max(segment[0][1], segment[1][1])
      const firstBucket = Math.max(0, Math.floor((minLat - south) / YANGTZE_LAT_BUCKET_DEG))
      const lastBucket = Math.min(
        bucketCount - 1,
        Math.floor((maxLat - south) / YANGTZE_LAT_BUCKET_DEG)
      )
      for (let bucket = firstBucket; bucket <= lastBucket; bucket += 1) {
        const list = buckets.get(bucket) ?? []
        list.push(segment)
        buckets.set(bucket, list)
      }
      previous = current
    }
  }
  if (buckets.size === 0) {
    return null
  }
  return (lon: number, lat: number): boolean => {
    if (lon < west || lon > east || lat < south || lat > north) {
      return false
    }
    const bucket = Math.max(
      0,
      Math.min(bucketCount - 1, Math.floor((lat - south) / YANGTZE_LAT_BUCKET_DEG))
    )
    const segments = buckets.get(bucket)
    if (!segments || segments.length === 0) {
      return false
    }
    let inside = false
    for (const [[x1, y1], [x2, y2]] of segments) {
      if (y1 > lat === y2 > lat) {
        continue
      }
      const crossingLon = x1 + ((lat - y1) * (x2 - x1)) / (y2 - y1)
      if (lon < crossingLon) {
        inside = !inside
      }
    }
    return inside
  }
}

interface MaskedPolygon {
  outer: number[][]
  holes: number[][][]
  west: number
  east: number
  south: number
  north: number
}

function pointInRing(lon: number, lat: number, ring: number[][]): boolean {
  let inside = false
  for (
    let index = 0, previous = ring.length - 1;
    index < ring.length;
    previous = index, index += 1
  ) {
    const [currentLon, currentLat] = ring[index]
    const [previousLon, previousLat] = ring[previous]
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

export function buildLandMask(provinces: LandMaskSource[]): (lon: number, lat: number) => boolean {
  const polygons: MaskedPolygon[] = []
  for (const province of provinces) {
    for (const rings of province.polygons) {
      const [outer, ...holes] = rings
      if (!outer || outer.length < 3) {
        continue
      }
      let west = Number.POSITIVE_INFINITY
      let east = Number.NEGATIVE_INFINITY
      let south = Number.POSITIVE_INFINITY
      let north = Number.NEGATIVE_INFINITY
      for (const [lon, lat] of outer) {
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
      polygons.push({
        outer,
        holes: holes.filter(hole => hole.length >= 3),
        west,
        east,
        south,
        north
      })
    }
  }
  return (lon: number, lat: number): boolean => {
    for (const polygon of polygons) {
      if (lon < polygon.west || lon > polygon.east || lat < polygon.south || lat > polygon.north) {
        continue
      }
      if (
        pointInRing(lon, lat, polygon.outer) &&
        !polygon.holes.some(hole => pointInRing(lon, lat, hole))
      ) {
        return true
      }
    }
    return false
  }
}

export const heightCache = new Map<string, number>()

export const cacheKeyOf = (lon: number, lat: number): string =>
  `${lon.toFixed(4)},${lat.toFixed(4)}`

export type LandMaskPredicate = (lon: number, lat: number) => boolean
export type SeaSamplingStatus = 'idle' | 'sampling' | 'ready' | 'terrain-required'

export interface SeaLevelState {
  version: number
  landMask: LandMaskPredicate | null
  highResLandMask: LandMaskPredicate | null
  yangtzeLandMask: LandMaskPredicate | null
  samplingStatus: SeaSamplingStatus
  sampledCoverage: number
}

export interface SeaLevelActions {
  setLandMask: (mask: LandMaskPredicate | null) => void
  setHighResLandMask: (mask: LandMaskPredicate | null) => void
  setYangtzeLandMask: (mask: LandMaskPredicate | null) => void
  setSamplingStatus: (status: SeaSamplingStatus) => void
  bumpVersion: () => void
}

export type SeaLevelStore = SeaLevelState & SeaLevelActions

export function computeSampledCoverage(): number {
  let sampled = 0
  for (const zone of coastalZones) {
    for (const [lon, lat] of gridPointsOf(zone)) {
      if (heightCache.has(cacheKeyOf(lon, lat))) {
        sampled += 1
      }
    }
  }
  return sampled / totalGridCellCount
}

export function createInitialSeaLevelState(): SeaLevelState {
  return {
    version: 0,
    landMask: null,
    highResLandMask: null,
    yangtzeLandMask: null,
    samplingStatus: 'idle',
    sampledCoverage: 0
  }
}

export const useSeaLevelStore = create<SeaLevelStore>()(
  subscribeWithSelector(set => ({
    ...createInitialSeaLevelState(),
    setLandMask(mask: LandMaskPredicate | null): void {
      set({ landMask: mask })
    },
    setHighResLandMask(mask: LandMaskPredicate | null): void {
      set({ highResLandMask: mask })
    },
    setYangtzeLandMask(mask: LandMaskPredicate | null): void {
      set({ yangtzeLandMask: mask })
    },
    setSamplingStatus(status: SeaSamplingStatus): void {
      set({ samplingStatus: status })
    },
    bumpVersion(): void {
      set(state => ({
        version: state.version + 1,
        sampledCoverage: computeSampledCoverage()
      }))
    }
  }))
)

export function resetSeaLevelStore(): void {
  heightCache.clear()
  subgridBandCache = null
  useSeaLevelStore.setState(createInitialSeaLevelState())
}

export const sampleVersion = {
  get value(): number {
    return useSeaLevelStore.getState().version
  },
  set value(next: number) {
    useSeaLevelStore.setState({ version: next, sampledCoverage: computeSampledCoverage() })
  }
}

export const landMask = {
  get value(): LandMaskPredicate | null {
    return useSeaLevelStore.getState().landMask
  },
  set value(next: LandMaskPredicate | null) {
    useSeaLevelStore.getState().setLandMask(next)
  }
}

export function setLandMask(mask: LandMaskPredicate | null): void {
  useSeaLevelStore.getState().setLandMask(mask)
}

export function setHighResLandMask(mask: LandMaskPredicate | null): void {
  useSeaLevelStore.getState().setHighResLandMask(mask)
}

export function setYangtzeLandMask(mask: LandMaskPredicate | null): void {
  useSeaLevelStore.getState().setYangtzeLandMask(mask)
}

export const seaSamplingStatus = {
  get value(): SeaSamplingStatus {
    return useSeaLevelStore.getState().samplingStatus
  },
  set value(next: SeaSamplingStatus) {
    useSeaLevelStore.getState().setSamplingStatus(next)
  }
}

export function setSeaSamplingStatus(status: SeaSamplingStatus): void {
  useSeaLevelStore.getState().setSamplingStatus(status)
}

export const sampledCoverage = {
  get value(): number {
    return computeSampledCoverage()
  }
}

export const FALLBACK_LAND_HEIGHT = 0.05

export function isLandCell(lon: number, lat: number, height: number): boolean {
  const yangtze = useSeaLevelStore.getState().yangtzeLandMask
  if (yangtze && inYangtzeBBox(lon, lat)) {
    return yangtze(lon, lat)
  }
  const highRes = useSeaLevelStore.getState().highResLandMask
  if (highRes) {
    return highRes(lon, lat)
  }
  const mask = useSeaLevelStore.getState().landMask
  if (mask?.(lon, lat)) {
    return true
  }
  return height > FALLBACK_LAND_HEIGHT
}

export function resetSeaLevelHeights(): void {
  heightCache.clear()
  useSeaLevelStore.getState().bumpVersion()
}

export function recordSamples(points: [number, number][], heights: number[]): void {
  points.forEach(([lon, lat], index) => {
    const height = heights[index]
    if (Number.isFinite(height)) {
      heightCache.set(cacheKeyOf(lon, lat), height)
    }
  })
  useSeaLevelStore.getState().bumpVersion()
}

export function seaLevelGridPoints(): [number, number][] {
  return coastalZones.flatMap(zone => gridPointsOf(zone))
}

export function seedSampleHeights(heights: (number | null)[]): number {
  const points = seaLevelGridPoints()
  const seededPoints: [number, number][] = []
  const seededHeights: number[] = []
  for (let index = 0; index < points.length && index < heights.length; index += 1) {
    const height = heights[index]
    if (typeof height !== 'number' || !Number.isFinite(height)) {
      continue
    }
    seededPoints.push(points[index])
    seededHeights.push(height)
  }
  if (seededPoints.length > 0) {
    recordSamples(seededPoints, seededHeights)
  }
  return seededPoints.length
}

export function zoneOf(lon: number, lat: number): CoastalZone {
  return (
    coastalZones.find(
      zone => lon >= zone.west && lon <= zone.east && lat >= zone.south && lat <= zone.north
    ) ?? coastalZones[coastalZones.length - 1]
  )
}

export function cellAreaKm2(zone: CoastalZone, lat: number): number {
  const widthKm = zone.step * 111.32 * Math.max(0.2, Math.cos((lat * Math.PI) / 180))
  const heightKm = zone.step * 110.57
  return widthKm * heightKm
}

export const SUBGRID_SIZE = 3

export function cellDimensions(zone: CoastalZone): { widthLon: number; widthLat: number } {
  const columns = Math.max(1, Math.round((zone.east - zone.west) / zone.step))
  const rows = Math.max(1, Math.round((zone.north - zone.south) / zone.step))
  return {
    widthLon: (zone.east - zone.west) / columns,
    widthLat: (zone.north - zone.south) / rows
  }
}

export function subgridPointsOf(
  zone: CoastalZone,
  cellLon: number,
  cellLat: number
): [number, number][] {
  const { widthLon, widthLat } = cellDimensions(zone)
  const points: [number, number][] = []
  for (let row = 0; row < SUBGRID_SIZE; row += 1) {
    for (let column = 0; column < SUBGRID_SIZE; column += 1) {
      points.push([
        Number(
          (cellLon + (column - (SUBGRID_SIZE - 1) / 2) * (widthLon / SUBGRID_SIZE)).toFixed(4)
        ),
        Number((cellLat + (row - (SUBGRID_SIZE - 1) / 2) * (widthLat / SUBGRID_SIZE)).toFixed(4))
      ])
    }
  }
  return points
}

const NEIGHBOR_OFFSETS: [number, number][] = [
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1]
]

export function boundaryBandCellKeys(rise: number): Set<string> {
  const band = new Set<string>()
  for (const zone of coastalZones) {
    const columns = Math.max(1, Math.round((zone.east - zone.west) / zone.step))
    const rows = Math.max(1, Math.round((zone.north - zone.south) / zone.step))
    const points = gridPointsOf(zone)
    const floodedAt = (row: number, col: number): boolean | null => {
      if (row < 0 || row >= rows || col < 0 || col >= columns) {
        return null
      }
      const [lon, lat] = points[row * columns + col]
      const height = heightCache.get(cacheKeyOf(lon, lat))
      if (height === undefined) {
        return null
      }
      return isLandCell(lon, lat, height) && isInundated(height, rise)
    }
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < columns; col += 1) {
        const self = floodedAt(row, col)
        if (self === null) {
          continue
        }
        const differsFromNeighbor = NEIGHBOR_OFFSETS.some(([dRow, dCol]) => {
          const neighbor = floodedAt(row + dRow, col + dCol)
          return neighbor !== null && neighbor !== self
        })
        if (differsFromNeighbor) {
          const [lon, lat] = points[row * columns + col]
          band.add(cacheKeyOf(lon, lat))
        }
      }
    }
  }
  return band
}

interface SubgridBandCache {
  version: number
  cacheSize: number
  landMask: LandMaskPredicate | null
  highResLandMask: LandMaskPredicate | null
  yangtzeLandMask: LandMaskPredicate | null
  risesKey: string
  bandCells: { zone: CoastalZone; lon: number; lat: number }[]
}

let subgridBandCache: SubgridBandCache | null = null

function subgridBandCells(rises: readonly number[]): SubgridBandCache {
  const state = useSeaLevelStore.getState()
  const risesKey = rises.join(',')
  if (
    subgridBandCache &&
    subgridBandCache.version === state.version &&
    subgridBandCache.cacheSize === heightCache.size &&
    subgridBandCache.landMask === state.landMask &&
    subgridBandCache.highResLandMask === state.highResLandMask &&
    subgridBandCache.yangtzeLandMask === state.yangtzeLandMask &&
    subgridBandCache.risesKey === risesKey
  ) {
    return subgridBandCache
  }
  const bandKeys = new Set<string>()
  for (const rise of rises) {
    for (const key of boundaryBandCellKeys(rise)) {
      bandKeys.add(key)
    }
  }
  const bandCells: SubgridBandCache['bandCells'] = []
  for (const zone of coastalZones) {
    for (const [lon, lat] of gridPointsOf(zone)) {
      if (bandKeys.has(cacheKeyOf(lon, lat))) {
        bandCells.push({ zone, lon, lat })
      }
    }
  }
  subgridBandCache = {
    version: state.version,
    cacheSize: heightCache.size,
    landMask: state.landMask,
    highResLandMask: state.highResLandMask,
    yangtzeLandMask: state.yangtzeLandMask,
    risesKey,
    bandCells
  }
  return subgridBandCache
}

export function subgridSamplingTargets(rises: readonly number[]): [number, number][] {
  const { bandCells } = subgridBandCells(rises)
  const targets: [number, number][] = []
  for (const { zone, lon, lat } of bandCells) {
    for (const [sLon, sLat] of subgridPointsOf(zone, lon, lat)) {
      if (!heightCache.has(cacheKeyOf(sLon, sLat))) {
        targets.push([sLon, sLat])
      }
    }
  }
  return targets
}

export const LAND_HEIGHT_EPSILON = -0.2

export function isInundated(height: number, rise: number): boolean {
  return height >= LAND_HEIGHT_EPSILON && height < rise
}

export interface ZoneInundation {
  zone: CoastalZone
  sampled: number
  floodedCells: number
  areaKm2: number
}

interface SubgridRefinement {
  floodedSubCells: number
  areaKm2: number
}

function refineBandCellWithSubgrid(
  zone: CoastalZone,
  lon: number,
  lat: number,
  rise: number
): SubgridRefinement | null {
  const subSamples = subgridPointsOf(zone, lon, lat).map(([sLon, sLat]) => ({
    sLon,
    sLat,
    key: cacheKeyOf(sLon, sLat)
  }))
  if (!subSamples.every(sample => heightCache.has(sample.key))) {
    return null
  }
  let floodedSubCells = 0
  let areaKm2 = 0
  for (const { sLon, sLat, key } of subSamples) {
    const subHeight = heightCache.get(key)
    if (
      subHeight !== undefined &&
      isLandCell(sLon, sLat, subHeight) &&
      isInundated(subHeight, rise)
    ) {
      floodedSubCells += 1
      areaKm2 += cellAreaKm2(zone, sLat) / (SUBGRID_SIZE * SUBGRID_SIZE)
    }
  }
  return { floodedSubCells, areaKm2 }
}

export function inundationByZone(rise: number): ZoneInundation[] {
  const band = boundaryBandCellKeys(rise)
  const results: ZoneInundation[] = []
  for (const zone of coastalZones) {
    let sampled = 0
    let floodedCells = 0
    let areaKm2 = 0
    for (const [lon, lat] of gridPointsOf(zone)) {
      const height = heightCache.get(cacheKeyOf(lon, lat))
      if (height === undefined) {
        continue
      }
      sampled += 1
      const refined = band.has(cacheKeyOf(lon, lat))
        ? refineBandCellWithSubgrid(zone, lon, lat, rise)
        : null
      if (refined) {
        if (refined.floodedSubCells > 0) {
          floodedCells += 1
        }
        areaKm2 += refined.areaKm2
        continue
      }
      if (!isLandCell(lon, lat, height) || !isInundated(height, rise)) {
        continue
      }
      floodedCells += 1
      areaKm2 += cellAreaKm2(zone, lat)
    }
    results.push({ zone, sampled, floodedCells, areaKm2: Math.round(areaKm2) })
  }
  return results
}

export function totalInundatedAreaKm2(rise: number): number {
  return inundationByZone(rise).reduce((sum, item) => sum + item.areaKm2, 0)
}

export const seaLevelFacts = [
  '海平面上升的主因是冰川融水与海水热膨胀，源头是全球变暖——能源消费排放的温室气体是关键驱动',
  '1980-2023 年中国沿海海平面上升速率约 3.9 毫米/年，高于同期全球平均水平',
  '海平面上升的叠加效应：风暴潮加剧、咸潮上溯、海岸侵蚀与低地农田盐渍化',
  '三角洲大城市还需面对地面沉降，相对海平面上升更快（天津、上海曾明显沉降，现已管控）',
  '应对之策分为减缓（减排温室气体）与适应（海堤、生态海岸、退田还湿、规划避让）'
]

export function scenarioSummary(rise: number): string {
  return `海平面上升 ${rise} 米情景：格网中地面高程低于 ${rise} 米的沿海陆地将被淹没着色。海平面上升由全球变暖（冰川消融与海水热膨胀）驱动，将加剧风暴潮、咸潮与海岸侵蚀，威胁沿海低地的人口、耕地与产业。`
}
