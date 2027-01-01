import { z } from 'zod'
import {
  deepClicks,
  descriptionRange,
  largeDomElements,
  largeHtmlBytes,
  Rule,
  shortContentWords,
  slowResponseMs,
  titleRange,
} from './evidence.ts'
import { contentWordMinimum, thinContentWords } from './page-relations.ts'
import { assetRequestLimit } from './fetch.ts'
import { ruleReasons } from './audit-rule-reasons.ts'
import { ruleTitles } from './audit-rule-titles.ts'
export * from './audit-page.ts'

export const RuleLocale = z.enum(['de', 'en'])
export type RuleLocale = z.infer<typeof RuleLocale>

// Streamed downloads of one audit run. csv: one row per page and finding, or
// only the rows of `rule`. json and markdown: a compact agent brief with each
// finding, its guidance and every affected URL, optionally for one rule.
export const ExportFormat = z.enum(['csv', 'json', 'markdown'])
export type ExportFormat = z.infer<typeof ExportFormat>
export const ExportQuery = z.strictObject({
  format: ExportFormat.optional(),
  rule: Rule.optional(),
  // Language of titles and guidance. English when absent.
  locale: RuleLocale.optional(),
})
export type ExportQuery = z.infer<typeof ExportQuery>
// Pages read per database round trip while streaming.
export const exportBatch = 500
export const csvColumns = ['url', 'path', 'status', 'rule', 'finding', 'severity', 'level'] as const

// German and English texts of every rule, the one source for the app, exports and programs.
export const ruleMessages = { ...ruleTitles, ...ruleReasons }

// The thresholds the rule texts name.
export const ruleLimits = {
  assetRequestLimit,
  count: thinContentWords,
  minimum: contentWordMinimum,
  titleMin: titleRange.min,
  titleMax: titleRange.max,
  descriptionMin: descriptionRange.min,
  descriptionMax: descriptionRange.max,
  bytes: largeHtmlBytes,
  slowMs: slowResponseMs.warning,
  verySlowMs: slowResponseMs.error,
  shortWords: shortContentWords,
  clicks: deepClicks,
  elements: largeDomElements,
}
export function ruleText(rule: Rule, locale: RuleLocale = 'en') {
  const read = ([de, en]: readonly [string, string]) =>
    (locale === 'de' ? de : en).replace(/\{(\w+), number\}/g, (_, name: keyof typeof ruleLimits) =>
      ruleLimits[name].toLocaleString(locale),
    )
  return {
    title: read(ruleMessages[rule]),
    what: read(ruleMessages[`auWhat_${rule}`]),
    why: read(ruleMessages[`auWhy_${rule}`]),
    fix: read(ruleMessages[`fix_${rule}`]),
  }
}
export type RuleText = ReturnType<typeof ruleText>
// One finding on one page as a person reads it, for example as the title of its task.
export function findingTitle(
  { rule, path, status }: { rule: Rule; path: string; status: number | null },
  locale: RuleLocale,
) {
  if (rule !== 'http_error' || status === null) return `${ruleText(rule, locale).title}: ${path}`
  return locale === 'de'
    ? `Seite ${path} nicht erreichbar (${status})`
    : `Page ${path} not reachable (${status})`
}
