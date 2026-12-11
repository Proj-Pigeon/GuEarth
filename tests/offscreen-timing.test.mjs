import assert from 'node:assert/strict'

import { test } from 'vite-plus/test'

import {
  offscreenCaptureSize,
  offscreenFrameRate,
  offscreenFrameSlots,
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

test('capture size keeps the requested aspect inside a smaller work area', () => {
  const clamped = offscreenCaptureSize(1920, 1080, 1235, 775)
  assert.deepEqual(clamped, { width: 1233, height: 694 })
  assert.ok(Math.abs(clamped.width / clamped.height - 16 / 9) < 0.005)
  assert.ok(clamped.width <= 1233 && clamped.height <= 773)
})

test('capture size uses the full request when the work area allows it', () => {
  assert.deepEqual(offscreenCaptureSize(1920, 1080, 2560, 1440), { width: 1920, height: 1080 })
  assert.deepEqual(offscreenCaptureSize(1280, 720, 3840, 2160), { width: 1280, height: 720 })
})

test('capture size shrinks width when only the height is constrained', () => {
  const narrow = offscreenCaptureSize(1920, 1080, 4000, 500)
  assert.equal(narrow.height, 498)
  assert.ok(Math.abs(narrow.width / narrow.height - 16 / 9) < 0.01)
})

test('a frame captured on schedule occupies exactly one output slot', () => {
  assert.equal(offscreenFrameSlots(0, 0, 30), 1)
  assert.equal(offscreenFrameSlots(1000 / 30, 1, 30), 1)
  assert.equal(offscreenFrameSlots(1000, 29, 30), 1)
  assert.equal(offscreenFrameSlots(24_000, 719, 30), 1)
})

test('a frame captured after a stall repeats so the timeline keeps its wall clock length', () => {
  const stallSlots = offscreenFrameSlots(2000, 30, 30)
  assert.equal(stallSlots, 30)
  assert.equal((30 + stallSlots) / 30, 2)
})

test('repeated slots stay monotonic across a jittery capture timeline', () => {
  const captures = [0, 34, 70, 96, 130, 900]
  let emitted = 0
  const slots = captures.map(capturedAt => {
    const repeated = offscreenFrameSlots(capturedAt, emitted, 30)
    emitted += repeated
    return repeated
  })
  assert.deepEqual(slots, [1, 1, 1, 1, 1, 22])
  assert.equal(emitted, 27)
})

test('tail slots complete the recorded duration without ever going negative', () => {
  assert.equal(offscreenTailSlots(2600, 60, 30), 18)
  assert.equal(offscreenTailSlots(2000, 60, 30), 0)
  assert.equal(offscreenTailSlots(1000, 90, 30), 0)
})

test('slot math falls back to a usable frame rate and clock', () => {
  assert.equal(offscreenFrameSlots(1000, 0, 0), 30)
  assert.equal(offscreenFrameSlots(1000, 0, Number.NaN), 30)
  assert.equal(offscreenFrameSlots(-500, 0, 30), 1)
  assert.equal(offscreenTailSlots(Number.POSITIVE_INFINITY, 0, 30), 0)
})
