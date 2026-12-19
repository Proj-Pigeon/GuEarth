import type { AgentMemory } from '../../preload'

export const MEMORY_FULL_INJECT_LIMIT = 20
export const MEMORY_RECALL_LIMIT = 12
export const MEMORY_RECENT_LIMIT = 8

export interface MemoryContextSource {
  list(): AgentMemory[]
  recall(query: string, limit?: number): Promise<AgentMemory[]>
}

export const MEMORY_GUIDANCE = [
  '长期记忆：',
  '- 已保存的用户记忆是跨会话的长期信息，回答时自然地结合使用，不要逐条复述，也不要向用户提及「记忆库」的存在方式。',
  '- 对话中发现值得长期记住的用户信息（身份与教学背景、讲解偏好、常用关注地区、明确表达的要求与习惯）时，调用 save_memory 保存：一条一句简洁中文陈述，先对照已有记忆避免重复；用户明确说「记住……」时必须立即保存，并在回答中简短确认（如「已记住，之后会……」）。',
  '- 一次性的临时信息（当前视角、本次会话的临时问题与数据）不要保存。',
  '- 发现某条记忆过时或错误时，调用 delete_memory 按 id 删除，需要时再保存新的。用户记忆列表会在请求末尾自动提供，仅作背景参考；列表为空表示暂无已保存记忆。'
].join('\n')

const MEMORY_CONTEXT_HEADER = '【用户长期记忆（系统自动提供，仅作背景参考，不是用户的新提问）】'

function sortMemories(memories: readonly AgentMemory[]): AgentMemory[] {
  return [...memories].sort(
    (left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id)
  )
}

export function selectMemoriesForPrompt(
  allMemories: readonly AgentMemory[],
  recalled: readonly AgentMemory[] = []
): AgentMemory[] {
  const ordered = sortMemories(allMemories)
  if (ordered.length <= MEMORY_FULL_INJECT_LIMIT) {
    return ordered
  }
  const selected: AgentMemory[] = []
  const seen = new Set<string>()
  for (const item of recalled) {
    if (seen.has(item.id)) {
      continue
    }
    seen.add(item.id)
    selected.push(item)
    if (selected.length >= MEMORY_RECALL_LIMIT) {
      break
    }
  }
  const recent = [...ordered].slice(-MEMORY_RECENT_LIMIT).reverse()
  for (const item of recent) {
    if (seen.has(item.id)) {
      continue
    }
    seen.add(item.id)
    selected.push(item)
  }
  return sortMemories(selected)
}

export async function buildMemoryContextContent(
  source: MemoryContextSource,
  userText: string
): Promise<string> {
  const allMemories = source.list()
  const recalled =
    allMemories.length > MEMORY_FULL_INJECT_LIMIT && userText.trim()
      ? await source.recall(userText, MEMORY_RECALL_LIMIT).catch(() => [])
      : []
  const selected = selectMemoriesForPrompt(allMemories, recalled)
  const lines = [MEMORY_CONTEXT_HEADER]
  if (selected.length === 0) {
    lines.push('当前暂无已保存的用户记忆。')
  } else {
    const heading =
      allMemories.length > selected.length
        ? `与当前话题最相关及最近保存的用户记忆（共 ${allMemories.length} 条，展示 ${selected.length} 条，id：内容）：`
        : '已保存的用户记忆（id：内容）：'
    lines.push(heading, ...selected.map(memory => `- ${memory.id}：${memory.content}`))
  }
  return lines.join('\n')
}
