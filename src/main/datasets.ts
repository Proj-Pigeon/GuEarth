import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { net } from 'electron'

import provincesAssetPath from '../../resources/geo/china-provinces.geojson?asset'
import highResLandAssetPath from '../../resources/geo/gshhg-land-eastasia.geojson?asset'
import yangtzeCoastlineAssetPath from '../../resources/geo/yangtze-coastline.geojson?asset'
import { DEFAULT_MIRROR_ENDPOINT, mirrorEarthquakesUrl } from '../common/tileMirror'
import type { MirrorEndpointId } from '../common/tileMirror'
import type {
  EarthquakeFeed,
  HighResLandFeature,
  HighResLandGeoDocument,
  ProvinceFeature,
  ProvinceGeoDocument,
  YangtzeCoastlineDocument
} from '../preload'
import { gcj02ToWgs84 } from './geo/gcj02'
import { writeJson } from './jsonStore'

const EARTHQUAKE_FEED_URL =
  'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_month.geojson'
const FETCH_TIMEOUT_MS = 15_000

let earthquakesPath = ''
let datasetMirrorEndpoint: MirrorEndpointId | null = null
let provinceGeometry: ProvinceGeoDocument | null = null
let highResLandGeometry: HighResLandGeoDocument | null = null
let yangtzeCoastlineGeometry: YangtzeCoastlineDocument | null = null

export function setDatasetMirrorEndpoint(endpoint: MirrorEndpointId | null): void {
  datasetMirrorEndpoint = endpoint
}

export function setDatasetMirrorEnabled(enabled: boolean): void {
  datasetMirrorEndpoint = enabled ? DEFAULT_MIRROR_ENDPOINT : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function initDatasets(userDataPath: string): void {
  earthquakesPath = join(userDataPath, 'earthquakes.json')
}

function readCachedFeed(): EarthquakeFeed | null {
  if (!existsSync(earthquakesPath)) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(earthquakesPath, 'utf8'))
    if (
      !isRecord(parsed) ||
      typeof parsed.fetchedAt !== 'number' ||
      !Array.isArray(parsed.events)
    ) {
      return null
    }
    const events = parsed.events.filter(
      (item): item is EarthquakeFeed['events'][number] =>
        isRecord(item) &&
        typeof item.magnitude === 'number' &&
        Number.isFinite(item.magnitude) &&
        Number.isFinite(item.longitude) &&
        Number.isFinite(item.latitude) &&
        Number.isFinite(item.depthKm) &&
        typeof item.place === 'string' &&
        Number.isFinite(item.time)
    )
    return { fetchedAt: parsed.fetchedAt, events }
  } catch {
    return null
  }
}

function parseFeed(json: unknown): EarthquakeFeed['events'] {
  if (!isRecord(json) || !Array.isArray(json.features)) {
    throw new Error('USGS response is invalid')
  }
  const events: EarthquakeFeed['events'] = []
  for (const feature of json.features) {
    if (!isRecord(feature)) {
      continue
    }
    const properties = isRecord(feature.properties) ? feature.properties : {}
    const geometry = isRecord(feature.geometry) ? feature.geometry : {}
    const coordinates = Array.isArray(geometry.coordinates) ? geometry.coordinates : []
    const [longitude, latitude, depth] = coordinates
    const magnitude = Number(properties.mag)
    if (!Number.isFinite(magnitude) || magnitude < 4.5) {
      continue
    }
    if (typeof longitude !== 'number' || typeof latitude !== 'number') {
      continue
    }
    events.push({
      magnitude: Math.round(magnitude * 10) / 10,
      longitude: Math.max(-180, Math.min(180, longitude)),
      latitude: Math.max(-90, Math.min(90, latitude)),
      depthKm: typeof depth === 'number' && Number.isFinite(depth) ? Math.round(depth) : 0,
      place: typeof properties.place === 'string' ? properties.place : '未知位置',
      time:
        typeof properties.time === 'number' && Number.isFinite(properties.time)
          ? properties.time
          : 0
    })
  }
  return events.sort((a, b) => a.time - b.time)
}

async function fetchFeedFromUrl(url: string): Promise<EarthquakeFeed['events']> {
  const response = await net.fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) GuEarth/0.1' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
  })
  if (!response.ok) {
    throw new Error(`USGS request failed: ${response.status}`)
  }
  return parseFeed(await response.json())
}

async function fetchFeed(): Promise<EarthquakeFeed['events']> {
  if (datasetMirrorEndpoint) {
    try {
      return await fetchFeedFromUrl(mirrorEarthquakesUrl(datasetMirrorEndpoint))
    } catch {
      return fetchFeedFromUrl(EARTHQUAKE_FEED_URL)
    }
  }
  return fetchFeedFromUrl(EARTHQUAKE_FEED_URL)
}

export async function loadEarthquakeFeed(): Promise<EarthquakeFeed> {
  const cached = readCachedFeed()
  let feed: EarthquakeFeed
  try {
    const events = await fetchFeed()
    feed = { fetchedAt: Date.now(), events }
  } catch {
    if (cached) {
      return { ...cached, stale: true }
    }
    throw new Error('USGS 地震数据获取失败，请检查网络后重新启动')
  }
  await writeJson(earthquakesPath, feed).catch(() => {})
  return feed
}

function toLatLngPair(value: unknown): [number, number] | null {
  if (!Array.isArray(value) || value.length < 2) {
    return null
  }
  const [longitude, latitude] = value
  if (typeof longitude !== 'number' || typeof latitude !== 'number') {
    return null
  }
  return [longitude, latitude]
}

function normalizePolygons(
  geometry: unknown,
  transform: (lon: number, lat: number) => [number, number]
): number[][][][]
function normalizePolygons(geometry: unknown): number[][][][]
function normalizePolygons(
  geometry: unknown,
  transform?: (lon: number, lat: number) => [number, number]
): number[][][][] {
  const toPosition =
    transform ?? ((lon: number, lat: number): [number, number] => [lon, lat])
  if (!isRecord(geometry) || !Array.isArray(geometry.coordinates)) {
    return []
  }
  const sets =
    geometry.type === 'Polygon'
      ? [geometry.coordinates]
      : geometry.type === 'MultiPolygon'
        ? geometry.coordinates
        : []
  const polygons: number[][][][] = []
  for (const set of sets) {
    if (!Array.isArray(set)) {
      continue
    }
    const rings = set
      .filter((ring): ring is number[][] => Array.isArray(ring) && ring.length >= 3)
      .map(ring => ring.map(point => toPosition(point[0], point[1])))
    if (rings.length > 0) {
      polygons.push(rings)
    }
  }
  return polygons
}

function normalizeProvinceFeatures(json: unknown): ProvinceFeature[] {
  if (!isRecord(json) || !Array.isArray(json.features)) {
    return []
  }
  const features: ProvinceFeature[] = []
  for (const feature of json.features) {
    if (!isRecord(feature) || !isRecord(feature.properties)) {
      continue
    }
    const name = feature.properties.name
    const adcode = feature.properties.adcode
    const center = toLatLngPair(feature.properties.center)
    if (typeof name !== 'string' || !name || typeof adcode !== 'number' || !center) {
      continue
    }
    const centroid = toLatLngPair(feature.properties.centroid) ?? center
    const polygons = normalizePolygons(feature.geometry, gcj02ToWgs84)
    if (polygons.length === 0) {
      continue
    }
    features.push({
      name,
      adcode,
      center: gcj02ToWgs84(center[0], center[1]),
      centroid: gcj02ToWgs84(centroid[0], centroid[1]),
      polygons
    })
  }
  return features
}

export function loadProvinceGeometry(): ProvinceGeoDocument {
  if (provinceGeometry) {
    return provinceGeometry
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(provincesAssetPath, 'utf8'))
    const features = normalizeProvinceFeatures(parsed)
    if (features.length === 0) {
      throw new Error('省级行政区划数据为空')
    }
    provinceGeometry = { features }
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error))
  }
  return provinceGeometry
}

// GSHHG 陆地多边形（WGS84 原始坐标，不做 GCJ-02 转换）
export function loadHighResLandGeometry(): HighResLandGeoDocument {
  if (highResLandGeometry) {
    return highResLandGeometry
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(highResLandAssetPath, 'utf8'))
    if (!isRecord(parsed) || !Array.isArray(parsed.features) || parsed.features.length === 0) {
      throw new Error('高精度陆地掩膜数据为空')
    }
    const features: HighResLandFeature[] = []
    for (const feature of parsed.features) {
      if (!isRecord(feature)) {
        continue
      }
      const name = isRecord(feature.properties) ? feature.properties.name : undefined
      const polygons = normalizePolygons(feature.geometry)
      if (polygons.length === 0) {
        continue
      }
      features.push({ name: typeof name === 'string' && name ? name : 'land', polygons })
    }
    if (features.length === 0) {
      throw new Error('高精度陆地掩膜数据无有效多边形')
    }
    highResLandGeometry = { features }
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error))
  }
  return highResLandGeometry
}

// OSM coastline 长江口边界线（WGS84 原始坐标，不做 GCJ-02 转换）
export function loadYangtzeCoastlineGeometry(): YangtzeCoastlineDocument {
  if (yangtzeCoastlineGeometry) {
    return yangtzeCoastlineGeometry
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(yangtzeCoastlineAssetPath, 'utf8'))
    if (!isRecord(parsed) || !Array.isArray(parsed.bbox) || parsed.bbox.length !== 4) {
      throw new Error('长江口边界数据 bbox 无效')
    }
    const bbox = parsed.bbox
    if (
      bbox.some(value => typeof value !== 'number' || !Number.isFinite(value)) ||
      !Array.isArray(parsed.features) ||
      parsed.features.length === 0
    ) {
      throw new Error('长江口边界数据无效')
    }
    const lines: number[][][] = []
    for (const line of parsed.features) {
      if (!Array.isArray(line) || line.length < 2) {
        continue
      }
      const points: number[][] = []
      for (const point of line) {
        if (!Array.isArray(point) || point.length < 2) {
          continue
        }
        const [longitude, latitude] = point
        if (typeof longitude !== 'number' || typeof latitude !== 'number') {
          continue
        }
        points.push([longitude, latitude])
      }
      if (points.length >= 2) {
        lines.push(points)
      }
    }
    if (lines.length === 0) {
      throw new Error('长江口边界数据无有效线段')
    }
    const [west, south, east, north] = bbox as number[]
    yangtzeCoastlineGeometry = { bbox: [west, south, east, north], lines }
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error))
  }
  return yangtzeCoastlineGeometry
}
