import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { resolve } from 'node:path'

import { test } from 'vite-plus/test'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '@renderer/components/ui' ||
      specifier === '@renderer/stores/ai' ||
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
        source:
          'export function useToast() { return { info() {}, warning() {}, error() {}, success() {} } }',
        shortCircuit: true
      }
    }
    if (url === 'stub://@renderer/stores/ai') {
      return {
        format: 'module',
        source:
          "export const useAiStore = { getState: () => ({ settings: { asr: { microphoneDeviceId: '', microphoneLabel: '' } } }) }",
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

const {
  buildTranscriptInsertion,
  formatRecordingDuration,
  joinTranscriptText,
  reconcileTranscriptEdit
} = await import('../src/renderer/src/composables/useVoiceInput.ts')
const { resolveMicrophoneDeviceId } = await import('../src/renderer/src/lib/voiceCapture.ts')

test('EoqComposer renders voice input controls without pulsing dots or sparkles', () => {
  const source = readFileSync(resolve('src/renderer/src/components/eoq/EoqComposer.tsx'), 'utf8')
  assert.ok(source.includes('MicIcon'))
  assert.ok(source.includes('语音输入'))
  assert.ok(source.includes('停止录音'))
  assert.ok(source.includes('tabular-nums'))
  assert.ok(source.includes('voice.formattedDuration'))
  assert.ok(!source.includes('animate-pulse'))
  assert.ok(!source.includes('Sparkles'))
  const css = readFileSync(
    resolve('src/renderer/src/components/VoiceInputSettings.module.css'),
    'utf8'
  )
  assert.ok(css.includes('meterSegments'))
  assert.ok(!css.includes('linear-gradient'))
})

test('VoiceInputSettings exposes cloud reuse, standalone config, and all 4 local models', () => {
  const source = readFileSync(resolve('src/renderer/src/components/VoiceInputSettings.tsx'), 'utf8')
  assert.ok(source.includes('云端模型'))
  assert.ok(source.includes('本地模型'))
  assert.ok(source.includes('zipformer-zh-en-streaming'))
  assert.ok(source.includes('sense-voice-int8'))
  assert.ok(source.includes('whisper-base-int8'))
  assert.ok(source.includes('whisper-small-int8'))
  assert.ok(source.includes('aliyun-bailian'))
  assert.ok(source.includes('openai-compatible'))
  assert.ok(source.includes('deepseek-asr'))
  assert.ok(source.includes('选择麦克风'))
  assert.ok(source.includes('刷新麦克风列表'))
  assert.ok(source.includes('输入音量'))
  assert.ok(!source.includes('输入电平'))
  assert.ok(!source.includes('meterPercent'))
  assert.ok(source.includes("role='meter'"))
  assert.ok(source.includes('isDownloadingOther'))
  assert.ok(source.includes('local-download-done'))
  assert.ok(!source.includes('animate-pulse'))
  assert.ok(!source.includes('Sparkles'))
  const css = readFileSync(
    resolve('src/renderer/src/components/VoiceInputSettings.module.css'),
    'utf8'
  )
  assert.ok(css.includes('meterSegments'))
  assert.ok(!css.includes('linear-gradient'))
})

test('resolveMicrophoneDeviceId matches exact id, recovers by label, and falls back when missing', () => {
  const devices = [
    { deviceId: 'id-usb', label: 'USB Condenser Mic' },
    { deviceId: 'id-array', label: 'Realtek Microphone Array' }
  ]
  assert.equal(
    resolveMicrophoneDeviceId({ microphoneDeviceId: '', microphoneLabel: '' }, devices),
    ''
  )
  assert.equal(
    resolveMicrophoneDeviceId({ microphoneDeviceId: 'id-usb', microphoneLabel: 'Other' }, devices),
    'id-usb'
  )
  assert.equal(
    resolveMicrophoneDeviceId(
      { microphoneDeviceId: 'stale-id', microphoneLabel: 'USB Condenser Mic' },
      devices
    ),
    'id-usb'
  )
  assert.equal(
    resolveMicrophoneDeviceId(
      { microphoneDeviceId: 'stale-id', microphoneLabel: 'realtek microphone array' },
      devices
    ),
    'id-array'
  )
  assert.equal(
    resolveMicrophoneDeviceId(
      { microphoneDeviceId: 'gone-id', microphoneLabel: 'Missing Mic' },
      devices
    ),
    ''
  )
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

  const first = buildTranscriptInsertion('请飞到', '珠穆朗玛峰', '')
  assert.equal(first.fullText, '请飞到珠穆朗玛峰')
  const editedAfter = reconcileTranscriptEdit(first, '请飞到珠穆朗玛峰？')
  const second = buildTranscriptInsertion(
    editedAfter.prefix,
    '珠穆朗玛峰海拔多少',
    editedAfter.suffix
  )
  assert.equal(second.fullText, '请飞到珠穆朗玛峰海拔多少？')

  const editedBefore = reconcileTranscriptEdit(second, '快带我飞到珠穆朗玛峰海拔多少？')
  const third = buildTranscriptInsertion(
    editedBefore.prefix,
    '珠穆朗玛峰海拔8848米',
    editedBefore.suffix
  )
  assert.equal(third.fullText, '快带我飞到珠穆朗玛峰海拔8848米？')

  const initialSelection = {
    prefix: '飞到',
    inserted: '黄山',
    suffix: '看日出',
    fullText: '飞到黄山看日出'
  }
  const selectionReconciled = reconcileTranscriptEdit(initialSelection, '飞到黄山看日出')
  const replacedSelection = buildTranscriptInsertion(
    selectionReconciled.prefix,
    '泰山',
    selectionReconciled.suffix
  )
  assert.equal(replacedSelection.fullText, '飞到泰山看日出')

  const hookSource = readFileSync(resolve('src/renderer/src/composables/useVoiceInput.ts'), 'utf8')
  const stopIdx = hookSource.indexOf('const stop = useCallback')
  const releaseIdx = hookSource.indexOf('releaseCapture()', stopIdx)
  const seqIdx = hookSource.indexOf('startSeqRef.current += 1', stopIdx)
  assert.ok(stopIdx !== -1 && releaseIdx !== -1 && seqIdx !== -1 && releaseIdx < seqIdx)
})

test('voice sessions keep stale stop results and premature Enter submits from leaking across sessions', () => {
  const hookSource = readFileSync(resolve('src/renderer/src/composables/useVoiceInput.ts'), 'utf8')
  assert.match(hookSource, /const stopSeq = startSeqRef\.current/)
  assert.match(hookSource, /await asr\.stopSession\([\s\S]*?if \(!ownsStop\(\)\)/)
  assert.match(hookSource, /void asr\.cancelSession\(failedSessionId\)\.catch\(\(\) => \{\}\)/)
  assert.match(
    hookSource,
    /if \(!committed && !partial && !committedRef\.current && !partialRef\.current\)/
  )

  const composerSource = readFileSync(
    resolve('src/renderer/src/components/eoq/EoqComposer.tsx'),
    'utf8'
  )
  assert.match(
    composerSource,
    /voice\.isBusy && event\.key === 'Enter' && !event\.shiftKey[\s\S]*?event\.preventDefault\(\)/
  )
})
