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

export interface OffscreenMotionWindowStats {
  frames: number
  elapsedMs: number
}

export interface OffscreenMotionTracker {
  setMoving(moving: boolean, nowMs?: number): void
  recordFrame(movingAtCapture?: boolean): void
  isMoving(): boolean
  finish(nowMs?: number): OffscreenMotionWindowStats
}

export function createOffscreenMotionTracker(): OffscreenMotionTracker {
  let moving = false
  let segmentStartedAt = 0
  let elapsedMs = 0
  let frames = 0
  return {
    setMoving(nextMoving: boolean, nowMs = Date.now()): void {
      if (nextMoving === moving) {
        return
      }
      if (nextMoving) {
        moving = true
        segmentStartedAt = nowMs
        return
      }
      moving = false
      elapsedMs += Math.max(0, nowMs - segmentStartedAt)
    },
    recordFrame(movingAtCapture = moving): void {
      if (movingAtCapture) {
        frames += 1
      }
    },
    isMoving(): boolean {
      return moving
    },
    finish(nowMs = Date.now()): OffscreenMotionWindowStats {
      if (moving) {
        moving = false
        elapsedMs += Math.max(0, nowMs - segmentStartedAt)
      }
      return { frames, elapsedMs }
    }
  }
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

export function offscreenMotionFrameRate(stats: OffscreenMotionWindowStats): number | null {
  if (!Number.isFinite(stats.elapsedMs) || stats.elapsedMs <= 0) {
    return null
  }
  return offscreenFrameRate(stats.frames, stats.elapsedMs)
}

function slotAt(elapsedMs: number, fps: number): number {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30
  const safeElapsed = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0
  return Math.round((safeElapsed / 1000) * safeFps)
}

export function offscreenFrameSlots(elapsedMs: number, emittedSlots: number, fps: number): number {
  return Math.max(0, slotAt(elapsedMs, fps) - emittedSlots)
}

export function offscreenTailSlots(elapsedMs: number, emittedSlots: number, fps: number): number {
  return Math.max(0, slotAt(elapsedMs, fps) - emittedSlots)
}
