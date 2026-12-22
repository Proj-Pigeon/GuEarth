import type { AiTokenUsage } from '../../preload'

export type AnthropicPromptCaching = 'auto' | 'explicit' | 'none'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function tokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : undefined
}

export function parseOpenAiUsage(value: unknown): AiTokenUsage | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const details = isRecord(value.prompt_tokens_details)
    ? value.prompt_tokens_details
    : isRecord(value.input_tokens_details)
      ? value.input_tokens_details
      : undefined
  const promptTokens = tokenCount(value.prompt_tokens) ?? tokenCount(value.input_tokens)
  const completionTokens = tokenCount(value.completion_tokens) ?? tokenCount(value.output_tokens)
  const cacheHit = tokenCount(value.prompt_cache_hit_tokens)
  const cacheMiss = tokenCount(value.prompt_cache_miss_tokens)
  const cachedTokens = Math.max(tokenCount(details?.cached_tokens) ?? 0, cacheHit ?? 0)
  const cacheWriteTokens =
    tokenCount(details?.cache_write_tokens) ?? tokenCount(value.cache_write_tokens) ?? 0
  const inputTokens =
    promptTokens ??
    (cacheHit !== undefined || cacheMiss !== undefined
      ? (cacheHit ?? 0) + (cacheMiss ?? 0)
      : undefined)
  if (inputTokens === undefined && completionTokens === undefined) {
    return undefined
  }
  const resolvedInput = inputTokens ?? 0
  return {
    inputTokens: resolvedInput,
    outputTokens: completionTokens ?? 0,
    cachedTokens: Math.min(cachedTokens, resolvedInput === 0 ? cachedTokens : resolvedInput),
    cacheWriteTokens
  }
}

export interface AnthropicUsageParts {
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}

export function mergeAnthropicUsage(
  parts: AnthropicUsageParts,
  value: unknown
): AnthropicUsageParts {
  if (!isRecord(value)) {
    return parts
  }
  const next = { ...parts }
  const input = tokenCount(value.input_tokens)
  const output = tokenCount(value.output_tokens)
  const cacheRead = tokenCount(value.cache_read_input_tokens)
  const cacheWrite = tokenCount(value.cache_creation_input_tokens)
  if (input !== undefined) {
    next.inputTokens = input
  }
  if (output !== undefined) {
    next.outputTokens = output
  }
  if (cacheRead !== undefined) {
    next.cacheReadTokens = cacheRead
  }
  if (cacheWrite !== undefined) {
    next.cacheWriteTokens = cacheWrite
  }
  return next
}

export function anthropicUsageResult(parts: AnthropicUsageParts): AiTokenUsage | undefined {
  const input = parts.inputTokens ?? 0
  const output = parts.outputTokens ?? 0
  const cacheRead = parts.cacheReadTokens ?? 0
  const cacheWrite = parts.cacheWriteTokens ?? 0
  if (input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0) {
    return undefined
  }
  return {
    inputTokens: input + cacheRead + cacheWrite,
    outputTokens: output,
    cachedTokens: cacheRead,
    cacheWriteTokens: cacheWrite
  }
}

export function anthropicSystemContent(
  systemContent: string,
  promptCaching: AnthropicPromptCaching
): unknown {
  if (promptCaching === 'none') {
    return systemContent
  }
  return [
    {
      type: 'text',
      text: systemContent,
      cache_control: { type: 'ephemeral' }
    }
  ]
}

export function openAiPromptCacheKey(
  baseUrl: string,
  sessionId: string | null
): string | undefined {
  if (!sessionId) {
    return undefined
  }
  let hostname: string
  try {
    hostname = new URL(baseUrl).hostname.toLowerCase()
  } catch {
    return undefined
  }
  if (hostname !== 'openai.com' && !hostname.endsWith('.openai.com')) {
    return undefined
  }
  const key = sessionId.trim().slice(0, 64)
  return key || undefined
}

export function cacheControlRejected(error: unknown): boolean {
  if (error instanceof Error && error.name === 'StreamError') {
    return false
  }
  const message = error instanceof Error ? error.message : String(error)
  return /cache_control|cache control|cache_creation/i.test(message)
}

export function streamOptionsRejected(error: unknown): boolean {
  if (error instanceof Error && error.name === 'StreamError') {
    return false
  }
  const message = error instanceof Error ? error.message : String(error)
  return /stream_options|include_usage/i.test(message)
}

export function toolChoiceRejected(error: unknown): boolean {
  if (error instanceof Error && error.name === 'StreamError') {
    return false
  }
  const message = error instanceof Error ? error.message : String(error)
  return /tool_choice|tool choice|http 400|unrecognized|unknown (?:field|parameter|argument)|unsupported|extra (?:inputs|fields)|additional propert/i.test(
    message
  )
}
