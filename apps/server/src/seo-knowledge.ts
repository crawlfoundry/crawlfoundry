import type { RuleHint, TextCheck } from '@crawlfoundry/contracts/agent/content'
import { getChapter, getRule, listSkills, listTopics } from '@crawlfoundry/knowledge'

// What the bundled SEO knowledge (packages/knowledge) does not answer itself: rules by words,
// topic and proof, skills for a task and the rules behind a failed check. Offline, free and
// the same for everybody.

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
export function findRules({ q, topic, tier }: RuleFilter) {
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
export function findSkills(task?: string) {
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
export function rulesForChecks(failed: TextCheck['check'][]): RuleHint[] {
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
