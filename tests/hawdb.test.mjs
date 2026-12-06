import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, chmod, rename, rm, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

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
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.json')) {
      return {
        format: 'module',
        source: `export default ${readFileSync(fileURLToPath(url), 'utf8')}`,
        shortCircuit: true
      }
    }
    return nextLoad(url, context)
  }
})

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const { parseLosslessJson, stringifyParameters } = await import('../src/main/ai/hawdb/jsonCodec.ts')
const {
  buildConversationSearchText,
  buildConversationSnippet,
  buildKnowledgeSearchText,
  extractKnowledgeGraphEdges
} = await import('../src/main/ai/hawdb/graphBuilder.ts')
const { findHawdbBinary, hawdbBinaryFileName, hawdbBinaryPathFor } =
  await import('../src/main/ai/hawdb/paths.ts')
const { EoqHawdbEngine } = await import('../src/main/ai/hawdb/engine.ts')
const { EoqHawdbClient } = await import('../src/main/ai/hawdb/client.ts')
const { AiMemoryStore } = await import('../src/main/ai/memoryStore.ts')
const { AiChatHistoryStore } = await import('../src/main/ai/chatHistoryStore.ts')
const { getAllKnowledgeEntries } = await import('../src/main/ai/knowledge/index.ts')

function loadKnowledgeFixtures() {
  return getAllKnowledgeEntries()
}

function sampleConversation(id, updatedAt, title, userText, summary) {
  return {
    id,
    title,
    createdAt: updatedAt - 10,
    updatedAt,
    messages: [
      { id: `${id}-u1`, role: 'user', content: userText, parts: [], status: 'done', error: '' },
      {
        id: `${id}-a1`,
        role: 'assistant',
        content: `关于「${title}」的详细讲解与地理坐标`,
        parts: [{ kind: 'text', text: `关于「${title}」的详细讲解与地理坐标` }],
        status: 'done',
        error: ''
      }
    ],
    ...(summary ? { compression: { summary, coveredMessageIds: [`${id}-u1`] } } : {})
  }
}

test('jsonCodec preserves bigints, binary payloads and rejects invalid parameters', () => {
  const big = 9_007_199_254_740_993n
  assert.equal(
    stringifyParameters({ id: big, ok: true, empty: null }),
    '{"id":9007199254740993,"ok":true,"empty":null}'
  )
  assert.equal(parseLosslessJson('{"id":9007199254740993,"small":42}').id, big)
  assert.equal(parseLosslessJson('{"id":9007199254740993,"small":42}').small, 42)
  assert.equal(stringifyParameters(new Uint8Array([1, 2, 3])), '{"$binary":"AQID"}')
  assert.throws(() => stringifyParameters(Number.NaN), TypeError)
  assert.throws(() => stringifyParameters(Number.POSITIVE_INFINITY), TypeError)
  const cyclic = {}
  cyclic.self = cyclic
  assert.throws(() => stringifyParameters(cyclic), TypeError)
})

test('graphBuilder builds search text, snippets and extracts contrast and related edges', () => {
  const entries = loadKnowledgeFixtures()
  const edges = extractKnowledgeGraphEdges(entries)
  assert.ok(edges.length > 50)
  assert.ok(edges.some(edge => edge.relation === 'CONTRASTS_WITH'))
  assert.ok(edges.some(edge => edge.relation === 'RELATED_TO'))
  const karst = entries.find(entry => entry.id === 'landform-karst')
  assert.ok(karst)
  assert.ok(buildKnowledgeSearchText(karst).includes('喀斯特地貌'))
  const conv = sampleConversation(
    'c1',
    100,
    '青藏高原气候',
    '青藏高原高寒气候成因是什么？',
    '总结了海拔与大气保温作用'
  )
  assert.ok(buildConversationSearchText(conv).includes('大气保温作用'))
  assert.ok(buildConversationSnippet(conv, '高寒气候').includes('高寒气候'))
})

test('paths helper resolves platform library filenames for dev and packaged builds', () => {
  assert.equal(hawdbBinaryFileName('win32'), 'hawdb_ffi.dll')
  assert.equal(hawdbBinaryFileName('darwin'), 'libhawdb_ffi.dylib')
  assert.equal(hawdbBinaryFileName('linux'), 'libhawdb_ffi.so')
  assert.ok(hawdbBinaryPathFor('/app', '/res', true, 'linux').endsWith('libhawdb_ffi.so'))
  assert.ok(hawdbBinaryPathFor('/app', '/res', false, 'win32').endsWith('hawdb_ffi.dll'))
})

const nativeLibraryPath = findHawdbBinary(repoRoot, join(repoRoot, 'resources'), false)

test(
  'EoqHawdbEngine persists memories, conversations, BM25 recall and Cypher knowledge graph across restarts',
  { timeout: 30_000 },
  async t => {
    if (!nativeLibraryPath) {
      t.skip('HawDB native binary not fetched')
      return
    }
    const baseDir = await mkdtemp(join(repoRoot, '.tmp-hawdb-test-'))
    t.onTestFinished(() => rm(baseDir, { recursive: true, force: true }))

    const dbRoot = join(baseDir, 'eoq-hawdb')
    const legacyMemoriesPath = join(baseDir, 'ai-memories.json')
    const legacyHistoryPath = join(baseDir, 'ai-chat-history.json')
    await writeFile(
      legacyMemoriesPath,
      JSON.stringify([
        {
          id: 'm-legacy-1',
          content: '用户是高中地理老师，偏好结合高考真题讲解',
          source: 'user',
          createdAt: 1000
        }
      ])
    )
    await writeFile(
      legacyHistoryPath,
      JSON.stringify([
        sampleConversation(
          'conv-legacy',
          2000,
          '桂林喀斯特案例',
          '带我看看桂林漓江喀斯特峰林',
          '讨论了桂林漓江坐标与溶蚀成因'
        )
      ])
    )

    const entries = loadKnowledgeFixtures()
    const engine = new EoqHawdbEngine()
    try {
      const opened = await engine.open({
        libraryPath: nativeLibraryPath,
        dbRoot,
        legacyMemoriesPath,
        legacyHistoryPath,
        knowledgeEntries: entries,
        knowledgeHash: 'fixture-v1'
      })
      assert.equal(opened.status.ready, true)
      assert.equal(opened.status.knowledgeCount, entries.length)
      assert.equal(opened.memories.length, 1)
      assert.equal(opened.memories[0].id, 'm-legacy-1')
      assert.equal(opened.conversations.length, 1)
      assert.equal(opened.conversations[0].id, 'conv-legacy')

      const added = await engine.addMemory('常用关注地区是青藏高原和云贵高原', 'agent')
      assert.equal(engine.listMemories().length, 2)
      const recalled = engine.recallMemories('青藏高原', 5)
      assert.ok(recalled.some(item => item.id === added.id))

      const savedList = await engine.saveConversation(
        sampleConversation('conv-2', 3000, '河西走廊绿洲农业', '分析河西走廊绿洲农业的水源条件')
      )
      assert.deepEqual(
        savedList.map(item => item.id),
        ['conv-2', 'conv-legacy']
      )

      const hits = engine.searchConversations('桂林漓江溶蚀', 5, 'conv-2')
      assert.ok(hits.length > 0)
      assert.equal(hits[0].id, 'conv-legacy')
      assert.equal(hits[0].compressionSummary, '讨论了桂林漓江坐标与溶蚀成因')

      const knowledge = engine.retrieveKnowledge('喀斯特地貌形成原因', undefined, 3)
      assert.ok(knowledge.matches.length > 0)
      assert.equal(knowledge.matches[0].id, 'landform-karst')
      assert.ok(Array.isArray(knowledge.matches[0].relatedConcepts))
      assert.ok(knowledge.matches[0].relatedConcepts.length > 0)
    } finally {
      await engine.close()
    }

    const reopenedEngine = new EoqHawdbEngine()
    try {
      const reopened = await reopenedEngine.open({
        libraryPath: nativeLibraryPath,
        dbRoot,
        legacyMemoriesPath,
        legacyHistoryPath,
        knowledgeEntries: entries,
        knowledgeHash: 'fixture-v1'
      })
      assert.equal(reopened.memories.length, 2)
      assert.deepEqual(
        reopened.conversations.map(item => item.id),
        ['conv-2', 'conv-legacy']
      )
      assert.equal(await reopenedEngine.deleteMemory('m-legacy-1'), true)
      assert.equal(reopenedEngine.listMemories().length, 1)
      const remaining = await reopenedEngine.deleteConversation('conv-legacy')
      assert.deepEqual(
        remaining.map(item => item.id),
        ['conv-2']
      )
    } finally {
      await reopenedEngine.close()
    }
  }
)

test(
  'EoqHawdbEngine falls back cleanly to memory-snapshot under restricted directories and persists via snapshot.json',
  { timeout: 30_000 },
  async t => {
    if (!nativeLibraryPath) {
      t.skip('HawDB native binary not fetched')
      return
    }
    const baseDir = await mkdtemp(join(tmpdir(), 'guearth-hawdb-snap-'))
    t.onTestFinished(() => rm(baseDir, { recursive: true, force: true }))
    const dbRoot = join(baseDir, 'eoq-hawdb')
    if (process.platform !== 'win32') {
      await mkdir(join(dbRoot, 'db'), { recursive: true })
      await chmod(join(dbRoot, 'db'), 0o500).catch(() => {})
      t.onTestFinished(() => chmod(join(dbRoot, 'db'), 0o700).catch(() => {}))
    }
    const entries = loadKnowledgeFixtures().slice(0, 12)

    const engine = new EoqHawdbEngine()
    try {
      const opened = await engine.open({
        libraryPath: nativeLibraryPath,
        dbRoot,
        knowledgeEntries: entries,
        knowledgeHash: 'snap-v1'
      })
      assert.equal(opened.status.ready, true)
      assert.equal(opened.status.storageMode, 'memory-snapshot')
      await engine.addMemory('偏好地图对比教学法', 'user')
      await engine.saveConversation(
        sampleConversation('snap-c1', 5000, '板块边界', '喜马拉雅山脉的板块成因')
      )
      assert.ok(existsSync(join(dbRoot, 'snapshot.json')))
    } finally {
      await engine.close()
    }

    const reopened = new EoqHawdbEngine()
    try {
      const state = await reopened.open({
        libraryPath: nativeLibraryPath,
        dbRoot,
        knowledgeEntries: entries,
        knowledgeHash: 'snap-v1'
      })
      assert.equal(state.memories.length, 1)
      assert.equal(state.memories[0].content, '偏好地图对比教学法')
      assert.equal(state.conversations.length, 1)
      assert.equal(state.conversations[0].id, 'snap-c1')
      const found = reopened.searchConversations('喜马拉雅山脉', 5)
      assert.equal(found[0]?.id, 'snap-c1')
    } finally {
      await reopened.close()
    }
  }
)

test(
  'EoqHawdbEngine restores the snapshot after a degraded session once disk storage returns',
  { timeout: 30_000 },
  async t => {
    if (!nativeLibraryPath) {
      t.skip('HawDB native binary not fetched')
      return
    }
    if (process.platform === 'win32') {
      t.skip('Windows always uses the in-memory store')
      return
    }
    const baseDir = await mkdtemp(join(tmpdir(), 'guearth-hawdb-recover-'))
    t.onTestFinished(() => rm(baseDir, { recursive: true, force: true }))
    const dbRoot = join(baseDir, 'eoq-hawdb')
    const entries = loadKnowledgeFixtures().slice(0, 12)
    const dbDir = join(dbRoot, 'db')

    const healthy = new EoqHawdbEngine()
    try {
      const opened = await healthy.open({
        libraryPath: nativeLibraryPath,
        dbRoot,
        knowledgeEntries: entries,
        knowledgeHash: 'recover-v1'
      })
      assert.equal(opened.status.storageMode, 'disk')
      await healthy.addMemory('健康磁盘库写入的记忆', 'user')
    } finally {
      await healthy.close()
    }

    await rename(dbDir, `${dbDir}.healthy`)
    await writeFile(dbDir, 'unavailable')
    const degraded = new EoqHawdbEngine()
    try {
      const opened = await degraded.open({
        libraryPath: nativeLibraryPath,
        dbRoot,
        knowledgeEntries: entries,
        knowledgeHash: 'recover-v1'
      })
      assert.equal(opened.status.storageMode, 'memory-snapshot')
      await degraded.addMemory('降级期间写入的记忆', 'agent')
    } finally {
      await degraded.close()
    }
    await rm(dbDir, { force: true })
    await rename(`${dbDir}.healthy`, dbDir)

    const restored = new EoqHawdbEngine()
    let keptId
    try {
      const opened = await restored.open({
        libraryPath: nativeLibraryPath,
        dbRoot,
        knowledgeEntries: entries,
        knowledgeHash: 'recover-v1'
      })
      assert.equal(opened.status.storageMode, 'disk')
      const contents = opened.memories.map(memory => memory.content)
      assert.ok(contents.includes('健康磁盘库写入的记忆'), contents.join(' | '))
      assert.ok(contents.includes('降级期间写入的记忆'), contents.join(' | '))
      keptId = opened.memories.find(memory => memory.content === '降级期间写入的记忆')?.id
      const removedId = opened.memories.find(
        memory => memory.content === '健康磁盘库写入的记忆'
      )?.id
      assert.ok(keptId && removedId)
      await restored.deleteMemory(removedId)
    } finally {
      await restored.close()
    }

    await rename(dbDir, `${dbDir}.second`)
    await writeFile(dbDir, 'unavailable')
    const degradedAgain = new EoqHawdbEngine()
    try {
      const opened = await degradedAgain.open({
        libraryPath: nativeLibraryPath,
        dbRoot,
        knowledgeEntries: entries,
        knowledgeHash: 'recover-v1'
      })
      assert.equal(opened.status.storageMode, 'memory-snapshot')
      await degradedAgain.addMemory('第二次降级写入的记忆', 'agent')
    } finally {
      await degradedAgain.close()
    }
    await rm(dbDir, { force: true })
    await rename(`${dbDir}.second`, dbDir)

    const restoredAgain = new EoqHawdbEngine()
    try {
      const opened = await restoredAgain.open({
        libraryPath: nativeLibraryPath,
        dbRoot,
        knowledgeEntries: entries,
        knowledgeHash: 'recover-v1'
      })
      assert.equal(opened.status.storageMode, 'disk')
      const contents = opened.memories.map(memory => memory.content)
      assert.ok(contents.includes('降级期间写入的记忆'), contents.join(' | '))
      assert.ok(contents.includes('第二次降级写入的记忆'), contents.join(' | '))
      assert.equal(contents.includes('健康磁盘库写入的记忆'), false, contents.join(' | '))
    } finally {
      await restoredAgain.close()
    }
  }
)

test(
  'AiMemoryStore and AiChatHistoryStore work end-to-end when attached to EoqHawdbClient',
  { timeout: 30_000 },
  async t => {
    if (!nativeLibraryPath) {
      t.skip('HawDB native binary not fetched')
      return
    }
    const baseDir = await mkdtemp(join(repoRoot, '.tmp-hawdb-client-'))
    t.onTestFinished(() => rm(baseDir, { recursive: true, force: true }))
    await mkdir(baseDir, { recursive: true })

    const client = new EoqHawdbClient({ inProcess: true })
    try {
      const opened = await client.open({
        libraryPath: nativeLibraryPath,
        dbRoot: join(baseDir, 'eoq-hawdb'),
        knowledgeEntries: loadKnowledgeFixtures().slice(0, 20),
        knowledgeHash: 'client-v1'
      })
      const memoryStore = new AiMemoryStore()
      const historyStore = new AiChatHistoryStore()
      memoryStore.attachHawdb(client, opened.memories)
      historyStore.attachHawdb(client, opened.conversations)

      const savedMemory = await memoryStore.add('讲授高一必修一自然地理', 'user')
      assert.equal(memoryStore.list().length, 1)
      const recalled = await memoryStore.recall('自然地理', 5)
      assert.equal(recalled[0]?.id, savedMemory.id)

      await historyStore.save(
        sampleConversation('c-store-1', 6000, '黄土高原水土流失', '黄土高原沟壑纵横的原因')
      )
      assert.equal(historyStore.list().length, 1)
      assert.equal((await historyStore.get('c-store-1'))?.title, '黄土高原水土流失')
      const searchHits = await historyStore.search('黄土高原沟壑', 5)
      assert.equal(searchHits[0]?.id, 'c-store-1')

      assert.equal(await memoryStore.delete(savedMemory.id), true)
      assert.equal(memoryStore.list().length, 0)
      await historyStore.delete('c-store-1')
      assert.equal(historyStore.list().length, 0)
    } finally {
      await client.close()
    }
  }
)

test(
  'EoqHawdbClient communicates with the compiled worker_threads bundle',
  { timeout: 30_000 },
  async t => {
    const compiledWorker = resolve(repoRoot, 'out/main/hawdbWorker.js')
    if (!nativeLibraryPath || !existsSync(compiledWorker)) {
      t.skip('HawDB native binary or compiled worker bundle not present')
      return
    }
    const baseDir = await mkdtemp(join(repoRoot, '.tmp-hawdb-worker-'))
    t.onTestFinished(() => rm(baseDir, { recursive: true, force: true }))

    const client = new EoqHawdbClient({ workerPath: compiledWorker })
    try {
      const opened = await client.open({
        libraryPath: nativeLibraryPath,
        dbRoot: join(baseDir, 'eoq-hawdb'),
        knowledgeEntries: loadKnowledgeFixtures().slice(0, 25),
        knowledgeHash: 'worker-v1'
      })
      assert.equal(opened.status.ready, true)
      const memory = await client.addMemory('工作线程写入的地理教学偏好', 'user')
      const recalled = await client.recallMemories('地理教学偏好', 3)
      assert.equal(recalled[0]?.id, memory.id)
      const knowledge = await client.retrieveKnowledge('太阳辐射', undefined, 2)
      assert.ok(knowledge.matches.length > 0)
      assert.equal(knowledge.matches[0]?.id, 'universe-solar-radiation')
    } finally {
      await client.close()
    }
  }
)

const { planSnapshotRestore } = await import('../src/main/ai/hawdb/snapshotMerge.ts')

function mergeMemory(id, createdAt, content = `记忆 ${id}`) {
  return { id, content, source: 'user', createdAt }
}

function mergeConversation(id, updatedAt, title = `会话 ${id}`) {
  return sampleConversation(id, updatedAt, title, `${title} 的提问`, '')
}

test('planSnapshotRestore replays tombstones instead of resurrecting deleted records', () => {
  const plan = planSnapshotRestore({
    snapshot: {
      memories: [mergeMemory('a', 10), mergeMemory('b', 20), mergeMemory('c', 30)],
      conversations: [mergeConversation('x', 100)],
      deletedMemoryIds: ['b'],
      deletedConversationIds: ['x']
    },
    memories: [mergeMemory('a', 10), mergeMemory('b', 5), mergeMemory('d', 40)],
    conversations: [mergeConversation('x', 90), mergeConversation('y', 200)],
    maxMemories: 50,
    maxConversations: 50
  })
  assert.deepEqual([...plan.memoryDeletes].sort(), ['b'])
  assert.deepEqual(
    plan.memoryUpserts.map(memory => memory.id),
    ['c']
  )
  assert.deepEqual(plan.conversationDeletes, ['x'])
  assert.deepEqual(plan.conversationUpserts, [])
  assert.deepEqual(plan.droppedMemoryIds, [])
})

test('planSnapshotRestore keeps the newer disk row and caps the merged totals', () => {
  const plan = planSnapshotRestore({
    snapshot: {
      memories: [mergeMemory('old', 1000), mergeMemory('new', 5000), mergeMemory('extra', 4000)],
      conversations: [],
      deletedMemoryIds: [],
      deletedConversationIds: []
    },
    memories: [mergeMemory('old', 9000), mergeMemory('keep', 3000)],
    conversations: [],
    maxMemories: 3,
    maxConversations: 50
  })
  assert.deepEqual(
    plan.memoryUpserts.map(memory => memory.id),
    ['new', 'extra']
  )
  assert.deepEqual(plan.droppedMemoryIds, ['keep'])
  assert.deepEqual(plan.memoryDeletes, ['keep'])
  const survivors = [...plan.memoryUpserts.map(memory => memory.id), 'old']
  assert.equal(survivors.length, 3)
})

test('planSnapshotRestore evicts the oldest rows past the conversation cap', () => {
  const plan = planSnapshotRestore({
    snapshot: {
      memories: [],
      conversations: [mergeConversation('c1', 100), mergeConversation('c2', 200)],
      deletedMemoryIds: [],
      deletedConversationIds: []
    },
    memories: [],
    conversations: [mergeConversation('c3', 300)],
    maxMemories: 50,
    maxConversations: 2
  })
  assert.deepEqual(
    plan.conversationUpserts.map(conversation => conversation.id),
    ['c2']
  )
  assert.deepEqual(plan.droppedConversationIds, ['c1'])
  assert.deepEqual(plan.conversationDeletes, [])
})

async function waitForSnapshot(file, predicate, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  let latest = null
  while (Date.now() < deadline) {
    if (existsSync(file)) {
      latest = JSON.parse(readFileSync(file, 'utf8'))
      if (predicate(latest)) {
        return latest
      }
    }
    await sleep(150)
  }
  throw new Error(
    `snapshot never matched: memories=${JSON.stringify(latest?.memories?.map(m => m.content))} conversations=${JSON.stringify(latest?.conversations?.map(c => c.id))}`
  )
}

test(
  'EoqHawdbEngine mirrors snapshot rows and keeps deleted conversations tombstoned',
  { timeout: 40_000 },
  async t => {
    if (!nativeLibraryPath) {
      t.skip('HawDB native binary not fetched')
      return
    }
    const baseDir = await mkdtemp(join(tmpdir(), 'guearth-hawdb-mirror-'))
    t.onTestFinished(() => rm(baseDir, { recursive: true, force: true }))
    const dbRoot = join(baseDir, 'eoq-hawdb')
    const snapshotFile = join(dbRoot, 'snapshot.json')
    const entries = loadKnowledgeFixtures().slice(0, 12)

    const engine = new EoqHawdbEngine()
    try {
      await engine.open({
        libraryPath: nativeLibraryPath,
        dbRoot,
        knowledgeEntries: entries,
        knowledgeHash: 'mirror-v1'
      })
      await engine.addMemory('镜像同步保留的记忆', 'user')
      await engine.saveConversation(
        sampleConversation('mirror-c1', 6000, '洋流与气候', '北大西洋暖流对西欧气候的影响')
      )
      const mirrored = await waitForSnapshot(
        snapshotFile,
        doc =>
          doc.memories?.some(memory => memory.content === '镜像同步保留的记忆') &&
          doc.conversations?.some(conversation => conversation.id === 'mirror-c1')
      )
      const stored = mirrored.conversations.find(conversation => conversation.id === 'mirror-c1')
      assert.ok(stored.messages.length >= 2)
      await engine.deleteConversation('mirror-c1')
      const afterDelete = JSON.parse(readFileSync(snapshotFile, 'utf8'))
      assert.equal(
        afterDelete.conversations.some(conversation => conversation.id === 'mirror-c1'),
        false
      )
    } finally {
      await engine.close()
    }

    const reopened = new EoqHawdbEngine()
    try {
      const state = await reopened.open({
        libraryPath: nativeLibraryPath,
        dbRoot,
        knowledgeEntries: entries,
        knowledgeHash: 'mirror-v1'
      })
      assert.equal(
        state.conversations.some(conversation => conversation.id === 'mirror-c1'),
        false
      )
      assert.ok(state.memories.some(memory => memory.content === '镜像同步保留的记忆'))
    } finally {
      await reopened.close()
    }
  }
)

async function memorySnapshotDbRoot(t, baseDir) {
  const dbRoot = join(baseDir, 'eoq-hawdb')
  if (process.platform !== 'win32') {
    await mkdir(join(dbRoot, 'db'), { recursive: true })
    await chmod(join(dbRoot, 'db'), 0o500).catch(() => {})
    t.onTestFinished(() => chmod(join(dbRoot, 'db'), 0o700).catch(() => {}))
  }
  return dbRoot
}

test(
  'EoqHawdbEngine serializes snapshot mirrors so deletes survive concurrent writes',
  { timeout: 40_000 },
  async t => {
    if (!nativeLibraryPath) {
      t.skip('HawDB native binary not fetched')
      return
    }
    const baseDir = await mkdtemp(join(tmpdir(), 'guearth-hawdb-race-'))
    t.onTestFinished(() => rm(baseDir, { recursive: true, force: true }))
    const dbRoot = await memorySnapshotDbRoot(t, baseDir)
    const snapshotFile = join(dbRoot, 'snapshot.json')
    const entries = loadKnowledgeFixtures().slice(0, 12)

    const engine = new EoqHawdbEngine()
    try {
      const opened = await engine.open({
        libraryPath: nativeLibraryPath,
        dbRoot,
        knowledgeEntries: entries,
        knowledgeHash: 'race-v1'
      })
      assert.equal(opened.status.storageMode, 'memory-snapshot')
      await engine.addMemory('批次前删除的记忆', 'user')
      const doomed = engine.listMemories().find(memory => memory.content === '批次前删除的记忆')
      await engine.saveConversation(
        sampleConversation('race-c1', 7000, '洋流与气候', '补偿流的成因')
      )

      await Promise.all([
        engine.addMemory('批次新增的记忆', 'agent'),
        engine.saveConversation(
          sampleConversation('race-c2', 8000, '断层与地貌', '华山与渭河平原的成因')
        ),
        engine.deleteMemory(doomed.id),
        engine.deleteConversation('race-c2')
      ])

      const doc = JSON.parse(readFileSync(snapshotFile, 'utf8'))
      assert.equal(
        doc.conversations.some(conversation => conversation.id === 'race-c2'),
        false,
        `a later delete must not be overwritten by the older write: ${JSON.stringify(doc.conversations.map(conversation => conversation.id))}`
      )
      assert.ok(doc.deletedConversationIds.includes('race-c2'))
      assert.equal(
        doc.conversations.some(conversation => conversation.id === 'race-c1'),
        true
      )
      assert.equal(
        doc.memories.some(memory => memory.content === '批次前删除的记忆'),
        false,
        'deleted memories must stay out of the mirrored snapshot'
      )
      assert.ok(doc.memories.some(memory => memory.content === '批次新增的记忆'))
      assert.equal(doc.deletedMemoryIds.includes(doomed.id), true)
    } finally {
      await engine.close()
    }
  }
)

test(
  'EoqHawdbEngine flushes a debounced snapshot mirror before releasing disk storage',
  { timeout: 40_000 },
  async t => {
    if (!nativeLibraryPath) {
      t.skip('HawDB native binary not fetched')
      return
    }
    if (process.platform === 'win32') {
      t.skip('Windows mirrors every snapshot write immediately')
      return
    }
    const baseDir = await mkdtemp(join(tmpdir(), 'guearth-hawdb-close-'))
    t.onTestFinished(() => rm(baseDir, { recursive: true, force: true }))
    const dbRoot = join(baseDir, 'eoq-hawdb')
    const snapshotFile = join(dbRoot, 'snapshot.json')
    const entries = loadKnowledgeFixtures().slice(0, 12)

    const engine = new EoqHawdbEngine()
    const opened = await engine.open({
      libraryPath: nativeLibraryPath,
      dbRoot,
      knowledgeEntries: entries,
      knowledgeHash: 'close-v1'
    })
    assert.equal(opened.status.storageMode, 'disk')
    await engine.addMemory('关闭前必须落盘的镜像', 'user')
    await engine.saveConversation(
      sampleConversation('close-c1', 9000, '岩石圈循环', '三大类岩石怎么转化')
    )
    await engine.close()

    const doc = JSON.parse(readFileSync(snapshotFile, 'utf8'))
    assert.ok(doc.memories.some(memory => memory.content === '关闭前必须落盘的镜像'))
    assert.equal(doc.conversations[0].id, 'close-c1')
  }
)

test(
  'EoqHawdbEngine keeps every snapshot tombstone so old deletions never resurrect',
  { timeout: 40_000 },
  async t => {
    if (!nativeLibraryPath) {
      t.skip('HawDB native binary not fetched')
      return
    }
    const baseDir = await mkdtemp(join(tmpdir(), 'guearth-hawdb-tomb-'))
    t.onTestFinished(() => rm(baseDir, { recursive: true, force: true }))
    const dbRoot = await memorySnapshotDbRoot(t, baseDir)
    await mkdir(dbRoot, { recursive: true })
    const staleMemories = Array.from({ length: 40 }, (_, index) => `stale-${index}`)
    const unrelated = Array.from({ length: 200 }, (_, index) => `unrelated-${index}`)
    const snapshot = {
      version: 1,
      savedAt: Date.now(),
      memories: [
        { id: 'keeper', content: '仍然保留的记忆', source: 'user', createdAt: 900 },
        ...staleMemories.map((id, index) => ({
          id,
          content: `已删除的记忆 ${id}`,
          source: 'user',
          createdAt: 1000 + index
        }))
      ],
      conversations: [sampleConversation('stale-c1', 4000, '已删除的会话', '气旋与反气旋')],
      deletedMemoryIds: [...staleMemories, ...unrelated],
      deletedConversationIds: ['stale-c1', ...unrelated]
    }
    await writeFile(join(dbRoot, 'snapshot.json'), JSON.stringify(snapshot))

    const engine = new EoqHawdbEngine()
    try {
      const opened = await engine.open({
        libraryPath: nativeLibraryPath,
        dbRoot,
        knowledgeEntries: loadKnowledgeFixtures().slice(0, 12),
        knowledgeHash: 'tomb-v1'
      })
      assert.equal(opened.status.storageMode, 'memory-snapshot')
      assert.deepEqual(
        opened.memories.map(memory => memory.id),
        ['keeper']
      )
      assert.deepEqual(opened.conversations, [])
    } finally {
      await engine.close()
    }
  }
)

test(
  'EoqHawdbEngine un-tombstones a memory whose failed delete rolled the row back',
  { timeout: 40_000 },
  async t => {
    if (!nativeLibraryPath) {
      t.skip('HawDB native binary not fetched')
      return
    }
    const baseDir = await mkdtemp(join(tmpdir(), 'guearth-hawdb-rollback-'))
    t.onTestFinished(() => rm(baseDir, { recursive: true, force: true }))
    const dbRoot = await memorySnapshotDbRoot(t, baseDir)
    const snapshotFile = join(dbRoot, 'snapshot.json')
    const entries = loadKnowledgeFixtures().slice(0, 12)

    const engine = new EoqHawdbEngine()
    let survivorId = ''
    try {
      const opened = await engine.open({
        libraryPath: nativeLibraryPath,
        dbRoot,
        knowledgeEntries: entries,
        knowledgeHash: 'rollback-v1'
      })
      assert.equal(opened.status.storageMode, 'memory-snapshot')
      const survivor = await engine.addMemory('删除失败后回滚的记忆', 'user')
      survivorId = survivor.id
      await engine.saveConversation(
        sampleConversation('rollback-c1', 9500, '大气环流', '三圈环流的形成')
      )

      await rm(snapshotFile)
      await mkdir(snapshotFile)
      await assert.rejects(engine.deleteMemory(survivor.id))
      assert.equal(
        engine.listMemories().some(memory => memory.id === survivor.id),
        true,
        'a failed delete must roll the memory row back'
      )
      await rm(snapshotFile, { recursive: true })

      await engine.addMemory('回滚之后写入的记忆', 'agent')
    } finally {
      await engine.close()
    }

    const mirrored = JSON.parse(readFileSync(snapshotFile, 'utf8'))
    assert.equal(
      mirrored.memories.some(memory => memory.id === survivorId),
      true,
      'the rolled-back memory must reach the snapshot once writes succeed again'
    )
    assert.equal(
      mirrored.deletedMemoryIds.includes(survivorId),
      false,
      'a rolled-back delete must not leave a tombstone behind'
    )

    const reopened = new EoqHawdbEngine()
    try {
      const state = await reopened.open({
        libraryPath: nativeLibraryPath,
        dbRoot,
        knowledgeEntries: entries,
        knowledgeHash: 'rollback-v1'
      })
      assert.equal(
        state.memories.some(memory => memory.id === survivorId),
        true,
        'the rolled-back memory must survive a restart'
      )
    } finally {
      await reopened.close()
    }
  }
)

test(
  'EoqHawdbEngine lets a saved conversation supersede its own tombstone',
  { timeout: 40_000 },
  async t => {
    if (!nativeLibraryPath) {
      t.skip('HawDB native binary not fetched')
      return
    }
    const baseDir = await mkdtemp(join(tmpdir(), 'guearth-hawdb-resave-'))
    t.onTestFinished(() => rm(baseDir, { recursive: true, force: true }))
    const dbRoot = await memorySnapshotDbRoot(t, baseDir)
    const snapshotFile = join(dbRoot, 'snapshot.json')
    const entries = loadKnowledgeFixtures().slice(0, 12)

    const engine = new EoqHawdbEngine()
    try {
      const opened = await engine.open({
        libraryPath: nativeLibraryPath,
        dbRoot,
        knowledgeEntries: entries,
        knowledgeHash: 'resave-v1'
      })
      assert.equal(opened.status.storageMode, 'memory-snapshot')
      await engine.saveConversation(
        sampleConversation('resave-c1', 10_500, '旧版会话', '洋流的分布规律')
      )
      await engine.deleteConversation('resave-c1')
      const tombstoned = JSON.parse(readFileSync(snapshotFile, 'utf8'))
      assert.equal(tombstoned.deletedConversationIds.includes('resave-c1'), true)
      await engine.saveConversation(
        sampleConversation('resave-c1', 11_500, '新版会话', '气压带与风带的移动')
      )

      const mirrored = JSON.parse(readFileSync(snapshotFile, 'utf8'))
      assert.equal(
        mirrored.deletedConversationIds.includes('resave-c1'),
        false,
        'a successfully saved conversation must clear its own tombstone'
      )
      assert.equal(
        mirrored.conversations.some(conversation => conversation.id === 'resave-c1'),
        true
      )
    } finally {
      await engine.close()
    }

    const reopened = new EoqHawdbEngine()
    try {
      const state = await reopened.open({
        libraryPath: nativeLibraryPath,
        dbRoot,
        knowledgeEntries: entries,
        knowledgeHash: 'resave-v1'
      })
      const restored = state.conversations.find(conversation => conversation.id === 'resave-c1')
      assert.equal(restored?.title, '新版会话')
      assert.equal(reopened.getConversation('resave-c1')?.title, '新版会话')
    } finally {
      await reopened.close()
    }
  }
)

test(
  'EoqHawdbEngine keeps the tombstone when a resaved conversation is trimmed away',
  { timeout: 60_000 },
  async t => {
    if (!nativeLibraryPath) {
      t.skip('HawDB native binary not fetched')
      return
    }
    const baseDir = await mkdtemp(join(tmpdir(), 'guearth-hawdb-trim-'))
    t.onTestFinished(() => rm(baseDir, { recursive: true, force: true }))
    const dbRoot = await memorySnapshotDbRoot(t, baseDir)
    const snapshotFile = join(dbRoot, 'snapshot.json')
    const entries = loadKnowledgeFixtures().slice(0, 12)

    const engine = new EoqHawdbEngine()
    try {
      const opened = await engine.open({
        libraryPath: nativeLibraryPath,
        dbRoot,
        knowledgeEntries: entries,
        knowledgeHash: 'trim-v1'
      })
      assert.equal(opened.status.storageMode, 'memory-snapshot')
      for (let index = 0; index < 60; index += 1) {
        await engine.saveConversation(
          sampleConversation(
            `trim-fill-${index}`,
            2000 + index,
            `填充会话 ${index}`,
            '海气相互作用'
          )
        )
      }
      const capacity = engine.listConversations().length
      assert.ok(capacity > 0 && capacity < 60, `unexpected capacity ${capacity}`)

      await engine.saveConversation(
        sampleConversation('trim-c1', 1000, '被裁掉的会话', '气压带的移动')
      )
      assert.equal(
        engine.listConversations().some(conversation => conversation.id === 'trim-c1'),
        false,
        'the oldest conversation must be trimmed once the store is full'
      )
      await engine.deleteConversation('trim-c1')
      await engine.saveConversation(
        sampleConversation('trim-c1', 1000, '重存的旧会话', '气压带的移动')
      )

      const doc = JSON.parse(readFileSync(snapshotFile, 'utf8'))
      assert.equal(
        doc.conversations.some(conversation => conversation.id === 'trim-c1'),
        false
      )
      assert.equal(
        doc.deletedConversationIds.includes('trim-c1'),
        true,
        'a conversation trimmed away by the cap must stay tombstoned'
      )
    } finally {
      await engine.close()
    }

    const reopened = new EoqHawdbEngine()
    try {
      const state = await reopened.open({
        libraryPath: nativeLibraryPath,
        dbRoot,
        knowledgeEntries: entries,
        knowledgeHash: 'trim-v1'
      })
      assert.equal(
        state.conversations.some(conversation => conversation.id === 'trim-c1'),
        false,
        'a trimmed and deleted conversation must not be restored on restart'
      )
    } finally {
      await reopened.close()
    }
  }
)
