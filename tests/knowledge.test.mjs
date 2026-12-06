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

const {
  retrieveKnowledge,
  knowledgeEntryCount,
  getAllKnowledgeEntries,
  knowledgeDatasetHash,
  computeKnowledgeHash
} = await import('../src/main/ai/knowledge/index.ts')
const { createKnowledgeScorer } = await import('../src/main/ai/knowledge/scoring.ts')

function entry(id, fields) {
  return {
    id,
    type: fields.type ?? 'terminology',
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

test('entries are well formed and self-consistent', () => {
  const all = getAllKnowledgeEntries()
  assert.equal(all.length, knowledgeEntryCount())
  const ids = all.map(item => item.id)
  assert.equal(new Set(ids).size, ids.length, 'duplicate ids')

  const allowedGrades = new Set([
    '初中',
    '通用',
    '高中·通用',
    '高中·必修一',
    '高中·必修二',
    '高中·选择性必修一',
    '高中·选择性必修二',
    '高中·选择性必修三'
  ])
  const problems = []
  for (const item of all) {
    if (!item.id || !item.name || !item.definition) {
      problems.push(`${item.id}: 缺核心字段`)
    }
    if (!Array.isArray(item.sources) || item.sources.length === 0) {
      problems.push(`${item.id}: 缺来源`)
    }
    if (!item.sources.every(source => source.title && source.url)) {
      problems.push(`${item.id}: 来源不完整`)
    }
    if (!['draft', 'reviewed', 'deprecated'].includes(item.status)) {
      problems.push(`${item.id}: status 非法`)
    }
    if (!allowedGrades.has(item.grade)) {
      problems.push(`${item.id}: grade 未知 ${item.grade}`)
    }
    if (item.module === '教材版本对照' && !item.edition) {
      problems.push(`${item.id}: 版本对照缺 edition`)
    }

    const usesTextbook = item.sources.some(
      source => source.type === 'textbook' && source.url.includes('jc.pep.com.cn')
    )
    if (usesTextbook && item.module !== '教材版本对照' && !item.curriculum?.book) {
      problems.push(`${item.id}: 教材来源缺 curriculum`)
    }

    const curriculum = item.curriculum
    if (!curriculum) {
      continue
    }
    if (!curriculum.book || !curriculum.chapter) {
      problems.push(`${item.id}: curriculum 缺 book/chapter`)
    }
    if (item.grade.includes('通用') && curriculum.book) {
      problems.push(`${item.id}: 学段无关条目不应声明册次`)
    }
    const volume = /^高中·(必修[一二三]|选择性必修[一二三])$/.exec(item.grade)?.[1]
    if (volume && curriculum.book !== volume) {
      problems.push(`${item.id}: grade=${item.grade} 却引 ${curriculum.book}`)
    }
    if (item.grade === '初中' && !/^[七八九]年级/.test(curriculum.book ?? '')) {
      problems.push(`${item.id}: 初中条目引 ${curriculum.book}`)
    }
    if (curriculum.section && !/^第[一二三四五六七八九十]+节/.test(curriculum.section)) {
      problems.push(`${item.id}: section 写法异常 ${curriculum.section}`)
    }
  }
  assert.deepEqual(problems, [])
  const sectioned = all.filter(item => item.curriculum?.section).length
  assert.ok(sectioned >= 185, `only ${sectioned} entries carry a section`)
})

test('every curriculum edition records its differences', () => {
  const counts = new Map()
  for (const item of getAllKnowledgeEntries()) {
    if (item.module !== '教材版本对照') {
      continue
    }
    counts.set(item.edition, (counts.get(item.edition) ?? 0) + 1)
  }
  assert.deepEqual(
    new Set(counts.keys()),
    new Set(['中华地图版', '中图版', '人教版', '湘教版', '鲁教版'])
  )
  assert.equal(counts.get('人教版'), 1, '人教版 keeps a single summary entry')
  for (const [edition, count] of counts) {
    assert.ok(count >= (edition === '人教版' ? 1 : 2), `${edition} 只有 ${count} 条`)
  }
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0)
  assert.equal(total, 14, `教材版本对照 should hold 14 entries, found ${total}`)
})

test('the dataset hash ignores entry order and key layout', () => {
  const all = getAllKnowledgeEntries()
  const reordered = [...all]
    .reverse()
    .map(item => Object.fromEntries(Object.entries(item).reverse()))
  assert.equal(computeKnowledgeHash(reordered), knowledgeDatasetHash())
})

test('the exported entry list cannot mutate the dataset', () => {
  const all = getAllKnowledgeEntries()
  const first = all[0]
  all.push({ ...first, id: 'temporary' })
  assert.equal(knowledgeEntryCount(), all.length - 1)
})

const hitCases = [
  ['季风气候的成因', '季风'],
  ['等高线地形图怎么判读', '等高线地形图判读'],
  ['碳达峰和碳中和', '碳达峰与碳中和'],
  ['中欧班列有什么优势', '中欧班列'],
  ['寒潮的降温标准', '寒潮'],
  ['土壤剖面有哪些层次', '土壤剖面'],
  ['西气东输和南水北调', '资源跨区域调配'],
  ['耕地红线十八亿亩', '中国的耕地资源与粮食安全'],
  ['长江上中下游分界', '长江'],
  ['区域发展有哪些阶段', '区域发展阶段'],
  ['世界有哪些气候类型', '世界主要气候类型'],
  ['地球的形状和大小', '地球的形状和大小'],
  ['经纬网怎么定位', '经纬网定位'],
  ['中国的民族分布特点', '中国的民族'],
  ['黄河下游地上河的原因', '黄河'],
  ['生态脆弱区如何治理', '生态脆弱区的综合治理'],
  ['粮食安全与耕地红线', '中国的耕地资源与粮食安全'],
  ['海洋空间资源开发', '海洋空间资源开发与国家安全'],
  ['太阳活动对地球的影响', '太阳活动']
]

test('representative queries reach the right entry', () => {
  const misses = []
  for (const [query, expected] of hitCases) {
    const result = retrieveKnowledge(query, undefined, 5)
    if (!result.matches.some(match => match.name === expected)) {
      misses.push(
        `${query} -> ${result.matches.map(match => match.name).join(' / ') || '(无命中)'}`
      )
    }
  }
  assert.deepEqual(misses, [])
})

test('distinctive queries rank the right entry first', () => {
  const firsts = [
    ['雪线', '雪线'],
    ['厄尔尼诺', '厄尔尼诺与拉尼娜'],
    ['洋流', '洋流'],
    ['寒潮', '寒潮'],
    ['喀斯特地貌', '喀斯特地貌'],
    ['资源枯竭型城市转型', '资源枯竭型城市转型'],
    ['陆地五种基本地形', '陆地五种基本地形'],
    ['台风是怎么形成的', '台风灾害'],
    ['热岛效应', '城市热岛效应'],
    ['湘教版怎么分册', '湘教版高中地理册次安排'],
    ['气压带与风带', '全球气压带']
  ]
  const wrong = []
  for (const [query, expected] of firsts) {
    const first = retrieveKnowledge(query, undefined, 3).matches[0]?.name ?? '(无命中)'
    if (first !== expected) {
      wrong.push(`${query} -> ${first}`)
    }
  }
  assert.deepEqual(wrong, [])
})

test('long natural questions still reach their entry', () => {
  const questions = [
    ['关于台风灾害的防御措施，书上列举了哪些，我们学校在沿海地区应该重点做哪些准备', '台风灾害'],
    ['我们老师说长江中下游地区容易发生洪涝，你能从地形和气候两方面说说原因吗', '洪涝灾害'],
    ['请结合板块构造理论说明喜马拉雅山脉的形成过程以及它对南亚气候的影响', '喜马拉雅山脉']
  ]
  const misses = []
  for (const [query, expected] of questions) {
    const result = retrieveKnowledge(query, undefined, 3)
    if (!result.matches.some(match => match.name === expected)) {
      misses.push(
        `${query.slice(0, 10)}… -> ${result.matches.map(m => m.name).join(' / ') || '(无命中)'}`
      )
    }
  }
  assert.deepEqual(misses, [])
})

test('grade filters accept the textbook spellings', () => {
  const canonical = retrieveKnowledge('气候', undefined, 3, { grade: '选择性必修一' })
  const numeric = retrieveKnowledge('气候', undefined, 3, { grade: '选择性必修1' })
  assert.ok(canonical.total > 0)
  assert.deepEqual(
    numeric.matches.map(match => match.id),
    canonical.matches.map(match => match.id)
  )
  const bookFiltered = retrieveKnowledge('气候', undefined, 5, { book: '必修一' })
  assert.ok(bookFiltered.matches.every(match => !match.grade.includes('通用')))
})

test('queries outside the corpus return nothing', () => {
  for (const query of [
    '王者荣耀 英雄出装推荐 手机游戏攻略',
    'how to cook pasta',
    '量子力学',
    '股票 基金 理财 收益'
  ]) {
    const result = retrieveKnowledge(query, undefined, 5)
    assert.equal(result.returned, 0, `${query} should not match`)
    assert.deepEqual(result.matches, [])
  }
})

test('grade filters in classroom spellings still reach subject content', () => {
  const cases = [
    ['高一', '洋流的成因', '洋流'],
    ['高一', '地球的宇宙环境', '地球的宇宙环境'],
    ['高一', '地球存在生命的条件', '地球的宇宙环境'],
    ['高一', '大气的受热过程', '大气的受热过程'],
    ['高二', '气候类型怎么判读', '柯本气候分类'],
    ['高三', '人口迁移的影响', '人口迁移'],
    ['初中', '经纬网怎么定位', '经纬网定位'],
    ['七年级', '中国的民族分布特点', '中国的民族'],
    ['八年级', '黄河下游地上河的原因', '黄河'],
    ['八年级', '水循环的环节有哪些', '水循环（八年级）']
  ]
  const failures = []
  for (const [grade, query, expected] of cases) {
    const result = retrieveKnowledge(query, undefined, 5, { grade })
    if (!result.matches.some(match => match.name === expected)) {
      failures.push(
        `${grade} / ${query} -> ${result.matches.map(m => m.name).join(' / ') || '(无命中)'}`
      )
    }
  }
  assert.deepEqual(failures, [])
})

test('grade filters keep their own stage and never widen it', () => {
  const junior = retrieveKnowledge('洋流的成因', undefined, 5, { grade: '初中' })
  assert.ok(
    junior.matches.every(match => match.grade === '初中' || match.grade.includes('通用')),
    junior.matches.map(match => `${match.name}/${match.grade}`).join(' / ')
  )
  assert.equal(
    junior.matches.some(match => match.name === '洋流'),
    false,
    'a junior filter must not surface senior content'
  )
})

test('edition notes only surface for edition questions', () => {
  const plain = ['洋流的成因', '气候类型怎么判读', '喀斯特地貌', '人口迁移']
  const leaks = []
  for (const query of plain) {
    const matches = retrieveKnowledge(query, undefined, 5).matches
    if (matches.some(match => match.module === '教材版本对照')) {
      leaks.push(`${query} -> ${matches.map(match => match.name).join(' / ')}`)
    }
  }
  assert.deepEqual(leaks, [])
  const explicit = retrieveKnowledge('湘教版洋流放在哪一册', undefined, 5)
  assert.ok(
    explicit.matches.some(match => match.module === '教材版本对照'),
    'edition wording must unlock the comparison entries'
  )
  const bareVolume = retrieveKnowledge('洋流在哪一册', undefined, 5)
  assert.ok(
    bareVolume.matches.some(match => match.module === '教材版本对照'),
    'a bare volume question must unlock the comparison entries'
  )
  const pinned = retrieveKnowledge('洋流的成因', undefined, 5, { edition: '人教版' })
  assert.ok(pinned.matches.some(match => match.name === '洋流'))
})

test('structural geology and rock cycle questions reach their entries', () => {
  const cases = [
    ['背斜和向斜怎么区分', '背斜与向斜'],
    ['断层会形成什么地貌', '断层与块状地貌'],
    ['地垒和地堑的区别', '断层与块状地貌'],
    ['华山和渭河平原的成因', '渭河平原'],
    ['岩石圈物质循环的过程', '岩石圈物质循环'],
    ['三大类岩石是怎么转化的', '三大类岩石'],
    ['地质构造和构造地貌的区别', '地质构造与构造地貌']
  ]
  const failures = []
  for (const [query, expected] of cases) {
    const result = retrieveKnowledge(query, undefined, 3)
    if (result.matches[0]?.name !== expected) {
      failures.push(`${query} -> ${result.matches.map(m => m.name).join(' / ') || '(无命中)'}`)
    }
  }
  assert.deepEqual(failures, [])
})

test('unverified draft entries are never served', () => {
  const drafts = getAllKnowledgeEntries().filter(item => item.status === 'draft')
  assert.ok(drafts.length > 0, 'the dataset is expected to keep draft entries')
  const served = []
  for (const draft of drafts) {
    for (const query of [draft.name, `${draft.name} 有什么不一样`, draft.module]) {
      const matches = retrieveKnowledge(query, undefined, 5).matches
      if (matches.some(match => match.id === draft.id)) {
        served.push(`${query} -> ${draft.id}`)
      }
    }
  }
  assert.deepEqual(served, [])
  const zhonghua = retrieveKnowledge('中华地图版的目录是怎么编排的', undefined, 5)
  assert.equal(
    zhonghua.matches.some(match => match.edition === '中华地图版'),
    false
  )
})

test('ranking fields stay consistent', () => {
  const result = retrieveKnowledge('喀斯特', undefined, 3)
  assert.equal(result.returned, result.matches.length)
  assert.ok(result.returned <= 3)
  assert.ok(result.total >= result.returned)
  assert.ok(result.candidateTotal >= result.total)
  for (const match of result.matches) {
    assert.ok(match.relevance > 0 && match.relevance <= 1, `relevance ${match.relevance}`)
  }
  const narrowed = retrieveKnowledge('喀斯特', undefined, 1)
  assert.equal(narrowed.total, result.total, 'total must not depend on topK')
})

test('a distinctive query keeps its neighbouring concepts', () => {
  const names = retrieveKnowledge('雪线', undefined, 5).matches.map(match => match.name)
  assert.equal(names[0], '雪线')
  assert.ok(names.includes('山地垂直带谱'), `neighbours dropped: ${names.join(' / ')}`)
})

test('filters stay inside their own dimension', () => {
  const byBook = retrieveKnowledge('气候', undefined, 5, { book: '必修一' })
  assert.ok(byBook.total > 0)
  assert.ok(byBook.matches.every(match => match.curriculum?.book === '必修一'))
  const byTextbookName = retrieveKnowledge('气候', undefined, 5, { book: '必修第一册' })
  assert.deepEqual(
    byTextbookName.matches.map(match => match.id),
    byBook.matches.map(match => match.id),
    'textbook volume name must resolve like 必修一'
  )
  const byElective = retrieveKnowledge('气候', undefined, 5, { book: '选择性必修1' })
  assert.ok(byElective.matches.every(match => match.curriculum?.book === '选择性必修一'))

  for (const grade of ['初中', '高中']) {
    const result = retrieveKnowledge('地形查询工具', undefined, 5, { grade })
    assert.ok(
      result.matches.some(match => match.grade.includes('通用')),
      `${grade} dropped tools`
    )
  }

  const edition = retrieveKnowledge('洋流', undefined, 5, { edition: '人教版' })
  assert.ok(edition.matches.some(match => match.id === 'ocean-current'))
  const xiangjiao = retrieveKnowledge('洋流', undefined, 5, { edition: '湘教版' })
  assert.ok(xiangjiao.matches.every(match => match.edition === '湘教版'))

  const combined = retrieveKnowledge('大气运动', undefined, 5, {
    grade: '必修一',
    edition: '人教版'
  })
  assert.ok(combined.total > 0)
  assert.deepEqual(
    combined.matches
      .filter(match => match.curriculum?.book && match.curriculum.book !== '必修一')
      .map(match => match.id),
    [],
    'edition filter must not lift the stage restriction'
  )
  const notes = retrieveKnowledge('湘教版怎么分册', undefined, 5, {
    grade: '高中',
    edition: '湘教版'
  })
  assert.ok(notes.matches.length > 0)
  assert.ok(notes.matches.every(match => match.edition === '湘教版'))
  const volumePinned = retrieveKnowledge('湘教版怎么分册', undefined, 5, {
    grade: '必修一',
    edition: '湘教版'
  })
  assert.deepEqual(
    volumePinned.matches.filter(match => match.grade.includes('通用')).map(match => match.id),
    []
  )
})

test('scoring prefers the precise entry', () => {
  const exact = entry('exact', { name: '洋流', definition: '洋流是海水的大规模流动。' })
  const longer = entry('longer', { name: '暖流与寒流', definition: '洋流按水温分为暖流与寒流。' })
  const focused = entry('focused', { name: 'snowline', definition: 'snowline' })
  const padded = entry('padded', {
    name: 'other',
    definition: `snowline ${'padding '.repeat(120)}`
  })
  const scorer = createKnowledgeScorer([exact, longer, focused, padded])
  assert.ok(scorer.score(exact, '洋流').score > scorer.score(longer, '洋流').score)
  assert.ok(scorer.score(focused, 'snowline').score > scorer.score(padded, 'snowline').score)
  assert.equal(scorer.score(exact, '   ').score, 0)
})

test('weights respect curriculum, module and legacy module names', () => {
  const concept = entry('concept', { name: '洋流', definition: '洋流是海水的大规模流动。' })
  const note = {
    ...entry('note', { name: '湘教版洋流在必修一', definition: '洋流是海水的大规模流动。' }),
    type: 'curriculum'
  }
  const moduleEntry = entry('module', {
    name: '雪线',
    definition: '雪线是年降雪量与消融量平衡的界线。',
    module: '大气运动与天气气候'
  })
  const scorer = createKnowledgeScorer([concept, note, moduleEntry])
  assert.ok(scorer.score(note, '洋流').score < scorer.score(concept, '洋流').score)
  const plain = scorer.score(moduleEntry, '雪线')
  const lifted = scorer.score(moduleEntry, '雪线', '大气运动')
  assert.ok(lifted.score > plain.score)
  assert.ok(scorer.score(moduleEntry, '雪线').score > 0)
  const legacy = scorer.score(moduleEntry, '雪线', '地球上的大气')
  assert.ok(legacy.score > plain.score, 'legacy module name must still lift the score')
})
