import { isCredentialConfigured, useGlobeStore } from '@renderer/stores/globe'
import * as Cesium from 'cesium'

import { logger } from '../../../common/logger'
import {
  attachOriginTerrainFallback,
  withoutTileAvailability
} from '../../../common/terrainAvailability'
import type { TerrainProviderId } from '../../../common/terrainProviders'
import { TIANDITU_CREDENTIAL_ID } from '../../../common/tianditu'
import { mirrorArcGisTerrainUrl, mirrorEndpointLabel } from '../../../common/tileMirror'
import type { MirrorEndpointId } from '../../../common/tileMirror'
import { TiandituTerrainProvider } from './tiandituTerrain'

const arcgisTerrainUrl =
  'https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/Terrain3D/ImageServer'

function activeTerrainMirrorEndpoint(): MirrorEndpointId | null {
  try {
    const store = useGlobeStore.getState()
    return store.tileMirrorMode === 'on' ? store.activeMirrorEndpoint : null
  } catch {
    return null
  }
}

async function createArcGisTerrain(): Promise<Cesium.ArcGISTiledElevationTerrainProvider> {
  const createProvider = async (url: string): Promise<Cesium.ArcGISTiledElevationTerrainProvider> =>
    withoutTileAvailability(await Cesium.ArcGISTiledElevationTerrainProvider.fromUrl(url))
  const createOrigin = (): Promise<Cesium.ArcGISTiledElevationTerrainProvider> =>
    createProvider(arcgisTerrainUrl)
  const mirrorEndpoint = activeTerrainMirrorEndpoint()
  if (mirrorEndpoint) {
    try {
      const mirrorProvider = await createProvider(mirrorArcGisTerrainUrl(mirrorEndpoint))
      return attachOriginTerrainFallback<
        Cesium.TerrainData,
        Cesium.Request,
        Cesium.ArcGISTiledElevationTerrainProvider
      >(mirrorProvider, createOrigin)
    } catch (error) {
      logger.warn(
        'terrain',
        `全球 3D 地形镜像源（${mirrorEndpointLabel(mirrorEndpoint)}）不可用，已回退到原地形源`,
        error
      )
      return createOrigin()
    }
  }
  return createOrigin()
}

async function hasTiandituCredential(): Promise<boolean> {
  try {
    const store = useGlobeStore.getState()
    if (store.settingsHydrated) {
      return isCredentialConfigured(store.providerCredentials, TIANDITU_CREDENTIAL_ID)
    }
  } catch {
    void 0
  }
  if (
    typeof window !== 'undefined' &&
    typeof window.guEarth?.settings?.hasProviderApiKey === 'function'
  ) {
    try {
      const status = await window.guEarth.settings.hasProviderApiKey(TIANDITU_CREDENTIAL_ID)
      return status.configured
    } catch {
      return false
    }
  }
  return false
}

async function createTiandituTerrain(): Promise<TiandituTerrainProvider> {
  if (!(await hasTiandituCredential())) {
    throw new Error('天地图 3D 地形需先配置密钥，请在“设置 → 地图”中配置后重试')
  }
  return new TiandituTerrainProvider()
}

export const terrainRegistry: Record<TerrainProviderId, () => Promise<Cesium.TerrainProvider>> = {
  ellipsoid: async () => new Cesium.EllipsoidTerrainProvider(),
  'arcgis-terrain': createArcGisTerrain,
  'tianditu-terrain': () => createTiandituTerrain(),
  'cesium-world-terrain': () =>
    Cesium.CesiumTerrainProvider.fromUrl(Cesium.IonResource.fromAssetId(1), {
      requestVertexNormals: true
    })
}

export function terrainProviderFactory(id: string): () => Promise<Cesium.TerrainProvider> {
  const registry: Record<string, (() => Promise<Cesium.TerrainProvider>) | undefined> =
    terrainRegistry
  return registry[id] ?? terrainRegistry.ellipsoid
}
