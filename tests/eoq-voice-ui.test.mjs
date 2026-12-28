import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { resolve } from 'node:path'

import { test } from 'vite-plus/test'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '@renderer/components/ui' ||
      specifier === '@renderer/stores/settingsWindow' ||
      specifier === '@renderer/lib/ipcError'
    ) {
      return { url: `stub://${specifier}`, shortCircuit: true }
    }
    if (specifier.startsWith('@renderer/')) {
      const target = resolve('src/renderer/src', specifier.slice(10))
      return nextResolve(`file:///${target.replaceAll('\\', '/')}.ts`, context)
    }
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
        return nextResolve(`${specifier}.ts`, context)
      }
      throw error
    }
  },
  load(url, context, nextLoad) {
    if (url === 'stub://@renderer/components/ui') {
      return {
        format: 'module',
        source: 'export function useToast() { return { info() {}, warning() {}, error() {}, success() {} } }',
        shortCircuit: true
      }
    }
    if (url === 'stub://@renderer/stores/settingsWindow') {
      return {
        format: 'module',
        source: 'export function useSettingsWindowStore() { return () => {} }',
        shortCircuit: true
      }
    }
    if (url === 'stub://@renderer/lib/ipcError') {
      return {
        format: 'module',
        source: 'export function ipcErrorMessage(_error, fallback) { return fallback }',
        shortCircuit: true
      }
    }
    return nextLoad(url, context)
  }
})

const { formatRecordingDuration, joinTranscriptText } =
  await import('../src/renderer/src/composables/useVoiceInput.ts')

test('EoqComposer renders voice input controls without pulsing dots or sparkles', () => {
  const source = readFileSync(
    resolve('src/renderer/src/components/eoq/EoqComposer.tsx'),
    'utf8'
  )
  assert.ok(source.includes('MicIcon'))
  assert.ok(source.includes('语音输入'))
  assert.ok(source.includes('停止录音'))
  assert.ok(source.includes('tabular-nums'))
  assert.ok(source.includes('voice.formattedDuration'))
  assert.ok(!source.includes('animate-pulse'))
  assert.ok(!source.includes('Sparkles'))
})

test('VoiceInputSettings exposes cloud reuse, standalone config, and all 4 local models', () => {
  const source = readFileSync(
    resolve('src/renderer/src/components/VoiceInputSettings.tsx'),
    'utf8'
  )
  assert.ok(source.includes('云端模型'))
  assert.ok(source.includes('本地模型'))
  assert.ok(source.includes('zipformer-zh-en-streaming'))
  assert.ok(source.includes('sense-voice-int8'))
  assert.ok(source.includes('whisper-base-int8'))
  assert.ok(source.includes('whisper-small-int8'))
  assert.ok(source.includes('aliyun-bailian'))
  assert.ok(source.includes('openai-compatible'))
  assert.ok(source.includes('deepseek-asr'))
})

test('electron-builder.yml includes macOS microphone usage description', () => {
  const config = readFileSync(resolve('electron-builder.yml'), 'utf8')
  assert.ok(config.includes('NSMicrophoneUsageDescription'))
})

test('duration formatter and transcript merger produce expected output', () => {
  assert.equal(formatRecordingDuration(0), '00:00')
  assert.equal(formatRecordingDuration(12_900), '00:12')
  assert.equal(formatRecordingDuration(65_000), '01:05')
  assert.equal(joinTranscriptText('请帮我飞到', '珠穆朗玛峰', ''), '请帮我飞到珠穆朗玛峰')
  assert.equal(joinTranscriptText('Go to', 'Everest', 'now'), 'Go to Everest now')
})
