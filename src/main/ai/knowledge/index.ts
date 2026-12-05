import { createHash } from 'node:crypto'

import editionEntries from './entries-editions.json'
import humanEntries from './entries-human.json'
import juniorEntries from './entries-junior.json'
import physicalEntries from './entries-physical.json'
import regionalEntries from './entries-regional.json'
import securityEntries from './entries-security.json'
import toolEntries from './entries-tools.json'
import { createKnowledgeScorer, KNOWLEDGE_RELATIVE_MIN_SCORE } from './scoring'
import type { KnowledgeFilter, KnowledgeScorer } from './scoring'

export type { KnowledgeFilter } from './scoring'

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

const knowledgeScorer = createKnowledgeScorer(knowledgeEntries)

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

export function rankKnowledgeEntries(
  entries: KnowledgeEntry[],
  scorer: KnowledgeScorer,
  query: string,
  module?: string,
  topK = DEFAULT_TOP_K,
  filter?: KnowledgeFilter
): { query: string; matches: KnowledgeMatch[]; total: number } {
  const cleanQuery = query.trim().slice(0, MAX_QUERY_LENGTH)
  if (!cleanQuery) {
    return { query: '', matches: [], total: 0 }
  }
  const limit = Math.min(MAX_TOP_K, Math.max(1, Math.round(topK)))
  const ranked = entries
    .filter(entry => entry.status !== 'deprecated' && scorer.matchesFilter(entry, filter))
    .map(entry => {
      const result = scorer.score(entry, cleanQuery, module)
      return { entry, ...result }
    })
    .filter(item => item.score > 0)
    .sort(
      (left, right) =>
        right.score - left.score || left.entry.name.localeCompare(right.entry.name, 'zh-CN')
    )
  const topScore = ranked[0]?.score ?? 0
  const relevant = ranked.filter(item => item.score >= topScore * KNOWLEDGE_RELATIVE_MIN_SCORE)
  return {
    query: cleanQuery,
    matches: relevant
      .slice(0, limit)
      .map(item => toMatch(item.entry, Math.round(item.score), item.matchedFields)),
    total: relevant.length
  }
}

export function retrieveKnowledge(
  query: string,
  module?: string,
  topK = DEFAULT_TOP_K,
  filter?: KnowledgeFilter
): { query: string; matches: KnowledgeMatch[]; total: number } {
  return rankKnowledgeEntries(knowledgeEntries, knowledgeScorer, query, module, topK, filter)
}

const KNOWLEDGE_RULES_VERSION = 3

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
