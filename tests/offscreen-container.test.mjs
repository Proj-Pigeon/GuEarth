import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { test } from 'vite-plus/test'

import { findFfmpegBinary, offscreenVideoEncoderArgs } from '../src/main/ffmpeg.ts'
import { writeRawVideoFrame } from '../src/main/offscreenFrames.ts'
import { offscreenFrameSlots, offscreenTailSlots } from '../src/main/offscreenTiming.ts'

const ffmpegPath = findFfmpegBinary(fileURLToPath(new URL('..', import.meta.url)), '', false)
const skip = ffmpegPath ? false : '内置 ffmpeg 不可用（运行 npm run fetch:ffmpeg 获取）'
const OUTPUT_WIDTH = 640
const OUTPUT_HEIGHT = 360

function solidBgraFrame(width, height) {
  const frame = Buffer.alloc(width * height * 4, 255)
  for (let offset = 0; offset < frame.length; offset += 4) {
    frame[offset] = 0
    frame[offset + 1] = 0
    frame[offset + 2] = 255
  }
  return frame
}

function rawVideoArgs(width, height, fps) {
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'rawvideo',
    '-pixel_format',
    'bgra',
    '-video_size',
    `${width}x${height}`,
    '-framerate',
    String(fps),
    '-i',
    'pipe:0',
    '-vf',
    `scale=${OUTPUT_WIDTH}:${OUTPUT_HEIGHT}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${OUTPUT_WIDTH}:${OUTPUT_HEIGHT}:(ow-iw)/2:(oh-ih)/2:color=black`,
    '-an',
    ...offscreenVideoEncoderArgs('balanced', fps),
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    '-f',
    'mp4',
    'recording.mp4'
  ]
}

function encodeRawFrames({ directory, width, height, fps, frames }) {
  const frame = solidBgraFrame(width, height)
  const input = Buffer.concat(Array.from({ length: frames }, () => frame))
  const result = spawnSync(ffmpegPath, rawVideoArgs(width, height, fps), {
    cwd: directory,
    input,
    windowsHide: true
  })
  assert.equal(result.status, 0, String(result.stderr ?? 'ffmpeg failed'))
}

function probe(fileName, cwd) {
  const result = spawnSync(ffmpegPath, ['-hide_banner', '-i', fileName, '-f', 'null', '-'], {
    cwd,
    encoding: 'utf8',
    windowsHide: true
  })
  return `${result.stdout ?? ''}${result.stderr ?? ''}`
}

function probeDurationSeconds(text) {
  const match = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text)
  assert.ok(match, `未找到时长信息：${text.slice(0, 200)}`)
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
}

function decodeFirstPixel(fileName, cwd) {
  const result = spawnSync(
    ffmpegPath,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      fileName,
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-'
    ],
    { cwd, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }
  )
  assert.equal(result.status, 0, String(result.stderr ?? 'ffmpeg failed'))
  return [...result.stdout.subarray(0, 3)]
}

test('raw BGRA frames keep the wall clock duration on a fixed frame rate stream', { skip }, () => {
  const directory = mkdtempSync(join(tmpdir(), 'guearth-raw-duration-'))
  try {
    encodeRawFrames({ directory, width: OUTPUT_WIDTH, height: OUTPUT_HEIGHT, fps: 30, frames: 45 })
    const encoded = probeDurationSeconds(probe('recording.mp4', directory))
    assert.ok(Math.abs(encoded - 1.5) < 0.12, `成片时长 ${encoded.toFixed(2)}s，应约为 1.5s`)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('raw frames are scaled and padded to the requested output size', { skip }, () => {
  const directory = mkdtempSync(join(tmpdir(), 'guearth-raw-size-'))
  try {
    encodeRawFrames({ directory, width: 1237, height: 776, fps: 30, frames: 6 })
    assert.ok(
      probe('recording.mp4', directory).includes(`${OUTPUT_WIDTH}x${OUTPUT_HEIGHT}`),
      `成片尺寸应为 ${OUTPUT_WIDTH}x${OUTPUT_HEIGHT}`
    )
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('raw frames carry their colours through the encoder without a channel swap', { skip }, () => {
  const directory = mkdtempSync(join(tmpdir(), 'guearth-raw-colour-'))
  try {
    encodeRawFrames({ directory, width: OUTPUT_WIDTH, height: OUTPUT_HEIGHT, fps: 30, frames: 6 })
    const [red, green, blue] = decodeFirstPixel('recording.mp4', directory)
    assert.ok(red > 180, `红通道 ${red}，说明 BGRA 行序被正确解释`)
    assert.ok(green < 80 && blue < 80, `绿/蓝通道 ${green}/${blue}，说明没有通道互换`)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test(
  'the frame writer fills a leading gap and the tail so the video matches the capture clock',
  { skip, timeout: 60_000 },
  async () => {
    const directory = mkdtempSync(join(tmpdir(), 'guearth-raw-gap-'))
    const child = spawn(ffmpegPath, rawVideoArgs(OUTPUT_WIDTH, OUTPUT_HEIGHT, 30), {
      cwd: directory,
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'pipe']
    })
    try {
      const stderr = []
      child.stderr.on('data', chunk => stderr.push(chunk))
      const closed = new Promise(resolveClose => {
        child.once('close', code => resolveClose(code))
      })
      const frame = solidBgraFrame(OUTPUT_WIDTH, OUTPUT_HEIGHT)
      const firstFrameAtMs = 500
      const recordingElapsedMs = 2000
      const fps = 30
      const leadingSlots = offscreenFrameSlots(firstFrameAtMs, 0, fps) + 1
      const emittedSlots = leadingSlots
      const tailSlots = offscreenTailSlots(recordingElapsedMs, emittedSlots, fps)
      await writeRawVideoFrame(child, frame, leadingSlots)
      await writeRawVideoFrame(child, frame, tailSlots)
      child.stdin.end()
      const code = await closed
      assert.equal(code, 0, Buffer.concat(stderr).toString('utf8').trim())
      assert.equal(leadingSlots + tailSlots, 60)
      const encoded = probeDurationSeconds(probe('recording.mp4', directory))
      assert.ok(
        Math.abs(encoded - 2) < 0.12,
        `首帧前有 ${leadingSlots - 1} 个时隙时，成片应为 2s，实际 ${encoded.toFixed(2)}s`
      )
    } finally {
      child.stdin.destroy()
      rmSync(directory, { recursive: true, force: true })
    }
  }
)

test(
  'the frame writer pushes repeated raw frames into a live encoder',
  { skip, timeout: 60_000 },
  async () => {
    const directory = mkdtempSync(join(tmpdir(), 'guearth-raw-pipe-'))
    const child = spawn(ffmpegPath, rawVideoArgs(OUTPUT_WIDTH, OUTPUT_HEIGHT, 30), {
      cwd: directory,
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'pipe']
    })
    try {
      const stderr = []
      child.stderr.on('data', chunk => stderr.push(chunk))
      const closed = new Promise(resolveClose => {
        child.once('close', code => resolveClose(code))
      })
      await writeRawVideoFrame(child, solidBgraFrame(OUTPUT_WIDTH, OUTPUT_HEIGHT), 30)
      child.stdin.end()
      const code = await closed
      assert.equal(code, 0, Buffer.concat(stderr).toString('utf8').trim())
      const encoded = probeDurationSeconds(probe('recording.mp4', directory))
      assert.ok(Math.abs(encoded - 1) < 0.12, `重复帧时长 ${encoded.toFixed(2)}s，应约为 1s`)
    } finally {
      child.stdin.destroy()
      rmSync(directory, { recursive: true, force: true })
    }
  }
)
