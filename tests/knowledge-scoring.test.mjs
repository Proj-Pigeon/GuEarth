import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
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

const { createKnowledgeScorer } = await import('../src/main/ai/knowledge/scoring.ts')

function entry(id, fields) {
  return {
    id,
    type: 'terminology',
    name: fields.name,
    aliases: fields.aliases ?? [],
    keywords: fields.keywords ?? [],
    module: fields.module ?? '测试模块',
    grade: fields.grade ?? '高中·必修一',
    edition: fields.edition,
    definition: fields.definition ?? '',
    sources: [{ title: 't', url: 'https://example.com', type: 'official' }],
    status: 'reviewed',
    updatedAt: '2026-12-05'
  }
}

test('an exact name beats a longer name that contains it', () => {
  const scorer = createKnowledgeScorer([
    entry('exact', { name: '洋流', definition: '洋流是海水沿一定方向的大规模流动。' }),
    entry('longer', { name: '暖流与寒流', definition: '洋流按水温分为暖流与寒流。' })
  ])
  const exact = scorer.score(entry('exact', { name: '洋流' }), '洋流')
  const longer = scorer.score(entry('longer', { name: '暖流与寒流' }), '洋流')
  assert.ok(exact.score > longer.score, `exact ${exact.score} vs ${longer.score}`)
})

test('a rare term outweighs a term that appears everywhere', () => {
  const entries = [
    entry('rare', { name: 'rare', definition: 'needle' }),
    ...Array.from({ length: 8 }, (_, index) =>
      entry(`common-${index}`, { name: `common-${index}`, definition: 'hay hay hay' })
    )
  ]
  const scorer = createKnowledgeScorer(entries)
  const rare = scorer.score(entries[0], 'needle')
  const common = scorer.score(entries[1], 'hay')
  assert.ok(rare.score > common.score, `rare ${rare.score} vs common ${common.score}`)
})

test('a focused entry outranks a padded one with the same match', () => {
  const scorer = createKnowledgeScorer([
    entry('short', { name: 'snowline', definition: 'snowline' }),
    entry('long', { name: 'other', definition: `snowline ${'padding '.repeat(120)}` })
  ])
  const short = scorer.score(entry('short', { name: 'snowline' }), 'snowline')
  const long = scorer.score(entry('long', { name: 'other' }), 'snowline')
  assert.ok(short.score > long.score, `short ${short.score} vs long ${long.score}`)
})

test('filters exclude entries before scoring', () => {
  const required = entry('required', { name: '气压带', grade: '高中·必修一' })
  const elective = entry('elective', { name: '气压带风带', grade: '高中·选择性必修一' })
  const edition = entry('edition', { name: '湘教版气压带', grade: '高中·通用', edition: '湘教版' })
  const scorer = createKnowledgeScorer([required, elective, edition])
  assert.equal(scorer.matchesFilter(required, { grade: '选择性必修' }), false)
  assert.equal(scorer.matchesFilter(elective, { grade: '选择性必修' }), true)
  assert.equal(scorer.matchesFilter(edition, { edition: '湘教版' }), true)
  assert.equal(scorer.matchesFilter(required, { edition: '湘教版' }), false)
  assert.equal(scorer.matchesFilter(required, undefined), true)
})

test('a curriculum entry yields to the concept it describes', () => {
  const concept = entry('concept', { name: '洋流', definition: '洋流是海水的大规模流动。' })
  const note = {
    ...entry('note', { name: '湘教版洋流在必修一', definition: '洋流是海水的大规模流动。' }),
    type: 'curriculum'
  }
  const scorer = createKnowledgeScorer([concept, note])
  const conceptScore = scorer.score(concept, '洋流', undefined)
  const noteScore = scorer.score(note, '洋流', undefined)
  assert.ok(
    noteScore.score < conceptScore.score,
    `note ${noteScore.score} vs concept ${conceptScore.score}`
  )
})

test('a matching module lifts the score', () => {
  const item = entry('module', {
    name: '雪线',
    definition: '雪线是年降雪量与消融量平衡的界线。',
    module: '自然环境的整体性'
  })
  const scorer = createKnowledgeScorer([item])
  const plain = scorer.score(item, '雪线', undefined)
  const lifted = scorer.score(item, '雪线', '整体性')
  assert.ok(lifted.score > plain.score, `lifted ${lifted.score} vs plain ${plain.score}`)
  assert.ok(lifted.matchedFields.includes('module'))
})

test('grade filters never leak across volumes', () => {
  const required = entry('req', { name: '气压带', grade: '高中·必修一' })
  const elective = entry('ele', { name: '气压带风带', grade: '高中·选择性必修一' })
  const scorer = createKnowledgeScorer([required, elective])
  assert.equal(scorer.matchesFilter(elective, { grade: '必修一' }), false)
  assert.equal(scorer.matchesFilter(required, { grade: '必修一' }), true)
  assert.equal(scorer.matchesFilter(required, { grade: '高中必修一' }), true)
  assert.equal(scorer.matchesFilter(elective, { grade: '选择性必修' }), true)
})

test('an empty query scores nothing', () => {
  const scorer = createKnowledgeScorer([entry('a', { name: '洋流' })])
  assert.equal(scorer.score(entry('a', { name: '洋流' }), '   ').score, 0)
})

test('a legacy module name still lifts the score', () => {
  const item = entry('legacy', {
    name: '雪线',
    definition: '雪线是年降雪量与消融量平衡的界线。',
    module: '地貌与地表形态'
  })
  const scorer = createKnowledgeScorer([item])
  const lifted = scorer.score(item, '雪线', '地表形态的塑造')
  assert.ok(lifted.matchedFields.includes('module'), 'legacy module name stopped matching')
  assert.ok(lifted.score > scorer.score(item, '雪线', undefined).score)
})

test('a version note ignores the grade filter but only when an edition is pinned', () => {
  const note = entry('note', { name: '湘教版册次', grade: '高中·通用', edition: '湘教版' })
  const concept = entry('concept', { name: '气压带', grade: '高中·必修一' })
  const scorer = createKnowledgeScorer([note, concept])
  assert.equal(scorer.matchesFilter(note, { grade: '必修一', edition: '湘教版' }), true)
  assert.equal(scorer.matchesFilter(note, { grade: '必修一' }), false)
  assert.equal(scorer.matchesFilter(concept, { grade: '必修一', edition: '湘教版' }), false)
})
