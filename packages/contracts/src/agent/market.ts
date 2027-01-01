import { z } from 'zod'
import { ExportFormat } from '../exports.ts'
import { MarketDomain } from '../market-domain.ts'
import type { ProfileModule } from '../domain-profile.ts'
import type { InsightPart } from '../market-insights.ts'
import { Preferences } from '../settings.ts'
import { Day, periodInput, searchTerm } from './common.ts'

// What the views of domains, competitors and backlinks share for programs.
export const text = z.string()
export const count = z.int().min(0)
export const amount = z.number().min(0)
export const share = z.number().min(0).max(1)

export const domainInput = {
  domain: MarketDomain.optional().describe(
    'Any domain with saved data. The website itself if left out.',
  ),
}
export const placeInput = {
  market: Preferences.shape.market
    .optional()
    .describe('With language. The market of the website if left out.'),
  language: Preferences.shape.language.optional(),
}
export const place = { market: text, language: text }
export const search = searchTerm(200).optional()
export const Format = ExportFormat.optional().describe('csv if left out.')

// Names of the saved parts, the same in answers, previews and orders.
export const partOf = {
  ranked: 'keywords',
  paid: 'paid_keywords',
  lostKeywords: 'lost_keywords',
  totals: 'figures',
  history: 'history',
  pages: 'pages',
  rivals: 'rivals',
  gap: 'keyword_gap',
  linkTotals: 'link_figures',
  anchors: 'anchors',
  referrers: 'linking_domains',
  linkPages: 'linked_pages',
  linkHistory: 'link_history',
  linkDays: 'link_days',
  linkChanges: 'link_changes',
  linkGap: 'link_gap',
  links: 'links',
  targetKeywords: 'target_keywords',
  targetPages: 'target_pages',
  targetReferrers: 'target_linking_domains',
  targetLinks: 'target_links',
  lostLinks: 'lost_links',
  bestLinks: 'best_links',
  sourceLinks: 'referrer_links',
} as const satisfies Record<ProfileModule, string>
export const Part = z.enum(Object.values(partOf))
export type Part = z.infer<typeof Part>

// The saved lists behind an answer with their newest day.
export const basisOf = {
  figures: 'figures',
  rankings: 'keywords',
  rivals: 'rivals',
  pages: 'pages',
  links: 'links',
  daily: 'link_days',
  gaps: 'keyword_gap',
} as const satisfies Record<InsightPart, string>
export const Basis = z.array(z.strictObject({ part: z.enum(Object.values(basisOf)), day: Day }))

// Whether both lists behind a comparison hold everything. An excerpt proves no gain or loss.
export const Proof = z
  .enum(['proven', 'no_earlier', 'earlier_partial', 'later_partial'])
  .describe('Anything but proven: new and lost cannot be told.')
// Between which saved lists something came and went.
export const betweenLists = {
  ...periodInput,
  period: periodInput.period.describe(
    'Compares the lists at its start and end. Without a period the last two complete ones.',
  ),
}
export const Stand = z.strictObject({ day: Day, rows: count, whole: z.boolean() })
export const Compared = z.strictObject({ domain: text, day: Day, whole: z.boolean() })
