export const ANNOTATION_LEGIBILITY_FRAME_SHARE = 0.027

export const ANNOTATION_BASELINE_FONT_SIZE = 13

export const OVERLAY_RASTER_SCALE_LIMIT = 2

const UNIT_SCALE = 1

export function recordingAnnotationScale(outputHeight: number): number {
  if (!Number.isFinite(outputHeight) || outputHeight <= 0) {
    return UNIT_SCALE
  }
  const legibleFontSize = outputHeight * ANNOTATION_LEGIBILITY_FRAME_SHARE
  return Math.max(UNIT_SCALE, legibleFontSize / ANNOTATION_BASELINE_FONT_SIZE)
}

export function overlayRasterScale(annotationScale: number): number {
  if (!Number.isFinite(annotationScale) || annotationScale < UNIT_SCALE) {
    return UNIT_SCALE
  }
  return Math.min(OVERLAY_RASTER_SCALE_LIMIT, annotationScale)
}
