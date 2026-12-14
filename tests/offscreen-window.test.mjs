import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

import { test } from 'vite-plus/test'

const require = createRequire(import.meta.url)
const probePath = join(import.meta.dirname, 'fixtures', 'offscreen-window-probe.cjs')
const CAPTURE_SIZE_TOLERANCE = 16

function electronBinary() {
  try {
    const resolved = require('electron')
    return typeof resolved === 'string' && existsSync(resolved) ? resolved : null
  } catch {
    return null
  }
}

const binary = electronBinary()

function skipReason() {
  if (process.env.GUEARTH_OSR_TEST !== '1') {
    return '设置 GUEARTH_OSR_TEST=1 才会拉起 Electron 探针'
  }
  if (!binary) {
    return '未找到 Electron 可执行文件'
  }
  if (process.platform === 'linux' && !process.env.DISPLAY) {
    return 'Linux 下没有 DISPLAY'
  }
  return false
}

const skip = skipReason()

function environmentWithoutElectronRunAsNode() {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  return env
}

function runProbe(width, height) {
  const output = execFileSync(binary, [probePath, String(width), String(height)], {
    encoding: 'utf8',
    env: environmentWithoutElectronRunAsNode(),
    timeout: 120_000
  })
  const line = output.split(/\r?\n/).find(entry => entry.startsWith('PROBE '))
  assert.ok(line, `探针没有输出结果：${String(output).slice(-500)}`)
  return JSON.parse(line.slice('PROBE '.length))
}

test(
  'the offscreen recorder window reaches the requested capture size',
  { skip, timeout: 180_000 },
  () => {
    for (const [width, height] of [
      [1920, 1080],
      [1280, 720]
    ]) {
      const result = runProbe(width, height)
      assert.ok(!result.timeout, `探针在 ${width}x${height} 上超时`)
      assert.ok(
        result.paint.width >= width,
        `${width}x${height}：采集宽 ${result.paint.width} 小于输出宽 ${width}`
      )
      assert.ok(
        result.paint.height >= height,
        `${width}x${height}：采集高 ${result.paint.height} 小于输出高 ${height}`
      )
      assert.ok(
        result.paint.width <= width + CAPTURE_SIZE_TOLERANCE &&
          result.paint.height <= height + CAPTURE_SIZE_TOLERANCE,
        `${width}x${height}：采集 ${result.paint.width}x${result.paint.height} 超出目标 ${CAPTURE_SIZE_TOLERANCE}px 以上`
      )
      assert.equal(
        result.bitmapBytes,
        result.expectedBytes,
        `${width}x${height}：位图字节数 ${result.bitmapBytes} 与 ${result.paint.width}x${result.paint.height}×4 不一致`
      )
      for (const corner of result.corners) {
        assert.deepEqual(corner, [0, 255, 0], '采集面边缘不是页面内容')
      }
    }
  }
)
