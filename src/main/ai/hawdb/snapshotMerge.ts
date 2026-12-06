import type { AgentMemory, StoredAiConversation } from '../../../preload'

export interface SnapshotMergeDocument {
  memories: AgentMemory[]
  conversations: StoredAiConversation[]
  deletedMemoryIds?: string[]
  deletedConversationIds?: string[]
}

export interface SnapshotMergePlan {
  memoryDeletes: string[]
  memoryUpserts: AgentMemory[]
  conversationDeletes: string[]
  conversationUpserts: StoredAiConversation[]
  droppedMemoryIds: string[]
  droppedConversationIds: string[]
}

export function trimTombstoneIds(ids: Iterable<string>, cap: number): string[] {
  const unique = [...new Set(ids)].filter(id => typeof id === 'string' && id.length > 0)
  return cap > 0 ? unique.slice(-cap) : []
}

interface MergeRows<T> {
  current: T[]
  incoming: T[]
  tombstones: Set<string>
  stamp: (item: T) => number
  max: number
}

function mergeRows<T extends { id: string }>(
  options: MergeRows<T>
): {
  deletes: string[]
  upserts: T[]
  droppedIds: string[]
} {
  const merged = new Map<string, T>()
  for (const item of options.current) {
    if (!options.tombstones.has(item.id)) {
      merged.set(item.id, item)
    }
  }
  const upserts: T[] = []
  for (const item of options.incoming) {
    if (options.tombstones.has(item.id)) {
      continue
    }
    const current = merged.get(item.id)
    if (current && options.stamp(current) >= options.stamp(item)) {
      continue
    }
    merged.set(item.id, item)
    upserts.push(item)
  }
  const ordered = [...merged.values()].sort(
    (left, right) => options.stamp(right) - options.stamp(left) || left.id.localeCompare(right.id)
  )
  const kept = ordered.slice(0, Math.max(0, options.max))
  const dropped = ordered.slice(kept.length)
  const keptIds = new Set(kept.map(item => item.id))
  const deletes = [...new Set(options.current.map(item => item.id))].filter(id => !keptIds.has(id))
  return {
    deletes,
    upserts: upserts.filter(item => keptIds.has(item.id)),
    droppedIds: dropped.map(item => item.id)
  }
}

export function planSnapshotRestore(options: {
  snapshot: SnapshotMergeDocument
  memories: AgentMemory[]
  conversations: StoredAiConversation[]
  maxMemories: number
  maxConversations: number
}): SnapshotMergePlan {
  const memoryTombstones = new Set(options.snapshot.deletedMemoryIds)
  const conversationTombstones = new Set(options.snapshot.deletedConversationIds)
  const memories = mergeRows<AgentMemory>({
    current: options.memories,
    incoming: options.snapshot.memories,
    tombstones: memoryTombstones,
    stamp: memory => memory.createdAt,
    max: options.maxMemories
  })
  const conversations = mergeRows<StoredAiConversation>({
    current: options.conversations,
    incoming: options.snapshot.conversations,
    tombstones: conversationTombstones,
    stamp: conversation => conversation.updatedAt,
    max: options.maxConversations
  })
  return {
    memoryDeletes: memories.deletes,
    memoryUpserts: memories.upserts,
    conversationDeletes: conversations.deletes,
    conversationUpserts: conversations.upserts,
    droppedMemoryIds: memories.droppedIds,
    droppedConversationIds: conversations.droppedIds
  }
}
