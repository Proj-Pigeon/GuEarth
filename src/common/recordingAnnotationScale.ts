export const ANNOTATION_LEGIBILITY_FRAME_SHARE = 0.027

export const ANNOTATION_BASELINE_FONT_SIZE = 13

export const ANNOTATION_REFERENCE_HEIGHT = 720

export const ANNOTATION_MAX_FRAME_FONT_SHARE = 0.1

export const OVERLAY_RASTER_SCALE_LIMIT = 2

const UNIT_SCALE = 1

export function recordingAnnotationScale(outputHeight: number): number {
  if (!Number.isFinite(outputHeight) || outputHeight <= 0) {
    return UNIT_SCALE
  }
  const legibleFontSize = outputHeight * ANNOTATION_LEGIBILITY_FRAME_SHARE
  return Math.max(UNIT_SCALE, legibleFontSize / ANNOTATION_BASELINE_FONT_SIZE)
}

export function recordingGeometryScale(outputHeight: number): number {
  if (!Number.isFinite(outputHeight) || outputHeight <= 0) {
    return UNIT_SCALE
  }
  return Math.max(UNIT_SCALE, outputHeight / ANNOTATION_REFERENCE_HEIGHT)
}

export function scaledRecordingFontSize(authoredFontSize: number, outputHeight: number): number {
  const base =
    Number.isFinite(authoredFontSize) && authoredFontSize > 0
      ? authoredFontSize
      : ANNOTATION_BASELINE_FONT_SIZE
  if (!Number.isFinite(outputHeight) || outputHeight <= 0) {
    return Math.round(base)
  }
  const proportional = base * recordingGeometryScale(outputHeight)
  const legibleFloor = outputHeight * ANNOTATION_LEGIBILITY_FRAME_SHARE
  const cap = Math.max(base, outputHeight * ANNOTATION_MAX_FRAME_FONT_SHARE)
  return Math.round(Math.min(cap, Math.max(proportional, legibleFloor)))
}

export function overlayRasterScale(outputHeight: number, canvasHeight: number): number {
  if (
    !Number.isFinite(outputHeight) ||
    outputHeight <= 0 ||
    !Number.isFinite(canvasHeight) ||
    canvasHeight <= 0
  ) {
    return UNIT_SCALE
  }
  if (canvasHeight >= outputHeight) {
    return UNIT_SCALE
  }
  return Math.min(OVERLAY_RASTER_SCALE_LIMIT, outputHeight / canvasHeight)
}
