import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

import * as Cesium from 'cesium'
import { test } from 'vite-plus/test'

import {
  decodeTiandituElevationGrid,
  describeTiandituHttpFailure,
  detectTiandituElevationFormat,
  isTiandituBasemapProviderId,
  isValidTiandituRefererInput,
  normalizeTiandituKeyType,
  normalizeTiandituReferer,
  TIANDITU_TERRAIN_FLOAT32_BYTES,
  TIANDITU_TERRAIN_INT16_BYTES,
  TIANDITU_TERRAIN_OUTPUT_GRID,
  TIANDITU_TERRAIN_SOURCE_GRID,
  tiandituLayerSpec,
  tiandituRequestHeaders,
  tiandituSubdomain,
  tiandituTerrainTileUrl,
  tiandituWmtsTileUrl
} from '../src/common/tianditu.ts'
import { createBasemapCompanionProviders } from '../src/renderer/src/composables/basemapImagery.ts'
import {
  sampleTerrainHeights,
  tiandituFallbackLevels
} from '../src/renderer/src/composables/terrainSampling.ts'
import { TiandituTerrainProvider } from '../src/renderer/src/terrain/tiandituTerrain.ts'

test('tianditu WMTS and terrain URLs follow official service templates', () => {
  assert.equal(tiandituSubdomain(0, 0), '0')
  assert.equal(tiandituSubdomain(3, 4), '7')
  assert.equal(tiandituSubdomain(5, 4), '1')
  assert.equal(tiandituSubdomain(-1, 0), '7')

  const vecUrl = tiandituWmtsTileUrl('vec', 5, 26, 12, 'key+1/2')
  assert.equal(
    vecUrl,
    'https://t6.tianditu.gov.cn/vec_w/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=vec&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX=5&TILEROW=12&TILECOL=26&tk=key%2B1%2F2'
  )

  const terrainUrl = tiandituTerrainTileUrl(11, 1600, 500, 'demo-key')
  assert.equal(
    terrainUrl,
    'https://t4.tianditu.gov.cn/mapservice/swdx?T=elv_c&x=1600&y=500&l=12&tk=demo-key'
  )
})

test('tianditu layer specs map base, annotation, and boundary zoom limits', () => {
  assert.equal(isTiandituBasemapProviderId('tianditu-vec'), true)
  assert.equal(isTiandituBasemapProviderId('tianditu-img'), true)
  assert.equal(isTiandituBasemapProviderId('tianditu-ter'), true)
  assert.equal(isTiandituBasemapProviderId('osm'), false)

  assert.deepEqual(tiandituLayerSpec('tianditu-vec', 'base'), {
    code: 'vec',
    minLevel: 1,
    maxLevel: 18
  })
  assert.deepEqual(tiandituLayerSpec('tianditu-img', 'annotation'), {
    code: 'cia',
    minLevel: 1,
    maxLevel: 18
  })
  assert.deepEqual(tiandituLayerSpec('tianditu-ter', 'base'), {
    code: 'ter',
    minLevel: 1,
    maxLevel: 14
  })
  assert.deepEqual(tiandituLayerSpec('tianditu-ter', 'boundary'), {
    code: 'ibo',
    minLevel: 1,
    maxLevel: 10
  })
  assert.equal(tiandituLayerSpec('tianditu-vec', 'unknown'), undefined)
})

test('tianditu request headers adapt between server and browser key types', () => {
  assert.equal(normalizeTiandituKeyType('browser'), 'browser')
  assert.equal(normalizeTiandituKeyType('other'), 'server')

  const serverHeaders = tiandituRequestHeaders('server', 'https://example.com', '0.2.1')
  assert.equal(serverHeaders['User-Agent'], 'GuEarth/0.2.1')
  assert.equal(serverHeaders.Referer, undefined)

  const browserDefaultHeaders = tiandituRequestHeaders('browser', '')
  assert.match(browserDefaultHeaders['User-Agent'], /Mozilla\/5\.0/)
  assert.equal(browserDefaultHeaders.Referer, 'http://localhost/')

  const browserCustomHeaders = tiandituRequestHeaders('browser', 'map.example.edu.cn')
  assert.equal(browserCustomHeaders.Referer, 'https://map.example.edu.cn/')

  assert.equal(
    normalizeTiandituReferer('https://earth.example.com/app'),
    'https://earth.example.com/app'
  )
  assert.equal(normalizeTiandituReferer('localhost:8080'), 'https://localhost:8080/')
  assert.equal(normalizeTiandituReferer('ftp://invalid.example.com'), '')
  assert.equal(normalizeTiandituReferer('javascript:alert(1)'), '')
  assert.equal(isValidTiandituRefererInput(''), true)
  assert.equal(isValidTiandituRefererInput('https://earth.example.com'), true)
  assert.equal(isValidTiandituRefererInput('ftp://invalid.example.com'), false)
})

test('tianditu elevation grid decodes int16 and float32 payloads and clamps outliers', () => {
  assert.equal(detectTiandituElevationFormat(TIANDITU_TERRAIN_INT16_BYTES), 'int16')
  assert.equal(detectTiandituElevationFormat(TIANDITU_TERRAIN_FLOAT32_BYTES), 'float32')
  assert.equal(detectTiandituElevationFormat(128), null)

  const int16Source = new Int16Array(TIANDITU_TERRAIN_SOURCE_GRID * TIANDITU_TERRAIN_SOURCE_GRID)
  int16Source.fill(520)
  int16Source[0] = 8848
  int16Source[TIANDITU_TERRAIN_SOURCE_GRID - 1] = -154
  int16Source[TIANDITU_TERRAIN_SOURCE_GRID * (TIANDITU_TERRAIN_SOURCE_GRID - 1)] = -32_768
  int16Source[int16Source.length - 1] = 25_000

  const decodedInt16 = decodeTiandituElevationGrid(
    new Uint8Array(int16Source.buffer, int16Source.byteOffset, int16Source.byteLength)
  )
  assert.ok(decodedInt16)
  assert.equal(decodedInt16.length, TIANDITU_TERRAIN_OUTPUT_GRID * TIANDITU_TERRAIN_OUTPUT_GRID)
  assert.equal(decodedInt16[0], 8848)
  assert.equal(decodedInt16[TIANDITU_TERRAIN_OUTPUT_GRID - 1], -154)
  assert.equal(decodedInt16[TIANDITU_TERRAIN_OUTPUT_GRID * (TIANDITU_TERRAIN_OUTPUT_GRID - 1)], 0)
  assert.equal(decodedInt16[decodedInt16.length - 1], 0)
  assert.equal(decodedInt16[TIANDITU_TERRAIN_OUTPUT_GRID * 10 + 10], 520)

  const floatSource = new Float32Array(TIANDITU_TERRAIN_SOURCE_GRID * TIANDITU_TERRAIN_SOURCE_GRID)
  floatSource.fill(1234.6)
  const decodedFloat = decodeTiandituElevationGrid(
    new Uint8Array(floatSource.buffer, floatSource.byteOffset, floatSource.byteLength),
    'float32'
  )
  assert.ok(decodedFloat)
  assert.equal(decodedFloat[0], 1235)
  assert.equal(decodeTiandituElevationGrid(new Uint8Array(64)), null)
})

test('tianditu failure descriptions are concise, jargon-free, and avoid corner brackets', () => {
  const messages = [
    describeTiandituHttpFailure(403, '{"msg":"key权限为浏览器端，请使用浏览器访问"}'),
    describeTiandituHttpFailure(403, '{"msg":"域名白名单校验失败"}'),
    describeTiandituHttpFailure(401, '{"msg":"非法Key"}'),
    describeTiandituHttpFailure(429, ''),
    describeTiandituHttpFailure(403, ''),
    describeTiandituHttpFailure(503, '')
  ]
  for (const message of messages) {
    assert.ok(message.length > 0)
    assert.doesNotMatch(message, /[「」『』]/)
    assert.doesNotMatch(message, /HTTP|WMTS|Token|Referer|User-Agent|EPSG/i)
  }
})

test('companion imagery stack places boundaries beneath annotations for tianditu basemaps', () => {
  const companions = createBasemapCompanionProviders('tianditu-img')
  assert.deepEqual(
    companions.map(item => item.kind),
    ['boundary', 'annotation']
  )
  assert.deepEqual(createBasemapCompanionProviders('osm'), [])
})

test('main process and UI wire tianditu protocol, key test IPC, and standard quotes', async () => {
  const [mainSource, layerPanelSource, mapSettingsSource] = await Promise.all([
    readFile(new URL('../src/main/index.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/renderer/src/components/LayerPanel.tsx', import.meta.url), 'utf8'),
    readFile(
      new URL('../src/renderer/src/components/settings/MapSettings.tsx', import.meta.url),
      'utf8'
    )
  ])
  assert.match(mainSource, /settings:test-tianditu-key/)
  assert.match(mainSource, /serveTiandituTerrainTile/)
  assert.doesNotMatch(layerPanelSource, /[「」『』]/)
  assert.doesNotMatch(mapSettingsSource, /[「」『』]/)
  assert.doesNotMatch(mapSettingsSource, /WMTS|Token|User-Agent/i)
})

test('tianditu fallback sampling skips synthetic levels below 5 and preserves real zero elevation', async () => {
  assert.deepEqual(tiandituFallbackLevels(undefined), [11, 9, 7, 5])
  assert.deepEqual(tiandituFallbackLevels(4), [])

  const provider = new TiandituTerrainProvider()
  const positions = [Cesium.Cartographic.fromDegrees(120, 30)]
  const attemptedLevels = []
  const sampleMostDetailed = async () => {
    throw new Error('detail unavailable')
  }
  const sampleAtLevel = async (_provider, level) => {
    attemptedLevels.push(level)
    throw new Error('level unavailable')
  }

  const unloaded = await sampleTerrainHeights(provider, positions, {
    sampleMostDetailed,
    sampleAtLevel
  })
  assert.deepEqual(attemptedLevels, [11, 9, 7, 5])
  assert.equal(unloaded[0].height, null)

  const loadedFallback = await sampleTerrainHeights(provider, positions, {
    sampleMostDetailed,
    sampleAtLevel,
    loadedHeight: () => 42
  })
  assert.equal(loadedFallback[0].height, 42)
  assert.equal(loadedFallback[0].source, 'loaded-tiles')

  const realSeaLevel = await sampleTerrainHeights(provider, positions, {
    sampleMostDetailed: async (_provider, cartographics) => {
      cartographics[0].height = 0
    }
  })
  assert.equal(realSeaLevel[0].height, 0)
  assert.equal(realSeaLevel[0].source, 'tianditu-terrain')
})
