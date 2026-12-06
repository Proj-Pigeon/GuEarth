import { createHash } from 'node:crypto'

import editionEntries from './entries-editions.json'
import humanEntries from './entries-human.json'
import juniorEntries from './entries-junior.json'
import physicalEntries from './entries-physical.json'
import regionalEntries from './entries-regional.json'
import securityEntries from './entries-security.json'
import toolEntries from './entries-tools.json'
import { createKnowledgeScorer, rankKnowledgeEntries } from './scoring'
import type { KnowledgeFilter, KnowledgeRanking } from './scoring'

export type { KnowledgeFilter, KnowledgeRanking } from './scoring'
export { rankKnowledgeEntries } from './scoring'

export interface KnowledgeSource {
  title: string
  url: string
  type: string
}

export interface KnowledgeCurriculum {
  edition: string
  book?: string
  chapter?: string
  section?: string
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
  curriculum?: KnowledgeCurriculum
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
  curriculum?: KnowledgeCurriculum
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
  relevance: number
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
const DEFAULT_TOP_K = 3

const knowledgeScorer = createKnowledgeScorer(knowledgeEntries)

export function retrieveKnowledge(
  query: string,
  module?: string,
  topK = DEFAULT_TOP_K,
  filter?: KnowledgeFilter
): KnowledgeRanking {
  return rankKnowledgeEntries(knowledgeEntries, knowledgeScorer, query, module, topK, filter)
}

const KNOWLEDGE_RULES_VERSION = 6

function canonicalEntry(entry: KnowledgeEntry): unknown[] {
  return [
    entry.id,
    entry.type,
    entry.name,
    entry.aliases,
    entry.keywords,
    entry.module,
    entry.grade,
    entry.edition ?? null,
    entry.curriculum ?? null,
    entry.definition,
    entry.features ?? null,
    entry.formation ?? null,
    entry.typicalPlaces ?? null,
    entry.commonConfusions ?? null,
    entry.sources,
    entry.status,
    entry.updatedAt
  ]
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
  return [...knowledgeEntries]
}

export function knowledgeDatasetHash(): string {
  return datasetHash
}
