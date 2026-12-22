export interface TokenizedMessage {
  role: string
  content: string
  toolCalls?: readonly { arguments?: string }[]
}

export function estimateTokens(text: string): number {
  let cjk = 0
  for (const char of text) {
    if (/[\u4E00-\u9FFF\u3000-\u303F\uFF00-\uFFEF]/.test(char)) {
      cjk += 1
    }
  }
  return cjk + Math.ceil((text.length - cjk) / 3.5)
}

export function messageTokenCost(message: TokenizedMessage): number {
  return (
    estimateTokens(message.content) +
    (message.toolCalls ?? []).reduce((sum, call) => sum + estimateTokens(call.arguments ?? ''), 0)
  )
}

function alignedTrimStart(messages: readonly TokenizedMessage[], start: number): number {
  const first = messages.at(start)
  if (first?.role !== 'tool') {
    return start
  }
  let anchor = start - 1
  while (anchor >= 0) {
    const role = messages.at(anchor)?.role
    if (role !== 'tool' && role !== 'system') {
      break
    }
    anchor -= 1
  }
  const previous = messages.at(anchor)
  if (previous?.role === 'assistant' && (previous.toolCalls?.length ?? 0) > 0) {
    return anchor
  }
  let next = start
  while (next < messages.length && messages.at(next)?.role === 'tool') {
    next += 1
  }
  return next
}

export function historyTrimStart(
  messages: readonly TokenizedMessage[],
  contextWindow: number
): number {
  const budget = Math.max(2000, Math.floor(contextWindow * 0.6))
  let total = messages
    .filter(message => message.role === 'system')
    .reduce((sum, message) => sum + estimateTokens(message.content), 0)
  let kept = 0
  let trailing = 0
  for (const message of [...messages].reverse()) {
    if (message.role === 'system') {
      trailing += 1
      continue
    }
    const cost = messageTokenCost(message)
    if (kept >= 4 && total + cost > budget) {
      break
    }
    total += cost
    kept += 1
    trailing += 1
  }
  return alignedTrimStart(messages, messages.length - trailing)
}

export function messagesFromTrimStart<T extends TokenizedMessage>(
  messages: readonly T[],
  start: number
): T[] {
  const boundary = Math.max(0, Math.min(start, messages.length))
  return [
    ...messages.filter(message => message.role === 'system'),
    ...messages.slice(boundary).filter(message => message.role !== 'system')
  ]
}

export function trimHistory<T extends TokenizedMessage>(
  messages: readonly T[],
  contextWindow: number
): T[] {
  return messagesFromTrimStart(messages, historyTrimStart(messages, contextWindow))
}
