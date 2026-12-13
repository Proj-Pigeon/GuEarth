import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

import { test } from 'vite-plus/test'

const require = createRequire(import.meta.url)
const probePath = join(import.meta.dirname, 'fixtures', 'offscreen-bitmap-probe.cjs')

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

function runProbe(color) {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const output = execFileSync(binary, [probePath, `--probe-color=${color}`], {
    encoding: 'utf8',
    env,
    timeout: 120_000
  })
  const line = output.split(/\r?\n/).find(entry => entry.startsWith('PROBE '))
  assert.ok(line, `探针没有输出结果：${String(output).slice(-500)}`)
  return JSON.parse(line.slice('PROBE '.length))
}

test(
  'the offscreen paint bitmap is tightly packed BGRA that the raw encoder can consume',
  { skip, timeout: 180_000 },
  () => {
    const red = runProbe('rgb(255, 0, 0)')
    assert.ok(!red.error, `红色探针失败：${red.error}`)
    assert.equal(red.bytesPerPixel, 4)
    assert.equal(red.bytes, red.width * red.height * 4)
    assert.deepEqual(red.center, [0, 0, 255, 255])
    assert.deepEqual(red.corner, [0, 0, 255, 255])
    const blue = runProbe('rgb(0, 0, 255)')
    assert.deepEqual(blue.center, [255, 0, 0, 255])
  }
)
