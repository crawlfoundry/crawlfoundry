import { z } from 'zod'
import type { Instruction } from '@crawlfoundry/contracts/agents'
import type { Rule } from '@crawlfoundry/contracts/evidence'

// The title of a pull request can be public. It only ever consists of these
// templates and a number. No text of a task, a page or an agent reaches it.
const templates = {
  linksRedirected: {
    de: ['1 weiterleitenden Link korrigieren', '# weiterleitende Links korrigieren'],
    en: ['Fix 1 redirecting link', 'Fix # redirecting links'],
  },
  linksBroken: {
    de: ['1 defekten Link korrigieren', '# defekte Links korrigieren'],
    en: ['Fix 1 broken link', 'Fix # broken links'],
  },
  titles: {
    de: ['1 Seitentitel verbessern', '# Seitentitel verbessern'],
    en: ['Improve 1 page title', 'Improve # page titles'],
  },
  descriptions: {
    de: ['1 Seitenbeschreibung verbessern', '# Seitenbeschreibungen verbessern'],
    en: ['Improve 1 page description', 'Improve # page descriptions'],
  },
  headings: {
    de: ['1 Überschrift verbessern', '# Überschriften verbessern'],
    en: ['Improve 1 heading', 'Improve # headings'],
  },
} as const
const neutral = { de: 'Änderungen aus Crawl Foundry', en: 'Changes from Crawl Foundry' } as const
type Kind = keyof typeof templates

const kinds: Partial<Record<Rule, Kind>> = {
  link_redirect: 'linksRedirected',
  external_link_redirect: 'linksRedirected',
  link_broken: 'linksBroken',
  external_link_broken: 'linksBroken',
  link_redirect_broken: 'linksBroken',
  title_missing: 'titles',
  title_multiple: 'titles',
  title_duplicate: 'titles',
  title_long: 'titles',
  title_short: 'titles',
  title_heading_same: 'titles',
  description_missing: 'descriptions',
  description_multiple: 'descriptions',
  description_duplicate: 'descriptions',
  description_long: 'descriptions',
  description_short: 'descriptions',
  heading_missing: 'headings',
  heading_multiple: 'headings',
  heading_duplicate: 'headings',
}

export const ChangeTopic = z.strictObject({
  language: z.enum(['de', 'en']),
  kind: z.enum(Object.keys(templates) as [Kind, ...Kind[]]).optional(),
  count: z.int().min(1).max(50).optional(),
})
export type ChangeTopic = z.infer<typeof ChangeTopic>

// The pages are what the person approved. Identical entries count once.
export function changeTopic(
  language: 'de' | 'en',
  rule: string | null,
  pages: Instruction['pages'],
): ChangeTopic {
  const kind = rule && Object.hasOwn(kinds, rule) ? kinds[rule as Rule] : undefined
  const count = new Set(
    pages.flatMap(({ url, before = '', after = '' }) =>
      before === after ? [] : [JSON.stringify([url, before, after])],
    ),
  ).size
  return kind && count ? { language, kind, count } : { language }
}

export function changeTitle({ language, kind, count }: ChangeTopic = { language: 'de' }) {
  if (!kind || !count) return neutral[language]
  const [one, many] = templates[kind][language]
  return count === 1 ? one : many.replace('#', String(count))
}
