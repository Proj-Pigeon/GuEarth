import type { KnowledgeEntry } from './index'

export interface KnowledgeFilter {
  grade?: string
  edition?: string
}

export interface KnowledgeScore {
  score: number
  matchedFields: string[]
}

export const KNOWLEDGE_RELATIVE_MIN_SCORE = 0.1
const CURRICULUM_WEIGHT = 0.8
const MODULE_WEIGHT = 1.15
const EXACT_NAME_BONUS = 400
const EXACT_ALIAS_BONUS = 300
const LENGTH_NORMALIZATION = 0.75
const NAME_WEIGHT = 100
const ALIAS_WEIGHT = 80
const KEYWORD_WEIGHT = 45
const CONTENT_WEIGHT = 12

export function normalizeKnowledgeText(value: string): string {
  return value.toLocaleLowerCase('zh-CN').replaceAll(/[\s，。；：、“”‘’！？（）()、/\\|·_-]+/g, '')
}

export function extractKnowledgeTerms(query: string): string[] {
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
  return [...terms].filter(term => term.length > 0)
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
  return 1 - LENGTH_NORMALIZATION + LENGTH_NORMALIZATION * ratio
}

export interface KnowledgeScorer {
  score: (entry: KnowledgeEntry, query: string, module?: string) => KnowledgeScore
  matchesFilter: (entry: KnowledgeEntry, filter?: KnowledgeFilter) => boolean
}

export function createKnowledgeScorer(entries: KnowledgeEntry[]): KnowledgeScorer {
  const fields = new Map<string, EntryFields>()
  let totalName = 0
  let totalAliases = 0
  let totalKeywords = 0
  let totalContent = 0
  for (const entry of entries) {
    const parts = splitFields(entry)
    fields.set(entry.id, parts)
    totalName += parts.name.length
    totalAliases += parts.aliases.length
    totalKeywords += parts.keywords.length
    totalContent += parts.content.length
  }
  const count = Math.max(entries.length, 1)
  const averages = {
    name: totalName / count,
    aliases: totalAliases / count,
    keywords: totalKeywords / count,
    content: totalContent / count
  }
  const documentFrequency = new Map<string, number>()
  const inverseFrequency = (term: string): number => {
    let frequency = documentFrequency.get(term)
    if (frequency === undefined) {
      frequency = 0
      for (const part of fields.values()) {
        if (part.searchable.includes(term)) {
          frequency += 1
        }
      }
      documentFrequency.set(term, frequency)
    }
    if (frequency === 0) {
      return 0
    }
    return Math.log(1 + count / frequency)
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
    const aliasScore = fieldScore(parts.aliases, terms, averages.aliases, ALIAS_WEIGHT)
    const keywordScore = fieldScore(parts.keywords, terms, averages.keywords, KEYWORD_WEIGHT)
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
    if (module && normalizeKnowledgeText(entry.module).includes(normalizeKnowledgeText(module))) {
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
    return { score: total, matchedFields }
  }
  const matchesFilter = (entry: KnowledgeEntry, filter?: KnowledgeFilter): boolean => {
    if (!filter) {
      return true
    }
    if (filter.grade && !entry.grade.includes(filter.grade)) {
      return false
    }
    if (filter.edition && entry.edition !== filter.edition) {
      return false
    }
    return true
  }
  return { score, matchesFilter }
}
