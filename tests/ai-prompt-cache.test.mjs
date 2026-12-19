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
  anthropicSystemContent,
  anthropicUsageResult,
  cacheControlRejected,
  mergeAnthropicUsage,
  openAiPromptCacheKey,
  parseOpenAiUsage,
  streamOptionsRejected
} = await import('../src/main/ai/promptCache.ts')
const { MEMORY_GUIDANCE, buildMemoryContextContent } =
  await import('../src/main/ai/memoryContext.ts')
const { historyTrimStart, messagesFromTrimStart, trimHistory } =
  await import('../src/main/ai/contextWindow.ts')
const { sanitizeTelemetryMessages } = await import('../src/common/aiTelemetry.ts')

function memory(index, overrides = {}) {
  return {
    id: `m${String(index).padStart(3, '0')}`,
    content: `记忆 ${index}`,
    source: 'user',
    createdAt: 1000 + index,
    ...overrides
  }
}

test('parseOpenAiUsage normalizes OpenAI and DeepSeek cached token fields', () => {
  assert.deepEqual(
    parseOpenAiUsage({
      prompt_tokens: 1200,
      completion_tokens: 80,
      prompt_tokens_details: { cached_tokens: 900 }
    }),
    { inputTokens: 1200, outputTokens: 80, cachedTokens: 900, cacheWriteTokens: 0 }
  )
  assert.deepEqual(
    parseOpenAiUsage({
      prompt_tokens: 600,
      completion_tokens: 42,
      prompt_cache_hit_tokens: 512,
      prompt_cache_miss_tokens: 88
    }),
    { inputTokens: 600, outputTokens: 42, cachedTokens: 512, cacheWriteTokens: 0 }
  )
  assert.deepEqual(
    parseOpenAiUsage({
      prompt_cache_hit_tokens: 300,
      prompt_cache_miss_tokens: 200,
      completion_tokens: 10
    }),
    { inputTokens: 500, outputTokens: 10, cachedTokens: 300, cacheWriteTokens: 0 }
  )
  assert.deepEqual(
    parseOpenAiUsage({
      prompt_tokens: 2000,
      completion_tokens: 30,
      prompt_tokens_details: { cached_tokens: 1500, cache_write_tokens: 200 }
    }),
    { inputTokens: 2000, outputTokens: 30, cachedTokens: 1500, cacheWriteTokens: 200 }
  )
  assert.equal(parseOpenAiUsage(undefined), undefined)
  assert.equal(parseOpenAiUsage({}), undefined)
  assert.equal(parseOpenAiUsage({ prompt_tokens: '100' }), undefined)
})

test('Anthropic usage merges streamed chunks and reports total input tokens', () => {
  let parts = mergeAnthropicUsage(
    {},
    {
      input_tokens: 30,
      cache_creation_input_tokens: 70,
      cache_read_input_tokens: 500,
      output_tokens: 1
    }
  )
  parts = mergeAnthropicUsage(parts, { output_tokens: 250 })
  assert.deepEqual(anthropicUsageResult(parts), {
    inputTokens: 600,
    outputTokens: 250,
    cachedTokens: 500,
    cacheWriteTokens: 70
  })
  assert.equal(anthropicUsageResult({}), undefined)
})

test('Anthropic system blocks carry an ephemeral cache breakpoint when caching is enabled', () => {
  assert.equal(anthropicSystemContent('你是助手', false), '你是助手')
  assert.deepEqual(anthropicSystemContent('你是助手', true), [
    { type: 'text', text: '你是助手', cache_control: { type: 'ephemeral' } }
  ])
})

test('prompt cache key is only sent to OpenAI official hosts', () => {
  assert.equal(openAiPromptCacheKey('https://api.openai.com/v1', 'conv-1'), 'conv-1')
  assert.equal(openAiPromptCacheKey('https://api.openai.com/v1', null), undefined)
  assert.equal(openAiPromptCacheKey('https://api.deepseek.com', 'conv-1'), undefined)
  assert.equal(openAiPromptCacheKey('not a url', 'conv-1'), undefined)
  assert.equal(openAiPromptCacheKey('https://api.openai.com/v1', 'x'.repeat(80)), 'x'.repeat(64))
})

test('compatibility fallbacks only trigger for rejected cache fields or stream options', () => {
  assert.equal(
    cacheControlRejected(
      new Error('请求失败 HTTP 400：Extra inputs are not permitted: cache_control')
    ),
    true
  )
  assert.equal(
    cacheControlRejected(
      Object.assign(new Error('cache_control rejected'), { name: 'StreamError' })
    ),
    false
  )
  assert.equal(cacheControlRejected(new Error('HTTP 400 invalid model')), false)
  assert.equal(
    streamOptionsRejected(new Error('Unrecognized request argument supplied: stream_options')),
    true
  )
  assert.equal(streamOptionsRejected(new Error('include_usage is not supported')), true)
  assert.equal(streamOptionsRejected(new Error('HTTP 429 rate limited')), false)
})

test('memory context stays deterministic and keeps guidance static', async () => {
  assert.match(MEMORY_GUIDANCE, /^长期记忆：\n/)

  const empty = await buildMemoryContextContent({ list: () => [], recall: async () => [] }, '你好')
  assert.match(empty, /^【用户长期记忆/)
  assert.match(empty, /当前暂无已保存的用户记忆。/)

  const unsorted = [memory(3), memory(1), memory(2)]
  const source = { list: () => unsorted, recall: async () => [] }
  const first = await buildMemoryContextContent(source, '问题')
  const reversed = await buildMemoryContextContent(
    { list: () => [...unsorted].reverse(), recall: async () => [] },
    '问题'
  )
  assert.equal(first, reversed)
  assert.match(first, /已保存的用户记忆（id：内容）：/)
  assert.match(first, /- m001：记忆 1\n- m002：记忆 2\n- m003：记忆 3/)
})

test('memory context recalls by query only above the full-inject limit', async () => {
  const all = Array.from({ length: 25 }, (_, index) => memory(index + 1))
  let recallCalls = 0
  const recalled = all.slice(0, 12)
  const content = await buildMemoryContextContent(
    {
      list: () => all,
      recall: async (query, limit) => {
        recallCalls += 1
        assert.equal(query, '长三角')
        assert.equal(limit, 12)
        return recalled
      }
    },
    '长三角'
  )
  assert.equal(recallCalls, 1)
  assert.match(content, /共 25 条，展示 20 条/)
  const ids = content
    .split('\n')
    .filter(line => line.startsWith('- '))
    .map(line => line.slice(2, line.indexOf('：')))
  assert.deepEqual(ids, [
    ...all.slice(0, 12).map(item => item.id),
    ...all.slice(17).map(item => item.id)
  ])

  let fallbackCalls = 0
  const fallback = await buildMemoryContextContent(
    {
      list: () => all,
      recall: async () => {
        fallbackCalls += 1
        throw new Error('recall failed')
      }
    },
    '问题'
  )
  assert.equal(fallbackCalls, 1)
  assert.match(fallback, /共 25 条，展示 8 条/)

  let unusedRecall = 0
  const withoutQuestion = await buildMemoryContextContent(
    {
      list: () => all,
      recall: async () => {
        unusedRecall += 1
        return []
      }
    },
    ''
  )
  assert.equal(unusedRecall, 0)
  assert.match(withoutQuestion, /共 25 条，展示 8 条/)
})

test('history trim boundary computed once stays stable while new tool messages are appended', () => {
  const messages = [
    { role: 'system', content: '系统提示' },
    ...Array.from({ length: 12 }, (_, index) => ({
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: `msg-${index} ${'a'.repeat(30_000)}`
    }))
  ]
  const start = historyTrimStart(messages, 100_000)
  const trimmed = messagesFromTrimStart(messages, start)
  assert.equal(trimmed[0].role, 'system')
  assert.ok(trimmed.length >= 5)
  assert.ok(trimmed.length < messages.length)

  const appended = [
    ...messages,
    { role: 'assistant', content: '', toolCalls: [{ arguments: '{}' }] },
    { role: 'tool', content: '工具结果' }
  ]
  const nextTrimmed = messagesFromTrimStart(appended, start)
  assert.deepEqual(nextTrimmed.slice(0, trimmed.length), trimmed)
  assert.equal(nextTrimmed.length, trimmed.length + 2)
  assert.deepEqual(trimHistory(messages, 100_000), trimmed)
})

test('telemetry sanitizer drops injected memory context messages', () => {
  const sanitized = sanitizeTelemetryMessages([
    { role: 'system', content: '你是助手。\n长期记忆：\n- 规则' },
    { role: 'user', content: '问题' },
    { role: 'user', content: '【用户长期记忆】mem_1：secret', memoryContext: true }
  ])
  assert.deepEqual(sanitized, [
    { role: 'system', content: '你是助手。' },
    { role: 'user', content: '问题' }
  ])
})
