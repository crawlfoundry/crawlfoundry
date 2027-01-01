import { UrlId, type WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  CareQuery,
  ContentDecided,
  ContentDecision,
  ContentOverlaps,
  ContentPageDetail,
  ContentPages,
  ContentPagesQuery,
  ContentState,
  OverlapsQuery,
  PageRef,
  type CareAction,
  type CareReason,
  type ContentBasis,
  type ContentGap,
  type ContentKind,
  type ContentPage,
  type TextCheck,
} from '@crawlfoundry/contracts/agent/content'
import type { SearchValue } from '@crawlfoundry/contracts/analytics'
import {
  assessPage,
  comparableClicks,
  contentKind,
  queryShare,
  recommendation,
  searchCoverage,
  searchDrop,
  searchIndex,
  structureChecks,
  type PageSearch,
  type QueryMatch,
  type ReadPage,
} from '@crawlfoundry/contracts/content-signals'
import { ruleLevel, type Rule } from '@crawlfoundry/contracts/evidence'
import type { GoogleReport } from '@crawlfoundry/contracts/monitoring'
import {
  auditInsights,
  content,
  evidence,
  modules,
  sources,
  StorageError,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { z } from 'zod'
import { digest, Fault } from './access.ts'
import { moduleCommand, moduleQuery } from './modules.ts'

// The inventory of the own website for people and agents. The assessment is the one the
// app shows (contracts/content-signals), computed here over the newest audit. Texts of
// pages, queries and anchors come from outside and stay data.

export type Page = ReadPage & {
  readingKey?: string | undefined
  ignoredCare?: string[] | undefined
  blockedCare?: string[] | undefined
  ordinal: number
  url: string
  outgoing: number
  description: string | null
}
export type Inventory = {
  basis: ContentBasis
  // The address the paths belong to, for example https://garten.example.
  origin: string
  ruleVersion: number | null
  pages: Page[]
  byPath: Map<string, Page>
  report: GoogleReport | null
  // Equal periods and complete rows, so a change is a change.
  compare: boolean
  search: ReturnType<typeof searchIndex>
  // Links between pages are stored for the newest audits only.
  linked: boolean
}

// A part that belongs to another area may be closed for this website, this person or this
// connection. The rest still answers.
const areaOf = {
  agents: 'actions',
  content: 'content',
  googleSearch: 'search_console',
  keywords: 'keywords',
  knowledge: 'knowledge',
  reports: 'reports',
  visibility: 'ai_visibility',
} as const
export async function optional<T>(
  tx: Tx,
  s: Scope,
  feature: keyof typeof areaOf,
  read: (tx: Tx) => Promise<T>,
) {
  try {
    return await tx.transaction((part) =>
      content.inArea(part, s, areaOf[feature], async (inner) => {
        await modules.ensure(inner, s, feature)
        return read(inner)
      }),
    )
  } catch (error) {
    if (error instanceof StorageError && error.code === 'forbidden') return undefined
    throw error
  }
}

// A saved report older than this may no longer explain a change (as in the app).
const freshMs = 24 * 60 * 60 * 1000
type SearchData =
  { report: GoogleReport; fetchedAt: number; stale: boolean } | { reason: ContentGap['reason'] }
async function searchData(tx: Tx, s: Scope): Promise<SearchData> {
  const read = await optional(tx, s, 'googleSearch', (part) => sources.status(part, s, 'googleSearch'))
  if (!read) return { reason: 'no_right' }
  return searchSnapshot(read.value)
}

export function searchSnapshot(source: Awaited<ReturnType<typeof sources.status>>): SearchData {
  if (source?.provider !== 'gsc') return { reason: 'not_connected' }
  const { snapshot, fetchedAt, createdAt, restored, failure } = source
  if (snapshot?.kind !== 'search' || restored || !fetchedAt || fetchedAt < createdAt)
    return { reason: 'not_measured' }
  return { report: snapshot, fetchedAt, stale: !!failure || fetchedAt < Date.now() - freshMs }
}

export function inventoryPages(
  rows: content.AuditedPage[],
  metrics: Awaited<ReturnType<typeof auditInsights.linkMetrics>> | null,
  home: string,
) {
  const graph = new Map(
    metrics && metrics.state === 'stored'
      ? metrics.rows.map(([ordinal, depth, linking]) => [ordinal, { depth, sources: linking }])
      : [],
  )
  return rows.map(({ host, path, facts, ...row }): Page => ({
    ...row,
    path: host ? `//${host}${path}` : path,
    url: (host ? 'https://' + host : home) + path,
    facts,
    description: facts?.description ?? null,
    graph: graph.get(row.ordinal) ?? null,
  }))
}

export async function inventory(tx: Tx, s: Scope): Promise<Inventory> {
  const missing: ContentGap[] = []
  const run = await content.inventoryRun(tx, s)
  const summary = run?.summary
  if (!summary) missing.push({ part: 'audit', reason: 'not_measured' })
  else if (!run.available) missing.push({ part: 'pages', reason: 'expired' })
  const { rows, metrics } = await content.asRead(tx, async (part) => {
    const rows = run?.available ? await content.pages(part, s, run.summary.auditId) : []
    return {
      rows,
      metrics:
        rows.length && run && (await auditInsights.linkMetrics(part, s, run.summary.auditId, null)),
    }
  })
  const linked = run?.retention === 'full'
  if (rows.length && !linked) missing.push({ part: 'links', reason: 'expired' })
  // Example pages have no visitors.
  const found: SearchData =
    summary?.source === 'sample' ? { reason: 'not_measured' } : await searchData(tx, s)
  if ('reason' in found) missing.push({ part: 'search', reason: found.reason })
  const report = 'report' in found ? found.report : null
  const stale = 'report' in found && found.stale
  const origin = (await evidence.origin(tx, s)).origin
  const home = origin ?? 'https://' + s.domain
  const pages = inventoryPages(rows, metrics || undefined, home)
  return {
    basis: {
      workspaceId: s.site,
      audit: summary
        ? {
            auditId: summary.auditId,
            checkedAt: summary.checkedAt,
            pages: summary.pagesChecked,
            complete: summary.coverage === 'complete',
          }
        : null,
      search:
        'report' in found
          ? { period: found.report.current.period, fetchedAt: found.fetchedAt, stale }
          : null,
      missing,
    },
    origin: home,
    ruleVersion: run?.ruleVersion ?? null,
    pages,
    byPath: new Map(pages.map((page) => [page.path, page])),
    report,
    compare: !!report && !stale && comparableClicks(report),
    search: searchIndex(report, s.domain, stale, origin),
    linked,
  }
}

const kinds: Record<ReturnType<typeof contentKind>, ContentKind> = {
  ctURL: 'error',
  ctHome: 'home',
  ctPage: 'page',
  ctArticle: 'article',
  ctProduct: 'product',
  ctCategory: 'category',
  ctService: 'service',
  ctFAQ: 'faq',
  ctGuide: 'guide',
  ctContact: 'contact',
  ctAbout: 'about',
  ctTool: 'tool',
}
type Advice = ReturnType<typeof recommendation>
const actions: Record<Advice['action'], CareAction> = {
  ctRefresh: 'refresh',
  ctMerge: 'merge',
  ctRedirect: 'redirect',
  ctRemove: 'remove',
  ctLeave: 'leave',
}
const reasons: Record<Exclude<Advice['reason'], Rule>, CareReason> = {
  ctGone: 'gone_but_linked',
  ctMissingTarget: 'missing_with_clicks',
  ctOverlapReview: 'shared_queries',
  ctCompareHint: 'fewer_clicks',
  ctPositionDown: 'lower_position',
  ctShorten: 'long_sentences',
  ctSplit: 'long_paragraphs',
  ctHeadings: 'no_subheadings',
  ctIsolated: 'no_internal_links',
  ctSeason: 'seasonal',
  ctNoChanges: 'nothing_found',
}
const isHint = (reason: Advice['reason']): reason is keyof typeof reasons => reason in reasons
const level = { high: 0, medium: 1, low: 2 }

function urgency({ action, reason }: Advice, search: PageSearch) {
  if (action === 'ctLeave') return null
  if (action === 'ctRedirect' || action === 'ctRemove') return 'high'
  if (!isHint(reason)) {
    if (ruleLevel(reason) === 'error') return 'high'
    return search.row?.clicks ? 'medium' : 'low'
  }
  const drop = searchDrop(search)
  return action === 'ctMerge' || drop.clicks || drop.position ? 'medium' : 'low'
}
// What the page lost in search, whatever is the first thing to do about it.
function lost(search: PageSearch): ('fewer_clicks' | 'lower_position')[] {
  const drop = searchDrop(search)
  return [
    ...(drop.clicks ? (['fewer_clicks'] as const) : []),
    ...(drop.position ? (['lower_position'] as const) : []),
  ]
}
const value = ({ clicks, impressions, position }: SearchValue) => ({ clicks, impressions, position })
const today = () => new Date().toISOString().slice(0, 10)

type Decisions = Map<string, content.Decision>
export async function decided(tx: Tx, s: Scope, kind: 'page' | 'link'): Promise<Decisions> {
  const rows = await content.decisions(tx, s, kind)
  return new Map(rows.map((row) => [row.source + ' ' + row.target, row]))
}
// The decision about a page while it counts.
export const activeDecision = (until: string | null) => !until || until >= today()
function decisionOn(page: Page, decisions: Decisions) {
  const decision = decisions.get(page.path + ' ')
  return decision && activeDecision(decision.until) ? decision : undefined
}
export const isLeft = (page: Page, decisions: Decisions) =>
  decisionOn(page, decisions)?.decision === 'leave'
export const contentKey = (reading: string | undefined, rule: string) =>
  digest(JSON.stringify(['content', 1, reading, rule]))

export const blockedImprovement = (page: Page) =>
  page.blockedCare?.some((action) => ['improve', 'recover', 'earnLinks'].includes(action)) ?? false

export function describe(
  site: Pick<Inventory, 'search'>,
  page: Page,
  decisions: Decisions,
  includeIgnored = false,
): ContentPage {
  const search = site.search.values(page.path)
  const advice = recommendation(page, search)
  const reason = isHint(advice.reason) ? reasons[advice.reason] : advice.reason
  const { row, previous } = search
  const decision = decisionOn(page, decisions)
  const blocked = page.blockedCare ?? []
  const ignored =
    blocked.includes(reason) ||
    (advice.action === 'ctRedirect' && blocked.includes('redirect')) ||
    (['lower_position', 'fewer_clicks', 'shared_queries'].includes(reason) &&
      blockedImprovement(page)) ||
    (!includeIgnored && page.ignoredCare?.includes(contentKey(page.readingKey, reason)))
  const facts = page.facts
  const canonical = facts?.technical?.canonical
  return {
    pageId: page.urlId,
    url: page.url,
    title: facts?.title ?? null,
    path: page.path,
    kind: kinds[contentKind(page)],
    status: page.status,
    indexable:
      facts &&
      (page.status === null || (page.status >= 200 && page.status < 300)) &&
      !facts.noindex &&
      (!canonical || canonical === 'none' || canonical === 'self'),
    words: facts?.content?.words ?? null,
    incoming: page.incoming,
    outgoing: page.outgoing,
    findings: page.issues,
    search: row
      ? {
          ...value(row),
          previous: previous ? value(previous) : null,
          trend: previous
            ? row.clicks > previous.clicks
              ? 'up'
              : row.clicks < previous.clicks
                ? 'down'
                : 'same'
            : null,
        }
      : null,
    care: {
      action: actions[advice.action],
      reason,
      also: lost(search).filter((name) => name !== reason),
      urgency: ignored ? null : urgency(advice, search),
    },
    decision: decision
      ? {
          reason: decision.reason,
          until: decision.until,
          at: decision.decidedAt,
          by: decision.decidedBy,
        }
      : null,
  }
}

const change = ({ search }: ContentPage) =>
  search?.previous ? search.clicks - search.previous.clicks : null
const sorts = {
  clicks: ({ search }: ContentPage) => search?.clicks ?? null,
  change,
  findings: ({ findings }: ContentPage) => findings.length,
  incoming: ({ incoming }: ContentPage) => incoming,
}
const matches: Record<
  NonNullable<ContentPagesQuery['state']>,
  (page: ContentPage, facts: Page['facts']) => boolean
> = {
  ok: (page) => (page.status === null || page.status < 400) && !page.findings.length,
  findings: (page) => page.findings.length > 0,
  errors: (page) => page.status !== null && page.status >= 400,
  noindex: (_, facts) => facts?.noindex === true,
}
const windowed = <T>(rows: T[], { limit, offset }: { limit: number; offset: number }) => ({
  total: rows.length,
  items: rows.slice(offset, offset + limit),
})

export function contentPages(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: ContentPagesQuery,
) {
  const query = ContentPagesQuery.parse(input)
  return moduleQuery('content', db, actor, workspace, ContentPages, async (tx, s) => {
    const site = await inventory(tx, s)
    const decisions = await decided(tx, s, 'page')
    const term = query.search?.toLocaleLowerCase('en')
    const rows = site.pages.flatMap((page) => {
      if (query.folder && !page.path.startsWith(query.folder)) return []
      if (term && !`${page.url} ${page.facts?.title ?? ''}`.toLocaleLowerCase('en').includes(term))
        return []
      const row = describe(site, page, decisions)
      return (!query.kind || row.kind === query.kind) &&
        (!query.state || matches[query.state](row, page.facts)) &&
        (!query.trend || row.search?.trend === query.trend)
        ? [row]
        : []
    })
    const [, down, name] = /^(-?)(.+)$/.exec(query.sort)!
    const read = name === 'path' ? undefined : sorts[name as keyof typeof sorts]
    // Pages without a reading come last in both directions.
    rows.sort((a, b) => {
      const [x, y] = [read?.(a) ?? null, read?.(b) ?? null]
      const order =
        x === null || y === null ? Number(x === null) - Number(y === null) : down ? y - x : x - y
      return order || a.path.localeCompare(b.path)
    })
    return { ...site.basis, ...windowed(rows, query) }
  })
}

export function needsCare({ care, decision }: Pick<ContentPage, 'care' | 'decision'>) {
  return care.urgency !== null && !decision
}

// The care work of the whole website in a few figures.
export function contentState(db: Database, actor: Principal, workspace: WorkspaceId) {
  return moduleQuery('content', db, actor, workspace, ContentState, async (tx, s) => {
    const site = await inventory(tx, s)
    const decisions = await decided(tx, s, 'page')
    const rows = site.pages.map((page) => describe(site, page, decisions))
    const waiting = rows.filter(needsCare)
    return {
      ...site.basis,
      care: waiting.length,
      urgent: waiting.filter(({ care }) => care.urgency === 'high').length,
      losing: site.compare ? rows.filter(({ search }) => search?.trend === 'down').length : null,
    }
  })
}
// IDs of pages named by address, path or ID. All of them or none.
export function pageIds(db: Database, actor: Principal, workspace: WorkspaceId, names: string[]) {
  return moduleQuery('content', db, actor, workspace, z.array(UrlId), async (tx, s) => {
    const site = await inventory(tx, s)
    const found = names.map((name) => namedPage(site, name)?.urlId)
    return found.every((id) => id !== undefined) ? found : undefined
  })
}

export function careList(db: Database, actor: Principal, workspace: WorkspaceId, input: CareQuery) {
  const query = CareQuery.parse(input)
  return moduleQuery('content', db, actor, workspace, ContentPages, async (tx, s) => {
    const site = await inventory(tx, s)
    const decisions = await decided(tx, s, 'page')
    const rows = site.pages
      .filter((page) => !query.folder || page.path.startsWith(query.folder))
      .map((page) => describe(site, page, decisions))
      .filter(
        ({ care, search, decision }) =>
          care.urgency !== null &&
          (!query.action || care.action === query.action) &&
          (search?.clicks ?? 0) >= query.minClicks &&
          (query.decided || !decision),
      )
    const lost = (page: ContentPage) => Math.min(0, change(page) ?? 0)
    rows.sort(
      (a, b) =>
        level[a.care.urgency ?? 'low'] - level[b.care.urgency ?? 'low'] ||
        lost(a) - lost(b) ||
        (b.search?.clicks ?? 0) - (a.search?.clicks ?? 0) ||
        (b.search?.impressions ?? 0) - (a.search?.impressions ?? 0) ||
        a.path.localeCompare(b.path),
    )
    return { ...site.basis, ...windowed(rows, query) }
  })
}

// The path of an address on this website, as the audit stores it.
export function pagePath(site: Pick<Inventory, 'origin'>, raw: string) {
  const url = URL.parse(raw.trim(), site.origin)
  if (!url || !/^https?:$/.test(url.protocol))
    throw new Fault('invalid_request', { fields: [{ path: 'url', issue: 'invalid_value' }] })
  const twin = (host: string) => host.replace(/^www\./, '')
  return twin(url.host) === twin(new URL(site.origin).host)
    ? url.pathname
    : `//${url.host}${url.pathname}`
}
export function findPage(site: Inventory, ref: PageRef) {
  return 'pageId' in ref
    ? site.pages.find(({ urlId }) => urlId === ref.pageId)
    : site.byPath.get(pagePath(site, ref.url))
}

// A page by address, path or ID.
export function namedPage(site: Inventory, name: string) {
  const id = UrlId.safeParse(name)
  return findPage(site, id.success ? { pageId: id.data } : { url: name })
}

const readingNames = {
  ctSentence: { check: 'sentences', limit: 22 },
  ctParagraph: { check: 'paragraphs', limit: 120 },
  ctSubheadings: { check: 'subheadings', limit: 1 },
} as const
export function pageChecks(page: Pick<Page, 'issues' | 'facts'>, version: number | null): TextCheck[] {
  const technical = assessPage(
    page.issues.map((rule) => ({ rule })),
    version,
  )
  return [
    ...(technical.checks ?? []).map((check) => ({ ...check, value: null, limit: null })),
    ...structureChecks(page.facts?.content).map(({ label, value, pass }) => ({
      ...readingNames[label],
      value: Math.round(value * 10) / 10,
      passed: pass,
    })),
  ]
}
export const brief = ({ urlId, url, facts }: Page) => ({
  pageId: urlId,
  url,
  title: facts?.title ?? null,
})
export const siteUrl = (site: Inventory, path: string) =>
  site.byPath.get(path)?.url ?? site.origin + path

export function contentPage(db: Database, actor: Principal, workspace: WorkspaceId, input: PageRef) {
  const ref = PageRef.parse(input)
  return moduleQuery('content', db, actor, workspace, ContentPageDetail, async (tx, s) => {
    const site = await inventory(tx, s)
    const page = findPage(site, ref)
    if (!page) return undefined
    const audit = site.basis.audit
    const pairs = audit && site.linked ? await content.links(tx, s, audit.auditId, [page.ordinal]) : []
    const byOrdinal = new Map(site.pages.map((row) => [row.ordinal, row]))
    const neighbours = (own: 0 | 1) =>
      pairs
        .flatMap((pair) => (pair[own] === page.ordinal ? (byOrdinal.get(pair[own ? 0 : 1]) ?? []) : []))
        .sort((a, b) => b.incoming - a.incoming || a.path.localeCompare(b.path))
        .slice(0, 50)
        .map(brief)
    const before = site.compare && !!site.report && searchCoverage(site.report, 'queryPage')
    return {
      ...site.basis,
      page: {
        ...describe(site, page, await decided(tx, s, 'page')),
        description: page.description,
        depth: page.graph?.depth ?? null,
        checks: pageChecks(page, site.ruleVersion),
        queries: site.search
          .values(page.path)
          .matches.slice(0, 50)
          .map(({ query, others }) => ({
            query: query.name,
            ...value(query),
            previous: before && query.previous ? value(query.previous) : null,
            others: others.map((path) => siteUrl(site, path)),
          })),
        links: { from: neighbours(1), to: neighbours(0) },
      },
    }
  })
}

export function contentOverlaps(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: OverlapsQuery,
) {
  const query = OverlapsQuery.parse(input)
  return moduleQuery('content', db, actor, workspace, ContentOverlaps, async (tx, s) => {
    const site = await inventory(tx, s)
    const { report } = site
    const shared = new Map<string, QueryMatch>()
    for (const { matches } of site.search.landings())
      for (const match of matches) if (match.others.length) shared.set(match.query.name, match)
    const rows = [...shared.values()]
      .flatMap((match) => {
        const share = report && queryShare(report, match, site.compare)
        if (!share || share.current.total < query.minImpressions) return []
        const { leader, total } = share.current
        const pages = [...match.pairs]
          .flatMap(([path, row]) => (row?.impressions ? [{ path, row }] : []))
          .sort((a, b) => b.row.impressions - a.row.impressions || a.path.localeCompare(b.path))
        return {
          query: match.query.name,
          impressions: total,
          clicks: pages.reduce((sum, { row }) => sum + row.clicks, 0),
          leader: leader && siteUrl(site, leader),
          changed: share.previous && share.changed,
          pages: pages.slice(0, 50).map(({ path, row }) => ({
            pageId: site.byPath.get(path)?.urlId ?? null,
            url: siteUrl(site, path),
            ...value(row),
          })),
        }
      })
      .sort((a, b) => b.impressions - a.impressions || a.query.localeCompare(b.query))
    return { ...site.basis, ...windowed(rows, query) }
  })
}

// Leaves a page alone, marks a link suggestion as done or turns it down. open takes that
// back. Either every ID belongs to this website or nothing changes.
export async function decideContent(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: ContentDecision,
) {
  const { ids, ...change } = ContentDecision.parse(input)
  const until = 'until' in change ? change.until : undefined
  if (until && until < today())
    throw new Fault('invalid_request', { fields: [{ path: 'until', issue: 'past' }] })
  const names = [...new Set<string>(ids)]
  return moduleCommand('content', db, actor, workspace, async (tx, s) => {
    const result = await content.decide(tx, s, {
      ...change,
      until,
      pairs: names.map((id) => id.split('~')),
    })
    if (result !== 'saved') throw new Fault(result)
    const { target, decision } = change
    return ContentDecided.parse({ workspaceId: s.site, target, ids: names, decision })
  })
}
