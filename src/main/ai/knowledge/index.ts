import { createHash } from 'node:crypto'

import editionEntries from './entries-editions.json'
import humanEntries from './entries-human.json'
import juniorEntries from './entries-junior.json'
import physicalEntries from './entries-physical.json'
import regionalEntries from './entries-regional.json'
import securityEntries from './entries-security.json'
import toolEntries from './entries-tools.json'

export interface KnowledgeSource {
  title: string
  url: string
  type: string
}

export interface KnowledgePlace {
  name: string
  longitude: number
  latitude: number
  note: string
}

export interface KnowledgeEntry {
  id: string
  type: 'terminology' | 'landform' | 'process' | 'place' | 'tool' | 'curriculum'
  name: string
  aliases: string[]
  keywords: string[]
  module: string
  grade: string
  edition?: string
  definition: string
  features?: string[]
  formation?: string[]
  typicalPlaces?: KnowledgePlace[]
  commonConfusions?: string[]
  sources: KnowledgeSource[]
  status: 'draft' | 'reviewed' | 'deprecated'
  updatedAt: string
}

export interface KnowledgeMatch {
  id: string
  type: KnowledgeEntry['type']
  name: string
  module: string
  grade: string
  edition?: string
  definition: string
  features: string[]
  formation: string[]
  typicalPlaces: KnowledgePlace[]
  commonConfusions: string[]
  sources: KnowledgeSource[]
  status: KnowledgeEntry['status']
  updatedAt: string
  score: number
  matchedFields: string[]
}

const knowledgeEntries = [
  ...physicalEntries,
  ...humanEntries,
  ...regionalEntries,
  ...securityEntries,
  ...juniorEntries,
  ...editionEntries,
  ...toolEntries
] as KnowledgeEntry[]
const MAX_QUERY_LENGTH = 200
const DEFAULT_TOP_K = 3
const MAX_TOP_K = 5
const RELATIVE_MIN_SCORE = 0.1
const CURRICULUM_WEIGHT = 0.8
const EXACT_NAME_BONUS = 400
const EXACT_ALIAS_BONUS = 300

const knowledgeSearchText = new Map(
  knowledgeEntries.map(entry => [
    entry.id,
    normalize(
      [
        entry.name,
        ...entry.aliases,
        ...entry.keywords,
        entry.module,
        entry.definition,
        ...(entry.features ?? []),
        ...(entry.formation ?? []),
        ...(entry.commonConfusions ?? []),
        ...(entry.typicalPlaces ?? []).map(place => `${place.name} ${place.note}`)
      ].join(' ')
    )
  ])
)
const termDocumentFrequency = new Map<string, number>()

function termInverseFrequency(term: string): number {
  let frequency = termDocumentFrequency.get(term)
  if (frequency === undefined) {
    frequency = 0
    for (const text of knowledgeSearchText.values()) {
      if (text.includes(term)) {
        frequency += 1
      }
    }
    termDocumentFrequency.set(term, frequency)
  }
  return Math.log(1 + knowledgeSearchText.size / (1 + frequency))
}

function normalize(value: string): string {
  return value.toLocaleLowerCase('zh-CN').replaceAll(/[\s，。；：、“”‘’！？（）()、/\\|·_-]+/g, '')
}

function queryTerms(query: string): string[] {
  const normalized = normalize(query)
  const terms = new Set<string>()
  if (normalized) {
    terms.add(normalized)
  }
  const words = query
    .toLocaleLowerCase('zh-CN')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
  for (const word of words) {
    terms.add(normalize(word))
  }
  const cjk = normalized.replaceAll(/[^\u3400-\u9FFF]/g, '')
  for (let index = 0; index < cjk.length - 1; index += 1) {
    terms.add(cjk.slice(index, index + 2))
  }
  return [...terms].filter(term => term.length > 0)
}

function fieldMatches(value: string, terms: string[]): number {
  const normalized = normalize(value)
  return terms.reduce(
    (score, term) => score + (normalized.includes(term) ? termInverseFrequency(term) : 0),
    0
  )
}

function exactMatchBonus(entry: KnowledgeEntry, normalizedQuery: string): number {
  if (normalize(entry.name) === normalizedQuery) {
    return EXACT_NAME_BONUS
  }
  return entry.aliases.some(alias => normalize(alias) === normalizedQuery) ? EXACT_ALIAS_BONUS : 0
}

function scoreEntry(
  entry: KnowledgeEntry,
  terms: string[],
  normalizedQuery: string,
  module?: string
): { score: number; matchedFields: string[] } {
  const matchedFields: string[] = []
  const nameScore = fieldMatches(entry.name, terms)
  const aliasScore = entry.aliases.reduce((score, alias) => score + fieldMatches(alias, terms), 0)
  const keywordScore = entry.keywords.reduce(
    (score, keyword) => score + fieldMatches(keyword, terms),
    0
  )
  const placeContent = (entry.typicalPlaces ?? [])
    .map(place => `${place.name} ${place.note}`)
    .join(' ')
  const content = [
    entry.definition,
    ...(entry.features ?? []),
    ...(entry.formation ?? []),
    ...(entry.commonConfusions ?? []),
    placeContent
  ].join(' ')
  const contentScore = fieldMatches(content, terms)
  const exactBonus = exactMatchBonus(entry, normalizedQuery)
  let score = nameScore * 100 + aliasScore * 80 + keywordScore * 45 + contentScore * 12 + exactBonus
  if (exactBonus) {
    matchedFields.push('exact')
  }
  if (module && normalize(entry.module).includes(normalize(module))) {
    score += 25
    matchedFields.push('module')
  }
  if (nameScore) {
    matchedFields.push('name')
  }
  if (aliasScore) {
    matchedFields.push('aliases')
  }
  if (keywordScore) {
    matchedFields.push('keywords')
  }
  if (contentScore) {
    matchedFields.push('content')
  }
  if (entry.type === 'curriculum') {
    score *= CURRICULUM_WEIGHT
  }
  return { score, matchedFields }
}

function toMatch(entry: KnowledgeEntry, score: number, matchedFields: string[]): KnowledgeMatch {
  return {
    id: entry.id,
    type: entry.type,
    name: entry.name,
    module: entry.module,
    grade: entry.grade,
    edition: entry.edition,
    definition: entry.definition,
    features: entry.features ?? [],
    formation: entry.formation ?? [],
    typicalPlaces: entry.typicalPlaces ?? [],
    commonConfusions: entry.commonConfusions ?? [],
    sources: entry.sources,
    status: entry.status,
    updatedAt: entry.updatedAt,
    score,
    matchedFields
  }
}

export function retrieveKnowledge(
  query: string,
  module?: string,
  topK = DEFAULT_TOP_K
): { query: string; matches: KnowledgeMatch[]; total: number } {
  const cleanQuery = query.trim().slice(0, MAX_QUERY_LENGTH)
  if (!cleanQuery) {
    return { query: '', matches: [], total: 0 }
  }
  const terms = queryTerms(cleanQuery)
  const normalizedQuery = normalize(cleanQuery)
  const limit = Math.min(MAX_TOP_K, Math.max(1, Math.round(topK)))
  const ranked = knowledgeEntries
    .map(entry => {
      const result = scoreEntry(entry, terms, normalizedQuery, module)
      return { entry, ...result }
    })
    .filter(item => item.score > 0 && item.entry.status !== 'deprecated')
    .sort(
      (left, right) =>
        right.score - left.score || left.entry.name.localeCompare(right.entry.name, 'zh-CN')
    )
  const topScore = ranked[0]?.score ?? 0
  const relevant = ranked.filter(item => item.score >= topScore * RELATIVE_MIN_SCORE)
  return {
    query: cleanQuery,
    matches: relevant
      .slice(0, limit)
      .map(item => toMatch(item.entry, Math.round(item.score), item.matchedFields)),
    total: relevant.length
  }
}

const KNOWLEDGE_RULES_VERSION = 2

const KNOWLEDGE_FIELD_ORDER: (keyof KnowledgeEntry)[] = [
  'id',
  'type',
  'name',
  'aliases',
  'keywords',
  'module',
  'grade',
  'edition',
  'definition',
  'features',
  'formation',
  'typicalPlaces',
  'commonConfusions',
  'sources',
  'status',
  'updatedAt'
]

function canonicalEntry(entry: KnowledgeEntry): unknown[] {
  return KNOWLEDGE_FIELD_ORDER.map(field => entry[field] ?? null)
}

export function computeKnowledgeHash(entries: KnowledgeEntry[]): string {
  const canonical = [...entries]
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    .map(canonicalEntry)
  return createHash('sha256')
    .update(`${KNOWLEDGE_RULES_VERSION}\n`)
    .update(JSON.stringify(canonical))
    .digest('hex')
}

const datasetHash = computeKnowledgeHash(knowledgeEntries)

export function knowledgeEntryCount(): number {
  return knowledgeEntries.length
}

export function getAllKnowledgeEntries(): KnowledgeEntry[] {
  return knowledgeEntries
}

export function knowledgeDatasetHash(): string {
  return datasetHash
}
