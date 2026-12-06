import type { KnowledgeEntry, KnowledgeMatch } from './index'

export interface KnowledgeFilter {
  grade?: string
  edition?: string
  book?: string
}

export interface KnowledgeScore {
  score: number
  matchedFields: string[]
  coverage: number
  tokenCoverage: number
  outOfVocabularyRatio: number
}

export const KNOWLEDGE_RELATIVE_MIN_SCORE = 0.1
export const EDITION_NOTE_MODULE = '教材版本对照'
const EDITION_QUERY_PATTERN = /(人教|湘教|中图|鲁教|中华地图|部编|教材|版本|册次|编排|目录)/
export const KNOWLEDGE_MAX_OOV_RATIO = 0.85
const KNOWLEDGE_MAX_OOV_RATIO_LATIN = 0.5
const KNOWLEDGE_MIN_TOKEN_COVERAGE = 0.5
const CURRICULUM_WEIGHT = 0.8
const CURRICULUM_UNFILTERED_WEIGHT = 0.7
const MODULE_WEIGHT = 1.15
const EXACT_NAME_BONUS = 400
const EXACT_ALIAS_BONUS = 300
const LENGTH_NORMALIZATION = 0.75
const MIN_LENGTH_FACTOR = 0.75
const MAX_LENGTH_FACTOR = 1.5
const NAME_WEIGHT = 100
const ALIAS_WEIGHT = 80
const KEYWORD_WEIGHT = 45
const CONTENT_WEIGHT = 12
const MAX_QUERY_LENGTH = 200
const MAX_TERM_CACHE = 4000
const DEFAULT_TOP_K = 3
const MAX_TOP_K = 5

export function normalizeKnowledgeText(value: string): string {
  return value.toLocaleLowerCase('zh-CN').replaceAll(/[\s，。；：、“”‘’！？（）()、/\\|·_-]+/g, '')
}

const MODULE_ALIASES: Record<string, string> = {
  地表形态的塑造: '地貌与地表形态',
  地球上的大气: '大气运动与天气气候',
  地球上的水: '水体运动与海气相互作用'
}

function resolveModuleFilter(module: string): string {
  const normalized = normalizeKnowledgeText(module)
  for (const [legacy, current] of Object.entries(MODULE_ALIASES)) {
    if (normalizeKnowledgeText(legacy) === normalized) {
      return normalizeKnowledgeText(current)
    }
  }
  return normalized
}

function gradeSegments(value: string): string[] {
  const normalized = normalizeKnowledgeText(value)
    .replaceAll('1', '一')
    .replaceAll('2', '二')
    .replaceAll('3', '三')
  const parts = normalized.split('·').filter(Boolean)
  if (parts.length > 1) {
    return parts
  }
  const joined = parts[0] ?? ''
  for (const prefix of ['高中', '初中']) {
    if (joined.startsWith(prefix) && joined.length > prefix.length) {
      return [prefix, joined.slice(prefix.length)]
    }
  }
  return joined ? [joined] : []
}

const SENIOR_STAGE = /^高中|^高[一二三]|^必修|^选择性必修/
const JUNIOR_STAGE = /^初中|^初[一二三]|^[七八九]年级/
const VOLUME_SEGMENT = /^(必修|选择性必修)/

function gradeStage(value: string): '高中' | '初中' | undefined {
  const segments = gradeSegments(value)
  if (segments.includes('高中')) {
    return '高中'
  }
  if (segments.includes('初中')) {
    return '初中'
  }
  if (segments.some(segment => SENIOR_STAGE.test(segment))) {
    return '高中'
  }
  if (segments.some(segment => JUNIOR_STAGE.test(segment))) {
    return '初中'
  }
  return undefined
}

function isVolumeSegment(segment: string): boolean {
  return VOLUME_SEGMENT.test(segment)
}

function matchesGrade(entryGrade: string, filterGrade: string): boolean {
  const wanted = gradeSegments(filterGrade)
  if (wanted.length === 0) {
    return true
  }
  const segments = gradeSegments(entryGrade)
  const filterStage = gradeStage(filterGrade)
  const volumePinned = wanted.some(segment => isVolumeSegment(segment))
  if (segments.includes('通用')) {
    const entryStage = gradeStage(entryGrade)
    if (!entryStage) {
      return true
    }
    return !volumePinned && filterStage === entryStage
  }
  if (filterStage && !volumePinned) {
    return gradeStage(entryGrade) === filterStage
  }
  return wanted.every(segment =>
    segments.some(value => value === segment || value.startsWith(segment))
  )
}

function matchesEdition(entry: KnowledgeEntry, filterEdition: string): boolean {
  const wanted = normalizeKnowledgeText(filterEdition)
  if (entry.edition && normalizeKnowledgeText(entry.edition) === wanted) {
    return true
  }
  return entry.curriculum ? normalizeKnowledgeText(entry.curriculum.edition) === wanted : false
}

function canonicalBook(value: string): string {
  return normalizeKnowledgeText(value)
    .replaceAll('册', '')
    .replaceAll('第一', '一')
    .replaceAll('第二', '二')
    .replaceAll('第三', '三')
    .replaceAll('1', '一')
    .replaceAll('2', '二')
    .replaceAll('3', '三')
}

function matchesBook(entryBook: string, filterBook: string): boolean {
  const book = canonicalBook(entryBook)
  const wanted = canonicalBook(filterBook)
  if (!wanted) {
    return true
  }
  if (book === wanted) {
    return true
  }
  return !/[一二三]/.test(wanted) && book.startsWith(wanted)
}

const MAX_QUERY_TERM_CACHE = 256
const queryTermCache = new Map<string, string[]>()

export function extractKnowledgeTerms(query: string): string[] {
  const cached = queryTermCache.get(query)
  if (cached) {
    queryTermCache.delete(query)
    queryTermCache.set(query, cached)
    return cached
  }
  const normalized = normalizeKnowledgeText(query)
  const terms = new Set<string>()
  if (normalized) {
    terms.add(normalized)
  }
  const words = query
    .toLocaleLowerCase('zh-CN')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
  for (const word of words) {
    terms.add(normalizeKnowledgeText(word))
  }
  const cjk = normalized.replaceAll(/[^\u3400-\u9FFF]/g, '')
  for (let index = 0; index < cjk.length - 1; index += 1) {
    terms.add(cjk.slice(index, index + 2))
  }
  const extracted = [...terms].filter(term => term.length > 0)
  if (queryTermCache.size >= MAX_QUERY_TERM_CACHE) {
    const oldest = queryTermCache.keys().next()
    if (!oldest.done) {
      queryTermCache.delete(oldest.value)
    }
  }
  queryTermCache.set(query, extracted)
  return extracted
}

interface EntryFields {
  name: string
  aliases: string
  keywords: string
  content: string
  searchable: string
}

function splitFields(entry: KnowledgeEntry): EntryFields {
  const placeContent = (entry.typicalPlaces ?? [])
    .map(place => `${place.name} ${place.note}`)
    .join(' ')
  const name = normalizeKnowledgeText(entry.name)
  const aliases = normalizeKnowledgeText(entry.aliases.join(' '))
  const keywords = normalizeKnowledgeText(entry.keywords.join(' '))
  const content = normalizeKnowledgeText(
    [
      entry.definition,
      ...(entry.features ?? []),
      ...(entry.formation ?? []),
      ...(entry.commonConfusions ?? []),
      placeContent
    ].join(' ')
  )
  return {
    name,
    aliases,
    keywords,
    content,
    searchable: `${name}${aliases}${keywords}${content}${normalizeKnowledgeText(entry.module)}`
  }
}

function lengthFactor(length: number, average: number): number {
  const ratio = length > 0 && average > 0 ? length / average : 1
  const factor = 1 - LENGTH_NORMALIZATION + LENGTH_NORMALIZATION * ratio
  return Math.min(MAX_LENGTH_FACTOR, Math.max(MIN_LENGTH_FACTOR, factor))
}

export interface KnowledgeScorer {
  score: (entry: KnowledgeEntry, query: string, module?: string) => KnowledgeScore
  matchesFilter: (entry: KnowledgeEntry, filter?: KnowledgeFilter) => boolean
}

export function createKnowledgeScorer(entries: KnowledgeEntry[]): KnowledgeScorer {
  const fields = new Map<string, EntryFields>()
  const aliasItems = new Map<string, string[]>()
  const keywordItems = new Map<string, string[]>()
  let totalName = 0
  let totalAliases = 0
  let aliasItemCount = 0
  let totalKeywords = 0
  let keywordItemCount = 0
  let totalContent = 0
  for (const entry of entries) {
    const parts = splitFields(entry)
    fields.set(entry.id, parts)
    const aliases = entry.aliases.map(alias => normalizeKnowledgeText(alias)).filter(Boolean)
    const keywords = entry.keywords.map(keyword => normalizeKnowledgeText(keyword)).filter(Boolean)
    aliasItems.set(entry.id, aliases)
    keywordItems.set(entry.id, keywords)
    totalName += parts.name.length
    for (const alias of aliases) {
      totalAliases += alias.length
      aliasItemCount += 1
    }
    for (const keyword of keywords) {
      totalKeywords += keyword.length
      keywordItemCount += 1
    }
    totalContent += parts.content.length
  }
  const count = Math.max(entries.length, 1)
  const averages = {
    name: totalName / count,
    aliases: aliasItemCount > 0 ? totalAliases / aliasItemCount : 1,
    keywords: keywordItemCount > 0 ? totalKeywords / keywordItemCount : 1,
    content: totalContent / count
  }
  const documentFrequency = new Map<string, number>()
  const documentFrequencyOf = (term: string): number => {
    const cached = documentFrequency.get(term)
    if (cached !== undefined) {
      documentFrequency.delete(term)
      documentFrequency.set(term, cached)
      return cached
    }
    let frequency = 0
    for (const part of fields.values()) {
      if (part.searchable.includes(term)) {
        frequency += 1
      }
    }
    if (documentFrequency.size >= MAX_TERM_CACHE) {
      const oldest = documentFrequency.keys().next()
      if (!oldest.done) {
        documentFrequency.delete(oldest.value)
      }
    }
    documentFrequency.set(term, frequency)
    return frequency
  }
  const inverseFrequency = (term: string): number =>
    Math.log(1 + count / (documentFrequencyOf(term) + 0.5))
  const labelScore = (labels: string[], terms: string[], weight: number): number => {
    if (labels.length === 0) {
      return 0
    }
    const matched = new Set<string>()
    for (const label of labels) {
      for (const term of terms) {
        if (label.includes(term)) {
          matched.add(term)
        }
      }
    }
    let total = 0
    for (const term of matched) {
      total += inverseFrequency(term)
    }
    return weight * total
  }
  const fieldScore = (text: string, terms: string[], average: number, weight: number): number => {
    if (!text) {
      return 0
    }
    const matches = terms.reduce(
      (total, term) => total + (text.includes(term) ? inverseFrequency(term) : 0),
      0
    )
    return matches > 0 ? (weight * matches) / lengthFactor(text.length, average) : 0
  }
  const score = (entry: KnowledgeEntry, query: string, module?: string): KnowledgeScore => {
    const parts = fields.get(entry.id) ?? splitFields(entry)
    const terms = extractKnowledgeTerms(query)
    const normalizedQuery = normalizeKnowledgeText(query)
    const matchedFields: string[] = []
    const nameScore = fieldScore(parts.name, terms, averages.name, NAME_WEIGHT)
    const aliasScore = labelScore(aliasItems.get(entry.id) ?? [], terms, ALIAS_WEIGHT)
    const keywordScore = labelScore(keywordItems.get(entry.id) ?? [], terms, KEYWORD_WEIGHT)
    const contentScore = fieldScore(parts.content, terms, averages.content, CONTENT_WEIGHT)
    let total = nameScore + aliasScore + keywordScore + contentScore
    const exactBonus =
      parts.name === normalizedQuery
        ? EXACT_NAME_BONUS
        : entry.aliases.some(alias => normalizeKnowledgeText(alias) === normalizedQuery)
          ? EXACT_ALIAS_BONUS
          : 0
    if (exactBonus > 0) {
      total += exactBonus
      matchedFields.push('exact')
    }
    const moduleFilter = module ? resolveModuleFilter(module) : ''
    if (moduleFilter && normalizeKnowledgeText(entry.module).includes(moduleFilter)) {
      total *= MODULE_WEIGHT
      matchedFields.push('module')
    }
    if (nameScore > 0) {
      matchedFields.push('name')
    }
    if (aliasScore > 0) {
      matchedFields.push('aliases')
    }
    if (keywordScore > 0) {
      matchedFields.push('keywords')
    }
    if (contentScore > 0) {
      matchedFields.push('content')
    }
    if (entry.type === 'curriculum') {
      total *= CURRICULUM_WEIGHT
    }
    let matchedIdf = 0
    let knownIdf = 0
    let outOfVocabulary = 0
    for (const term of terms) {
      const frequency = documentFrequencyOf(term)
      if (frequency === 0) {
        outOfVocabulary += 1
        continue
      }
      const weight = inverseFrequency(term)
      knownIdf += weight
      if (parts.searchable.includes(term)) {
        matchedIdf += weight
      }
    }
    const coverage = knownIdf > 0 ? matchedIdf / knownIdf : 0
    const outOfVocabularyRatio = terms.length > 0 ? outOfVocabulary / terms.length : 0
    const tokens = query
      .split(/[^\p{L}\p{N}]+/u)
      .map(token => normalizeKnowledgeText(token))
      .filter(token => token.length >= 2 && /[㐀-鿿]/.test(token))
    let coveredTokens = 0
    let relevantTokens = 0
    for (const token of tokens) {
      const bigrams = []
      for (let index = 0; index < token.length - 1; index += 1) {
        bigrams.push(token.slice(index, index + 2))
      }
      const known =
        documentFrequencyOf(token) > 0 || bigrams.some(gram => documentFrequencyOf(gram) > 0)
      if (!known) {
        continue
      }
      relevantTokens += 1
      if (
        parts.searchable.includes(token) ||
        bigrams.some(gram => parts.searchable.includes(gram))
      ) {
        coveredTokens += 1
      }
    }
    const tokenCoverage =
      relevantTokens > 0 ? coveredTokens / relevantTokens : tokens.length > 0 ? 0 : 1
    return { score: total, matchedFields, coverage, tokenCoverage, outOfVocabularyRatio }
  }
  const matchesFilter = (entry: KnowledgeEntry, filter?: KnowledgeFilter): boolean => {
    if (!filter) {
      return true
    }
    const editionPinned = filter.edition ? matchesEdition(entry, filter.edition) : false
    if (filter.edition && !editionPinned) {
      return false
    }
    if (filter.grade && !matchesGrade(entry.grade, filter.grade)) {
      return false
    }
    if (filter.book) {
      if (gradeSegments(entry.grade).includes('通用')) {
        return false
      }
      const book = entry.curriculum?.book
      if (!book || !matchesBook(book, filter.book)) {
        return false
      }
    }
    return true
  }
  return { score, matchesFilter }
}

export function toKnowledgeMatch(
  entry: KnowledgeEntry,
  score: number,
  matchedFields: string[],
  relevance: number
): KnowledgeMatch {
  return {
    id: entry.id,
    type: entry.type,
    name: entry.name,
    module: entry.module,
    grade: entry.grade,
    edition: entry.edition,
    curriculum: entry.curriculum,
    definition: entry.definition,
    features: entry.features ?? [],
    formation: entry.formation ?? [],
    typicalPlaces: entry.typicalPlaces ?? [],
    commonConfusions: entry.commonConfusions ?? [],
    sources: entry.sources,
    status: entry.status,
    updatedAt: entry.updatedAt,
    score,
    matchedFields,
    relevance
  }
}

export interface KnowledgeRanking {
  query: string
  matches: KnowledgeMatch[]
  returned: number
  total: number
  candidateTotal: number
}

export function rankKnowledgeEntries(
  entries: KnowledgeEntry[],
  scorer: KnowledgeScorer,
  query: string,
  module?: string,
  topK = DEFAULT_TOP_K,
  filter?: KnowledgeFilter
): KnowledgeRanking {
  const cleanQuery = query.trim().slice(0, MAX_QUERY_LENGTH)
  if (!cleanQuery) {
    return { query: '', matches: [], returned: 0, total: 0, candidateTotal: 0 }
  }
  const limit = Math.min(MAX_TOP_K, Math.max(1, Math.round(topK)))
  const editionAware = Boolean(filter?.edition) || EDITION_QUERY_PATTERN.test(cleanQuery)
  const ranked = entries
    .filter(entry => entry.status === 'reviewed' && scorer.matchesFilter(entry, filter))
    .filter(entry => editionAware || entry.module !== EDITION_NOTE_MODULE)
    .map(entry => {
      const result = scorer.score(entry, cleanQuery, module)
      const penalty =
        !filter?.edition && entry.type === 'curriculum' ? CURRICULUM_UNFILTERED_WEIGHT : 1
      return {
        entry,
        score: result.score * penalty,
        matchedFields: result.matchedFields,
        coverage: result.coverage,
        tokenCoverage: result.tokenCoverage,
        outOfVocabularyRatio: result.outOfVocabularyRatio
      }
    })
    .filter(item => item.score > 0)
    .sort(
      (left, right) =>
        right.score - left.score || left.entry.name.localeCompare(right.entry.name, 'zh-CN')
    )
  const topScore = ranked[0]?.score ?? 0
  const rankedOutOfVocabulary = ranked[0]?.outOfVocabularyRatio ?? 0
  const oovLimit = /[\u3400-\u9FFF]/.test(cleanQuery)
    ? KNOWLEDGE_MAX_OOV_RATIO
    : KNOWLEDGE_MAX_OOV_RATIO_LATIN
  const relevant =
    rankedOutOfVocabulary > oovLimit
      ? []
      : ranked.filter(
          item =>
            item.score >= topScore * KNOWLEDGE_RELATIVE_MIN_SCORE &&
            item.tokenCoverage >= KNOWLEDGE_MIN_TOKEN_COVERAGE
        )
  const matches = relevant
    .slice(0, limit)
    .map(item =>
      toKnowledgeMatch(item.entry, Math.round(item.score), item.matchedFields, item.coverage)
    )
  return {
    query: cleanQuery,
    matches,
    returned: matches.length,
    total: relevant.length,
    candidateTotal: ranked.length
  }
}
