import { UrlTemplateImageryProvider, WebMercatorTilingScheme } from 'cesium'

import {
  isTiandituBasemapProviderId,
  TIANDITU_BOUNDARY_LAYER,
  TIANDITU_PROVIDER_LAYERS
} from '../../../common/tianditu.ts'

interface BasemapOption {
  minimumLevel?: number
  maximumLevel: number
  credit: string
  useWebMercator?: boolean
}

const TIANDITU_CREDIT = '© 国家地理信息公共服务平台 天地图'

const basemapOptions: Record<string, BasemapOption> = {
  osm: { maximumLevel: 19, credit: '© OpenStreetMap contributors' },
  'esri-imagery': { maximumLevel: 23, credit: '© Esri' },
  opentopomap: { maximumLevel: 17, credit: '© OpenTopoMap contributors' },
  baidu: { maximumLevel: 19, credit: '© 百度地图' },
  'viirs-night': { maximumLevel: 8, credit: 'NASA GIBS / Black Marble (VIIRS)' },
  'tianditu-vec': {
    minimumLevel: TIANDITU_PROVIDER_LAYERS['tianditu-vec'].minLevel,
    maximumLevel: TIANDITU_PROVIDER_LAYERS['tianditu-vec'].maxLevel,
    credit: TIANDITU_CREDIT,
    useWebMercator: true
  },
  'tianditu-img': {
    minimumLevel: TIANDITU_PROVIDER_LAYERS['tianditu-img'].minLevel,
    maximumLevel: TIANDITU_PROVIDER_LAYERS['tianditu-img'].maxLevel,
    credit: TIANDITU_CREDIT,
    useWebMercator: true
  },
  'tianditu-ter': {
    minimumLevel: TIANDITU_PROVIDER_LAYERS['tianditu-ter'].minLevel,
    maximumLevel: TIANDITU_PROVIDER_LAYERS['tianditu-ter'].maxLevel,
    credit: TIANDITU_CREDIT,
    useWebMercator: true
  }
}

export type BasemapCompanionKind = 'boundary' | 'annotation'

export interface BasemapCompanionProvider {
  kind: BasemapCompanionKind
  provider: UrlTemplateImageryProvider
}

export function createBasemapImageryProvider(
  id: string,
  styleId: string
): UrlTemplateImageryProvider {
  const options = basemapOptions[id]
  if (!options) {
    throw new Error(`Unknown basemap provider: ${id}`)
  }
  return new UrlTemplateImageryProvider({
    url: `guearth-tile://${id}/${styleId}/{z}/{x}/{y}`,
    minimumLevel: options.minimumLevel,
    maximumLevel: options.maximumLevel,
    credit: options.credit,
    ...(options.useWebMercator ? { tilingScheme: new WebMercatorTilingScheme() } : {})
  })
}

export function createBasemapCompanionProviders(id: string): BasemapCompanionProvider[] {
  if (!isTiandituBasemapProviderId(id)) {
    return []
  }
  const config = TIANDITU_PROVIDER_LAYERS[id]
  return [
    {
      kind: 'boundary',
      provider: new UrlTemplateImageryProvider({
        url: `guearth-tile://${id}/boundary/{z}/{x}/{y}`,
        minimumLevel: TIANDITU_BOUNDARY_LAYER.minLevel,
        maximumLevel: TIANDITU_BOUNDARY_LAYER.maxLevel,
        tilingScheme: new WebMercatorTilingScheme(),
        credit: TIANDITU_CREDIT
      })
    },
    {
      kind: 'annotation',
      provider: new UrlTemplateImageryProvider({
        url: `guearth-tile://${id}/annotation/{z}/{x}/{y}`,
        minimumLevel: config.minLevel,
        maximumLevel: config.maxLevel,
        tilingScheme: new WebMercatorTilingScheme(),
        credit: TIANDITU_CREDIT
      })
    }
  ]
}
