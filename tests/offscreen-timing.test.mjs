import assert from 'node:assert/strict'

import { test } from 'vite-plus/test'

import {
  createOffscreenMotionTracker,
  offscreenFrameRate,
  offscreenFrameSlots,
  offscreenMotionFrameRate,
  offscreenScriptDurationMs,
  offscreenTailSlots
} from '../src/main/offscreenTiming.ts'

test('script duration excludes the first scene flight and clamps negative timings', () => {
  const duration = offscreenScriptDurationMs([
    { dwellMs: 6000, flyDurationMs: 3500 },
    { dwellMs: 4000, flyDurationMs: 2000 },
    { dwellMs: -1000, flyDurationMs: -500 }
  ])
  assert.equal(duration, 12_000)
})

test('script duration keeps a one second floor', () => {
  assert.equal(offscreenScriptDurationMs([]), 1000)
  assert.equal(offscreenScriptDurationMs([{ dwellMs: 0, flyDurationMs: 0 }]), 1000)
})

test('motion tracker counts only frames and elapsed time inside flight windows', () => {
  const tracker = createOffscreenMotionTracker()
  tracker.recordFrame()
  tracker.setMoving(true, 1000)
  tracker.recordFrame()
  tracker.recordFrame()
  tracker.setMoving(false, 2500)
  tracker.recordFrame()
  tracker.setMoving(true, 5000)
  tracker.recordFrame()
  assert.deepEqual(tracker.finish(5500), { frames: 3, elapsedMs: 2000 })

  const idleTracker = createOffscreenMotionTracker()
  idleTracker.recordFrame()
  assert.deepEqual(idleTracker.finish(3000), { frames: 0, elapsedMs: 0 })
})

test('motion tracker attributes a deferred frame to the state at capture time', () => {
  const tracker = createOffscreenMotionTracker()
  assert.equal(tracker.isMoving(), false)
  tracker.setMoving(true, 1000)
  assert.equal(tracker.isMoving(), true)
  tracker.recordFrame(false)
  tracker.setMoving(false, 2000)
  tracker.recordFrame(true)
  tracker.recordFrame()
  assert.equal(tracker.isMoving(), false)
  assert.deepEqual(tracker.finish(3000), { frames: 1, elapsedMs: 1000 })
})

test('a flight window that captured no frames still reports a low frame rate', () => {
  assert.equal(offscreenMotionFrameRate({ frames: 0, elapsedMs: 1500 }), 1)
  assert.equal(offscreenMotionFrameRate({ frames: 0, elapsedMs: 0 }), null)
  assert.equal(offscreenMotionFrameRate({ frames: 45, elapsedMs: 0 }), null)
  assert.equal(Math.round(offscreenMotionFrameRate({ frames: 90, elapsedMs: 3000 })), 30)
})

test('encoded frame rate preserves wall clock duration when capture drops frames', () => {
  const fullRate = offscreenFrameRate(300, 10_000)
  const throttledRate = offscreenFrameRate(150, 10_000)
  assert.equal(Math.round(fullRate), 30)
  assert.equal(Math.round(throttledRate), 15)
  assert.ok(Math.abs((300 / fullRate) * 1000 - 10_000) < 1)
  assert.ok(Math.abs((150 / throttledRate) * 1000 - 10_000) < 1)
})

test('encoded frame rate never returns zero or a non-finite value', () => {
  assert.equal(offscreenFrameRate(0, 10_000), 1)
  assert.equal(offscreenFrameRate(100, 0), 1)
  assert.equal(offscreenFrameRate(Number.NaN, 10_000), 1)
  assert.equal(offscreenFrameRate(100, Number.POSITIVE_INFINITY), 1)
})

test('a frame captured on schedule leaves no gap for the previous frame', () => {
  assert.equal(offscreenFrameSlots(0, 0, 30), 0)
  assert.equal(offscreenFrameSlots(1000 / 30, 1, 30), 0)
  assert.equal(offscreenFrameSlots(1000, 30, 30), 0)
  assert.equal(offscreenFrameSlots(24_000, 720, 30), 0)
})

test('a frame captured after a stall leaves the gap to the previous frame', () => {
  assert.equal(offscreenFrameSlots(2000, 30, 30), 30)
  assert.equal(offscreenFrameSlots(2000, 31, 30), 29)
  assert.equal(offscreenFrameSlots(500, 1, 30), 14)
})

test('gap slots stay monotonic across a jittery capture timeline', () => {
  const captures = [0, 34, 70, 96, 130, 900]
  let emitted = 0
  const gaps = captures.map(capturedAt => {
    const gap = offscreenFrameSlots(capturedAt, emitted, 30)
    emitted += gap + 1
    return gap
  })
  assert.deepEqual(gaps, [0, 0, 0, 0, 0, 22])
  assert.equal(emitted, 28)
})

test('tail slots complete the recorded duration without ever going negative', () => {
  assert.equal(offscreenTailSlots(2600, 60, 30), 18)
  assert.equal(offscreenTailSlots(2000, 60, 30), 0)
  assert.equal(offscreenTailSlots(1000, 90, 30), 0)
})

test('slot math falls back to a usable frame rate and clock', () => {
  assert.equal(offscreenFrameSlots(1000, 0, 0), 30)
  assert.equal(offscreenFrameSlots(1000, 0, Number.NaN), 30)
  assert.equal(offscreenFrameSlots(-500, 0, 30), 0)
  assert.equal(offscreenTailSlots(Number.POSITIVE_INFINITY, 0, 30), 0)
})
