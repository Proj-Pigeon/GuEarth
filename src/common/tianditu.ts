export const TIANDITU_SUBDOMAINS = ['0', '1', '2', '3', '4', '5', '6', '7'] as const

export const TIANDITU_KEY_TYPES = ['server', 'browser'] as const

export type TiandituKeyType = (typeof TIANDITU_KEY_TYPES)[number]

export const TIANDITU_DEFAULT_KEY_TYPE: TiandituKeyType = 'server'

export const TIANDITU_DEFAULT_BROWSER_REFERER = 'http://localhost/'

export const TIANDITU_CONSOLE_URL = 'https://console.tianditu.gov.cn/'

export const TIANDITU_CREDENTIAL_ID = 'tianditu'

export const TIANDITU_TERRAIN_PROVIDER_ID = 'tianditu-terrain'

export const TIANDITU_TERRAIN_MIN_LEVEL = 5

export const TIANDITU_TERRAIN_MAX_LEVEL = 11

export const TIANDITU_TERRAIN_SOURCE_GRID = 150

export const TIANDITU_TERRAIN_OUTPUT_GRID = 64

export const TIANDITU_TERRAIN_MIN_VALID_HEIGHT = -2000

export const TIANDITU_TERRAIN_MAX_VALID_HEIGHT = 10_000

export const TIANDITU_TERRAIN_INT16_BYTES =
  TIANDITU_TERRAIN_SOURCE_GRID * TIANDITU_TERRAIN_SOURCE_GRID * 2

export const TIANDITU_TERRAIN_FLOAT32_BYTES =
  TIANDITU_TERRAIN_SOURCE_GRID * TIANDITU_TERRAIN_SOURCE_GRID * 4

export const TIANDITU_TERRAIN_MIN_PAYLOAD_BYTES = 1000

export type TiandituLayerCode = 'vec' | 'cva' | 'img' | 'cia' | 'ter' | 'cta' | 'ibo'

export type TiandituBasemapProviderId = 'tianditu-vec' | 'tianditu-img' | 'tianditu-ter'

export type TiandituOverlayStyle = 'base' | 'annotation' | 'boundary'

export type TiandituElevationFormat = 'int16' | 'float32'

export interface TiandituProviderLayerConfig {
  base: TiandituLayerCode
  annotation: TiandituLayerCode
  minLevel: number
  maxLevel: number
}

export const TIANDITU_PROVIDER_LAYERS: Record<
  TiandituBasemapProviderId,
  TiandituProviderLayerConfig
> = {
  'tianditu-vec': { base: 'vec', annotation: 'cva', minLevel: 1, maxLevel: 18 },
  'tianditu-img': { base: 'img', annotation: 'cia', minLevel: 1, maxLevel: 18 },
  'tianditu-ter': { base: 'ter', annotation: 'cta', minLevel: 1, maxLevel: 14 }
}

export const TIANDITU_BOUNDARY_LAYER = {
  code: 'ibo' as TiandituLayerCode,
  minLevel: 1,
  maxLevel: 10
}

export const TIANDITU_CATEGORY_PROVIDERS: Record<
  'road' | 'satellite' | 'topo',
  TiandituBasemapProviderId
> = {
  road: 'tianditu-vec',
  satellite: 'tianditu-img',
  topo: 'tianditu-ter'
}

export const DEFAULT_CATEGORY_PROVIDERS: Record<'road' | 'satellite' | 'topo', string> = {
  road: 'osm',
  satellite: 'esri-imagery',
  topo: 'opentopomap'
}

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

export function isTiandituBasemapProviderId(id: string): id is TiandituBasemapProviderId {
  return id === 'tianditu-vec' || id === 'tianditu-img' || id === 'tianditu-ter'
}

export function isTiandituKeyType(value: unknown): value is TiandituKeyType {
  return value === 'server' || value === 'browser'
}

export function normalizeTiandituKeyType(value: unknown): TiandituKeyType {
  return isTiandituKeyType(value) ? value : TIANDITU_DEFAULT_KEY_TYPE
}

export function normalizeTiandituReferer(value: unknown): string {
  if (typeof value !== 'string') {
    return ''
  }
  const trimmed = value.trim()
  if (!trimmed) {
    return ''
  }
  if (
    /^(?:javascript|data|blob|about|mailto):/i.test(trimmed) ||
    (/^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) && !/^https?:\/\//i.test(trimmed))
  ) {
    return ''
  }
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return ''
    }
    if (!parsed.hostname) {
      return ''
    }
    return parsed.href
  } catch {
    return ''
  }
}

export function isValidTiandituRefererInput(value: string): boolean {
  const trimmed = value.trim()
  return trimmed === '' || normalizeTiandituReferer(trimmed) !== ''
}

export function tiandituSubdomain(x: number, y: number): string {
  const sum = Math.trunc(x) + Math.trunc(y)
  const index =
    ((sum % TIANDITU_SUBDOMAINS.length) + TIANDITU_SUBDOMAINS.length) % TIANDITU_SUBDOMAINS.length
  return TIANDITU_SUBDOMAINS.at(index) ?? '0'
}

export function tiandituProviderLayerConfig(
  providerId: string
): TiandituProviderLayerConfig | undefined {
  switch (providerId) {
    case 'tianditu-vec': {
      return TIANDITU_PROVIDER_LAYERS['tianditu-vec']
    }
    case 'tianditu-img': {
      return TIANDITU_PROVIDER_LAYERS['tianditu-img']
    }
    case 'tianditu-ter': {
      return TIANDITU_PROVIDER_LAYERS['tianditu-ter']
    }
    default: {
      return undefined
    }
  }
}

export function tiandituLayerSpec(
  providerId: string,
  styleId: string
): { code: TiandituLayerCode; minLevel: number; maxLevel: number } | undefined {
  const config = tiandituProviderLayerConfig(providerId)
  if (!config) {
    return undefined
  }
  if (styleId === 'base' || styleId === 'standard' || styleId === 'default') {
    return { code: config.base, minLevel: config.minLevel, maxLevel: config.maxLevel }
  }
  if (styleId === 'annotation') {
    return { code: config.annotation, minLevel: config.minLevel, maxLevel: config.maxLevel }
  }
  if (styleId === 'boundary') {
    return { ...TIANDITU_BOUNDARY_LAYER }
  }
  return undefined
}

export function tiandituWmtsTileUrl(
  layer: TiandituLayerCode,
  level: number,
  x: number,
  y: number,
  token: string
): string {
  const subdomain = tiandituSubdomain(x, y)
  return `https://t${subdomain}.tianditu.gov.cn/${layer}_w/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${layer}&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX=${level}&TILEROW=${y}&TILECOL=${x}&tk=${encodeURIComponent(token)}`
}

export function tiandituTerrainTileUrl(level: number, x: number, y: number, token: string): string {
  const subdomain = tiandituSubdomain(x, y)
  return `https://t${subdomain}.tianditu.gov.cn/mapservice/swdx?T=elv_c&x=${x}&y=${y}&l=${level + 1}&tk=${encodeURIComponent(token)}`
}

export function tiandituRequestHeaders(
  keyType: TiandituKeyType,
  referer = '',
  appVersion = '1.0.0'
): Record<string, string> {
  if (keyType === 'browser') {
    const resolvedReferer = normalizeTiandituReferer(referer) || TIANDITU_DEFAULT_BROWSER_REFERER
    return {
      'User-Agent': BROWSER_USER_AGENT,
      Accept: 'image/webp,image/apng,image/*,*/*;q=0.8',
      Referer: resolvedReferer
    }
  }
  return {
    'User-Agent': `GuEarth/${appVersion}`,
    Accept: 'image/webp,image/apng,image/*,*/*;q=0.8'
  }
}

export function detectTiandituElevationFormat(byteLength: number): TiandituElevationFormat | null {
  if (byteLength === TIANDITU_TERRAIN_INT16_BYTES) {
    return 'int16'
  }
  if (byteLength === TIANDITU_TERRAIN_FLOAT32_BYTES) {
    return 'float32'
  }
  return null
}

export function decodeTiandituElevationGrid(
  raw: Uint8Array,
  format?: TiandituElevationFormat
): Int16Array | null {
  const resolvedFormat = format ?? detectTiandituElevationFormat(raw.byteLength)
  if (!resolvedFormat) {
    return null
  }
  const bytesPerSample = resolvedFormat === 'float32' ? 4 : 2
  const expectedBytes = TIANDITU_TERRAIN_SOURCE_GRID * TIANDITU_TERRAIN_SOURCE_GRID * bytesPerSample
  if (raw.byteLength !== expectedBytes) {
    return null
  }
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  const outputSize = TIANDITU_TERRAIN_OUTPUT_GRID
  const result = new Int16Array(outputSize * outputSize)
  const sourceMaxIndex = TIANDITU_TERRAIN_SOURCE_GRID - 1
  const outputMaxIndex = outputSize - 1

  for (let row = 0; row < outputSize; row += 1) {
    const srcRow = Math.trunc((sourceMaxIndex * row) / outputMaxIndex)
    for (let col = 0; col < outputSize; col += 1) {
      const srcCol = Math.trunc((sourceMaxIndex * col) / outputMaxIndex)
      const offset = bytesPerSample * (TIANDITU_TERRAIN_SOURCE_GRID * srcRow + srcCol)
      let elevation =
        resolvedFormat === 'float32' ? view.getFloat32(offset, true) : view.getInt16(offset, true)
      if (
        !Number.isFinite(elevation) ||
        elevation < TIANDITU_TERRAIN_MIN_VALID_HEIGHT ||
        elevation > TIANDITU_TERRAIN_MAX_VALID_HEIGHT
      ) {
        elevation = 0
      }
      result[row * outputSize + col] = Math.round(elevation)
    }
  }
  return result
}

export function describeTiandituHttpFailure(status: number, bodyText = ''): string {
  const normalized = bodyText.trim()
  const lowered = normalized.toLowerCase()
  if (
    normalized.includes('浏览器端') ||
    normalized.includes('服务端') ||
    lowered.includes('key类型') ||
    normalized.includes('301013')
  ) {
    return '密钥类型不匹配，请切换密钥类型后重试'
  }
  if (normalized.includes('白名单') || normalized.includes('域名') || lowered.includes('referer')) {
    return '来源网址未在白名单中，请检查后重试'
  }
  if (
    status === 401 ||
    normalized.includes('非法') ||
    normalized.includes('无效') ||
    normalized.includes('不存在') ||
    normalized.includes('未授权')
  ) {
    return '密钥无效，请检查后重试'
  }
  if (
    status === 429 ||
    normalized.includes('配额') ||
    normalized.includes('超限') ||
    normalized.includes('上限') ||
    normalized.includes('频率')
  ) {
    return '请求过于频繁或已达今日上限，请稍后再试'
  }
  if (status === 403) {
    return '请求被拒绝，请检查密钥类型或白名单设置'
  }
  if (status >= 500) {
    return '天地图服务暂时不可用，请稍后重试'
  }
  return '连接失败，请检查网络或密钥设置'
}
