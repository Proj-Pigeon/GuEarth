import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

import { test } from 'vite-plus/test'

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
        return nextResolve(`${specifier}.ts`, context)
      }
      throw error
    }
  }
})

const {
  isApprovedAsrDownloadUrl,
  LOCAL_ASR_MODELS,
  SHERPA_ONNX_VERSION,
  SHERPA_RUNTIME_BUILDS,
  sherpaRuntimeBuildFor
} = await import('../src/main/ai/asr/localCatalog.ts')
const { normalizeWhisperChinese } =
  await import('../src/main/ai/asr/traditionalToSimplified.ts')
const { normalizeAiSettings } = await import('../src/main/ai/settingsStore.ts')
const { defaultAsrSettings, inferAsrDefaultsForProvider } =
  await import('../src/shared/aiSettings.ts')
const { isAiDraftDirty } = await import('../src/renderer/src/lib/aiSettingsDraft.ts')

test('local ASR catalog pins all 6 platform runtimes and 4 mixed models with SHA-256 digests', () => {
  assert.equal(SHERPA_ONNX_VERSION, '2.0.4')
  const keys = Object.keys(SHERPA_RUNTIME_BUILDS).sort()
  assert.deepEqual(keys, [
    'darwin-arm64',
    'darwin-x64',
    'linux-arm64',
    'linux-x64',
    'win32-arm64',
    'win32-x64'
  ])
  for (const runtime of Object.values(SHERPA_RUNTIME_BUILDS)) {
    assert.match(runtime.archiveSha256, /^[0-9a-f]{64}$/)
    assert.ok(isApprovedAsrDownloadUrl(runtime.archiveUrl))
  }
  assert.equal(sherpaRuntimeBuildFor('win32', 'x64')?.cApiLibraryName, 'sherpa-onnx-c-api.dll')
  assert.equal(sherpaRuntimeBuildFor('darwin', 'arm64')?.cApiLibraryName, 'libsherpa-onnx-c-api.dylib')

  const modelIds = LOCAL_ASR_MODELS.map(model => model.id)
  assert.deepEqual(modelIds, [
    'zipformer-zh-en-streaming',
    'sense-voice-int8',
    'whisper-base-int8',
    'whisper-small-int8'
  ])
  for (const model of LOCAL_ASR_MODELS) {
    if (model.source.kind === 'archive') {
      assert.match(model.source.archiveSha256, /^[0-9a-f]{64}$/)
      assert.ok(isApprovedAsrDownloadUrl(model.source.archiveUrl))
    } else {
      assert.equal(model.source.files.length, 3)
      for (const file of model.source.files) {
        assert.match(file.sha256, /^[0-9a-f]{64}$/)
        assert.ok(isApprovedAsrDownloadUrl(file.url))
      }
    }
  }
})

test('isApprovedAsrDownloadUrl rejects non-HTTPS, credentials, and untrusted origins', () => {
  assert.equal(isApprovedAsrDownloadUrl('https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.4/a.tar.bz2'), true)
  assert.equal(isApprovedAsrDownloadUrl('https://huggingface.co/csukuangfj/sherpa-onnx-whisper-base/resolve/main/a.onnx'), true)
  assert.equal(isApprovedAsrDownloadUrl('https://cdn-lfs-us-1.hf.co/repos/file'), true)
  assert.equal(isApprovedAsrDownloadUrl('http://github.com/file'), false)
  assert.equal(isApprovedAsrDownloadUrl('https://user:pass@github.com/file'), false)
  assert.equal(isApprovedAsrDownloadUrl('https://evil.example.com/model.onnx'), false)
})

test('normalizeWhisperChinese converts common Traditional geography terms to Simplified', () => {
  assert.equal(
    normalizeWhisperChinese('請幫我飛到黃土高原觀察熱力環流與鋒面氣旋'),
    '请帮我飞到黄土高原观察热力环流与锋面气旋'
  )
  assert.equal(normalizeWhisperChinese('臺灣海峽與地轉偏向力'), '台湾海峡与地转偏向力')
})

test('inferAsrDefaultsForProvider maps known chat providers to ASR endpoints', () => {
  assert.equal(
    inferAsrDefaultsForProvider({ baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' })
      ?.protocol,
    'aliyun-bailian'
  )
  assert.equal(
    inferAsrDefaultsForProvider({ baseUrl: 'https://api.siliconflow.cn/v1' })?.modelId,
    'FunAudioLLM/SenseVoiceSmall'
  )
  assert.equal(
    inferAsrDefaultsForProvider({ baseUrl: 'https://api.deepseek.com' })?.protocol,
    'deepseek-asr'
  )
})

test('normalizeAiSettings upgrades legacy configs and isAiDraftDirty tracks ASR edits', () => {
  const legacy = normalizeAiSettings({
    providers: [{ id: 'p1', name: '通义千问', protocol: 'openai', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: [] }]
  })
  assert.deepEqual(legacy.asr, defaultAsrSettings())

  const basePersisted = {
    providers: [],
    activeProviderId: '',
    activeModelId: '',
    searchProviders: [],
    activeSearchProviderId: '',
    asr: defaultAsrSettings()
  }
  const baseDraft = {
    providers: [],
    activeChoice: '',
    searchProviders: [],
    activeSearchProviderId: '',
    asr: defaultAsrSettings()
  }
  assert.equal(isAiDraftDirty(baseDraft, basePersisted), false)
  assert.equal(
    isAiDraftDirty(
      { ...baseDraft, asr: { ...defaultAsrSettings(), mode: 'local', localModelId: 'whisper-small-int8' } },
      basePersisted
    ),
    true
  )
})
