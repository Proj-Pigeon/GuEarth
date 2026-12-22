import * as Cesium from 'cesium'

import {
  decodeTiandituElevationGrid,
  TIANDITU_TERRAIN_MAX_LEVEL,
  TIANDITU_TERRAIN_MIN_LEVEL,
  TIANDITU_TERRAIN_OUTPUT_GRID,
  TIANDITU_TERRAIN_PROVIDER_ID
} from '../../../common/tianditu.ts'

function createGlobalAvailability(
  tilingScheme: Cesium.TilingScheme,
  maxLevel: number
): Cesium.TileAvailability {
  const availability = new Cesium.TileAvailability(tilingScheme, maxLevel)
  for (let level = 0; level <= maxLevel; level += 1) {
    const xTiles = tilingScheme.getNumberOfXTilesAtLevel(level)
    const yTiles = tilingScheme.getNumberOfYTilesAtLevel(level)
    availability.addAvailableTileRange(level, 0, 0, xTiles - 1, yTiles - 1)
  }
  return availability
}

export class TiandituTerrainProvider implements Cesium.TerrainProvider {
  readonly errorEvent = new Cesium.Event<Cesium.TerrainProvider.ErrorEvent>()
  readonly credit = new Cesium.Credit('© 国家地理信息公共服务平台 天地图')
  readonly tilingScheme: Cesium.TilingScheme
  readonly hasWaterMask = false
  readonly hasVertexNormals = false
  readonly availability: Cesium.TileAvailability

  private readonly maxLevel = TIANDITU_TERRAIN_MAX_LEVEL
  private readonly levelZeroMaximumGeometricError: number
  private readonly flatZeroHeights = new Int16Array(
    TIANDITU_TERRAIN_OUTPUT_GRID * TIANDITU_TERRAIN_OUTPUT_GRID
  )

  constructor(ellipsoid: Cesium.Ellipsoid = Cesium.Ellipsoid.WGS84) {
    this.tilingScheme = new Cesium.GeographicTilingScheme({ ellipsoid })
    this.availability = createGlobalAvailability(this.tilingScheme, TIANDITU_TERRAIN_MAX_LEVEL)
    this.levelZeroMaximumGeometricError =
      Cesium.TerrainProvider.getEstimatedLevelZeroGeometricErrorForAHeightmap(
        ellipsoid,
        TIANDITU_TERRAIN_OUTPUT_GRID,
        this.tilingScheme.getNumberOfXTilesAtLevel(0)
      )
  }

  getLevelMaximumGeometricError(level: number): number {
    return this.levelZeroMaximumGeometricError / (1 << level)
  }

  getTileDataAvailable(_x: number, _y: number, level: number): boolean {
    return level >= 0 && level <= this.maxLevel
  }

  loadTileDataAvailability(): undefined {
    void this.availability
  }

  requestTileGeometry(
    x: number,
    y: number,
    level: number,
    request?: Cesium.Request
  ): Promise<Cesium.TerrainData> | undefined {
    if (level < 0 || level > TIANDITU_TERRAIN_MAX_LEVEL) {
      return undefined
    }
    if (level < TIANDITU_TERRAIN_MIN_LEVEL) {
      return Promise.resolve(
        new Cesium.HeightmapTerrainData({
          buffer: this.flatZeroHeights,
          width: TIANDITU_TERRAIN_OUTPUT_GRID,
          height: TIANDITU_TERRAIN_OUTPUT_GRID,
          childTileMask: 15
        })
      )
    }
    const url = `guearth-tile://${TIANDITU_TERRAIN_PROVIDER_ID}/elv/${level}/${x}/${y}`
    const resourcePromise = Cesium.Resource.fetchArrayBuffer({ url, request })
    if (!resourcePromise) {
      return undefined
    }
    return resourcePromise.then(arrayBuffer => {
      const heights = decodeTiandituElevationGrid(new Uint8Array(arrayBuffer))
      if (!heights) {
        throw new Error('无效的天地图高程瓦片')
      }
      return new Cesium.HeightmapTerrainData({
        buffer: heights,
        width: TIANDITU_TERRAIN_OUTPUT_GRID,
        height: TIANDITU_TERRAIN_OUTPUT_GRID,
        childTileMask: level < TIANDITU_TERRAIN_MAX_LEVEL ? 15 : 0
      })
    })
  }
}
