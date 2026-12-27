import type { RuleHint, TextCheck } from '@crawlfoundry/contracts/agent/content'
import type { z } from 'zod'
import type {
  KnowledgeHits,
  Rule,
  Skills,
  Text,
  Topic,
  Topics,
} from '@crawlfoundry/contracts/agent/project'

type Reference = z.infer<typeof Text>['reference']
export type KnowledgePart = Pick<z.infer<typeof Text>, 'id' | 'markdown' | 'part'> & {
  kind: 'skill' | 'topic'
  partCount: number
}
type Detail = z.infer<typeof Rule>
type Library = {
  origins: { collection: Reference; own: Reference }
  isGuide: (skill: string) => boolean
  listTopics: () => readonly (Omit<z.infer<typeof Topics>['topics'][number], 'parts'> & {
    chapters: readonly z.infer<typeof Topic>['chapters'][number][]
    partCount: number
  })[]
  listSkills: () => readonly (Omit<z.infer<typeof Skills>['skills'][number], 'parts'> & {
    partCount: number
  })[]
  readTopic: (topic: string, part: number) => KnowledgePart | null
  readSkill: (skill: string, part: number) => KnowledgePart | null
  getChapter: (
    topic: string,
    id: string,
  ) => { title: string; markdown: string; ruleIds: readonly string[] } | null
  getRule: (id: string) =>
    | (Omit<Detail, 'reference' | 'sources' | 'tier'> & {
        tier: RuleHint['tier']
        sourceDetails: readonly Detail['sources'][number][]
      })
    | null
  searchKnowledge: (query: string, options: { limit: number }) => z.infer<typeof KnowledgeHits>['items']
}

// Which rules explain a check that failed. An ID that a later corpus drops is left out,
// and seo-knowledge.test.ts notices it.
export const checkRules: Record<TextCheck['check'], string[]> = {
  title: ['TTL-010'],
  description: ['TTL-021'],
  heading: ['PRF-034'],
  language: ['LOC-059'],
  alt: ['MED-016'],
  noindex: ['IDX-011'],
  canonical: ['IDX-041'],
  sentences: ['CON-080'],
  paragraphs: ['CON-082'],
  subheadings: ['CON-077'],
  keyword_in_title: ['TTL-049'],
  keyword_in_intro: ['TTL-049', 'CON-079'],
  link_texts: ['ARC-009'],
}

export type Knowledge = ReturnType<typeof seoKnowledge>
export function seoKnowledge(library: Library) {
  const { getChapter, getRule, listSkills, listTopics } = library
  const { collection: reference, own: ownReference } = library.origins
  type Rule = NonNullable<ReturnType<typeof getRule>>
  let known: Rule[] | undefined
  const allRules = () =>
    (known ??= listTopics().flatMap(({ topic, chapters }) =>
      chapters.flatMap(({ id }) =>
        (getChapter(topic, id)?.ruleIds ?? []).flatMap((rule) => getRule(rule) ?? []),
      ),
    ))
  const terms = (value: string | undefined) => value?.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  type RuleFilter = { q?: string | undefined; topic?: string | undefined; tier?: string | undefined }
  // Every word must occur. The best proven rules come first.
  function findRules({ q, topic, tier }: RuleFilter) {
    const words = terms(q)
    return allRules()
      .filter(
        (rule) =>
          (!topic || rule.topic === topic) &&
          (!tier || rule.tier === tier) &&
          words.every((word) =>
            `${rule.id} ${rule.chapterTitle} ${rule.statement}`.toLowerCase().includes(word),
          ),
      )
      .sort((a, b) => (a.tier ?? 'E').localeCompare(b.tier ?? 'E'))
  }
  // With a task, the skills whose description shares most words with it. Endings do not count:
  // a briefing is found with the word brief.
  const related = (word: string, known: string) =>
    known.includes(word) || (known.length > 4 && word.startsWith(known))
  function findSkills(task?: string) {
    const words = [...new Set(terms(task).filter((word) => word.length > 3))]
    if (!words.length) return listSkills()
    return listSkills()
      .map((row) => {
        const text = terms(`${row.skill} ${row.description}`)
        return { row, rank: words.filter((word) => text.some((known) => related(word, known))).length }
      })
      .filter(({ rank }) => rank > 0)
      .sort((a, b) => b.rank - a.rank)
      .map(({ row }) => row)
  }

  function rulesForChecks(failed: TextCheck['check'][]): RuleHint[] {
    const hints = new Map<string, RuleHint>()
    for (const check of failed)
      for (const id of checkRules[check]) {
        const rule = getRule(id)
        if (rule && !hints.has(rule.id))
          hints.set(rule.id, {
            ...{ id: rule.id, topic: rule.topic, statement: rule.statement, tier: rule.tier },
            check,
          })
      }
    return [...hints.values()].slice(0, 12)
  }
  return { ...library, reference, ownReference, findRules, findSkills, rulesForChecks }
}
