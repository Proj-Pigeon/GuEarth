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

export function historyTrimStart(
  messages: readonly TokenizedMessage[],
  contextWindow: number
): number {
  const budget = Math.max(2000, Math.floor(contextWindow * 0.6))
  let total = messages
    .filter(message => message.role === 'system')
    .reduce((sum, message) => sum + estimateTokens(message.content), 0)
  let kept = 0
  let start = messages.length
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message.role === 'system') {
      continue
    }
    const cost = messageTokenCost(message)
    if (kept >= 4 && total + cost > budget) {
      break
    }
    total += cost
    kept += 1
    start = index
  }
  return start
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
