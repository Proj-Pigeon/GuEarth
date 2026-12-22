import type { AgentMemory } from '../../preload'

export const MEMORY_FULL_INJECT_LIMIT = 20

export const MEMORY_GUIDANCE = [
  '长期记忆：',
  '- 已保存的用户记忆是跨会话的长期信息，回答时自然地结合使用，不要逐条复述，也不要向用户提及「记忆库」的存在方式。',
  '- 对话中发现值得长期记住的用户信息（身份与教学背景、讲解偏好、常用关注地区、明确表达的要求与习惯）时，调用 save_memory 保存：一条一句简洁中文陈述，先对照已有记忆避免重复；用户明确说「记住……」时必须立即保存，并在回答中简短确认（如「已记住，之后会……」）。',
  '- 一次性的临时信息（当前视角、本次会话的临时问题与数据）不要保存。',
  '- 发现某条记忆过时或错误时，调用 delete_memory 按 id 删除，需要时再保存新的。'
].join('\n')

function sortMemories(memories: readonly AgentMemory[]): AgentMemory[] {
  return [...memories].sort(
    (left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id)
  )
}

export function selectMemoriesForPrompt(allMemories: readonly AgentMemory[]): AgentMemory[] {
  const ordered = sortMemories(allMemories)
  if (ordered.length <= MEMORY_FULL_INJECT_LIMIT) {
    return ordered
  }
  return ordered.slice(-MEMORY_FULL_INJECT_LIMIT)
}

export function buildMemorySystemSection(allMemories: readonly AgentMemory[]): string {
  const selected = selectMemoriesForPrompt(allMemories)
  const lines = [MEMORY_GUIDANCE]
  if (selected.length === 0) {
    lines.push('当前暂无已保存的用户记忆。')
    return lines.join('\n')
  }
  const heading =
    allMemories.length > selected.length
      ? `最近保存的用户记忆（共 ${allMemories.length} 条，展示 ${selected.length} 条，id：内容）：`
      : '已保存的用户记忆（id：内容）：'
  lines.push(heading, ...selected.map(memory => `- ${memory.id}：${memory.content}`))
  return lines.join('\n')
}
