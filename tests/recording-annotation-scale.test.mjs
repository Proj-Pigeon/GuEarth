import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

import { test } from 'vite-plus/test'

import {
  ANNOTATION_BASELINE_FONT_SIZE,
  ANNOTATION_LEGIBILITY_FRAME_SHARE,
  OVERLAY_RASTER_SCALE_LIMIT,
  overlayRasterScale,
  recordingAnnotationScale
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
  const shareAt = height =>
    (ANNOTATION_BASELINE_FONT_SIZE * recordingAnnotationScale(height)) / height
  for (const height of [720, 1080, 1440, 2160]) {
    const share = shareAt(height)
    assert.ok(
      share >= 0.025 && share <= 0.03,
      `${height}p 字号占帧高 ${(share * 100).toFixed(2)}%，应落在 2.5–3%`
    )
  }
})

test('the annotation baseline tracks the drawing default that shapes are authored with', () => {
  assert.match(drawingSource, new RegExp(`fontSize: ${ANNOTATION_BASELINE_FONT_SIZE},`))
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

test('the overlay canvas supersamples with the annotation scale and stays bounded', () => {
  assert.equal(overlayRasterScale(recordingAnnotationScale(720)), recordingAnnotationScale(720))
  assert.equal(overlayRasterScale(recordingAnnotationScale(1080)), OVERLAY_RASTER_SCALE_LIMIT)
  assert.equal(overlayRasterScale(recordingAnnotationScale(2160)), OVERLAY_RASTER_SCALE_LIMIT)
  assert.equal(overlayRasterScale(0.5), 1)
})

test('the offscreen recorder scales labels, markers, strokes and the overlay canvas', () => {
  assert.match(offscreenSource, /fontSize: annotation\.fontSize \* annotationScale/)
  assert.match(offscreenSource, /lineWidth: annotation\.lineWidth \* annotationScale/)
  assert.match(offscreenSource, /pointGraphics\(color, annotationScale\)/)
  assert.match(offscreenSource, /const rasterScale = overlayRasterScale\(annotationScale\)/)
  assert.match(offscreenSource, /applyRecordingAnnotationScale\(script\.height\)/)
})
