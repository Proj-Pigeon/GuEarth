import assert from 'node:assert/strict'

import { ArrayBufferTarget, Muxer } from 'mp4-muxer'
import { test } from 'vite-plus/test'

import { closingFrameTimings } from '../src/common/closingFrames.ts'

const FRAME_DURATION_US = 33_333
const MIN_FRAME_GAP_US = 4167
const DECODER_CONFIG = {
  decoderConfig: {
    codec: 'avc1.64002A',
    codedWidth: 1920,
    codedHeight: 1080,
    description: new Uint8Array(32),
    colorSpace: {
      primaries: 'bt709',
      transfer: 'bt709',
      matrix: 'bt709',
      fullRange: false
    }
  }
}

function readTimingTables(buffer) {
  const view = new DataView(buffer)
  const tables = { mdhd: null, stts: [] }
  const containers = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl'])
  const visit = (start, end) => {
    let position = start
    while (position + 8 <= end) {
      const size = view.getUint32(position)
      const type = String.fromCharCode(
        view.getUint8(position + 4),
        view.getUint8(position + 5),
        view.getUint8(position + 6),
        view.getUint8(position + 7)
      )
      if (size < 8) {
        return
      }
      if (type === 'mdhd') {
        const version = view.getUint8(position + 8)
        const timescale = view.getUint32(position + (version === 1 ? 28 : 20))
        const duration =
          version === 1 ? Number(view.getBigUint64(position + 32)) : view.getUint32(position + 24)
        tables.mdhd = { timescale, duration }
      }
      if (type === 'stts') {
        const count = view.getUint32(position + 12)
        for (let index = 0; index < count; index += 1) {
          tables.stts.push({
            count: view.getUint32(position + 16 + index * 8),
            delta: view.getUint32(position + 20 + index * 8)
          })
        }
      }
      if (containers.has(type)) {
        visit(position + 8, position + size)
      }
      position += size
    }
  }
  visit(0, buffer.byteLength)
  return tables
}

function sttsTotal(tables) {
  return tables.stts.reduce((total, entry) => total + entry.count * entry.delta, 0)
}

function mux(timestampsUs, durationsUs, framerate = 30) {
  const target = new ArrayBufferTarget()
  const muxer = new Muxer({
    target,
    video: { codec: 'avc', width: 1920, height: 1080, frameRate: framerate },
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset'
  })
  timestampsUs.forEach((timestampUs, index) => {
    muxer.addVideoChunkRaw(
      new Uint8Array(64),
      index === 0 ? 'key' : 'delta',
      timestampUs,
      durationsUs[index],
      DECODER_CONFIG
    )
  })
  muxer.finalize()
  return readTimingTables(target.buffer)
}

function assertAligned(tables, framerate, totalDurationMs) {
  assert.equal(tables.mdhd.timescale, framerate)
  assert.equal(sttsTotal(tables), tables.mdhd.duration)
  const deviationTicks =
    Math.abs(tables.mdhd.duration / framerate - totalDurationMs / 1000) * framerate
  assert.ok(
    deviationTicks <= 1.000001,
    `duration ${tables.mdhd.duration / framerate}s deviates ${deviationTicks} ticks from ${totalDurationMs}ms`
  )
}

function runCase(framerate, baseTimes, totalDurationMs, firstTimestampUs = 0) {
  const lastTimestampUs = baseTimes[baseTimes.length - 1]
  const closing = closingFrameTimings(
    lastTimestampUs,
    totalDurationMs,
    framerate,
    MIN_FRAME_GAP_US,
    firstTimestampUs
  )
  assert.ok(closing.length > 0)
  assert.ok(closing.every(entry => entry.timestampUs > lastTimestampUs))
  assert.ok(
    closing.every(
      (entry, index) => index === 0 || entry.timestampUs > closing[index - 1].timestampUs
    )
  )
  assert.ok(
    closing.every(
      entry => entry.timestampUs <= firstTimestampUs + Math.round(totalDurationMs * 1000)
    )
  )
  const timestamps = [...baseTimes, ...closing.map(entry => entry.timestampUs)]
  const durations = [
    ...baseTimes.map(() => Math.round(1_000_000 / framerate)),
    ...closing.map(entry => entry.durationUs)
  ]
  const tables = mux(timestamps, durations, framerate)
  assertAligned(tables, framerate, totalDurationMs)
  return { closing, tables }
}

test('closing frames ignore missing recording durations', () => {
  assert.deepEqual(closingFrameTimings(1_000_000, undefined, 30, MIN_FRAME_GAP_US), [])
  assert.deepEqual(closingFrameTimings(1_000_000, 0, 30, MIN_FRAME_GAP_US), [])
})

test('closing frames stop when the recording target leaves no room', () => {
  assert.deepEqual(closingFrameTimings(1_000_000, 1000, 30, MIN_FRAME_GAP_US), [])
  assert.deepEqual(closingFrameTimings(1_000_000, 900, 30, MIN_FRAME_GAP_US), [])
})

test('short tails close at the target end instead of overshooting it', () => {
  assert.deepEqual(closingFrameTimings(1_000_000, 1001, 30, MIN_FRAME_GAP_US), [
    { timestampUs: 1_001_000, durationUs: 0 }
  ])
  assert.deepEqual(closingFrameTimings(1_000_000, 1060, 30, MIN_FRAME_GAP_US), [
    { timestampUs: 1_055_833, durationUs: 0 },
    { timestampUs: 1_060_000, durationUs: 0 }
  ])
  assert.deepEqual(closingFrameTimings(1_000_000, 1066, 30, MIN_FRAME_GAP_US), [
    { timestampUs: 1_061_833, durationUs: 0 },
    { timestampUs: 1_066_000, durationUs: 0 }
  ])
  assert.deepEqual(closingFrameTimings(1_000_000, 1067, 30, MIN_FRAME_GAP_US), [
    { timestampUs: 1_062_833, durationUs: 0 },
    { timestampUs: 1_067_000, durationUs: 0 }
  ])
})

test('long tails close at the target end on the last tick', () => {
  assert.deepEqual(closingFrameTimings(1_000_000, 6000, 30, MIN_FRAME_GAP_US), [
    { timestampUs: 5_995_833, durationUs: 0 },
    { timestampUs: 6_000_000, durationUs: 0 }
  ])
  assert.deepEqual(closingFrameTimings(1_000_000, 1200, 30, MIN_FRAME_GAP_US), [
    { timestampUs: 1_195_833, durationUs: 0 },
    { timestampUs: 1_200_000, durationUs: 0 }
  ])
})

test('closing frames at the target end keep stts and mdhd aligned', () => {
  const { tables } = runCase(30, [0, 333_000, 666_000, 1_000_000], 6000)
  assert.equal(tables.mdhd.duration, 180)
})

test('short tail closing frames keep the sample table aligned within the target', () => {
  for (const framerate of [24, 30, 60]) {
    for (const totalDurationMs of [1001, 1060, 1066, 1067, 1200]) {
      runCase(framerate, [0, 333_000, 666_000, 1_000_000], totalDurationMs)
    }
  }
})

test('half-tick boundaries close on the end tick through a one-tick closing duration', () => {
  const closing = closingFrameTimings(655_369, 14_850, 30, MIN_FRAME_GAP_US)
  assert.deepEqual(closing, [
    { timestampUs: 14_800_000, durationUs: 0 },
    { timestampUs: 14_833_333, durationUs: FRAME_DURATION_US }
  ])
  const { tables } = runCase(30, [0, 300_000, 655_369], 14_850)
  assert.equal(tables.mdhd.duration, 446)
  assert.equal(sttsTotal(tables), 446)
})

test('half-tick boundaries keep endTick when reachable and accept endTick - 1 otherwise', () => {
  const boundaryTotals = [
    [30, 1050],
    [30, 3150],
    [30, 14_850],
    [60, 1225],
    [60, 3025],
    [60, 14_825]
  ]
  for (const [framerate, totalDurationMs] of boundaryTotals) {
    const endTick = Math.round((totalDurationMs * framerate) / 1000)
    const lastForTick = tick => Math.round((tick * 1_000_000) / framerate)
    for (const tick of [endTick - 4, endTick - 2]) {
      const reached = runCase(framerate, [0, lastForTick(tick)], totalDurationMs)
      assert.equal(reached.tables.mdhd.duration, endTick)
    }
    const blocked = runCase(framerate, [0, lastForTick(endTick - 1)], totalDurationMs)
    assert.equal(blocked.tables.mdhd.duration, endTick - 1)
  }
})

test('a half-tick boundary under the target is accepted when the last frame rounds to endTick - 1', () => {
  const closing = closingFrameTimings(14_820_000, 14_850, 30, MIN_FRAME_GAP_US)
  assert.deepEqual(closing, [{ timestampUs: 14_833_333, durationUs: 0 }])
  const { tables } = runCase(30, [0, 14_820_000], 14_850)
  assert.equal(tables.mdhd.duration, 445)
  assert.equal(sttsTotal(tables), 445)
  const deviationTicks = Math.abs(tables.mdhd.duration / 30 - 14_850 / 1000) * 30
  assert.equal(Math.round(deviationTicks * 1000) / 1000, 0.5)
})

test('jittery capture timestamps keep the sample table aligned within the target', () => {
  const jittered = [0, 34_000, 68_000, 101_000]
  for (const framerate of [24, 30, 60]) {
    for (const totalDurationMs of [1001, 1060, 1100, 6000]) {
      runCase(framerate, jittered, totalDurationMs)
    }
  }
})

test('non-zero first frame timestamps still end the video at the recorded duration', () => {
  const firstTimestampUs = 500_000
  const baseTimes = [firstTimestampUs, 833_000, 1_166_000, 1_500_000]
  const { closing, tables } = runCase(30, baseTimes, 6000, firstTimestampUs)
  assert.deepEqual(closing, [
    { timestampUs: 6_495_833, durationUs: 0 },
    { timestampUs: 6_500_000, durationUs: 0 }
  ])
  assert.equal(tables.mdhd.duration, 180)
  runCase(30, baseTimes, 1600, firstTimestampUs)
})

test('a single mid-gap closing frame breaks the aligned sample table', () => {
  const timestamps = [0, 333_000, 666_000, 1_000_000, 5_966_667]
  const tables = mux(timestamps, [
    FRAME_DURATION_US,
    FRAME_DURATION_US,
    FRAME_DURATION_US,
    FRAME_DURATION_US,
    FRAME_DURATION_US
  ])
  const sttsUnits = sttsTotal(tables)
  assert.notEqual(sttsUnits, tables.mdhd.duration)
})
