import { createHmac, randomUUID } from 'node:crypto'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  SearchRowPage,
  SearchRowQuery,
  SearchRowSyncRequest,
  SearchRowSyncResult,
  type SearchRowDimension,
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
  HistoryRequest,
  InspectionHistory,
  publicInspectionPage,
  Inspect,
  Forget,
  GoogleChange,
} from '@crawlfoundry/contracts/google'
import { bingSpans } from '@crawlfoundry/contracts/bing'
import { nearestStep, type GoogleReport } from '@crawlfoundry/contracts/monitoring'
import {
  bing,
  google,
  indexMonitor,
  modules,
  providerSettings,
  settings,
  sources,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault, digest, workspaceCommand } from './access.ts'
import { logEvent } from './log.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { indexObservation } from './index-status.ts'
import { besideBing, noGoogle } from './search-beside.ts'
import { emptySearchRowPage, paginateSnapshot } from './search-rows.ts'
import {
  manage,
  seal,
  openSealed,
  sourceFeature,
  problem,
  ProviderError,
  type BackgroundTicket,
} from './sources.ts'
import { ga4 } from './providers/ga4.ts'
import { googleAuth, revokeGoogle } from './providers/google-auth.ts'
import { googleEnabled, type ProviderOptions } from './providers/providers.ts'
import {
  accountContext,
  callbackFor,
  validCallback,
  revisionFor,
  signInState,
  denied,
  signInFailure,
  exchangeResult,
  reportGrant,
  observeGoogle,
} from './sign-in.ts'
import { ProviderResponse, SignInError, transportFor } from './providers/provider-http.ts'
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

export function googleAccounts(
  db: Database,
  origin: string,
  key: Buffer,
  options: ProviderOptions,
  searchRows?: SearchRowStore,
) {
  const local = new URL(origin).hostname === '127.0.0.1' ? options.localGoogle : undefined
  const callback = callbackFor('google', origin, local)
  const transport = (authorize?: () => Promise<boolean>) => transportFor(authorize)(options.externalSend)
  const observe = observeGoogle(db)
  const config = () => (googleEnabled(options) && validCallback(callback) ? options.google : undefined)
  function network(authorize?: () => Promise<boolean>) {
    const client = config()
    if (!client) throw new ProviderError('setup')
    return observe(revisionFor(key, 'google', callback, client), transport(authorize))
  }
  function signIn() {
    const client = config()
    if (!client) return null
    const auth = googleAuth(client, key, callback, transport)
    const revision = revisionFor(key, 'google', callback, client)
    const context = (org: string, account: string, provider: GoogleProvider) =>
      accountContext(org, account, provider, client.clientId)
    async function access(
      org: string,
      account: string,
      provider: GoogleProvider,
      sealed: string,
      guard?: () => Promise<boolean>,
    ) {
      let refresh: unknown
      try {
        refresh = openSealed(key, sealed, context(org, account, provider))
      } catch {
        return reportGrant(db, revision, new SignInError('client_changed'))
      }
      const token = await auth
        .access(provider, refresh, guard)
        .catch((error: unknown) => reportGrant(db, revision, error))
      // The operator saved in between. The next read starts with the new state.
      if (revisionFor(key, 'google', callback, config()).stamp !== revision.stamp)
        throw new ProviderError('unavailable')
      return token
    }
    return { ...auth, client, revision, context, access }
  }
  function list(actor: Principal, site: WorkspaceId, raw: GoogleProvider) {
    const provider = GoogleProvider.parse(raw)
    return moduleQuery(sourceFeature(provider), db, actor, site, AccountList, async (tx, s) => {
      if (!(await settings.manages(tx, s))) throw new Fault('forbidden')
      // Setting up the login itself stays with people.
      const { operator, owner } =
        actor.kind === 'session' ? await settings.preferences(tx, s) : { operator: false, owner: false }
      return {
        workspaceId: site,
        organizationId: s.org,
        provider,
        operator,
        owner,
        configured: !!config(),
        // Google ends a sign-in of an app in testing after seven days. That concerns everyone.
        testing: !!config()?.testing,
        ...(operator && { callback }),
        accounts: await google.list(tx, s, provider),
      }
    })
  }
  async function begin(actor: Principal, site: WorkspaceId, raw: GoogleRequest) {
    if (actor.kind !== 'session') throw new Fault('forbidden')
    const input = GoogleRequest.parse(raw)
    const requested = 'providers' in input ? input.providers : [input.provider]
    const { auth, state, providers } = await workspaceCommand(db, actor, site, async (tx, s) => {
      await manage(tx, s)
      const allowed = await google.allowed(tx, s)
      const selected = requested.filter((p) => allowed.includes(p))
      if (!selected.length) throw new Fault('forbidden')
      const auth = signIn()
      if (!auth) throw new Fault('unavailable')
      const state = signInState(auth.revision)
      // The request and the record of this attempt exist together or not at all.
      const providers = await google.start(tx, s, input, selected, digest(state))
      if (!providers) throw new Fault('unavailable')
      if (!(await providerSettings.observeSignIn(tx, auth.revision, 'attempt', null, digest(state))))
        throw new Fault('forbidden')
      return { auth, state, providers }
    })
    if (local)
      await local.prepare(state).catch(() => {
        throw new Fault('unavailable')
      })
    return OAuthStart.parse({
      url: auth.start(providers, state),
      ...('providers' in input && { providers }),
    })
  }
  // Google names nobody without a further permission. A sign-in that does not see what the renewed
  // account read last belongs to another Google account or lost its access there.
  async function sees(access: string, proof: Awaited<ReturnType<typeof google.proof>>) {
    for (const { provider, target, domain } of proof) {
      const known =
        provider === 'gsc'
          ? (await searchConsole(access, network()).sites(domain)).some((item) => item.id === target)
          : (await ga4(access, network()).properties()).has(target)
      if (!known) throw new SignInError('other_account')
    }
  }
  async function finish(
    actor: Principal,
    state: string,
    code: string | null,
    errorCode: string | null = null,
    detail: string | null = null,
  ) {
    const auth = signIn()
    if (!auth || actor.kind !== 'session' || !/^[a-zA-Z0-9_-]{43}$/.test(state))
      throw new Fault('forbidden')
    // Burn the state before leaving the installation, including cancellations.
    const hash = digest(state)
    const pending = await db.write(actor, (tx) => google.finish(tx, hash))
    if (!pending || pending.provider === 'bing') throw new Fault('forbidden')
    const { site, org, stamp, provider, renews, peer } = pending
    const requested: GoogleProvider[] = [provider]
    if (pending.paired) requested.push(provider === 'gsc' ? 'ga4' : 'gsc')
    if (signInState(auth.revision, state) !== state) throw new Fault('forbidden')
    const failed = async (reason: ReturnType<typeof signInFailure>, part?: 'answer') => {
      // The choice of another account says nothing about the login of the installation.
      const noted = reason === 'other_account' ? null : reason
      await db.write(actor, (tx) => exchangeResult(tx, auth.revision, hash, noted, part))
      return { site, provider, status: reason === 'cancelled' ? 'cancelled' : 'failed', reason }
    }
    if (!code || !/^[!-~]{1,4096}$/.test(code))
      return failed(denied(errorCode, detail, auth.client.testing), 'answer')
    const restricted = { ...actor, expectedAccess: stamp }
    const check = async (tx: Tx, s: Scope) => {
      if (s.org !== org || revisionFor(key, 'google', callback, config()).stamp !== auth.revision.stamp)
        throw new Fault('forbidden')
      await manage(tx, s)
      for (const p of requested) if (p !== provider) await modules.lock(tx, s, sourceFeature(p))
    }
    const proof = await moduleCommand(sourceFeature(provider), db, restricted, site, async (tx, s) => {
      await check(tx, s)
      return google.proof(tx, s, hash)
    })
    let grant: Awaited<ReturnType<typeof auth.complete>>
    try {
      const answer = await auth.complete(requested, state, code)
      await sees(
        answer.access,
        proof.filter((item) => answer.providers.includes(item.provider)),
      )
      grant = answer
    } catch (error) {
      return failed(signInFailure(error, auth.client.testing))
    }
    const { refresh, providers } = grant
    const missing = requested.filter((p) => !providers.includes(p))
    const fingerprint = createHmac('sha256', key)
      .update('google-release:' + refresh)
      .digest('hex')
    // A renewal keeps the account ID, so every website bound to it works again.
    const accounts = providers.map((p) => {
      const id = (p === provider ? renews : peer) ?? randomUUID()
      const value = providers.length === 2 ? { refresh, both: true } : refresh
      return { provider: p, id, sealed: seal(key, value, auth.context(org, id, p)) }
    })
    const first = accounts[0]
    if (!first) throw new Fault('forbidden')
    await moduleCommand(sourceFeature(provider), db, restricted, site, async (tx, s) => {
      await check(tx, s)
      await exchangeResult(tx, auth.revision, hash, null)
      await google.saveSources(tx, s, hash, auth.client.clientId, fingerprint, accounts)
    })
    return {
      site,
      provider: first.provider,
      status: missing.length ? 'partial' : first.id,
      missing,
      accounts: accounts.map(({ provider, id }) => ({ provider, id })),
    }
  }

  // Also runs without outside connections, where it only clears what has expired.
  async function release(signal: AbortSignal) {
    if (signal.aborted) return false
    // Starts before the claim, because new sign-ins wait only 15 seconds for this request.
    const limit = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
    const next = await db.entry((tx) => google.nextRelease(tx, googleEnabled(options)))
    if (!next) return false
    const [org, account, provider, client] = next.context
    const id = client ?? config()?.clientId
    if (!id) return true
    try {
      const value = openSealed(key, next.sealed, accountContext(org, account, provider, id))
      limit.throwIfAborted()
      await revokeGoogle(transportFor(undefined, 5000)(options.externalSend), value, limit)
    } catch (error) {
      // 400: Google no longer knows this access. Anything else is tried again for a day.
      if (!(error instanceof ProviderResponse && error.status === 400)) {
        logEvent('warn', 'google.revoke_failed', { code: problem(error) })
        return true
      }
    }
    await db.entry((tx) => google.released(tx, next.fingerprint))
    return true
  }
  async function authorize(
    actor: Principal,
    site: WorkspaceId,
    login: Forget,
    source?: string,
    guard?: () => Promise<boolean>,
  ) {
    const auth = signIn()
    if (!auth) throw new ProviderError('setup')
    const current = () =>
      moduleCommand(sourceFeature(login.provider), db, actor, site, async (tx, s) => ({
        org: s.org,
        stamp: s.stamp,
        sealed: await google.use(tx, s, login, source),
      }))
    const initial = await current()
    const token = await auth.access(initial.org, login.account, login.provider, initial.sealed, guard)
    const after = await current()
    if (after.stamp !== initial.stamp || after.sealed !== initial.sealed) throw new Fault('forbidden')
    return token
  }
  async function dailyAccess(ticket: BackgroundTicket, account: string, guard: () => Promise<boolean>) {
    const auth = signIn()
    const { provider, identity, google } = ticket
    if (!auth) throw new ProviderError('setup')
    if (!google || google.id !== account || (provider !== 'gsc' && provider !== 'ga4'))
      throw new ProviderError('access')
    return auth.access(identity.org, account, provider, google.sealed, guard)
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
        ? result.items.map((row) => ({ url: row.url, observation: indexObservation(row) }))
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
      // The same rows with those of Bing next to them, also where Search Console has none.
      const rows = async (report: GoogleReport | null, at: number | null) => {
        const { dimension: kind, beside, span = 30 } = query
        if (!beside || kind === 'queryPage')
          return report ? paginateSnapshot(site, report, at, query) : emptySearchRowPage(site, query)
        const found = await bing.beside(tx, s, kind, bingSpans[nearestStep(span)])
        const { from, to } = found
        // A period names the report on the screen. Without it Google has none.
        if (!report && (query.period || !(from && to))) return emptySearchRowPage(site, query)
        const shown = report ?? noGoogle({ from: from ?? '', to: to ?? '' })
        const next = besideBing(s.domain, kind, shown.groups[kind] ?? [], found)
        return paginateSnapshot(site, shown, at, query, next)
      }
      if (searchRows?.supported && !query.beside) {
        const stored = await searchRows.list(tx, s, query)
        if (stored)
          return query.compare === 'year' && !stored.hasComparison
            ? {
                ...stored,
                comparisonReason: 'no_comparison' as const,
                availableFrom: stored.availableFrom ?? stored.period?.from ?? null,
              }
            : stored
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
          if (matches) return rows(report, saved.fetchedAt)
        }
        return rows(null, null)
      }
      const status = await sources.status(tx, s, 'googleSearch')
      if (status?.provider === 'gsc' && status.snapshot?.kind === 'search') {
        const matches =
          !query.period ||
          (status.snapshot.current.period.from === query.period.from &&
            status.snapshot.current.period.to === query.period.to)
        if (matches && (!query.span || query.span === 30)) {
          return rows(status.snapshot, status.fetchedAt)
        }
      }
      return rows(null, null)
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
    const windows = searchRowWindows(span, options.now?.() ?? Date.now(), input.compare)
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
        windows.delivered,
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
      if (input.compare === 'year' && committed.ok && !committed.previousPeriod)
        return {
          ...committed,
          comparisonReason: 'no_comparison',
          availableFrom: committed.availableFrom ?? committed.period.from,
        }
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
    network,
    begin,
    finish,
    authorize,
    dailyAccess,
    release,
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
