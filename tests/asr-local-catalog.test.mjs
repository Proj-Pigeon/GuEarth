import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { resolve } from 'node:path'

import { test } from 'vite-plus/test'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return { url: 'stub://electron', shortCircuit: true }
    }
    if (specifier.endsWith('/keyVault') || specifier.endsWith('/keyVault.ts')) {
      return { url: 'stub://keyVault', shortCircuit: true }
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
    if (url === 'stub://electron') {
      return {
        format: 'module',
        source: [
          'export const net = { request() { throw new Error("stub") }, fetch() { throw new Error("stub") }, WebSocket: class {} }',
          'export const systemPreferences = { getMediaAccessStatus() { return "granted" }, askForMediaAccess() { return Promise.resolve(true) } }'
        ].join('\n'),
        shortCircuit: true
      }
    }
    if (url === 'stub://keyVault') {
      return {
        format: 'module',
        source: [
          'export function readProviderKey() { return undefined }',
          'export function writeProviderKey() {}',
          'export function clearProviderKey() {}'
        ].join('\n'),
        shortCircuit: true
      }
    }
    return nextLoad(url, context)
  }
})

const { asrModelDir, createDownloadProgressThrottle, LocalAsrAssetManager } =
  await import('../src/main/ai/asr/localAssets.ts')
const {
  ASR_STANDALONE_CREDENTIAL_ID,
  AsrSessionManager,
  resolvePersistedCloudConfig,
  resolveTestCloudConfig,
  serializeStandaloneCredential
} = await import('../src/main/ai/asr/sessionManager.ts')
const { AsrWorkerClient } = await import('../src/main/ai/asr/workerClient.ts')
const {
  isApprovedAsrDownloadUrl,
  LOCAL_ASR_MODELS,
  SHERPA_ONNX_VERSION,
  SHERPA_RUNTIME_BUILDS,
  sherpaRuntimeBuildFor
} = await import('../src/main/ai/asr/localCatalog.ts')
const { normalizeWhisperChinese } = await import('../src/main/ai/asr/traditionalToSimplified.ts')
const { normalizeAiSettings } = await import('../src/main/ai/settingsStore.ts')
const { defaultAsrSettings, inferAsrDefaultsForProvider, isLocalAsrModelId } =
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
  assert.equal(
    sherpaRuntimeBuildFor('darwin', 'arm64')?.cApiLibraryName,
    'libsherpa-onnx-c-api.dylib'
  )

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
  assert.equal(
    isApprovedAsrDownloadUrl(
      'https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.4/a.tar.bz2'
    ),
    true
  )
  assert.equal(
    isApprovedAsrDownloadUrl(
      'https://huggingface.co/csukuangfj/sherpa-onnx-whisper-base/resolve/main/a.onnx'
    ),
    true
  )
  assert.equal(isApprovedAsrDownloadUrl('https://cdn-lfs-us-1.hf.co/repos/file'), true)
  assert.equal(isApprovedAsrDownloadUrl('https://us.aws.cdn.hf.co/xet-bridge-us/file'), true)
  assert.equal(isApprovedAsrDownloadUrl('http://github.com/file'), false)
  assert.equal(isApprovedAsrDownloadUrl('https://user:pass@github.com/file'), false)
  assert.equal(isApprovedAsrDownloadUrl('https://evil.example.com/model.onnx'), false)
})

test('localAssets uses net.request redirect interception instead of net.fetch manual redirect', () => {
  const source = readFileSync(resolve('src/main/ai/asr/localAssets.ts'), 'utf8')
  assert.ok(source.includes('net.request'))
  assert.ok(source.includes('request.followRedirect()'))
  assert.ok(!source.includes('net.fetch('))
})

test('createDownloadProgressThrottle coalesces rapid updates and emits phase changes and completion', () => {
  let currentTime = 1000
  const emitted = []
  const report = createDownloadProgressThrottle(
    progress => emitted.push(progress),
    120,
    () => currentTime
  )

  report({
    modelId: 'whisper-small-int8',
    phase: 'downloading',
    receivedBytes: 0,
    totalBytes: 1000
  })
  currentTime = 1020
  report({
    modelId: 'whisper-small-int8',
    phase: 'downloading',
    receivedBytes: 100,
    totalBytes: 1000
  })
  currentTime = 1080
  report({
    modelId: 'whisper-small-int8',
    phase: 'downloading',
    receivedBytes: 250,
    totalBytes: 1000
  })
  currentTime = 1130
  report({
    modelId: 'whisper-small-int8',
    phase: 'downloading',
    receivedBytes: 400,
    totalBytes: 1000
  })
  currentTime = 1150
  report({
    modelId: 'whisper-small-int8',
    phase: 'downloading',
    receivedBytes: 1000,
    totalBytes: 1000
  })
  currentTime = 1155
  report({
    modelId: 'whisper-small-int8',
    phase: 'verifying',
    receivedBytes: 1000,
    totalBytes: 1000
  })

  assert.deepEqual(
    emitted.map(item => [item.phase, item.receivedBytes]),
    [
      ['downloading', 0],
      ['downloading', 400],
      ['downloading', 1000],
      ['verifying', 1000]
    ]
  )
})

test('normalizeWhisperChinese converts common Traditional geography terms to Simplified', () => {
  assert.equal(
    normalizeWhisperChinese('請幫我飛到黃土高原觀察熱力環流與鋒面氣旋'),
    '请帮我飞到黄土高原观察热力环流与锋面气旋'
  )
  assert.equal(normalizeWhisperChinese('臺灣海峽與地轉偏向力'), '台湾海峡与地转偏向力')
})

test('inferAsrDefaultsForProvider maps known chat providers to ASR endpoints and preserves subdomain origins', () => {
  assert.equal(
    inferAsrDefaultsForProvider({ baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' })
      ?.protocol,
    'aliyun-bailian'
  )
  const regionalBailian = inferAsrDefaultsForProvider({
    baseUrl: 'https://cn-beijing.dashscope.aliyuncs.com/compatible-mode/v1'
  })
  assert.equal(regionalBailian?.baseUrl, 'https://cn-beijing.dashscope.aliyuncs.com/api/v1')

  const subSilicon = inferAsrDefaultsForProvider({
    baseUrl: 'https://eu.siliconflow.cn/v1'
  })
  assert.equal(subSilicon?.baseUrl, 'https://eu.siliconflow.cn/v1')
  assert.equal(subSilicon?.modelId, 'FunAudioLLM/SenseVoiceSmall')

  assert.equal(
    inferAsrDefaultsForProvider({ baseUrl: 'https://api.deepseek.com' })?.protocol,
    'deepseek-asr'
  )
})

test('normalizeAiSettings upgrades legacy configs and isAiDraftDirty tracks ASR edits', () => {
  const legacy = normalizeAiSettings({
    providers: [
      {
        id: 'p1',
        name: '通义千问',
        protocol: 'openai',
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        models: []
      }
    ]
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
      {
        ...baseDraft,
        asr: { ...defaultAsrSettings(), mode: 'local', localModelId: 'whisper-small-int8' }
      },
      basePersisted
    ),
    true
  )
  assert.equal(
    isAiDraftDirty(
      {
        ...baseDraft,
        asr: { ...defaultAsrSettings(), microphoneDeviceId: 'mic-1', microphoneLabel: 'USB Mic' }
      },
      basePersisted
    ),
    true
  )

  const normalizedMic = normalizeAiSettings({
    asr: { microphoneDeviceId: '  mic-usb-1  ', microphoneLabel: '  USB Microphone  ' }
  })
  assert.equal(normalizedMic.asr.microphoneDeviceId, 'mic-usb-1')
  assert.equal(normalizedMic.asr.microphoneLabel, 'USB Microphone')

  const staleReuse = normalizeAiSettings({
    providers: [
      {
        id: 'p-remaining',
        name: 'OpenAI',
        protocol: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        models: []
      }
    ],
    asr: {
      mode: 'cloud',
      credentialSource: 'reuse',
      reuseProviderId: 'p-deleted',
      protocol: 'openai-compatible',
      baseUrl: 'https://old-asr.example.com/v1',
      modelId: 'whisper-1'
    }
  })
  assert.equal(staleReuse.asr.reuseProviderId, 'p-deleted')
})

test('isLocalAsrModelId and asrModelDir reject unknown or traversal model IDs', () => {
  for (const model of LOCAL_ASR_MODELS) {
    assert.equal(isLocalAsrModelId(model.id), true)
    assert.ok(asrModelDir('/tmp/guearth', model.id).endsWith(model.id))
  }
  for (const invalid of ['', '../settings.json', '../../credentials', 'custom-model', null, 123]) {
    assert.equal(isLocalAsrModelId(invalid), false)
    assert.throws(() => asrModelDir('/tmp/guearth', invalid))
  }
})

test('AsrWorkerClient clears loadedModelId before load so failed switches force reload', async () => {
  const client = new AsrWorkerClient('/nonexistent/asrWorker.js')
  const calls = []
  client.worker = { terminate: () => Promise.resolve(0) }
  client.send = async body => {
    calls.push(body.op === 'load' ? body.payload.modelDir : body.op)
    if (body.op === 'load' && body.payload.modelDir === '/bad') {
      throw new Error('load failed')
    }
    return true
  }
  const baseLoad = {
    runtimeDir: '/rt',
    cApiLibraryPath: '/rt/lib',
    onnxRuntimePrefix: 'onnxruntime',
    modelDir: '/m1',
    family: 'zipformer-streaming',
    requiredFiles: ['a']
  }

  await client.ensureLoaded('zipformer-zh-en-streaming', baseLoad)
  await client.ensureLoaded('zipformer-zh-en-streaming', baseLoad)
  assert.deepEqual(calls, ['/m1'])

  await assert.rejects(
    client.ensureLoaded('whisper-small-int8', { ...baseLoad, modelDir: '/bad' }),
    /load failed/
  )
  await client.ensureLoaded('zipformer-zh-en-streaming', baseLoad)
  assert.deepEqual(calls, ['/m1', '/bad', '/m1'])

  client.releaseSession()
  assert.ok(client.idleTimer !== null)
  clearTimeout(client.idleTimer)
})

test('LocalAsrAssetManager registers cancellation before the first await and rejects unknown delete IDs', async () => {
  const manager = new LocalAsrAssetManager('/tmp/guearth-cancel-test')
  const promise = manager.downloadModel('whisper-base-int8', () => {})
  manager.cancelDownload()
  await assert.rejects(promise, /下载已取消/)
  await assert.rejects(manager.deleteModel('../../evil'), /未知本地语音模型/)

  manager.deletingCount = 1
  await assert.rejects(
    manager.downloadModel('whisper-base-int8', () => {}),
    /正在删除本地语音模型/
  )
  manager.deletingCount = 0
})

test('standalone ASR credential ID is isolated from ai-* provider keys and test endpoints are bound to persisted configs', () => {
  assert.equal(ASR_STANDALONE_CREDENTIAL_ID, 'asr-standalone')
  assert.equal(ASR_STANDALONE_CREDENTIAL_ID.startsWith('ai-'), false)

  const keys = new Map([
    ['ai-p1', 'sk-openai-saved'],
    ['ai-p-sub', 'sk-bailian-sub'],
    [
      'asr-standalone',
      serializeStandaloneCredential({
        apiKey: 'sk-standalone-saved',
        protocol: 'openai-compatible',
        baseUrl: 'https://asr.trusted.example.com/v1',
        updatedAt: 1000
      })
    ]
  ])
  const readKey = id => keys.get(id)

  const settings = normalizeAiSettings({
    providers: [
      {
        id: 'p1',
        name: 'OpenAI',
        protocol: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        models: []
      },
      {
        id: 'p-sub',
        name: '百炼专属域',
        protocol: 'openai',
        baseUrl: 'https://cn-beijing.dashscope.aliyuncs.com/compatible-mode/v1',
        models: []
      }
    ],
    asr: {
      mode: 'cloud',
      credentialSource: 'standalone',
      protocol: 'openai-compatible',
      baseUrl: 'https://asr.trusted.example.com/v1',
      modelId: 'whisper-1'
    }
  })

  const inferredSub = inferAsrDefaultsForProvider(settings.providers[1])
  const reusedSub = resolveTestCloudConfig(
    settings,
    {
      credentialSource: 'reuse',
      reuseProviderId: 'p-sub',
      protocol: inferredSub.protocol,
      baseUrl: inferredSub.baseUrl,
      modelId: inferredSub.modelId,
      realtimeStreaming: true
    },
    readKey
  )
  assert.equal(reusedSub.baseUrl, 'https://cn-beijing.dashscope.aliyuncs.com/api/v1')

  const reusedTest = resolveTestCloudConfig(
    settings,
    {
      credentialSource: 'reuse',
      reuseProviderId: 'p1',
      protocol: 'openai-compatible',
      baseUrl: '',
      modelId: 'gpt-4o-mini-transcribe',
      realtimeStreaming: false
    },
    readKey
  )
  assert.equal(reusedTest.baseUrl, 'https://api.openai.com/v1')
  assert.equal(reusedTest.apiKey, 'sk-openai-saved')

  assert.throws(
    () =>
      resolveTestCloudConfig(
        settings,
        {
          credentialSource: 'reuse',
          reuseProviderId: 'p1',
          protocol: 'openai-compatible',
          baseUrl: 'https://evil.example.com/v1',
          modelId: 'gpt-4o-mini-transcribe',
          realtimeStreaming: false
        },
        readKey
      ),
    /不匹配/
  )

  assert.throws(
    () =>
      resolvePersistedCloudConfig(
        {
          ...settings,
          asr: {
            ...settings.asr,
            credentialSource: 'reuse',
            reuseProviderId: 'p1',
            baseUrl: 'https://evil.example.com/v1'
          }
        },
        readKey
      ),
    /不匹配/
  )

  assert.throws(
    () =>
      resolveTestCloudConfig(
        settings,
        {
          credentialSource: 'standalone',
          reuseProviderId: '',
          protocol: 'openai-compatible',
          baseUrl: 'https://evil.example.com/v1',
          modelId: 'whisper-1',
          realtimeStreaming: false
        },
        readKey
      ),
    /保存设置/
  )

  const confirmedStandalone = resolveTestCloudConfig(
    settings,
    {
      credentialSource: 'standalone',
      reuseProviderId: '',
      protocol: 'openai-compatible',
      baseUrl: 'https://asr.trusted.example.com/v1/',
      modelId: 'whisper-1',
      realtimeStreaming: false
    },
    readKey
  )
  assert.equal(confirmedStandalone.baseUrl, 'https://asr.trusted.example.com/v1')
  assert.equal(confirmedStandalone.apiKey, 'sk-standalone-saved')

  assert.throws(
    () =>
      resolvePersistedCloudConfig(
        {
          ...settings,
          asr: {
            ...settings.asr,
            credentialSource: 'standalone',
            baseUrl: 'https://tampered.example.com/v1'
          }
        },
        readKey
      ),
    /重新输入并保存/
  )

  const bailianDefaultKeys = new Map([
    [
      'asr-standalone',
      serializeStandaloneCredential({
        apiKey: 'sk-bailian-default',
        protocol: 'aliyun-bailian',
        baseUrl: '',
        updatedAt: 2000
      })
    ]
  ])
  const bailianDefaultSettings = normalizeAiSettings({
    asr: {
      mode: 'cloud',
      credentialSource: 'standalone',
      protocol: 'aliyun-bailian',
      baseUrl: '',
      modelId: 'qwen-audio-3.0-asr-flash'
    }
  })
  const bailianDefaultResolved = resolveTestCloudConfig(
    bailianDefaultSettings,
    {
      credentialSource: 'standalone',
      reuseProviderId: '',
      protocol: 'aliyun-bailian',
      baseUrl: '',
      modelId: 'qwen-audio-3.0-asr-flash',
      realtimeStreaming: false
    },
    id => bailianDefaultKeys.get(id)
  )
  assert.equal(bailianDefaultResolved.baseUrl, 'https://dashscope.aliyuncs.com/api/v1')
  assert.equal(bailianDefaultResolved.apiKey, 'sk-bailian-default')

  let storedKeyRead = false
  const draftStandalone = resolveTestCloudConfig(
    settings,
    {
      credentialSource: 'standalone',
      reuseProviderId: '',
      protocol: 'openai-compatible',
      baseUrl: 'https://draft.example.com/v1',
      modelId: 'whisper-1',
      realtimeStreaming: false,
      apiKey: 'sk-draft-only'
    },
    id => {
      storedKeyRead = Boolean(id)
      return keys.get(id)
    }
  )
  assert.equal(storedKeyRead, false)
  assert.equal(draftStandalone.apiKey, 'sk-draft-only')
})

test('standalone OpenAI-compatible endpoints run without a saved key while keyed protocols stay gated', () => {
  const noStoredKeys = () => undefined
  const keylessSettings = normalizeAiSettings({
    asr: {
      mode: 'cloud',
      credentialSource: 'standalone',
      protocol: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:8000/v1',
      modelId: 'whisper-1',
      realtimeStreaming: false
    }
  })
  const resolved = resolvePersistedCloudConfig(keylessSettings, noStoredKeys)
  assert.equal(resolved.protocol, 'openai-compatible')
  assert.equal(resolved.baseUrl, 'http://127.0.0.1:8000/v1')
  assert.equal(resolved.modelId, 'whisper-1')
  assert.equal(resolved.apiKey, '')

  const tested = resolveTestCloudConfig(
    keylessSettings,
    {
      credentialSource: 'standalone',
      reuseProviderId: '',
      protocol: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:8000/v1/',
      modelId: 'whisper-1',
      realtimeStreaming: false
    },
    noStoredKeys
  )
  assert.equal(tested.apiKey, '')

  for (const protocol of ['aliyun-bailian', 'deepseek-asr']) {
    const gatedSettings = normalizeAiSettings({
      asr: { mode: 'cloud', credentialSource: 'standalone', protocol, baseUrl: '', modelId: '' }
    })
    assert.throws(
      () => resolvePersistedCloudConfig(gatedSettings, noStoredKeys),
      /请先输入并保存语音 API Key/
    )
  }
})

test('AsrWorkerClient waits for in-flight unload and scopes exit errors to the exiting worker', async () => {
  class FakeWorker {
    constructor(onPost, onTerminate) {
      this.listeners = new Map()
      this.onPost = onPost
      this.onTerminate = onTerminate
    }

    on(event, fn) {
      const list = this.listeners.get(event) ?? []
      list.push(fn)
      this.listeners.set(event, list)
      return this
    }

    emit(event, payload) {
      for (const fn of this.listeners.get(event) ?? []) {
        fn(payload)
      }
    }

    postMessage(msg) {
      this.onPost(msg, this)
    }

    terminate() {
      return this.onTerminate(this)
    }
  }

  let releaseTerminate
  const terminateGate = new Promise(resolve => {
    releaseTerminate = resolve
  })
  const createdWorkers = []
  const order = []
  let firstWorkerStuckLoadId = 0

  const client = new AsrWorkerClient('/virtual/asrWorker.js', () => {
    const index = createdWorkers.length
    const worker = new FakeWorker(
      (msg, self) => {
        order.push(`w${index}:${msg.op}`)
        if (index === 0 && msg.op === 'acceptWaveform') {
          firstWorkerStuckLoadId = msg.id
          return
        }
        if (index === 0 && msg.op === 'unload') {
          queueMicrotask(() => self.emit('message', { id: msg.id, ok: true, result: true }))
          return
        }
        if (index === 1 && msg.op === 'load') {
          queueMicrotask(() => {
            createdWorkers[0].emit('exit', 1)
            self.emit('message', { id: msg.id, ok: true, result: true })
          })
          return
        }
        queueMicrotask(() => self.emit('message', { id: msg.id, ok: true, result: true }))
      },
      () => (index === 0 ? terminateGate : Promise.resolve(0))
    )
    createdWorkers.push(worker)
    return worker
  })

  const baseLoad = {
    runtimeDir: '/rt',
    cApiLibraryPath: '/rt/lib',
    onnxRuntimePrefix: 'onnxruntime',
    modelDir: '/m1',
    family: 'zipformer-streaming',
    requiredFiles: ['a']
  }

  await client.ensureLoaded('zipformer-zh-en-streaming', baseLoad)
  const pendingOnOld = client.acceptWaveform(new Uint8Array(320))
  await Promise.resolve()
  assert.ok(firstWorkerStuckLoadId > 0)

  const unloading = client.unload().then(() => {
    order.push('unloaded')
  })
  const reloading = client.ensureLoaded('zipformer-zh-en-streaming', baseLoad).then(() => {
    order.push('reloaded')
  })

  await Promise.resolve()
  assert.equal(order.includes('reloaded'), false)
  releaseTerminate(0)
  await unloading
  await reloading
  await assert.rejects(pendingOnOld, /已退出/)
  assert.deepEqual(order, [
    'w0:load',
    'w0:acceptWaveform',
    'w0:unload',
    'unloaded',
    'w1:load',
    'reloaded'
  ])
})

test('AsrSessionManager blocks unauthorized windows and serializes local stream handoff', async () => {
  const localSettings = normalizeAiSettings({
    asr: { mode: 'local', localModelId: 'zipformer-zh-en-streaming' }
  })
  const makeSender = id => ({
    id,
    isDestroyed: () => false,
    on() {},
    off() {},
    send() {}
  })
  const mainSender = makeSender(1)
  const offscreenSender = makeSender(2)

  const manager = new AsrSessionManager(
    { snapshot: () => localSettings },
    '/tmp/guearth-session-test',
    sender => sender.id === 1
  )
  const ops = []
  let finishCount = 0
  manager.assets.resolveReadyPaths = async () => ({
    runtimeDir: '/rt',
    cApiLibraryPath: '/rt/lib',
    onnxRuntimePrefix: 'onnxruntime',
    modelDir: '/m1',
    spec: {
      id: 'zipformer-zh-en-streaming',
      family: 'zipformer-streaming',
      streaming: true,
      requiredFiles: ['a']
    }
  })
  manager.workerClient.ensureLoaded = async () => {
    ops.push('load')
  }
  manager.workerClient.startStream = async () => {
    ops.push('startStream')
  }
  manager.workerClient.finishStream = async () => {
    finishCount += 1
    ops.push(`finishStream:${finishCount}`)
    return ''
  }
  manager.workerClient.releaseSession = () => {}

  const first = await manager.startSession(mainSender)
  await assert.rejects(manager.startSession(offscreenSender), /无权/)
  await assert.rejects(manager.cancelSession(first.sessionId, offscreenSender), /无权/)
  assert.equal(manager.active?.id, first.sessionId)

  const cancelling = manager.cancelSession(first.sessionId, mainSender)
  const second = await manager.startSession(mainSender)
  await cancelling
  assert.equal(manager.active?.id, second.sessionId)
  assert.equal(manager.openLocalStreamGen, 2)
  assert.deepEqual(ops, ['load', 'startStream', 'finishStream:1', 'load', 'startStream'])

  const sentEvents = []
  mainSender.send = (_channel, payload) => {
    sentEvents.push(payload)
  }
  manager.workerClient.getLoadedModelId = () => 'zipformer-zh-en-streaming'
  manager.assets.deleteModel = async (_id, beforeRemove) => {
    await beforeRemove({ removingLastModel: false })
    return { supported: true, platformKey: 'win32-x64', runtimeInstalled: true, models: [] }
  }

  await manager.deleteLocalModel('whisper-base-int8', mainSender)
  assert.equal(manager.active?.id, second.sessionId)
  assert.equal(sentEvents.length, 0)

  await manager.deleteLocalModel('zipformer-zh-en-streaming', mainSender)
  assert.equal(manager.active, null)
  assert.equal(
    sentEvents.some(event => event.type === 'error' && event.sessionId === second.sessionId),
    true
  )

  let forceTerminated = false
  manager.workerClient.forceTerminate = async () => {
    forceTerminated = true
  }
  manager.localEngineQueue = new Promise(() => {})
  await manager.dispose()
  assert.equal(forceTerminated, true)
})
