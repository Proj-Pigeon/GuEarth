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
  AliyunBailianAsrProvider,
  bailianRealtimeWsUrl,
  normalizeBailianHttpBaseUrl,
  splitPcmChunksByMaxBytes
} = await import('../src/main/ai/asr/aliyunBailianProvider.ts')
const { DeepSeekAsrProvider, normalizeDeepSeekAsrBaseUrl } =
  await import('../src/main/ai/asr/deepseekAsrProvider.ts')
const { buildBailianVocabulary, buildOpenAiHotwordPrompt, GEOGRAPHY_HOTWORDS } =
  await import('../src/main/ai/asr/geographyHotwords.ts')
const { OpenAiCompatibleAsrProvider } =
  await import('../src/main/ai/asr/openaiCompatibleProvider.ts')
const { AsrProviderError, extractAsrErrorMessage } = await import('../src/main/ai/asr/types.ts')
const { createTestToneWav } = await import('../src/common/asrWav.ts')

test('bailian URL normalizers convert compatible-mode endpoint to API and WebSocket URLs', () => {
  assert.equal(
    normalizeBailianHttpBaseUrl('https://dashscope.aliyuncs.com/compatible-mode/v1'),
    'https://dashscope.aliyuncs.com/api/v1'
  )
  assert.equal(
    bailianRealtimeWsUrl('https://dashscope.aliyuncs.com/compatible-mode/v1'),
    'wss://dashscope.aliyuncs.com/api-ws/v1/inference'
  )
  assert.equal(
    normalizeDeepSeekAsrBaseUrl('https://api.deepseek.com'),
    'https://api.deepseek.com/v1'
  )
})

test('hotword builders obey UTF-8 byte budget and Bailian vocabulary constraints', () => {
  const prompt = buildOpenAiHotwordPrompt(GEOGRAPHY_HOTWORDS, 200)
  assert.ok(prompt)
  assert.ok(new TextEncoder().encode(prompt).byteLength <= 200)
  assert.ok(prompt.includes('喀斯特'))

  const vocab = buildBailianVocabulary([
    '喀斯特',
    '这是一个超级超级超级超级超级长的无效热词测试条目',
    'El Nino'
  ])
  assert.equal(vocab['喀斯特'], 4)
  assert.equal(vocab['El Nino'], 4)
  assert.equal(vocab['这是一个超级超级超级超级超级长的无效热词测试条目'], undefined)
})

test('extractAsrErrorMessage redacts secret API keys', () => {
  const secret = 'sk-super-secret-value-12345'
  const message = extractAsrErrorMessage(
    JSON.stringify({ error: { message: `Invalid key ${secret} provided` } }),
    secret
  )
  assert.ok(!message.includes(secret))
  assert.ok(message.includes('[redacted]'))
})

test('AliyunBailianAsrProvider streams incremental transcript events via WebSocket', async () => {
  const socketHandlers = {}
  let sentTaskId = ''
  const snapshots = []

  const provider = new AliyunBailianAsrProvider({
    id: 'aliyun-test',
    apiKey: 'sk-test-bailian',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    realtimeStreaming: true,
    webSocketFactory: () => ({
      send: data => {
        if (typeof data === 'string') {
          const parsed = JSON.parse(data)
          sentTaskId = parsed.header.task_id
          if (parsed.header.action === 'run-task') {
            queueMicrotask(() => {
              socketHandlers.message(
                JSON.stringify({ header: { event: 'task-started', task_id: sentTaskId } })
              )
              socketHandlers.message(
                JSON.stringify({
                  header: { event: 'result-generated', task_id: sentTaskId },
                  payload: {
                    output: {
                      sentence: { sentence_id: 1, text: '帮我飞到喀斯特', sentence_end: false }
                    }
                  }
                })
              )
              socketHandlers.message(
                JSON.stringify({
                  header: { event: 'result-generated', task_id: sentTaskId },
                  payload: {
                    output: {
                      sentence: { sentence_id: 1, text: '帮我飞到喀斯特地貌', sentence_end: true }
                    }
                  }
                })
              )
            })
          }
          if (parsed.header.action === 'finish-task') {
            queueMicrotask(() => {
              socketHandlers.message(
                JSON.stringify({ header: { event: 'task-finished', task_id: sentTaskId } })
              )
            })
          }
        }
      },
      close: () => {},
      onOpen: cb => {
        socketHandlers.open = cb
        queueMicrotask(cb)
      },
      onMessage: cb => {
        socketHandlers.message = cb
      },
      onError: cb => {
        socketHandlers.error = cb
      },
      onClose: cb => {
        socketHandlers.close = cb
      }
    })
  })

  const session = provider.createRealtimeSession({
    hotwords: ['喀斯特'],
    language: 'zh',
    onTranscript: snapshot => snapshots.push(snapshot)
  })
  session.appendPcm16(new Uint8Array(3200))
  const result = await session.finish(200)
  assert.equal(result.text, '帮我飞到喀斯特地貌')
  assert.equal(snapshots.length, 2)
  assert.equal(snapshots[0].partialText, '帮我飞到喀斯特')
  assert.equal(snapshots[1].committedText, '帮我飞到喀斯特地貌')
})

test('AliyunBailianAsrProvider falls back to HTTP when WebSocket fails', async () => {
  let calledUrl = ''
  const provider = new AliyunBailianAsrProvider({
    id: 'aliyun-fallback',
    apiKey: 'sk-test',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    realtimeStreaming: true,
    fetchImpl: async url => {
      calledUrl = String(url)
      return Response.json({ output: { text: '降级识别成功' } }, { status: 200 })
    },
    webSocketFactory: () => {
      const handlers = {}
      return {
        send: () => {},
        close: () => {},
        onOpen: () => {},
        onMessage: () => {},
        onError: cb => {
          handlers.error = cb
          queueMicrotask(cb)
        },
        onClose: () => {}
      }
    }
  })

  const session = provider.createRealtimeSession({
    hotwords: [],
    language: 'zh',
    onTranscript: () => {}
  })
  session.appendPcm16(new Uint8Array(3200))
  const result = await session.finish(200)
  assert.equal(result.text, '降级识别成功')
  assert.equal(
    calledUrl,
    'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation'
  )
})

test('AliyunBailianAsrProvider surfaces the HTTP fallback error instead of the websocket failure', async () => {
  const provider = new AliyunBailianAsrProvider({
    id: 'aliyun-fallback-error',
    apiKey: 'sk-test',
    baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    realtimeStreaming: true,
    fetchImpl: async () => Response.json({ message: 'fallback rejected' }, { status: 500 }),
    webSocketFactory: () => ({
      send: () => {},
      close: () => {},
      onOpen: () => {},
      onMessage: () => {},
      onError: cb => queueMicrotask(cb),
      onClose: () => {}
    })
  })

  const session = provider.createRealtimeSession({
    hotwords: [],
    language: 'zh',
    onTranscript: () => {}
  })
  session.appendPcm16(new Uint8Array(3200))
  await assert.rejects(
    session.finish(200),
    error =>
      error instanceof AsrProviderError &&
      error.message.includes('HTTP 500') &&
      error.message.includes('fallback rejected')
  )
})

test('AliyunBailianAsrProvider finish deadline aborts stalled HTTP fallback body read', async () => {
  let bodyCanceled = false
  let fetchSignalAborted = false
  const provider = new AliyunBailianAsrProvider({
    id: 'aliyun-timeout',
    apiKey: 'sk-test',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    realtimeStreaming: true,
    fetchImpl: async (_url, init) => {
      init?.signal?.addEventListener('abort', () => {
        fetchSignalAborted = true
      })
      const stream = new ReadableStream({
        cancel() {
          bodyCanceled = true
        }
      })
      return new Response(stream, { status: 200 })
    },
    webSocketFactory: () => ({
      send: () => {},
      close: () => {},
      onOpen: () => {},
      onMessage: () => {},
      onError: cb => queueMicrotask(cb),
      onClose: () => {}
    })
  })

  const session = provider.createRealtimeSession({
    hotwords: [],
    language: 'zh',
    onTranscript: () => {}
  })
  session.appendPcm16(new Uint8Array(3200))
  await assert.rejects(
    session.finish(200, AbortSignal.timeout(40)),
    error => error instanceof AsrProviderError
  )
  assert.equal(fetchSignalAborted, true)
  assert.equal(bodyCanceled, true)
})

test('AliyunBailianAsrProvider splits >10 MiB recordings into bounded HTTP fallback segments', async () => {
  const bigChunk = new Uint8Array(8_400_000)
  const groups = splitPcmChunksByMaxBytes([bigChunk])
  assert.equal(groups.length, 3)

  let callCount = 0
  const provider = new AliyunBailianAsrProvider({
    id: 'aliyun-chunked-fallback',
    apiKey: 'sk-test',
    baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    realtimeStreaming: true,
    fetchImpl: async () => {
      callCount += 1
      return Response.json({ output: { text: `第${callCount}段` } }, { status: 200 })
    },
    webSocketFactory: () => ({
      send: () => {},
      close: () => {},
      onOpen: () => {},
      onMessage: () => {},
      onError: cb => queueMicrotask(cb),
      onClose: () => {}
    })
  })

  const session = provider.createRealtimeSession({
    hotwords: [],
    language: 'zh',
    onTranscript: () => {}
  })
  for (let index = 0; index < 42; index += 1) {
    session.appendPcm16(new Uint8Array(200_000))
  }
  const result = await session.finish(262_500)
  assert.equal(callCount, 3)
  assert.equal(result.text, '第1段第2段第3段')
})

test('OpenAiCompatibleAsrProvider sends multipart audio with hotword prompt', async () => {
  let capturedForm = null
  let capturedUrl = ''
  const provider = new OpenAiCompatibleAsrProvider({
    id: 'sf',
    apiKey: 'sk-sf',
    baseUrl: 'https://api.siliconflow.cn/v1',
    modelId: 'FunAudioLLM/SenseVoiceSmall',
    fetchImpl: async (url, init) => {
      capturedUrl = String(url)
      capturedForm = init.body
      return Response.json({ text: '  珠穆朗玛峰海拔多少  ' }, { status: 200 })
    }
  })

  const wav = createTestToneWav(300, 16_000)
  const result = await provider.transcribe(
    { bytes: wav, channels: 1, durationMs: 300, mimeType: 'audio/wav', sampleRateHz: 16_000 },
    { hotwords: ['珠穆朗玛峰'], language: 'zh' }
  )
  assert.equal(capturedUrl, 'https://api.siliconflow.cn/v1/audio/transcriptions')
  assert.equal(capturedForm.get('model'), 'FunAudioLLM/SenseVoiceSmall')
  assert.equal(capturedForm.get('language'), 'zh')
  assert.ok(String(capturedForm.get('prompt')).includes('珠穆朗玛峰'))
  assert.equal(result.text, '珠穆朗玛峰海拔多少')
})

test('DeepSeekAsrProvider rejects invalid non-WAV audio and maps HTTP error hints', async () => {
  const provider = new DeepSeekAsrProvider({
    id: 'ds',
    apiKey: 'sk-ds-secret',
    baseUrl: 'https://api.deepseek.com',
    fetchImpl: async () => Response.json({ message: 'bad key sk-ds-secret' }, { status: 401 })
  })

  await assert.rejects(
    provider.transcribe(
      {
        bytes: new Uint8Array([1, 2, 3, 4]),
        channels: 1,
        durationMs: 200,
        mimeType: 'audio/wav',
        sampleRateHz: 16_000
      },
      { hotwords: [], language: 'zh' }
    ),
    error => error instanceof AsrProviderError && error.code === 'INVALID_AUDIO'
  )

  const wav = createTestToneWav(300, 16_000)
  await assert.rejects(
    provider.transcribe(
      { bytes: wav, channels: 1, durationMs: 300, mimeType: 'audio/wav', sampleRateHz: 16_000 },
      { hotwords: [], language: 'zh' }
    ),
    error =>
      error instanceof AsrProviderError &&
      error.message.includes('API Key 无效') &&
      !error.message.includes('sk-ds-secret')
  )
})
