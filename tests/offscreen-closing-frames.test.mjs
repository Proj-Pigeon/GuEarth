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

function mux(timestampsUs, durationsUs) {
  const target = new ArrayBufferTarget()
  const muxer = new Muxer({
    target,
    video: { codec: 'avc', width: 1920, height: 1080, frameRate: 30 },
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

test('closing frames ignore short or missing recording durations', () => {
  assert.deepEqual(closingFrameTimings(1_000_000, undefined, 30, MIN_FRAME_GAP_US), [])
  assert.deepEqual(closingFrameTimings(1_000_000, 0, 30, MIN_FRAME_GAP_US), [])
  assert.deepEqual(closingFrameTimings(1_000_000, 1060, 30, MIN_FRAME_GAP_US), [])
  assert.deepEqual(closingFrameTimings(1_000_000, 1066, 30, MIN_FRAME_GAP_US), [])
})

test('closing frames land on the final two frame slots', () => {
  assert.deepEqual(closingFrameTimings(1_000_000, 6000, 30, MIN_FRAME_GAP_US), [
    { timestampUs: 5_933_334, durationUs: FRAME_DURATION_US },
    { timestampUs: 5_966_667, durationUs: FRAME_DURATION_US }
  ])
  assert.deepEqual(closingFrameTimings(1_000_000, 1200, 30, MIN_FRAME_GAP_US), [
    { timestampUs: 1_133_334, durationUs: FRAME_DURATION_US },
    { timestampUs: 1_166_667, durationUs: FRAME_DURATION_US }
  ])
})

test('closing frame timestamps keep the mp4 sample table and track duration aligned', () => {
  const lastTimestampUs = 1_000_000
  const totalDurationMs = 6000
  const closing = closingFrameTimings(lastTimestampUs, totalDurationMs, 30, MIN_FRAME_GAP_US)
  const timestamps = [
    0,
    333_000,
    666_000,
    lastTimestampUs,
    ...closing.map(entry => entry.timestampUs)
  ]
  const durations = timestamps.map(
    entry => closing.find(match => match.timestampUs === entry)?.durationUs ?? FRAME_DURATION_US
  )
  const tables = mux(timestamps, durations)
  const sttsUnits = tables.stts.reduce((total, entry) => total + entry.count * entry.delta, 0)
  assert.equal(tables.mdhd.timescale, 30)
  assert.equal(tables.mdhd.duration, 180)
  assert.equal(sttsUnits, tables.mdhd.duration)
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
  const sttsUnits = tables.stts.reduce((total, entry) => total + entry.count * entry.delta, 0)
  assert.notEqual(sttsUnits, tables.mdhd.duration)
})
