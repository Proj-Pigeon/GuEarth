export interface OffscreenSceneTiming {
  dwellMs: number
  flyDurationMs: number
}

export function offscreenScriptDurationMs(scenes: OffscreenSceneTiming[]): number {
  return Math.max(
    1000,
    scenes.reduce(
      (total, scene, index) =>
        total + (index > 0 ? Math.max(0, scene.flyDurationMs) : 0) + Math.max(0, scene.dwellMs),
      0
    )
  )
}

export function offscreenFrameRate(frameCount: number, elapsedMs: number): number {
  if (!Number.isFinite(frameCount) || frameCount <= 0) {
    return 1
  }
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) {
    return 1
  }
  return Math.max(1, (frameCount * 1000) / elapsedMs)
}

export interface OffscreenCaptureSize {
  width: number
  height: number
}

export function offscreenCaptureSize(
  requestedWidth: number,
  requestedHeight: number,
  workAreaWidth: number,
  workAreaHeight: number,
  margin = 2
): OffscreenCaptureSize {
  const aspect = requestedWidth / requestedHeight
  const maxWidth = Math.max(160, Math.min(requestedWidth, Math.floor(workAreaWidth) - margin))
  const maxHeight = Math.max(120, Math.min(requestedHeight, Math.floor(workAreaHeight) - margin))
  let width = maxWidth
  let height = Math.round(width / aspect)
  if (height > maxHeight) {
    height = maxHeight
    width = Math.round(height * aspect)
  }
  return { width, height }
}

function slotAt(elapsedMs: number, fps: number): number {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30
  const safeElapsed = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0
  return Math.round((safeElapsed / 1000) * safeFps)
}

export function offscreenFrameSlots(elapsedMs: number, emittedSlots: number, fps: number): number {
  return Math.max(1, slotAt(elapsedMs, fps) - emittedSlots)
}

export function offscreenTailSlots(elapsedMs: number, emittedSlots: number, fps: number): number {
  return Math.max(0, slotAt(elapsedMs, fps) - emittedSlots)
}
