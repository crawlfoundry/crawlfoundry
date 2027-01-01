import { z } from 'zod'
import { SearchAiPage } from '../search-ai.ts'
import { hints } from '../behavior.ts'
import { LabMeasurement } from '../audit-performance.ts'
import { RuleLevel } from '../audit-rules.ts'
import { Placement } from '../evidence.ts'
import { IndexMove, IndexStatus } from '../index-monitor.ts'
import { RankFlag } from '../rankings.ts'
import { PageHost, PageRecordSections } from './audit.ts'
import { Key, PageLinksInput, Run, RunInput } from './audit-api.ts'
import { Day, Id, Instant, Period } from './common.ts'
import { PageChrome, PageSection } from './page.ts'

// Everything about one page of the website in one answer (docs/adr/0020-agent-access.md).
const total = z.int().nonnegative()
const number = total.nullable()
const text = z.string()
const decimal = z.number().nullable()
const place = z.int().positive().nullable()
const link = z.strictObject({ path: text, anchor: text.nullable(), placement: Placement })
const links = z.strictObject({ total, items: z.array(link) })

// A section as the audit stored it. null: missing names the reason.
const { shape } = PageRecordSections
const known = <T extends z.ZodType>(section: z.ZodOptional<z.ZodUnion<readonly [T, z.ZodType]>>) =>
  section.unwrap().options[0].nullable()
const lab = LabMeasurement.pick({
  ...{ score: true, ttfb: true, fcp: true, lcp: true, cls: true, tbt: true, requests: true },
  ...{ lcpElement: true, diagnostics: true },
}).extend({ measuredAt: Instant, bytes: total })
export const pageSections = {
  summary: z.strictObject({
    status: number,
    title: text.nullable(),
    indexability: shape.summary.unwrap().shape.indexability,
    errors: total,
    warnings: total,
    notices: total.describe('Informational findings.'),
    linksIn: total,
    linksOut: total,
    // Clicks from the homepage. null: no path of links leads here.
    depth: number,
    authority: decimal,
    discovery: shape.summary.unwrap().shape.discovery,
  }),
  findings: z.strictObject({
    total,
    items: z.array(
      z.strictObject({
        rule: Key,
        title: text,
        severity: RuleLevel,
        count: total.optional(),
        // The page a wrong link stands on and the address it asks for.
        from: text.nullable(),
        requested: text.nullable(),
        excerpt: text.nullable(),
        fix: text,
        since: Instant.nullable(),
        excepted: z.boolean(),
      }),
    ),
  }),
  links_in: links.nullable(),
  links_out: links.nullable(),
  // Google Search of the last 30 days.
  search: z
    .strictObject({
      period: Period,
      clicks: total,
      clicksBefore: number,
      impressions: total,
      impressionsBefore: number,
      // Percent.
      ctr: decimal,
      position: decimal,
      searchAi: SearchAiPage.optional(),
      queriesTotal: total,
      queries: z.array(
        z.strictObject({ query: text, clicks: total, impressions: total, position: decimal }),
      ),
    })
    .nullable(),
  index: z
    .strictObject({
      // null: only a single check is known, see verdict.
      status: IndexStatus.nullable(),
      verdict: text.nullable(),
      checkedAt: Instant.nullable(),
      crawledAt: Instant.nullable(),
      // The address Google chose instead of this one.
      googleCanonical: text.nullable(),
      change: z.strictObject({ kind: IndexMove, was: IndexStatus, at: Instant }).nullable(),
    })
    .nullable(),
  visitors: z
    .strictObject({
      period: Period,
      // What value counts.
      unit: z.enum(['visitors', 'visits', 'views']),
      value: number,
      before: number,
      entries: number,
      exits: number,
      bounceRate: decimal,
      seconds: decimal,
      channels: z.array(z.strictObject({ channel: text, visits: total })),
      conversions: decimal,
      fromAi: number,
    })
    .nullable(),
  behavior: z
    .strictObject({
      views: total,
      // Percent of views that reached each depth of the page.
      reached: z.strictObject({ 25: decimal, 50: decimal, 75: decimal, 100: decimal }),
      clicks: number,
      // Clicks without an effect and repeated angry clicks.
      dead: number,
      rage: number,
      hint: z.enum(hints),
      advice: text.nullable(),
      // How many targets were clicked, the first of them below.
      targets: total,
      clicked: z.array(z.strictObject({ target: text, count: total })),
    })
    .nullable(),
  // Saved keywords whose newest measurement shows this page.
  keywords: z
    .strictObject({
      total,
      period: Period,
      items: z.array(
        z.strictObject({
          id: Id,
          phrase: text,
          position: place,
          // Where the page stood on beforeDay, when the period began. A day without a place: it
          // was not in the results then.
          before: place,
          beforeDay: Day.nullable(),
          volume: number,
          tracked: z.boolean(),
          measuredAt: Instant.nullable(),
        }),
      ),
    })
    .nullable(),
  // Watched keywords that rank with this page. change counts the places won in the same period.
  rankings: z
    .strictObject({
      total: number,
      period: Period,
      items: z.array(
        z.strictObject({
          id: Id,
          phrase: text,
          position: place,
          // Places won (above 0) or lost.
          change: z.int().nullable(),
          volume: number,
          flags: z.array(RankFlag),
          measuredAt: Instant.nullable(),
        }),
      ),
    })
    .nullable(),
  indexing: known(shape.indexing),
  meta: known(shape.meta),
  content: known(shape.content),
  link_checks: known(shape.link_checks),
  external_links: known(shape.external_links),
  resources: known(shape.resources),
  redirects: known(shape.redirects),
  structured_data: known(shape.structured_data),
  technical: known(shape.technical),
  render: known(shape.render),
  devices: known(shape.devices),
  route: known(shape.route),
  performance: z.strictObject({ mobile: lab.nullable(), desktop: lab.nullable() }).nullable(),
  // Real visits of Chrome users, fetched with audit_start, action chrome_speed.
  chrome_speed: PageChrome.nullable(),
  // The same page in earlier audits.
  history: z.array(
    z.strictObject({
      auditId: Id,
      at: Instant,
      // Values that differ from now. null: that audit did not reach the page.
      differs: z.array(Key).nullable(),
      status: number,
      findings: number,
    }),
  ),
}
export const usualSections = [
  ...(['summary', 'findings', 'links_in', 'links_out', 'search', 'index'] as const),
  ...(['visitors', 'behavior', 'keywords', 'rankings'] as const),
] satisfies PageSection[]

const of = {
  auditId: RunInput.shape.auditId,
  sections: z
    .array(PageSection)
    .min(1)
    .optional()
    .describe(
      `Only these parts, then with up to 50 rows each. Without it ${usualSections.join(', ')} with 5 rows each.`,
    ),
  language: z.enum(['de', 'en']).optional().describe('Language of the explanations, en if left out.'),
}
export const PageInput = z.strictObject({
  url: z.string().trim().min(1).max(2048).describe('Address, path or ID of the page.'),
  ...of,
})
export const PageByIdInput = z.strictObject({ pageId: Id, ...of })
export const PageDetail = z.strictObject({
  run: Run.nullable(),
  page: z.strictObject({ id: Id, path: text, host: PageHost }).nullable(),
  sections: z.strictObject(pageSections).partial(),
})
export const PagePartInput = PageLinksInput.pick({ auditId: true, pageId: true })
