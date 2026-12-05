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
      const source = readFileSync(fileURLToPath(url), 'utf8')
      return { format: 'module', source: `export default ${source}`, shortCircuit: true }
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

test('knowledge base integrity', () => {
  const all = getAllKnowledgeEntries()
  assert.equal(all.length, knowledgeEntryCount())
  const ids = all.map(entry => entry.id)
  assert.equal(new Set(ids).size, ids.length, 'duplicate ids')
  for (const entry of all) {
    assert.ok(entry.id && entry.name && entry.definition, `missing core field on ${entry.id}`)
    assert.ok(
      Array.isArray(entry.sources) && entry.sources.length > 0,
      `missing sources on ${entry.id}`
    )
    assert.ok(
      entry.sources.every(s => s.title && s.url),
      `bad source on ${entry.id}`
    )
    assert.ok(
      ['draft', 'reviewed', 'deprecated'].includes(entry.status),
      `bad status on ${entry.id}`
    )
    assert.ok(entry.module !== '教材版本对照' || entry.edition, `missing edition on ${entry.id}`)
  }
  assert.equal(knowledgeDatasetHash().length, 64)
})

test('every curriculum edition carries its own entry', () => {
  const editions = getAllKnowledgeEntries()
    .filter(entry => entry.module === '教材版本对照')
    .map(entry => entry.edition)
  assert.deepEqual(
    new Set(editions),
    new Set(['中华地图版', '中图版', '人教版', '湘教版', '鲁教版'])
  )
})

test('editions that differ from 人教版 record each difference as an entry', () => {
  const counts = new Map()
  for (const entry of getAllKnowledgeEntries()) {
    if (entry.module !== '教材版本对照') {
      continue
    }
    counts.set(entry.edition, (counts.get(entry.edition) ?? 0) + 1)
  }
  for (const [edition, count] of counts) {
    const minimum = edition === '人教版' ? 1 : 2
    assert.ok(count >= minimum, `${edition} records ${count} entries, expected ${minimum}`)
  }
})

test('textbook-backed entries carry their book and chapter', () => {
  const missing = getAllKnowledgeEntries()
    .filter(entry =>
      entry.sources.some(
        source => source.type === 'textbook' && /人民教育出版社|人教版/.test(source.title)
      )
    )
    .filter(
      entry =>
        entry.module !== '教材版本对照' &&
        !entry.sources
          .map(source => source.title)
          .join('')
          .includes('五册入口')
    )
    .filter(entry => !entry.curriculum?.book)
    .map(entry => entry.id)
  assert.deepEqual(missing, [])
  const chaptered = getAllKnowledgeEntries().filter(entry => entry.curriculum?.chapter).length
  assert.ok(chaptered >= 140, `only ${chaptered} entries carry a chapter`)
})

test('a book filter stays inside that volume', () => {
  const result = retrieveKnowledge('气候', undefined, 5, { book: '必修一' })
  assert.ok(result.total > 0, 'book filter dropped everything')
  assert.ok(result.matches.every(match => match.curriculum?.book === '必修一'))
  const elective = retrieveKnowledge('气候', undefined, 5, { book: '选择性必修一' })
  assert.ok(elective.matches.every(match => match.curriculum?.book === '选择性必修一'))
})

test('a book filter works outside 必修一', () => {
  const result = retrieveKnowledge('人口', undefined, 5, { book: '必修二' })
  assert.ok(result.total > 0, 'book filter dropped everything')
  assert.ok(result.matches.every(match => match.curriculum?.book === '必修二'))
})

test('an entry never cites a volume that contradicts its grade', () => {
  const mismatched = []
  for (const entry of getAllKnowledgeEntries()) {
    const book = entry.curriculum?.book
    if (!book) {
      continue
    }
    const volume = /^高中·(必修[一二三]|选择性必修[一二三])$/.exec(entry.grade)?.[1]
    if (volume && book !== volume) {
      mismatched.push(`${entry.id}: grade=${entry.grade} book=${book}`)
    }
    if (entry.grade === '初中' && !/^[七八九]年级/.test(book)) {
      mismatched.push(`${entry.id}: 初中条目引用了 ${book}`)
    }
  }
  assert.deepEqual(mismatched, [])
})

test('every curriculum label is complete enough to filter on', () => {
  const broken = []
  for (const entry of getAllKnowledgeEntries()) {
    const curriculum = entry.curriculum
    if (!curriculum) {
      continue
    }
    if (!curriculum.book) {
      broken.push(`${entry.id}: 缺 book`)
    }
    if (!curriculum.chapter) {
      broken.push(`${entry.id}: 缺 chapter`)
    }
    if (curriculum.section && !/^第[一二三四五六七八九十]+节/.test(curriculum.section)) {
      broken.push(`${entry.id}: section 写法异常 ${curriculum.section}`)
    }
  }
  assert.deepEqual(broken, [])
})

test('most entries know which volume they belong to', () => {
  const all = getAllKnowledgeEntries()
  const withBook = all.filter(entry => entry.curriculum?.book).length
  assert.ok(withBook >= 210, `only ${withBook}/${all.length} entries carry a book`)
})

test('the exported entry list cannot mutate the dataset', () => {
  const first = getAllKnowledgeEntries()
  first.push({ ...first[0], id: 'injected-entry' })
  assert.ok(!getAllKnowledgeEntries().some(entry => entry.id === 'injected-entry'))
})

test('grades use the known curriculum labels', () => {
  const allowed = new Set([
    '初中',
    '通用',
    '高中·通用',
    '高中·必修一',
    '高中·必修二',
    '高中·选择性必修一',
    '高中·选择性必修二',
    '高中·选择性必修三'
  ])
  const bad = getAllKnowledgeEntries()
    .filter(entry => !allowed.has(entry.grade))
    .map(entry => `${entry.id}:${entry.grade}`)
  assert.deepEqual(bad, [])
})

test('knowledge dataset hash ignores entry order and key layout', () => {
  const all = getAllKnowledgeEntries()
  const reordered = [...all]
    .reverse()
    .map(entry => Object.fromEntries(Object.entries(entry).reverse()))
  assert.equal(computeKnowledgeHash(reordered), knowledgeDatasetHash())
})

const cases = [
  ['季风气候的成因', '季风'],
  ['等高线地形图怎么判读', '等高线地形图判读'],
  ['碳达峰和碳中和', '碳达峰与碳中和'],
  ['中欧班列有什么优势', '中欧班列'],
  ['寒潮的降温标准', '寒潮'],
  ['土壤剖面有哪些层次', '土壤剖面'],
  ['西气东输和南水北调', '资源跨区域调配'],
  ['耕地红线十八亿亩', '中国的耕地资源与粮食安全'],
  ['长江上中下游分界', '长江'],
  ['台风是怎么形成的', '台风灾害'],
  ['区域发展有哪些阶段', '区域发展阶段'],
  ['世界有哪些气候类型', '世界主要气候类型'],
  ['陆地五种基本地形', '陆地五种基本地形'],
  ['地球的形状和大小', '地球的形状和大小'],
  ['经纬网怎么定位', '经纬网定位'],
  ['中国的民族分布特点', '中国的民族'],
  ['黄河下游地上河的原因', '黄河'],
  ['生态脆弱区如何治理', '生态脆弱区的综合治理'],
  ['资源枯竭型城市转型', '资源枯竭型城市转型'],
  ['粮食安全与耕地红线', '中国的耕地资源与粮食安全'],
  ['海洋空间资源开发', '海洋空间资源开发与国家安全'],
  ['喀斯特地貌是怎么形成的', '喀斯特地貌'],
  ['太阳活动对地球的影响', '太阳活动']
]

test('representative retrieval hits', () => {
  const misses = []
  for (const [query, expectedName] of cases) {
    const result = retrieveKnowledge(query, undefined, 5)
    const names = result.matches.map(m => m.name)
    if (!names.includes(expectedName)) {
      misses.push(`${query} -> 期望 ${expectedName}，实际 ${names.join(' / ') || '(无命中)'}`)
    }
  }
  assert.deepEqual(misses, [])
})

test('distinctive queries rank the right entry first', () => {
  const firsts = [
    ['雪线', '雪线'],
    ['厄尔尼诺', '厄尔尼诺与拉尼娜'],
    ['洋流', '洋流'],
    ['中欧班列有什么优势', '中欧班列'],
    ['寒潮的降温标准', '寒潮'],
    ['资源枯竭型城市转型', '资源枯竭型城市转型'],
    ['陆地五种基本地形', '陆地五种基本地形'],
    ['台风是怎么形成的', '台风灾害'],
    ['热岛效应', '城市热岛效应'],
    ['湘教版怎么分册', '湘教版高中地理册次安排'],
    ['人教版高中地理目录', '人教版高中地理册次安排']
  ]
  const wrong = []
  for (const [query, expectedName] of firsts) {
    const result = retrieveKnowledge(query, undefined, 3)
    const first = result.matches[0]?.name ?? '(无命中)'
    if (first !== expectedName) {
      wrong.push(`${query} -> 期望 ${expectedName}，实际 ${first}`)
    }
  }
  assert.deepEqual(wrong, [])
})

test('grade and edition filters narrow the candidate pool', () => {
  const all = retrieveKnowledge('气候', undefined, 5)
  const elective = retrieveKnowledge('气候', undefined, 5, { grade: '选择性必修' })
  assert.ok(elective.total > 0, 'grade filter dropped everything')
  assert.ok(
    elective.matches.every(
      match => match.grade.includes('选择性必修') || match.grade.includes('通用')
    )
  )
  const edition = retrieveKnowledge('湘教版洋流', undefined, 5, { edition: '湘教版' })
  assert.ok(edition.total > 0, 'edition filter dropped everything')
  assert.ok(edition.matches.every(match => match.edition === '湘教版'))
  assert.ok(all.total >= elective.total)
})

test('a stage filter keeps stage-agnostic entries', () => {
  for (const grade of ['初中', '高中']) {
    const result = retrieveKnowledge('地形查询工具', undefined, 5, { grade })
    assert.ok(
      result.matches.some(match => match.grade.includes('通用')),
      `${grade} filter dropped the tool entry`
    )
  }
  const seniorEdition = retrieveKnowledge('人教版高中地理目录', undefined, 5, { grade: '高中' })
  assert.ok(
    seniorEdition.matches.some(match => match.grade === '高中·通用'),
    'a stage filter dropped the edition summary'
  )
})

test('book filters accept the textbook volume names', () => {
  const canonical = retrieveKnowledge('气候', undefined, 5, { book: '必修一' })
  const textbookName = retrieveKnowledge('气候', undefined, 5, { book: '必修第一册' })
  assert.ok(canonical.total > 0, 'book filter dropped everything')
  assert.deepEqual(
    textbookName.matches.map(match => match.id),
    canonical.matches.map(match => match.id)
  )
  const elective = retrieveKnowledge('气候', undefined, 5, { book: '选择性必修1' })
  assert.ok(elective.total > 0, 'textbook volume name dropped everything')
  assert.ok(elective.matches.every(match => match.curriculum?.book === '选择性必修一'))
})

test('an edition filter covers content written for that edition', () => {
  const renjiao = retrieveKnowledge('洋流', undefined, 5, { edition: '人教版' })
  assert.ok(renjiao.matches.some(match => match.id === 'ocean-current'))
  const xiangjiao = retrieveKnowledge('洋流', undefined, 5, { edition: '湘教版' })
  assert.ok(xiangjiao.matches.every(match => match.edition === '湘教版'))
})

test('an edition filter never lifts the stage restriction', () => {
  const volumeOnly = retrieveKnowledge('大气运动', undefined, 5, { grade: '必修一' })
  const withEdition = retrieveKnowledge('大气运动', undefined, 5, {
    grade: '必修一',
    edition: '人教版'
  })
  assert.ok(volumeOnly.total > 0, 'grade filter dropped everything')
  assert.ok(withEdition.total > 0, 'edition + grade returned nothing')
  const wrongVolume = withEdition.matches
    .filter(match => match.curriculum?.book && match.curriculum.book !== '必修一')
    .map(match => `${match.id}:${match.curriculum.book}`)
  assert.deepEqual(wrongVolume, [])
  assert.ok(
    withEdition.matches.every(
      match => match.grade.includes('必修一') || match.grade.includes('通用')
    )
  )
})

test('a grade filter keeps stage-agnostic entries and composes with edition', () => {
  const combined = retrieveKnowledge('湘教版怎么分册', undefined, 5, {
    grade: '必修一',
    edition: '湘教版'
  })
  assert.ok(combined.total > 0, 'grade + edition combination returned nothing')
  assert.ok(combined.matches.every(match => match.edition === '湘教版'))
})

test('candidateTotal reports the scored pool behind the matches', () => {
  const result = retrieveKnowledge('气候', undefined, 5)
  assert.ok(result.candidateTotal >= result.total, `${result.candidateTotal} < ${result.total}`)
  assert.ok(result.candidateTotal > 0, 'candidateTotal dropped to zero')
})

test('queries outside the geography corpus return nothing', () => {
  for (const query of ['量子力学', '股票走势', 'zzzzzz']) {
    const result = retrieveKnowledge(query, undefined, 5)
    assert.equal(
      result.total,
      0,
      `${query} should not match: ${result.matches.map(m => m.name).join(' / ')}`
    )
  }
})

test('a distinctive query keeps its neighbouring concepts', () => {
  const result = retrieveKnowledge('雪线', undefined, 5)
  const names = result.matches.map(m => m.name)
  assert.deepEqual(names[0], '雪线')
  assert.ok(names.includes('山地垂直带谱'), `related concepts dropped: ${names.join(' / ')}`)
})
