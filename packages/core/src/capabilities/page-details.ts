import type { z } from 'zod'
import type { LinkInsight } from '@crawlfoundry/contracts/audit-insights'
import type { LabResult } from '@crawlfoundry/contracts/audit-performance'
import { sample } from '@crawlfoundry/contracts/agent/audit-api'
import { instant, type Missing } from '@crawlfoundry/contracts/agent/common'
import type { PageDetails, PageSection } from '@crawlfoundry/contracts/agent/page'
import {
  PageByIdInput,
  PageDetail,
  PageInput,
  PagePartInput,
  usualSections,
} from '@crawlfoundry/contracts/agent/page-api'
import { pageDetails } from '../index.ts'
import { about, findingCount, missingAudit, pageRef, paths, place, runOf, time } from './audit-parts.ts'
import { pageLinks } from './audit-pages.ts'
import { fitted } from './paging.ts'
import { capability, tool, type Answer, type Call } from './registry.ts'

// The first question about any page: what is wrong with it, what it earns and who sees it.
type Sections = z.infer<typeof PageDetail>['sections']
type Found = {
  [K in PageSection]: Exclude<PageDetails['sections'][K], undefined | { missing: unknown }>
}
const usual = 5
const most = 50
const priority = { error: 0, warning: 1, info: 2 }
const round = (value: number | null | undefined) =>
  value === null || value === undefined ? null : Math.round(value * 10) / 10

const linksOf = (found: Found['links_in'], side: 'source' | 'target', rows: number) => ({
  total: found.total,
  items: found.items.slice(0, rows).map((link: LinkInsight) => ({
    path: link[side].path,
    anchor: link.anchor,
    placement: link.placement,
  })),
})
function labOf(result: LabResult | null) {
  if (result?.state !== 'measured') return null
  const { score, ttfb, fcp, lcp, cls, tbt, requests, lcpElement, diagnostics } = result
  return {
    ...{ score, ttfb, fcp, lcp, cls, tbt, requests, lcpElement, diagnostics },
    ...{ measuredAt: instant(result.measuredAt), bytes: result.transfer.total },
  }
}
type Read = {
  [K in keyof Found]?: (found: Found[K], rows: number) => NonNullable<Sections[K]>
}
const read = {
  summary: ({ findings, incoming, outgoing, status, title, ...rest }) => ({
    ...{ status, title, indexability: rest.indexability },
    ...{ errors: findings.error, warnings: findings.warning, notices: findings.notice },
    ...{ linksIn: incoming, linksOut: outgoing },
    ...{ depth: rest.depth, authority: rest.authority, discovery: rest.discovery },
  }),
  findings: (found, rows) => ({
    total: found.length,
    items: found
      .toSorted((a, b) => priority[a.severity] - priority[b.severity])
      .slice(0, rows)
      .map((row) => ({
        ...{ rule: row.rule, title: row.title, severity: row.severity },
        ...findingCount(row.rule, row.count),
        ...{ from: row.from, requested: row.requested, excerpt: row.excerpt, fix: row.fix },
        ...{ since: time(row.since?.checkedAt), excepted: row.excepted },
      })),
  }),
  links_in: (found, rows) => linksOf(found, 'source', rows),
  links_out: (found, rows) => linksOf(found, 'target', rows),
  search: ({ before, queries, ...found }, rows) => ({
    period: found.period,
    ...(found.searchAi && { searchAi: found.searchAi }),
    ...{ clicks: found.clicks, clicksBefore: before?.clicks ?? null },
    ...{ impressions: found.impressions, impressionsBefore: before?.impressions ?? null },
    ...{ ctr: round(found.ctr), position: round(found.position), queriesTotal: queries.total },
    queries: queries.items.slice(0, rows).map(({ query, clicks, impressions, position }) => ({
      ...{ query, clicks, impressions, position: round(position) },
    })),
  }),
  index: ({ watch, inspection }) => ({
    status: watch?.row.status ?? null,
    verdict: inspection?.current.verdict ?? null,
    checkedAt: time(watch?.row.checkedAt ?? inspection?.checkedAt),
    crawledAt: time(watch?.row.crawledAt ?? inspection?.current.crawledAt),
    googleCanonical: watch?.canonical ?? inspection?.current.googleCanonical ?? null,
    change: watch?.row.move ? { ...watch.row.move, at: instant(watch.row.move.at) } : null,
  }),
  visitors: ({ page, entry, exit, values, ...found }, rows) => ({
    ...{ period: found.period, unit: found.unit },
    ...{ value: page?.value ?? null, before: page?.before ?? null },
    ...{ entries: entry?.value ?? null, exits: exit?.value ?? null },
    ...{ bounceRate: round(values?.bounce), seconds: round(values?.duration) },
    channels: (found.channels ?? []).slice(0, rows),
    conversions: found.goals?.events ?? null,
    fromAi: found.ai?.value ?? null,
  }),
  behavior: ({ activity, depth, links }, rows) => {
    const share = (views: number | null) =>
      views === null || !activity.views ? null : round((100 * views) / activity.views)
    return {
      views: activity.views,
      reached: {
        ...{ 25: share(depth[25]), 50: share(depth[50]) },
        ...{ 75: share(depth[75]), 100: share(depth[100]) },
      },
      ...{ clicks: activity.clicks, dead: activity.dead, rage: activity.rage },
      ...{ hint: activity.hint, advice: activity.advice },
      ...{ targets: links.length, clicked: links.slice(0, rows) },
    }
  },
  keywords: ({ total, period, items }, rows) => ({
    ...{ total, period },
    items: items.slice(0, rows).map(({ keywordId, measuredAt, ...row }) => ({
      ...{ id: keywordId, phrase: row.phrase, position: row.position },
      ...{ before: row.previous, beforeDay: row.previousDay },
      ...{ volume: row.volume, tracked: row.tracked, measuredAt: time(measuredAt) },
    })),
  }),
  rankings: ({ items, more, period }, rows) => ({
    ...{ total: more ? null : items.length, period },
    items: items.slice(0, rows).map(({ keywordId, measuredAt, ...row }) => ({
      ...{ id: keywordId, phrase: row.phrase, position: row.position, change: row.change },
      ...{ volume: row.volume, flags: row.flags, measuredAt: time(measuredAt) },
    })),
  }),
  performance: ({ mobile, desktop }) => ({ mobile: labOf(mobile), desktop: labOf(desktop) }),
  history: (found) =>
    found.map(({ run, ...rest }) => ({
      ...{ auditId: run.auditId, at: instant(run.checkedAt), ...rest },
    })),
} satisfies Read

// Values a connection may not see are null and named, never left out without a word.
function gapsOf(name: PageSection, found: PageDetails['sections'][PageSection]): Missing[] {
  if (!found) return []
  if ('missing' in found) return [{ fields: ['sections.' + name], reason: found.missing }]
  if (Array.isArray(found) && found.some((row) => 'since' in row && row.since === null))
    return [{ fields: ['sections.findings.items.since'], reason: 'no_comparison' }]
  if (!('withheld' in found) || !found.withheld.length) return []
  const fields = found.withheld.flatMap((field) =>
    field === 'volume'
      ? [field]
      : [field, ...(name === 'keywords' ? ['before', 'beforeDay'] : ['change']), 'measuredAt'],
  )
  return [{ fields: fields.map((field) => `sections.${name}.items.${field}`), reason: 'not_shared' }]
}

type Entry = [PageSection, PageDetails['sections'][PageSection]]
type Wanted = Omit<z.infer<typeof PageInput>, 'url'>
async function detail(
  call: Call,
  page: string,
  { auditId, sections, language }: Wanted,
): Promise<Answer<z.infer<typeof PageDetail>>> {
  const { db, actor, site } = call
  const missingRun = await missingAudit(call, auditId)
  if (missingRun) return { data: { run: null, page: null, sections: {} }, missing: missingRun }
  const found = await pageDetails(
    ...([db, actor, site.id] as const),
    {
      ...{ audit: auditId, ...place(page), locale: language },
      include: [...new Set(sections ?? usualSections)],
    },
    (area) => call.as(area, 'read'),
  )
  const entries = Object.entries(found.sections) as Entry[]
  const missing = entries.flatMap(([name, value]) => gapsOf(name, value))
  const parts = (rows: number): Record<string, unknown> =>
    Object.fromEntries(
      entries.map(([name, value]) => {
        const absent = !!value && 'missing' in value
        const slim = (read as Partial<Record<PageSection, (found: unknown, rows: number) => unknown>>)[
          name
        ]
        return [name, absent ? null : slim ? slim(value, rows) : value]
      }),
    )
  return {
    data: fitted(call.channel, sections ? 'most' : 'usual', sections ? most : usual, (rows) => ({
      ...{ run: runOf(found.run), page: pageRef(found.page), sections: parts(rows) },
    })),
    ...about(found.run),
    source: 'mixed',
    missing,
    link: paths.auditPage(found.run.number, found.page.urlId),
  }
}
const foreign = [
  ...['from', 'requested', 'excerpt'].map((name) => 'sections.findings.items.' + name),
  ...['page.path', 'sections.summary.title', 'sections.links_in'],
  ...['sections.links_out', 'sections.search.queries', 'sections.index', 'sections.visitors.channels'],
  ...['sections.behavior.clicked', 'sections.keywords', 'sections.rankings', 'sections.indexing'],
  ...['sections.meta', 'sections.link_checks', 'sections.external_links'],
  ...['sections.resources', 'sections.redirects', 'sections.technical'],
  ...['sections.render', 'sections.devices', 'sections.route', 'sections.performance'],
]
const texts = {
  title: { de: 'Alles zu einer Seite', en: 'Everything about one page' },
  text: {
    de: 'Eine Seite mit Befunden, Links, Suchanfragen, Index, Besuchen, Verhalten, Keywords und Rankings.',
    en: 'One page with findings, links, search queries, index state, visits, behaviour, keywords and rankings.',
  },
}
const byAddress = capability({
  id: 'audit.page',
  own: ['strategist', 'watcher', 'technical_maker', 'reviewer'],
  right: 'read',
  ...texts,
  input: PageInput,
  output: PageDetail,
  rest: { method: 'GET', path: '/audits/{auditId}/pages/by-url' },
  untrusted: foreign,
  example: { auditId: sample.audit, url: '/werkzeug' },
  run: (call, { url, ...wanted }) => detail(call, url, wanted),
})
const byId = capability({
  id: 'audit.page_by_id',
  own: ['strategist', 'watcher', 'technical_maker', 'reviewer'],
  right: 'read',
  ...texts,
  input: PageByIdInput,
  output: PageDetail,
  rest: { method: 'GET', path: '/audits/{auditId}/pages/{pageId}' },
  untrusted: foreign,
  example: { auditId: sample.audit, pageId: sample.page, sections: ['summary', 'meta'] },
  run: (call, { pageId, ...wanted }) => detail(call, pageId, wanted),
})
const part = (section: 'resources' | 'history', title: { de: string; en: string }, text: typeof title) =>
  capability({
    id: `audit.page_${section}`,
    own: ['strategist', 'watcher', 'technical_maker', 'reviewer'],
    right: 'read',
    title,
    text,
    input: PagePartInput,
    output: PageDetail,
    rest: { method: 'GET', path: `/audits/{auditId}/pages/{pageId}/${section}` },
    untrusted: foreign,
    example: { auditId: sample.audit, pageId: sample.page },
    run: (call, { auditId, pageId }) => detail(call, pageId, { auditId, sections: [section] }),
  })
const resources = part(
  'resources',
  { de: 'Dateien einer Seite', en: 'Files of one page' },
  {
    de: 'Bilder, Skripte und Stylesheets der Seite.',
    en: 'Images, scripts and stylesheets of the page.',
  },
)
const history = part(
  'history',
  { de: 'Verlauf einer Seite', en: 'History of one page' },
  { de: 'Dieselbe Seite in früheren Audits.', en: 'The same page in earlier audits.' },
)
export const pageDetailsTool = tool(
  {
    name: 'page_details',
    title: texts.title,
    text: {
      de: 'Beantwortet in einem Aufruf, was über eine Seite bekannt ist: technische Befunde mit Behebung, interne Links, Klicks und Suchanfragen, Google-Index, Besuche, Verhalten, Keywords und Rankings. Nimm es zuerst, wenn es um eine einzelne Seite geht. sections lädt einen Teil ausführlich nach. Kostet nichts.',
      en: 'Answers in one call what is known about a page: technical findings with their fix, internal links, clicks and search queries, Google index, visits, behaviour, keywords and rankings. Use it first for any question about a single page. sections loads one part in full. Costs nothing.',
    },
  },
  byAddress,
)
export const pageRest = [byId, pageLinks, resources, history]
