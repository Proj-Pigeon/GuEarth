import assert from 'node:assert/strict'

import {
  GeographicProjection,
  GeometryInstance,
  Matrix4,
  PrimitivePipeline,
  RectangleGeometry
} from 'cesium'
import { test } from 'vite-plus/test'

import { beltRectangle, pressureBelts } from '../src/renderer/src/thematic/pressureBelts.ts'

test('pressure belt fills combine across the antimeridian throughout the seasonal shift', () => {
  for (const month of [1, 2.5, 7]) {
    const instances = pressureBelts.map(belt => {
      const rectangle = beltRectangle(belt, month)
      assert.equal(rectangle.width, 2 * Math.PI)
      assert.ok(rectangle.south < rectangle.north)
      const shadowVolume = RectangleGeometry.createShadowVolume(
        new RectangleGeometry({ rectangle }),
        () => -100_000,
        (granularity, ellipsoid) =>
          9000 + ellipsoid.maximumRadius * (1 / Math.cos(granularity / 2) - 1)
      )
      const geometry = RectangleGeometry.createGeometry(shadowVolume)
      assert.ok(geometry)
      return new GeometryInstance({ geometry })
    })
    const { geometries } = PrimitivePipeline.combineGeometry({
      instances,
      projection: new GeographicProjection(),
      scene3DOnly: false,
      elementIndexUintSupported: true,
      modelMatrix: Matrix4.clone(Matrix4.IDENTITY)
    })
    assert.ok(geometries.some(geometry => geometry.indices.length > 0))
  }
})
