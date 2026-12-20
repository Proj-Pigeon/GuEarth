import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

import { test } from 'vite-plus/test'

import {
  ANNOTATION_BASELINE_FONT_SIZE,
  ANNOTATION_LEGIBILITY_FRAME_SHARE,
  OVERLAY_RASTER_SCALE_LIMIT,
  overlayRasterScale,
  recordingAnnotationScale,
  recordingGeometryScale,
  scaledRecordingFontSize
} from '../src/common/recordingAnnotationScale.ts'

const drawingSource = await readFile(
  new URL('../src/renderer/src/stores/drawing.ts', import.meta.url),
  'utf8'
)
const offscreenSource = await readFile(
  new URL('../src/renderer/src/offscreen.tsx', import.meta.url),
  'utf8'
)

test('the default annotation font keeps its share of the recorded frame height', () => {
  for (const height of [720, 1080, 1440, 2160]) {
    const fontSize = scaledRecordingFontSize(ANNOTATION_BASELINE_FONT_SIZE, height)
    assert.ok(Number.isInteger(fontSize))
    const share = fontSize / height
    assert.ok(
      share >= 0.025 && share <= 0.03,
      `${height}p 字号占帧高 ${(share * 100).toFixed(2)}%，应落在 2.5–3%`
    )
  }
})

test('larger authored fonts scale proportionally with output height and stay capped', () => {
  assert.equal(scaledRecordingFontSize(36, 720), 36)
  assert.equal(scaledRecordingFontSize(72, 720), 72)
  assert.equal(scaledRecordingFontSize(36, 1080), 54)
  assert.equal(scaledRecordingFontSize(72, 1080), 108)
  assert.equal(scaledRecordingFontSize(96, 1080), 108)
  assert.equal(scaledRecordingFontSize(96, 2160), 216)
  assert.equal(recordingGeometryScale(720), 1)
  assert.equal(recordingGeometryScale(1080), 1.5)
})

test('font scaling follows the drawn frame height so a smaller capture keeps its output share', () => {
  const captureHeight = 694
  const outputHeight = 1080
  const fontSize = scaledRecordingFontSize(ANNOTATION_BASELINE_FONT_SIZE, captureHeight)
  assert.equal(fontSize, 19)
  const outputShare = (fontSize * (outputHeight / captureHeight)) / outputHeight
  assert.ok(
    outputShare >= 0.025 && outputShare <= 0.03,
    `放大到 ${outputHeight}p 后字号占帧高 ${(outputShare * 100).toFixed(2)}%，应落在 2.5–3%`
  )
})

test('the annotation baseline tracks the drawing default that shapes are authored with', () => {
  assert.ok(drawingSource.includes(`fontSize: ${ANNOTATION_BASELINE_FONT_SIZE},`))
  assert.ok(ANNOTATION_LEGIBILITY_FRAME_SHARE >= 0.025)
  assert.ok(ANNOTATION_LEGIBILITY_FRAME_SHARE <= 0.03)
})

test('the scale never shrinks annotations below their authored size', () => {
  assert.equal(recordingAnnotationScale(0), 1)
  assert.equal(recordingAnnotationScale(Number.NaN), 1)
  assert.equal(recordingAnnotationScale(480), 1)
  assert.ok(recordingAnnotationScale(1080) > recordingAnnotationScale(720))
  assert.ok(recordingAnnotationScale(2160) > recordingAnnotationScale(1080))
})

test('the overlay canvas avoids fractional scaling when already at output height and supersamples when clamped', () => {
  assert.equal(overlayRasterScale(720, 720), 1)
  assert.equal(overlayRasterScale(1080, 1080), 1)
  assert.equal(overlayRasterScale(1080, 693), 1080 / 693)
  assert.equal(overlayRasterScale(2160, 720), OVERLAY_RASTER_SCALE_LIMIT)
  assert.equal(overlayRasterScale(0, 720), 1)
  assert.equal(overlayRasterScale(1080, 0), 1)
})

test('the offscreen recorder scales labels, markers, strokes and the overlay canvas', () => {
  assert.match(offscreenSource, /const frameHeight = drawnFrameHeight\(\)/)
  assert.match(offscreenSource, /const annotationScale = recordingGeometryScale\(frameHeight\)/)
  assert.match(
    offscreenSource,
    /fontSize: scaledRecordingFontSize\(annotation\.fontSize, frameHeight\)/
  )
  assert.match(offscreenSource, /lineWidth: annotation\.lineWidth \* annotationScale/)
  assert.match(offscreenSource, /pointGraphics\(color, annotationScale\)/)
  assert.match(
    offscreenSource,
    /const rasterScale = overlayRasterScale\(recordingOutputHeight, cssHeight\)/
  )
  assert.match(
    offscreenSource,
    /const label = shapeLabelOptions\(shape, cartesians, undefined, annotationScale\)/
  )
  assert.equal(
    offscreenSource.match(/applyRecordingAnnotationScale\(script\.height\)/g)?.length,
    2,
    'prepare 与 play 两条入口都应设置录制标注缩放'
  )
  assert.match(
    offscreenSource,
    /function drawnFrameHeight\(\): number \{\r?\n\s+return Math\.max\(2, viewer\.canvas\.clientHeight \|\| window\.innerHeight\)\r?\n\}/
  )
})
