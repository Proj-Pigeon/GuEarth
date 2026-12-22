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
  streamOptionsRejected,
  toolChoiceRejected
} = await import('../src/main/ai/promptCache.ts')
const { anthropicPromptCachingEnabled } = await import('../src/shared/aiSettings.ts')
const { MEMORY_GUIDANCE, buildMemorySystemSection, selectMemoriesForPrompt } =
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

function usagePayload(entries) {
  return Object.fromEntries(entries)
}

test('parseOpenAiUsage normalizes OpenAI and DeepSeek cached token fields', () => {
  assert.deepEqual(
    parseOpenAiUsage(
      usagePayload([
        ['prompt_tokens', 1200],
        ['completion_tokens', 80],
        ['prompt_tokens_details', usagePayload([['cached_tokens', 900]])]
      ])
    ),
    { inputTokens: 1200, outputTokens: 80, cachedTokens: 900, cacheWriteTokens: 0 }
  )
  assert.deepEqual(
    parseOpenAiUsage(
      usagePayload([
        ['prompt_tokens', 600],
        ['completion_tokens', 42],
        ['prompt_cache_hit_tokens', 512],
        ['prompt_cache_miss_tokens', 88]
      ])
    ),
    { inputTokens: 600, outputTokens: 42, cachedTokens: 512, cacheWriteTokens: 0 }
  )
  assert.deepEqual(
    parseOpenAiUsage(
      usagePayload([
        ['prompt_cache_hit_tokens', 300],
        ['prompt_cache_miss_tokens', 200],
        ['completion_tokens', 10]
      ])
    ),
    { inputTokens: 500, outputTokens: 10, cachedTokens: 300, cacheWriteTokens: 0 }
  )
  assert.deepEqual(
    parseOpenAiUsage(
      usagePayload([
        ['prompt_tokens', 2000],
        ['completion_tokens', 30],
        [
          'prompt_tokens_details',
          usagePayload([
            ['cached_tokens', 1500],
            ['cache_write_tokens', 200]
          ])
        ]
      ])
    ),
    { inputTokens: 2000, outputTokens: 30, cachedTokens: 1500, cacheWriteTokens: 200 }
  )
  assert.deepEqual(
    parseOpenAiUsage(
      usagePayload([
        ['prompt_tokens', 900],
        ['completion_tokens', 5],
        ['prompt_cache_hit_tokens', 400],
        ['prompt_tokens_details', usagePayload([['cached_tokens', 0]])]
      ])
    ),
    { inputTokens: 900, outputTokens: 5, cachedTokens: 400, cacheWriteTokens: 0 }
  )
  assert.equal(parseOpenAiUsage(undefined), undefined)
  assert.equal(parseOpenAiUsage({}), undefined)
  assert.equal(parseOpenAiUsage(usagePayload([['prompt_tokens', '100']])), undefined)
})

test('Anthropic usage merges streamed chunks and reports total input tokens', () => {
  let parts = mergeAnthropicUsage(
    {},
    usagePayload([
      ['input_tokens', 30],
      ['cache_creation_input_tokens', 70],
      ['cache_read_input_tokens', 500],
      ['output_tokens', 1]
    ])
  )
  parts = mergeAnthropicUsage(parts, usagePayload([['output_tokens', 250]]))
  assert.deepEqual(anthropicUsageResult(parts), {
    inputTokens: 600,
    outputTokens: 250,
    cachedTokens: 500,
    cacheWriteTokens: 70
  })
  assert.equal(anthropicUsageResult({}), undefined)
})

test('Anthropic system blocks carry an ephemeral cache breakpoint when caching is enabled', () => {
  assert.equal(anthropicSystemContent('你是助手', 'none'), '你是助手')
  const blocks = [{ type: 'text', text: '你是助手', cache_control: { type: 'ephemeral' } }]
  assert.deepEqual(anthropicSystemContent('你是助手', 'auto'), blocks)
  assert.deepEqual(anthropicSystemContent('你是助手', 'explicit'), blocks)
})

test('prompt cache key is only sent to OpenAI official hosts', () => {
  assert.equal(openAiPromptCacheKey('https://api.openai.com/v1', 'conv-1'), 'conv-1')
  assert.equal(openAiPromptCacheKey('https://api.openai.com/v1', null), undefined)
  assert.equal(openAiPromptCacheKey('https://api.deepseek.com', 'conv-1'), undefined)
  assert.equal(openAiPromptCacheKey('not a url', 'conv-1'), undefined)
  assert.equal(openAiPromptCacheKey('https://api.openai.com/v1', 'x'.repeat(80)), 'x'.repeat(64))
})

test('Anthropic prompt caching is opt-in for custom gateways and on by default only for official', () => {
  assert.equal(
    anthropicPromptCachingEnabled({ protocol: 'anthropic', baseUrl: 'https://api.anthropic.com' }),
    true
  )
  assert.equal(
    anthropicPromptCachingEnabled({
      protocol: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      promptCaching: false
    }),
    false
  )
  assert.equal(
    anthropicPromptCachingEnabled({
      protocol: 'anthropic',
      baseUrl: 'https://claude-proxy.example.com'
    }),
    false
  )
  assert.equal(
    anthropicPromptCachingEnabled({
      protocol: 'anthropic',
      baseUrl: 'https://claude-proxy.example.com',
      promptCaching: true
    }),
    true
  )
  assert.equal(
    anthropicPromptCachingEnabled({
      protocol: 'openai',
      baseUrl: 'https://api.deepseek.com',
      promptCaching: true
    }),
    false
  )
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
  assert.equal(toolChoiceRejected(new Error('HTTP 400: tool_choice is not supported')), true)
  assert.equal(toolChoiceRejected(new Error('Unrecognized request argument: tool_choice')), true)
  assert.equal(
    toolChoiceRejected(Object.assign(new Error('tool_choice rejected'), { name: 'StreamError' })),
    false
  )
  assert.equal(toolChoiceRejected(new Error('HTTP 429 rate limited')), false)
})

test('memory system section stays deterministic and keeps guidance static', () => {
  assert.match(MEMORY_GUIDANCE, /^长期记忆：\n/)

  const empty = buildMemorySystemSection([])
  assert.match(empty, /^长期记忆：\n/)
  assert.match(empty, /当前暂无已保存的用户记忆。/)

  const unsorted = [memory(3), memory(1), memory(2)]
  const first = buildMemorySystemSection(unsorted)
  const reversed = buildMemorySystemSection([...unsorted].reverse())
  assert.equal(first, reversed)
  assert.match(first, /已保存的用户记忆（id：内容）：/)
  assert.match(first, /- m001：记忆 1\n- m002：记忆 2\n- m003：记忆 3/)
})

test('memory system section keeps the newest 20 memories when above the inject limit', () => {
  const all = Array.from({ length: 25 }, (_, index) => memory(index + 1))
  const content = buildMemorySystemSection(all)
  const reversed = buildMemorySystemSection([...all].reverse())
  assert.equal(content, reversed)
  assert.match(content, /最近保存的用户记忆（共 25 条，展示 20 条，id：内容）：/)
  const ids = content
    .split('\n')
    .map(line => /^- (m\d+)：/.exec(line)?.[1])
    .filter(Boolean)
  assert.deepEqual(
    ids,
    all.slice(5).map(item => item.id)
  )
  assert.deepEqual(
    selectMemoriesForPrompt(all).map(item => item.id),
    ids
  )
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

test('history trim keeps the assistant tool-call anchor instead of orphaning tool results', () => {
  const toolCalls = [1, 2, 3, 4].map(index => ({
    arguments: JSON.stringify({ index })
  }))
  const messages = [
    { role: 'system', content: '系统' },
    { role: 'user', content: '旧问题' },
    { role: 'assistant', content: '', toolCalls },
    { role: 'tool', content: 'a'.repeat(3500) },
    { role: 'tool', content: 'a'.repeat(3500) },
    { role: 'tool', content: 'a'.repeat(3500) },
    { role: 'tool', content: 'a'.repeat(3500) },
    { role: 'user', content: '新问题' }
  ]
  const start = historyTrimStart(messages, 4000)
  const trimmed = messagesFromTrimStart(messages, start)
  assert.equal(trimmed[0].role, 'system')
  assert.equal(trimmed[1].role, 'assistant')
  assert.equal(trimmed[1].toolCalls?.length, 4)
  assert.equal(
    trimmed.some(message => message.role === 'tool'),
    true
  )
  assert.notEqual(trimmed.find(message => message.role !== 'system')?.role, 'tool')
})

test('telemetry sanitizer strips the memory system section', () => {
  const sanitized = sanitizeTelemetryMessages([
    { role: 'system', content: '你是助手。\n长期记忆：\n- 规则\n- m001：secret' },
    { role: 'user', content: '问题' }
  ])
  assert.deepEqual(sanitized, [
    { role: 'system', content: '你是助手。' },
    { role: 'user', content: '问题' }
  ])
})
