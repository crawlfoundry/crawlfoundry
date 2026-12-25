import { randomBytes, randomUUID } from 'node:crypto'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  overlappingQueries,
  searchComparison,
  searchCoverage,
  searchLoss,
} from '@crawlfoundry/contracts/content-signals'
import {
  SearchRowPage,
  SearchRowQuery,
  SearchRowSyncRequest,
  SearchRowSyncResult,
  searchSummary,
  positionBand,
  type SearchRowBandCounts,
  type SearchRowDimension,
  type SearchRowItem,
  type SearchRowSpan,
  type Window,
} from '@crawlfoundry/contracts/analytics'
import {
  GoogleProvider,
  GoogleRequest,
  OAuthStart,
  AccountList,
  InspectionResult,
  SitemapResult,
  type Inspection,
  HistoryRequest,
  InspectionHistory,
  publicInspectionPage,
  type IndexObservation,
  Inspect,
  Forget,
  GoogleChange,
} from '@crawlfoundry/contracts/google'
import type { GoogleReport, SearchResult } from '@crawlfoundry/contracts/monitoring'
import {
  google,
  indexMonitor,
  settings,
  sources,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault, digest } from './access.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import {
  manage,
  seal,
  openSealed,
  sourceFeature,
  problem,
  ProviderError,
  type BackgroundTicket,
} from './sources.ts'
import { googleAuth } from './providers/google-auth.ts'
import type { ProviderOptions } from './providers/providers.ts'
import { transportFor } from './providers/provider-http.ts'
import { searchConsole, searchRowWindows } from './providers/search-console.ts'

export type SearchRowRecord = {
  key: string
  page?: string
  clicks: number
  impressions: number
  position: number | null
}

export type SearchRowStore = {
  readonly supported: boolean
  beginSync: (
    tx: Tx,
    s: Scope,
    input: { sourceId: string; span: SearchRowSpan; period: Window; previous: Window | null },
  ) => Promise<'quota' | { runId: string; lease: string; stamp: string } | null>
  continueSync: (
    tx: Tx,
    s: Scope,
    input: { runId: string; lease: string; stamp: string },
  ) => Promise<boolean>
  writeBatch: (
    tx: Tx,
    s: Scope,
    input: {
      runId: string
      lease: string
      stamp: string
      dimension: SearchRowDimension
      rows: SearchRowRecord[]
    },
  ) => Promise<number>
  mergePrevious: (
    tx: Tx,
    s: Scope,
    input: {
      runId: string
      lease: string
      stamp: string
      dimension: SearchRowDimension
      rows: SearchRowRecord[]
    },
  ) => Promise<number>
  commitSync: (
    tx: Tx,
    s: Scope,
    input: {
      runId: string
      lease: string
      stamp: string
      limited: SearchRowDimension[]
      unavailable: ('query' | 'page' | 'queryPage' | 'previous')[]
      hasPrevious: boolean
    },
  ) => Promise<SearchRowSyncResult | null>
  abortSync: (tx: Tx, s: Scope, input: { runId: string; lease: string }) => Promise<boolean>
  list: (tx: Tx, s: Scope, rawQuery: SearchRowQuery) => Promise<SearchRowPage | null>
}

const zeroCounts = (): SearchRowBandCounts => ({
  all: 0,
  top: 0,
  first: 0,
  second: 0,
  beyond: 0,
  unranked: 0,
})

function emptySearchRowPage(site: WorkspaceId, query: SearchRowQuery): SearchRowPage {
  return {
    workspaceId: site,
    source: 'none',
    fetchedAt: null,
    period: null,
    previousPeriod: null,
    dimension: query.dimension,
    page: query.page ?? 1,
    pageSize: query.pageSize ?? 50,
    total: 0,
    unfilteredTotal: 0,
    counts: zeroCounts(),
    hasComparison: false,
    hasOverlap: false,
    limited: false,
    unavailable: false,
    availableDimensions: ['query', 'page', 'queryPage'],
    items: [],
  }
}

function pctChange(now: number, prev: number) {
  if (now === prev) return 0
  return prev === 0 ? null : ((now - prev) / prev) * 100
}

function paginateSnapshot(
  site: WorkspaceId,
  report: GoogleReport,
  fetchedAt: number | null,
  query: SearchRowQuery,
): SearchRowPage {
  const dim = query.dimension
  const queryDimension = dim === 'query' || dim === 'queryPage'
  const hasComparison = searchComparison(report) && searchCoverage(report, dim)
  const overlap = overlappingQueries(report)
  const unavailableDims = new Set(report.unavailable ?? [])
  const limitedDims = new Set(report.limited ?? [])
  const rawList: readonly (SearchResult & { page?: string })[] =
    dim === 'queryPage' ? (report.queryPages ?? []) : (report.groups[dim] ?? [])
  const needle = query.search?.trim().toLowerCase() ?? ''
  const focus = query.focus ?? 'all'
  const bandFilter = query.band ?? 'all'
  const sortCol = query.sort ?? 'clicks'
  const sortDir = query.direction ?? 'desc'
  const pageNum = query.page ?? 1
  const pageSize = query.pageSize ?? 50
  const counts = zeroCounts()
  const filtered: SearchRowItem[] = []

  function label(row: SearchResult & { page?: string }) {
    const pairPage = row.page
    if (dim === 'queryPage' && query.pivot) {
      const target = query.pivot.field === 'query' ? row.name : pairPage
      if (target !== query.pivot.value) return undefined
    }
    const displayName =
      dim === 'queryPage' && query.pivot?.field === 'query' && pairPage ? pairPage : row.name
    if (needle) {
      const matched =
        dim === 'queryPage' && !query.pivot
          ? row.name.toLowerCase().includes(needle) ||
            (pairPage?.toLowerCase().includes(needle) ?? false)
          : displayName.toLowerCase().includes(needle)
      if (!matched) return undefined
    }
    return displayName
  }

  type Metrics = Pick<SearchRowItem, 'position' | 'impressions' | 'clicks' | 'ctr' | 'previous'>
  function matchesFocus(row: Metrics, isOverlap: boolean) {
    const { position, impressions, clicks, ctr, previous } = row
    if (focus === 'near' && (position === null || position < 8 || position > 20)) return false
    if (
      focus === 'lowCtr' &&
      (position === null || position > 10 || impressions < 20 || ctr === null || ctr >= 1)
    )
      return false
    if (focus === 'growth' && (!previous || clicks <= previous.clicks)) return false
    if (focus === 'decline' && !searchLoss(row, previous).declining) return false
    if (focus === 'overlap' && !isOverlap) return false
    return true
  }

  for (const row of rawList) {
    const displayName = label(row)
    if (displayName === undefined) continue
    const pairPage = row.page
    const keyQuery = queryDimension ? row.name : undefined
    const keyPage = dim === 'page' ? row.name : pairPage
    const { clicks, impressions, position } = searchSummary([row])
    const ctr = impressions > 0 ? (100 * clicks) / impressions : null
    const previous = hasComparison && row.previous ? row.previous : null
    const isOverlap = queryDimension && impressions > 0 && overlap.has(row.name)
    const metrics = { clicks, impressions, ctr, position, previous }
    if (!matchesFocus(metrics, isOverlap)) continue
    const band = positionBand(position)
    counts[band]++
    counts.all++
    if (bandFilter !== 'all' && bandFilter !== band) continue
    const positionChange =
      previous && position !== null && previous.position !== null ? previous.position - position : null
    filtered.push({
      id: dim === 'queryPage' ? JSON.stringify([row.name, pairPage]) : row.name,
      name: displayName,
      ...(keyQuery !== undefined ? { query: keyQuery } : {}),
      ...(keyPage !== undefined ? { page: keyPage } : {}),
      ...metrics,
      clicksChange: previous ? pctChange(clicks, previous.clicks) : null,
      impressionsChange: previous ? pctChange(impressions, previous.impressions) : null,
      positionChange,
      ...(isOverlap ? { overlap: true } : {}),
    })
  }

  filtered.sort((a, b) => {
    const x = a[sortCol]
    const y = b[sortCol]
    // Missing values sort last in both directions. All ties use the same fallback.
    if (x == null || y == null) {
      if (x != null || y != null) return Number(x == null) - Number(y == null)
    } else {
      const cmp =
        typeof x === 'string' && typeof y === 'string' ? x.localeCompare(y) : Number(x) - Number(y)
      if (cmp !== 0) return sortDir === 'desc' ? -cmp : cmp
    }
    return (
      b.clicks - a.clicks ||
      b.impressions - a.impressions ||
      (a.query ?? a.name).localeCompare(b.query ?? b.name) ||
      (a.page ?? '').localeCompare(b.page ?? '')
    )
  })

  const offset = (pageNum - 1) * pageSize
  return SearchRowPage.parse({
    workspaceId: site,
    source: 'snapshot',
    fetchedAt,
    period: report.current.period,
    previousPeriod: hasComparison && report.previous ? report.previous.period : null,
    dimension: dim,
    page: pageNum,
    pageSize,
    total: counts[bandFilter],
    unfilteredTotal: rawList.length,
    counts,
    hasComparison,
    hasOverlap: queryDimension && overlap.size > 0,
    limited: limitedDims.has(dim),
    unavailable: unavailableDims.has(dim),
    availableDimensions: (['query', 'page', 'queryPage'] as const).filter(
      (d) =>
        !unavailableDims.has(d) &&
        (d === 'queryPage' ? report.queryPages !== undefined : report.groups[d] !== undefined),
    ),
    items: filtered.slice(offset, offset + pageSize),
  })
}

// Store the status codes and validated canonical URLs only. Coverage text,
// referring pages, sitemap URLs and the original response stay transient.
function observation(row: Inspection): IndexObservation {
  const code = (value: string | null, allowed: string[]) =>
    value && allowed.includes(value) ? value : null
  return {
    verdict: code(row.verdict, ['PASS', 'NEUTRAL', 'FAIL']),
    indexing: code(row.indexing, [
      'INDEXING_ALLOWED',
      'BLOCKED_BY_META_TAG',
      'BLOCKED_BY_HTTP_HEADER',
      'BLOCKED_BY_ROBOTS_TXT',
    ]),
    robots: code(row.robots, ['ALLOWED', 'DISALLOWED']),
    fetch: code(row.fetch, [
      'SUCCESSFUL',
      'SOFT_404',
      'NOT_FOUND',
      'ACCESS_DENIED',
      'SERVER_ERROR',
      'REDIRECT_ERROR',
      'ACCESS_FORBIDDEN',
      'BLOCKED_4XX',
      'INTERNAL_CRAWL_ERROR',
      'INVALID_URL',
    ]),
    userCanonical: row.userCanonical,
    googleCanonical: row.googleCanonical,
    crawledAt: row.crawledAt,
  }
}
export function googleAccounts(
  db: Database,
  origin: string,
  key: Buffer,
  options: ProviderOptions,
  searchRows?: SearchRowStore,
) {
  const config = options.external ? options.google : undefined
  const local = new URL(origin).hostname === '127.0.0.1' ? options.localGoogle : undefined
  const callback = local?.callback ?? origin + '/api/v1/google/callback'
  const network = (authorize?: () => Promise<boolean>) => transportFor(authorize)(options.externalSend)
  const auth = config ? googleAuth(config, key, callback, network) : null
  const context = (org: string, account: string, provider: GoogleProvider) =>
    Buffer.from(JSON.stringify(['google', org, account, provider, config?.clientId]))
  function list(actor: Principal, site: WorkspaceId, raw: GoogleProvider) {
    const provider = GoogleProvider.parse(raw)
    return moduleQuery(sourceFeature(provider), db, actor, site, AccountList, async (tx, s) => {
      const { operator, owner, canManage } = await settings.preferences(tx, s)
      if (!canManage) throw new Fault('forbidden')
      return {
        workspaceId: site,
        organizationId: s.org,
        provider,
        operator,
        owner,
        callback,
        configured: !!auth,
        testing: !!config?.testing,
        accounts: await google.list(tx, s, provider),
      }
    })
  }
  async function begin(actor: Principal, site: WorkspaceId, raw: GoogleRequest) {
    const input = GoogleRequest.parse(raw)
    if (!auth) throw new Fault('unavailable')
    const state = randomBytes(32).toString('base64url')
    await moduleCommand(sourceFeature(input.provider), db, actor, site, async (tx, s) => {
      await manage(tx, s)
      await google.begin(tx, s, input, digest(state))
    })
    if (local)
      await local.prepare(state).catch(() => {
        throw new Fault('unavailable')
      })
    return OAuthStart.parse({ url: auth.start(input.provider, state) })
  }
  async function finish(actor: Principal, state: string, code: string | null) {
    if (!auth || actor.kind !== 'session' || !/^[a-zA-Z0-9_-]{43}$/.test(state))
      throw new Fault('forbidden')
    // Burn the state before leaving the installation, including cancellations.
    const pending = await db.write(actor, (tx) => google.finish(tx, digest(state)))
    if (!pending) throw new Fault('forbidden')
    const { site, org, stamp, provider, renews } = pending
    const restricted = { ...actor, expectedAccess: stamp }
    if (!code || !/^[!-~]{1,4096}$/.test(code)) return { site, provider, status: 'cancelled' as const }
    await moduleCommand(sourceFeature(provider), db, restricted, site, manage)
    // A renewal keeps the account ID, so every website bound to it works again.
    const account = renews ?? randomUUID()
    let sealed: string
    try {
      const refresh = await auth.complete(provider, state, code)
      sealed = seal(key, refresh, context(org, account, provider))
    } catch {
      return { site, provider, status: 'failed' as const }
    }
    await moduleCommand(sourceFeature(provider), db, restricted, site, async (tx, s) => {
      await manage(tx, s)
      if (s.org !== org) throw new Fault('forbidden')
      const store = renews ? google.renew : google.register
      await store(tx, s, provider, account, digest(state), sealed)
    })
    return { site, provider, status: account }
  }
  async function authorize(
    actor: Principal,
    site: WorkspaceId,
    login: Forget,
    source?: string,
    guard?: () => Promise<boolean>,
  ) {
    if (!auth) throw new ProviderError('setup')
    const current = () =>
      moduleCommand(sourceFeature(login.provider), db, actor, site, async (tx, s) => ({
        org: s.org,
        stamp: s.stamp,
        sealed: await google.use(tx, s, login, source),
      }))
    const initial = await current()
    const refresh = openSealed(key, initial.sealed, context(initial.org, login.account, login.provider))
    const token = await auth.access(login.provider, refresh, guard)
    const after = await current()
    if (after.stamp !== initial.stamp || after.sealed !== initial.sealed) throw new Fault('forbidden')
    return token
  }
  async function dailyAccess(ticket: BackgroundTicket, account: string, guard: () => Promise<boolean>) {
    const { provider, identity, google } = ticket
    if (!auth || !google || google.id !== account || (provider !== 'gsc' && provider !== 'ga4'))
      throw new ProviderError('access')
    const refresh = openSealed(key, google.sealed, context(identity.org, account, provider))
    return auth.access(provider, refresh, guard)
  }
  async function forget(actor: Principal, site: WorkspaceId, raw: Forget) {
    const input = Forget.parse(raw)
    await moduleCommand(sourceFeature(input.provider), db, actor, site, async (tx, s) => {
      await manage(tx, s)
      if (!(await google.forget(tx, s, input))) throw new Fault('conflict')
    })
    return list(actor, site, input.provider)
  }
  async function change(actor: Principal, site: WorkspaceId, raw: GoogleChange) {
    const input = GoogleChange.parse(raw)
    await moduleCommand(sourceFeature(input.provider), db, actor, site, async (tx, s) => {
      await manage(tx, s)
      await google.change(tx, s, input)
    })
    return list(actor, site, input.provider)
  }
  // Search Console with the login of the manager behind a ticket, without a session.
  async function background(ticket: BackgroundTicket, guard: () => Promise<boolean>) {
    const token = await dailyAccess(ticket, ticket.google?.id ?? '', guard)
    return searchConsole(token, network(guard))
  }
  async function accessSite(actor: Principal, site: WorkspaceId, source: string) {
    const before = await moduleCommand('googleSearch', db, actor, site, async (tx, s) => {
      const binding = await google.source(tx, s, 'gsc', source)
      const authorization = await google.inspectionAuthority(tx, s, source)
      if (!binding || !authorization.stamp) throw new Fault('forbidden')
      return { ...binding, domain: s.domain, stamp: authorization.stamp, started: authorization.time }
    })
    const valid = () =>
      moduleCommand(
        'googleSearch',
        db,
        actor,
        site,
        async (tx, s) => (await google.inspectionAuthority(tx, s, source)).stamp === before.stamp,
      )
    const client = async () => {
      const token = await authorize(
        actor,
        site,
        { provider: 'gsc', account: before.account },
        source,
        valid,
      )
      return searchConsole(token, network(valid))
    }
    return { before, valid, client }
  }
  async function sitemaps(actor: Principal, site: WorkspaceId, raw: HistoryRequest) {
    const { source } = HistoryRequest.parse(raw)
    const { before, valid, client } = await accessSite(actor, site, source)
    let result: SitemapResult['result']
    try {
      result = { ok: true, items: await (await client()).maps(before.target, before.domain) }
    } catch (error) {
      result = { ok: false, issue: problem(error) }
    }
    if (!(await valid())) throw new Fault('forbidden')
    return SitemapResult.parse({ workspaceId: site, source, at: options.now?.() ?? Date.now(), result })
  }
  async function inspect(actor: Principal, site: WorkspaceId, raw: Inspect): Promise<InspectionResult> {
    const input = Inspect.parse(raw)
    if (input.remember && !google.canSaveInspections) throw new Fault('unavailable')
    const { before, client } = await accessSite(actor, site, input.source)
    const paths: string[] = []
    for (const value of input.paths) {
      const url = publicInspectionPage(value, before.domain, before.target)
      if (!url) return { ok: false, issue: 'mismatch' }
      if (paths.includes(url)) return { ok: false, issue: 'invalid' }
      paths.push(url)
    }
    // Google counts these requests against the same property as the watch of the index.
    const reserved = await moduleCommand('googleSearch', db, actor, site, (tx, s) =>
      indexMonitor.reserve(tx, s, input.source, before.stamp, paths.length),
    )
    if (reserved === 'gone') throw new Fault('forbidden')
    let result: InspectionResult
    try {
      if (reserved === 'quota') throw new ProviderError('quota')
      const items = await (
        await client()
      ).inspect(before.target, before.domain, {
        ...input,
        paths,
      })
      if (items.some((row) => !paths.includes(row.url))) throw new ProviderError('mismatch')
      result = InspectionResult.parse({ ok: true, items, at: options.now?.() ?? Date.now() })
    } catch (error) {
      result = { ok: false, issue: problem(error) }
    }
    await moduleCommand('googleSearch', db, actor, site, async (tx, s) => {
      const live = await google.inspectionAuthority(tx, s, input.source)
      if (live.stamp !== before.stamp) throw new Fault('forbidden')
      // A failed batch has no reliable per-URL outcome. Keep every prior reading intact.
      if (!input.remember || (!result.ok && paths.length > 1)) return
      const entries = result.ok
        ? result.items.map((row) => ({ url: row.url, observation: observation(row) }))
        : paths.map((url) => ({ url }))
      if (
        entries.length &&
        !(await google.saveInspections(
          tx,
          s,
          input.source,
          before.stamp,
          before.started,
          entries,
          result.ok ? null : result.issue,
        ))
      )
        throw new Fault('conflict')
    })
    return result
  }
  async function history(actor: Principal, site: WorkspaceId, raw: HistoryRequest) {
    const { source } = HistoryRequest.parse(raw)
    return moduleQuery('googleSearch', db, actor, site, InspectionHistory, async (tx, s) => {
      const binding = await google.source(tx, s, 'gsc', source)
      if (!binding) throw new Fault('forbidden')
      const items = await google.inspections(tx, s, source)
      if (!items) throw new Fault('forbidden')
      const valid = (url: string | null) =>
        url === null || publicInspectionPage(url, s.domain, binding.target) === url
      if (
        !items.every(
          (row) =>
            valid(row.url) &&
            [row.previous, row.current].every(
              (entry) => !entry || (valid(entry.googleCanonical) && valid(entry.userCanonical)),
            ),
        )
      )
        throw new Fault('conflict')
      return { workspaceId: site, source, items }
    })
  }
  async function listSearchRows(actor: Principal, site: WorkspaceId, raw: SearchRowQuery) {
    const query = SearchRowQuery.parse(raw)
    return moduleQuery('googleSearch', db, actor, site, SearchRowPage, async (tx, s) => {
      if (searchRows?.supported) {
        const stored = await searchRows.list(tx, s, query)
        if (stored) return stored
      }
      if (query.periodKey && query.span) {
        const saved = await sources.savedPeriod(tx, s, {
          feature: 'googleSearch',
          key: query.periodKey,
          span: query.span,
          refresh: false,
        })
        if (saved?.series?.kind === 'search') {
          const report: GoogleReport = {
            kind: 'search',
            current: saved.series.current,
            previous: saved.series.previous,
            ...(saved.series.breakdown ?? { groups: {}, partial: true }),
          }
          const matches =
            !query.period ||
            (report.current.period.from === query.period.from &&
              report.current.period.to === query.period.to)
          if (matches) return paginateSnapshot(site, report, saved.fetchedAt, query)
        }
        return emptySearchRowPage(site, query)
      }
      const status = await sources.status(tx, s, 'googleSearch')
      if (status?.provider === 'gsc' && status.snapshot?.kind === 'search') {
        const matches =
          !query.period ||
          (status.snapshot.current.period.from === query.period.from &&
            status.snapshot.current.period.to === query.period.to)
        if (matches && (!query.span || query.span === 30)) {
          return paginateSnapshot(site, status.snapshot, status.fetchedAt, query)
        }
      }
      return emptySearchRowPage(site, query)
    })
  }
  async function syncSearchRows(
    actor: Principal,
    site: WorkspaceId,
    raw: SearchRowSyncRequest,
  ): Promise<SearchRowSyncResult> {
    const input = SearchRowSyncRequest.parse(raw)
    if (!searchRows?.supported) {
      await moduleCommand('googleSearch', db, actor, site, manage)
      return { ok: false, issue: 'unavailable' }
    }
    const store = searchRows
    const span: SearchRowSpan = input.span ?? 30
    const windows = searchRowWindows(span, options.now?.() ?? Date.now())
    const setup = await moduleCommand('googleSearch', db, actor, site, async (tx, s) => {
      await manage(tx, s)
      const status = input.source ? null : await sources.status(tx, s, 'googleSearch')
      const sourceId = input.source ?? (status?.provider === 'gsc' ? status.id : null)
      if (!sourceId) return { kind: 'fail' as const, issue: 'setup' as const }
      const binding = await google.source(tx, s, 'gsc', sourceId)
      const authorization = await google.inspectionAuthority(tx, s, sourceId)
      if (!binding || !authorization.stamp) throw new Fault('forbidden')
      const ticket = await store.beginSync(tx, s, {
        sourceId,
        span,
        period: windows.period,
        previous: windows.previous,
      })
      if (ticket === null) throw new Fault('forbidden')
      if (ticket === 'quota') return { kind: 'fail' as const, issue: 'quota' as const }
      return {
        kind: 'ok' as const,
        ticket,
        sourceId,
        target: binding.target,
        account: binding.account,
        domain: s.domain,
      }
    })
    if (setup.kind === 'fail') return SearchRowSyncResult.parse({ ok: false, issue: setup.issue })
    const { ticket, sourceId, target, account, domain } = setup
    const valid = () =>
      moduleCommand('googleSearch', db, actor, site, (tx, s) => store.continueSync(tx, s, ticket))
    try {
      const token = await authorize(actor, site, { provider: 'gsc', account }, sourceId, valid)
      const summary = await searchConsole(token, network(valid)).streamRows(
        target,
        domain,
        { period: windows.period, previous: windows.previous },
        {
          onCurrentBatch: async (dimension, rows) => {
            const added = await moduleCommand('googleSearch', db, actor, site, (tx, s) =>
              store.writeBatch(tx, s, { ...ticket, dimension, rows }),
            )
            if (added < 0) throw new Fault('conflict')
          },
          onPreviousBatch: async (dimension, rows) => {
            const updated = await moduleCommand('googleSearch', db, actor, site, (tx, s) =>
              store.mergePrevious(tx, s, { ...ticket, dimension, rows }),
            )
            if (updated < 0) throw new Fault('conflict')
          },
        },
      )
      const committed = await moduleCommand('googleSearch', db, actor, site, (tx, s) =>
        store.commitSync(tx, s, {
          ...ticket,
          limited: summary.limited,
          unavailable: summary.unavailable,
          hasPrevious: summary.hasPrevious,
        }),
      )
      if (!committed) throw new Fault('conflict')
      return SearchRowSyncResult.parse(committed)
    } catch (error) {
      await moduleCommand('googleSearch', db, actor, site, (tx, s) =>
        store.abortSync(tx, s, { runId: ticket.runId, lease: ticket.lease }),
      ).catch(() => undefined)
      if (error instanceof Fault) throw error
      return SearchRowSyncResult.parse({ ok: false, issue: problem(error) })
    }
  }
  return {
    list,
    begin,
    finish,
    authorize,
    dailyAccess,
    background,
    access: accessSite,
    forget,
    change,
    inspect,
    history,
    sitemaps,
    searchRows: listSearchRows,
    syncSearchRows,
  }
}
export type GoogleAccounts = ReturnType<typeof googleAccounts>
