import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  randomUUID,
} from 'node:crypto'
import { z } from 'zod'
import { AllowedOrigin } from './connect-profile.ts'
import { closeTracking, connectedRuntime, offer, type TrackingPort } from './connected-tracking.ts'
import { logError } from './log.ts'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { PublicSchedule, type PublicApproval, type PublicAudit } from '@crawlfoundry/contracts/audit'
import { publicStatus, revokePublic, startPublicAudit } from './audit.ts'
import { dashboardWindows } from './providers/periods.ts'
import {
  ReportData,
  PeriodSeries,
  type DashboardSpan,
  type Vitals,
  type RealTime,
} from '@crawlfoundry/contracts/monitoring'
import {
  Login,
  VisitorQuery,
  VisitorResult,
  CheckQuery,
  CheckResult,
  Attach,
  SourceFeature,
  SourceState,
  Refresh,
  UpdateRequest,
  DailyChange,
  DailyState,
  type UpdateReceipt,
  PeriodRequest,
  PeriodResult,
  Disconnect,
  Behavior,
  BehaviorQuery,
  VitalPageQuery,
  VitalPageResult,
  RecordedVitalsQuery,
  RecordedVitals,
  sameWebsite,
  type Candidates,
  Destination,
  type ConnectResult,
  type Provider,
  type SourceFailure,
  type Interaction,
} from '@crawlfoundry/contracts/sources'
import {
  sources,
  connectedTracking,
  daily,
  admissions,
  publicSchedules,
  google,
  impact,
  settings,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { LocalClicksLoaded } from '@crawlfoundry/contracts/documents'
import { GoalCourse, type GoalChoice } from '@crawlfoundry/contracts/visitor-goals'
import { ProviderError } from './fault.ts'
import { Fault, workspaceCommand } from './access.ts'
import type { ImpactRequest } from './impact-reading.ts'
import type { TermReading, TermRequest } from './providers/search-console-terms.ts'
import { moduleCommand, moduleQuery } from './modules.ts'

export { ProviderError }

export type SourceIdentity = Pick<Scope, 'org' | 'site' | 'customer' | 'domain' | 'actor'>
// Work without a session: the ticket carries the sealed Google account.
export type BackgroundTicket = Pick<daily.Ticket, 'provider' | 'identity' | 'google'>
export type SourceRead = {
  identity: SourceIdentity
  token?: string
  target: string
  connected?: string
  login: Login | { provider: 'tracking' }
}
export type SourceRuntime = {
  tracking?: TrackingPort
  linkedOnly?: boolean
  linkedOrigin?: (origin: string) => boolean
  linkedSite?: (identity: Pick<SourceIdentity, 'site' | 'domain'>) => string | undefined
  live?: (
    input: SourceRead,
    offset: number,
    authorize: () => Promise<boolean>,
    sync?: boolean,
  ) => Promise<RealTime | null>
  check?: (
    input: SourceRead,
    expected: { url: string; previousUrl?: string; proof: string } | null,
    authorize: () => Promise<boolean>,
  ) => Promise<CheckResult['status']>
  origin: string
  key: Buffer
  providers: Provider[]
  authorize?: (
    actor: Principal,
    site: WorkspaceId,
    login: Extract<Login, { provider: 'gsc' | 'ga4' }>,
    source?: string,
    guard?: () => Promise<boolean>,
  ) => Promise<string>
  dailyAccess?: (
    ticket: BackgroundTicket,
    account: string,
    guard: () => Promise<boolean>,
  ) => Promise<string>
  impact?: (
    input: SourceRead,
    request: ImpactRequest,
    authorize: () => Promise<boolean>,
  ) => Promise<impact.Reading>
  termDays?: (
    input: SourceRead,
    request: TermRequest,
    authorize: () => Promise<boolean>,
  ) => Promise<TermReading>
  candidates: (login: Login, identity: SourceIdentity, token?: string) => Promise<Destination[]>
  read: (input: SourceRead, authorize?: () => Promise<boolean>) => Promise<ReportData>
  period?: (
    input: SourceRead,
    through: string,
    measuredAt: number,
    span: DashboardSpan,
    authorize: () => Promise<boolean>,
    match?: { page?: string | undefined; query?: string | undefined },
    goals?: GoalChoice,
  ) => Promise<PeriodSeries & { course?: GoalCourse }>
  vitals?: (input: SourceRead, now: number, path: string) => Promise<Vitals | null>
}
export function connectionKey(signing: string, epoch: string) {
  return Buffer.from(hkdfSync('sha256', signing, epoch, 'crawl-foundry/website-connections/v1', 32))
}
export function proof(key: Buffer, id: string, domain: string) {
  return createHmac('sha256', key)
    .update(JSON.stringify(['script', id, domain]))
    .digest('hex')
}
export function sourceContext(
  s: Omit<SourceIdentity, 'actor'>,
  id: string,
  provider: Provider,
  target: string,
) {
  return Buffer.from(JSON.stringify([s.org, s.site, s.customer, s.domain, id, provider, target]))
}
export function seal(key: Buffer, login: unknown, aad: Buffer) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(aad)
  const content = Buffer.concat([cipher.update(JSON.stringify(login), 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), content]).toString('base64url')
}
export function openSealed(key: Buffer, value: string, aad: Buffer): unknown {
  const data = Buffer.from(value, 'base64url')
  const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
  decipher.setAAD(aad)
  decipher.setAuthTag(data.subarray(12, 28))
  const clear = Buffer.concat([decipher.update(data.subarray(28)), decipher.final()])
  return JSON.parse(clear.toString('utf8'))
}
export const sourceFeature = (provider: Provider) => (provider === 'gsc' ? 'googleSearch' : 'monitoring')
export function problem(error: unknown): SourceFailure {
  if (error instanceof ProviderError) return error.issue
  return error instanceof z.ZodError ? 'invalid' : 'unavailable'
}
export async function manage(tx: Tx, s: Scope) {
  if (!(await settings.manages(tx, s))) throw new Fault('forbidden')
  return { site: s.site, org: s.org, domain: s.domain, customer: s.customer, actor: s.actor }
}
// PostgreSQL bounds the text representation of each saved period to 512 KiB.
// Reserve space for jsonb separators and numeric normalization. Preserve totals
// and daily readings even if individual URLs or queries are unusually long.
export function boundPeriod(data: PeriodSeries) {
  // Shares by day are an addition to the breakdown and the first to go.
  if (
    data.kind === 'search' &&
    data.breakdown?.daily &&
    Buffer.byteLength(JSON.stringify(data)) > 384 * 1024
  )
    delete data.breakdown.daily
  while (data.breakdown && Buffer.byteLength(JSON.stringify(data)) > 384 * 1024) {
    const groups: Partial<Record<string, unknown[]>> = data.breakdown.groups
    const lists = Object.values(groups).filter((rows) => rows !== undefined)
    if (data.kind === 'search' && data.breakdown.queryPages) lists.push(data.breakdown.queryPages)
    const size = Math.max(0, ...lists.map((rows) => rows.length))
    if (size <= 1) {
      delete data.breakdown
      break
    }
    const limit = Math.floor(size / 2)
    if (data.kind === 'search') {
      const limited = new Set(data.breakdown.limited)
      for (const key of Object.keys(data.breakdown.groups) as (keyof typeof data.breakdown.groups)[])
        if ((data.breakdown.groups[key]?.length ?? 0) > limit) limited.add(key)
      if ((data.breakdown.queryPages?.length ?? 0) > limit) limited.add('queryPage')
      data.breakdown.limited = [...limited]
    }
    for (const rows of lists) if (rows.length > limit) rows.length = limit
  }
  return data
}

// A series only stands for the window that was asked for.
function checkedPeriod(
  received: unknown,
  { feature, through, span }: { feature: SourceFeature; through: string; span: DashboardSpan },
) {
  const data = PeriodSeries.parse(received)
  const expected = dashboardWindows(through, span)
  if ((data.kind === 'search') !== (feature === 'googleSearch')) throw new ProviderError('invalid')
  for (const field of ['current', 'previous'] as const) {
    const series = data[field]
    if (!series) continue
    const { from, to } = expected[field]
    if (
      series.period.from !== from ||
      series.period.to !== to ||
      (series.availableFrom !== undefined &&
        (series.availableFrom < from ||
          series.availableFrom > to ||
          field === 'previous' ||
          data.previous !== null)) ||
      // Days a source has not delivered yet end the series early, inside the window.
      (series.availableTo !== undefined &&
        (series.availableTo < from ||
          series.availableTo >= to ||
          series.days.some((row) => row.date > (series.availableTo ?? to)))) ||
      series.days.some(
        (row, i, days) =>
          row.date < from || row.date > to || (i > 0 && row.date <= (days[i - 1]?.date ?? '')),
      )
    )
      throw new ProviderError('invalid')
  }
  return data
}

const Preview = z.strictObject({
  state: SourceState,
  hint: z.strictObject({ link: z.uuid(), domain: z.string() }).nullable(),
})
function managed(source: { provider: Provider; target: string }) {
  return source.provider === 'tracking' && source.target === 'connect'
}

export function websiteSources(db: Database, base: SourceRuntime) {
  const { tracking } = base
  const runtime = tracking ? connectedRuntime(db, base, tracking) : base
  const { origin, key, providers } = runtime
  const local = !AllowedOrigin.safeParse(origin).success
  // A linked site may own the original path for the entire origin. Keep new Cloud
  // snippets stable even after the last such site is unlinked.
  const previousUrl = origin + '/api/website-analytics/script'
  const script =
    db.serviceMode === 'cloud'
      ? {
          url: origin + '/api/website-analytics/managed/script',
          ...(!runtime.linkedOrigin?.(origin) && { previousUrl }),
        }
      : { url: previousUrl }
  async function status(actor: Principal, site: WorkspaceId, feature: SourceFeature) {
    const module = SourceFeature.parse(feature)
    const read = () =>
      moduleQuery(module, db, actor, site, Preview, async (tx, s) => {
        const source = await sources.status(tx, s, module)
        const canManage = await settings.manages(tx, s)
        const linkedSite = module === 'monitoring' && canManage ? runtime.linkedSite?.(s) : undefined
        const setup = tracking && module === 'monitoring' && canManage && actor.kind === 'session'
        const link = !source && setup ? await connectedTracking.grant(tx, s) : null
        const connected = source && managed(source)
        const bound =
          connected && setup && !source.restored
            ? await connectedTracking.installed(tx, s, source.id)
            : null
        const canRefresh =
          canManage &&
          !!source &&
          !source.restored &&
          (connected
            ? !!tracking &&
              (actor.kind === 'session' ? !!bound : await connectedTracking.available(tx, s, source.id))
            : providers.includes(source.provider)) &&
          (source.provider !== 'umami' || !runtime.linkedOnly || source.target === linkedSite) &&
          ((source.provider !== 'ga4' && source.provider !== 'gsc') ||
            !!(await google.source(tx, s, source.provider, source.id)))
        const install =
          bound?.script && source?.failure !== 'mismatch'
            ? {
                url: bound.offer.origin + '/api/website-analytics/script',
                ...bound.script,
                local: false,
              }
            : !connected &&
                source?.provider === 'tracking' &&
                !source.restored &&
                canManage &&
                providers.includes('tracking')
              ? {
                  url: script.url,
                  proof: proof(key, source.id, s.domain),
                  local,
                }
              : null
        return {
          hint: link ? { link, domain: s.domain } : null,
          state: {
            workspaceId: site,
            feature: module,
            providers: providers.filter(
              (p) =>
                sourceFeature(p) === module && (p !== 'umami' || !runtime.linkedOnly || !!linkedSite),
            ),
            ...(linkedSite && { linkedSite, ...(runtime.linkedOnly && { linkedOnly: true as const }) }),
            ...(bound && { connect: bound.offer }),
            canManage,
            canRefresh,
            source,
            install,
          },
        }
      })
    const { state, hint } = await read()
    if (!tracking || !hint) return state
    // Neither the domain nor a site ID leave the installation for a preview.
    // Recheck the user's management rights, grant and domain after the request.
    const connect = await offer(tracking, hint.link, hint.domain)
    const current = await read()
    return connect && current.hint?.link === hint.link && current.hint.domain === hint.domain
      ? SourceState.parse({ ...current.state, connect })
      : current.state
  }
  async function list(actor: Principal, site: WorkspaceId, input: Login): Promise<Candidates> {
    const login = Login.parse(input)
    const feature = sourceFeature(login.provider)
    const identity = await moduleCommand(feature, db, actor, site, manage)
    if (!providers.includes(login.provider)) return { ok: false, issue: 'setup' }
    let items: Destination[]
    try {
      const token =
        login.provider === 'ga4' || login.provider === 'gsc'
          ? await runtime.authorize?.(actor, site, login)
          : undefined
      items = z
        .array(Destination)
        .max(1000)
        .parse(await runtime.candidates(login, identity, token))
    } catch (error) {
      return { ok: false, issue: problem(error) }
    }
    // A slow login must not deliver the list to a revoked session.
    await moduleCommand(feature, db, actor, site, async (tx, s) => {
      await manage(tx, s)
      if (login.provider === 'gsc' || login.provider === 'ga4') await google.use(tx, s, login)
    })
    return { ok: true, items }
  }
  async function readSource(
    actor: Principal | BackgroundTicket,
    identity: SourceIdentity,
    id: string,
    ticket: { sealed: string | null; provider: Provider; target: string },
    authorize: () => Promise<boolean>,
  ): Promise<SourceRead> {
    const { provider, target, sealed } = ticket
    if (managed(ticket)) {
      if (!tracking || sealed !== null) throw new ProviderError('setup')
      return { identity, target, login: { provider: 'tracking' }, connected: id }
    }
    if (!providers.includes(provider)) throw new ProviderError('setup')
    const login =
      sealed === null
        ? { provider: 'tracking' as const }
        : Login.parse(openSealed(key, sealed, sourceContext(identity, id, provider, target)))
    if (login.provider !== provider) throw new ProviderError('mismatch')
    const token =
      login.provider === 'ga4' || login.provider === 'gsc'
        ? 'kind' in actor
          ? await runtime.authorize?.(actor, identity.site, login, id, authorize)
          : await runtime.dailyAccess?.(actor, login.account, authorize)
        : undefined
    return { identity, target, login, ...(token ? { token } : {}) }
  }

  async function report(
    feature: SourceFeature,
    provider: Provider,
    read: () => Promise<SourceRead>,
    authorize: () => Promise<boolean>,
  ): Promise<ReportData | SourceFailure> {
    try {
      if (sourceFeature(provider) !== feature) throw new ProviderError('mismatch')
      const data = ReportData.parse(await runtime.read(await read(), authorize))
      if ((feature === 'googleSearch') !== (data.kind === 'search')) throw new ProviderError('invalid')
      return data
    } catch (error) {
      return problem(error)
    }
  }

  async function schedule(actor: Principal, site: WorkspaceId, input: DailyChange) {
    const query = DailyChange.parse(input)
    const { feature } = query
    if (query.action !== 'status') {
      await moduleCommand(feature, db, actor, site, async (tx, s) => {
        await manage(tx, s)
        if (query.action === 'enable') {
          const source = await sources.status(tx, s, feature)
          if (source?.id !== query.id || source.restored) throw new Fault('conflict')
          if (
            managed(source)
              ? !tracking || !(await connectedTracking.available(tx, s, query.id))
              : !providers.includes(source.provider)
          )
            throw new Fault('forbidden')
        }
        if (!(await daily.change(tx, s, query))) throw new Fault('conflict')
      })
    }
    return moduleQuery(feature, db, actor, site, DailyState, async (tx, s) => {
      await manage(tx, s)
      const row = await daily.status(tx, s, query)
      if (!row) throw new Fault('conflict')
      return row
    })
  }
  async function runDaily(signal: AbortSignal) {
    if (signal.aborted) return
    const ticket = await daily.claim(db, tracking ? [...providers, 'connect'] : providers)
    if (!ticket || signal.aborted) return
    const authorize = async () => !signal.aborted && (await daily.active(db, ticket)) && !signal.aborted
    const outcome = await report(
      ticket.feature,
      ticket.provider,
      () => readSource(ticket, ticket.identity, ticket.id, ticket, authorize),
      authorize,
    )
    if (signal.aborted) return
    const stored = await daily.finish(db, ticket, outcome)
    if (stored && typeof outcome !== 'string') await runDailyPeriod(signal, ticket)
  }
  // The last 30 days with the visits from AI. The report is stored already and stays, whatever happens here.
  async function runDailyPeriod(signal: AbortSignal, ticket: daily.Ticket) {
    const { feature } = ticket
    if (signal.aborted || !runtime.period || feature !== 'monitoring') return
    const span = 30
    const claim = await daily.takePeriod(db, ticket, span)
    if (!claim) return
    const { lease, through, measuredAt, goals } = claim
    const authorize = async () =>
      !signal.aborted && (await daily.periodActive(db, ticket, lease)) && !signal.aborted
    let received: sources.ReceivedPeriod | SourceFailure
    try {
      const record = await readSource(ticket, ticket.identity, ticket.id, ticket, authorize)
      const { course, ...series } = await runtime.period(
        record,
        through,
        measuredAt,
        span,
        authorize,
        undefined,
        goals ?? undefined,
      )
      received = {
        series: boundPeriod(checkedPeriod(series, { feature, through, span })),
        course: course && GoalCourse.parse(course),
      }
    } catch (error) {
      received = problem(error)
    }
    if (!signal.aborted) await daily.finishPeriod(db, ticket, lease, received)
  }
  // Reads the days of one implemented task. True when there was one to read.
  async function runImpact(signal: AbortSignal, now = Date.now()) {
    if (signal.aborted || !runtime.impact || !providers.includes('gsc')) return false
    const ticket = await impact.take(db, now)
    if (!ticket) return false
    const authorize = async () => !signal.aborted && (await impact.active(db, ticket)) && !signal.aborted
    let outcome: impact.Reading | SourceFailure
    try {
      const record = await readSource(ticket, ticket.identity, ticket.id, ticket, authorize)
      outcome = await runtime.impact(record, ticket, authorize)
    } catch (error) {
      outcome = problem(error)
    }
    if (!signal.aborted) await impact.finish(db, ticket, outcome, now)
    return true
  }

  async function period(actor: Principal, site: WorkspaceId, input: PeriodRequest) {
    const query = PeriodRequest.parse(input)
    const { feature } = query
    const saved = () =>
      moduleQuery(feature, db, actor, site, PeriodResult, async (tx, s) => {
        const value = await sources.savedPeriod(tx, s, query)
        if (!value) throw new Fault('conflict')
        return value
      })
    if (!query.refresh) return saved()
    const { ticket, identity } = await moduleCommand(feature, db, actor, site, async (tx, s) => {
      const identity = await manage(tx, s)
      const ticket = await sources.claimPeriod(tx, s, query)
      if (!ticket) throw new Fault('conflict')
      return { identity, ticket }
    })
    if (ticket === 'quota') return { ...(await saved()), issue: 'quota' as const }
    if (ticket === 'cached') return saved()
    const { through, measuredAt, lease, stamp, id, goals } = ticket
    let received: sources.ReceivedPeriod | SourceFailure
    try {
      if (!runtime.period || sourceFeature(ticket.provider) !== feature) throw new ProviderError('setup')
      const authorize = () =>
        moduleCommand(feature, db, actor, site, (tx, s) =>
          sources.continuePeriod(tx, s, query, lease, stamp),
        )
      const record = await readSource(actor, identity, id, ticket, authorize)
      const { course, ...series } = await runtime.period(
        record,
        through,
        measuredAt,
        query.span,
        authorize,
        ticket.match,
        goals ?? undefined,
      )
      const data = checkedPeriod(series, { feature, through, span: query.span })
      if (query.selection && data.breakdown) throw new ProviderError('invalid')
      received = { series: boundPeriod(data), course: course && GoalCourse.parse(course) }
    } catch (error) {
      received = problem(error)
    }
    const published = await moduleCommand(feature, db, actor, site, (tx, s) =>
      sources.publishPeriod(tx, s, query, lease, stamp, received),
    )
    if (!published) throw new Fault('conflict')
    return saved()
  }

  // Loads the daily clicks of the locally measured keywords. Free, bounded and never a purchase.
  async function localClicks(actor: Principal, site: WorkspaceId) {
    const feature = 'googleSearch'
    const { ticket, identity } = await moduleCommand(feature, db, actor, site, async (tx, s) => {
      const identity = await manage(tx, s)
      return { identity, ticket: await sources.claimLocalClicks(tx, s) }
    })
    if (!ticket) throw new Fault('conflict')
    const answer = (state: LocalClicksLoaded['state'], issue: SourceFailure | null = null) =>
      LocalClicksLoaded.parse({ workspaceId: site, state, issue })
    if (typeof ticket === 'string') return answer(ticket === 'cached' ? 'current' : 'busy')
    const { id, terms, through } = ticket
    const authorize = () =>
      moduleCommand(feature, db, actor, site, (tx, s) => sources.continueLocalClicks(tx, s, ticket))
    let received: TermReading | SourceFailure
    try {
      if (!runtime.termDays) throw new ProviderError('setup')
      const record = await readSource(actor, identity, id, ticket, authorize)
      received = await runtime.termDays(record, { through, terms }, authorize)
    } catch (error) {
      received = problem(error)
    }
    const published = await moduleCommand(feature, db, actor, site, (tx, s) =>
      sources.publishLocalClicks(tx, s, ticket, received),
    )
    if (!published) throw new Fault('conflict')
    return typeof received === 'string' ? answer('failed', received) : answer('loaded')
  }

  async function measure(actor: Principal, site: WorkspaceId, request: Refresh | UpdateRequest) {
    const { feature } = request
    const { identity, ticket, current, stamp } = await moduleCommand(
      feature,
      db,
      actor,
      site,
      async (tx, s) => {
        const identity = await manage(tx, s)
        const id = 'id' in request ? request.id : await sources.refreshTarget(tx, s, request)
        if (!id) throw new Fault('conflict')
        const current = { id, feature, automatic: 'automatic' in request && request.automatic }
        const ticket = await sources.claim(tx, s, current)
        if (
          (ticket?.provider === 'ga4' || ticket?.provider === 'gsc') &&
          !(await google.source(tx, s, ticket.provider, id))
        )
          throw new Fault('forbidden')
        const stamp = ticket ? await sources.refreshAuthority(tx, s, current, ticket.lease) : null
        if (ticket && !stamp) throw new Fault('conflict')
        return { identity, ticket, current, stamp }
      },
    )
    const { id } = current
    let published: { fetchedAt: number; issue: SourceFailure | null } | null = null
    if (ticket) {
      const { lease, provider } = ticket
      const valid = async (tx: Tx, s: Scope) =>
        !!stamp && (await sources.refreshAuthority(tx, s, current, lease)) === stamp
      const authorize = () => moduleCommand(feature, db, actor, site, valid)
      const outcome = await report(
        feature,
        provider,
        () => readSource(actor, identity, id, ticket, authorize),
        authorize,
      )
      const update = typeof outcome === 'string' ? { issue: outcome } : { report: outcome }
      published = await moduleCommand(feature, db, actor, site, async (tx, s) => {
        if (!(await valid(tx, s)) || !(await sources.publish(tx, s, current, lease, update)))
          throw new Fault('conflict')
        if (!('key' in request)) return null
        // Capture this attempt's receipt before the claim lock is released.
        const row = await sources.status(tx, s, feature)
        if (row?.id !== id || !row.fetchedAt) throw new Fault('conflict')
        return { fetchedAt: row.fetchedAt, issue: row.failure }
      })
    }
    const state = await status(actor, site, feature)
    if (state.source?.id !== id || state.source.restored) throw new Fault('conflict')
    // The cooldown path skips the lease. Apply the same binding check there.
    if (
      !ticket &&
      !state.canRefresh &&
      (state.source.provider === 'ga4' || state.source.provider === 'gsc')
    )
      throw new Fault('forbidden')
    return { state, published }
  }
  async function refresh(actor: Principal, site: WorkspaceId, input: Refresh) {
    return (await measure(actor, site, Refresh.parse(input))).state
  }
  async function update(
    actor: Principal,
    site: WorkspaceId,
    input: UpdateRequest,
  ): Promise<UpdateReceipt> {
    const request = UpdateRequest.parse(input)
    const { state, published } = await measure(actor, site, request)
    if (!state.canManage) throw new Fault('forbidden')
    if (!state.source?.fetchedAt) throw new Fault('conflict')
    const issue = published?.issue ?? null
    return {
      workspaceId: site,
      feature: request.feature,
      key: request.key,
      fetchedAt: published?.fetchedAt ?? request.fetchedAt,
      state: !published ? 'deferred' : issue ? 'failed' : 'updated',
      issue,
    }
  }
  async function connect(actor: Principal, site: WorkspaceId, raw: Attach): Promise<ConnectResult> {
    const { request, input } = Attach.parse(raw)
    const login = 'login' in input ? input.login : input
    const { provider } = login
    const feature = sourceFeature(provider)
    const fingerprint = createHmac('sha256', key)
      .update(JSON.stringify(['connect', site, request, input]))
      .digest('hex')
    const previous = await moduleCommand(feature, db, actor, site, (tx, s) =>
      sources.request(tx, s, feature, fingerprint),
    )
    if (previous === 'removed') throw new Fault('conflict')
    if (previous) {
      const existing = await status(actor, site, feature)
      if (existing.source?.id !== previous || existing.source.restored) throw new Fault('conflict')
      if (existing.source.attemptedAt === null && existing.canRefresh)
        return {
          ok: true,
          state: await refresh(actor, site, { feature, id: previous, automatic: true }),
        }
      return { ok: true, state: existing }
    }
    const selected = 'connect' in input ? input.connect : undefined
    let link: string | null = null
    if (selected) {
      if (!tracking || actor.kind !== 'session') throw new Fault('forbidden')
      link = await moduleCommand(feature, db, actor, site, async (tx, s) => {
        await manage(tx, s)
        if (selected.domain !== s.domain || (await sources.status(tx, s, feature)))
          throw new Fault('conflict')
        return connectedTracking.grant(tx, s)
      })
      if (!link) return { ok: false, issue: 'setup' }
      const current = await offer(tracking, link, selected.domain)
      if (!current) return { ok: false, issue: 'unavailable' }
      if (current.origin !== selected.origin || current.location !== selected.location)
        return { ok: false, issue: 'mismatch' }
    }
    let destination: Destination | undefined
    if ('login' in input) {
      const choices = await list(actor, site, input.login)
      if (!choices.ok) return choices
      destination = choices.items.find((d) => d.id === input.target)
      if (!destination) return { ok: false, issue: 'mismatch' }
    }
    const id = await moduleCommand(feature, db, actor, site, async (tx, s) => {
      await manage(tx, s)
      if (selected && link)
        return connectedTracking.attach(tx, s, randomUUID(), fingerprint, link, selected)
      if (!providers.includes(provider)) return undefined
      if (destination && provider !== 'gsc' && !sameWebsite(destination.domain, s.domain)) return false
      const replace = 'replace' in input ? input.replace : undefined
      // A new Google account binds a new source. Any other access is only renewed.
      const renewed = provider === 'gsc' || provider === 'ga4' ? undefined : replace
      const uid = renewed ?? randomUUID(),
        target = destination?.id ?? uid
      const sealed =
        login.provider === 'tracking' ? null : seal(key, login, sourceContext(s, uid, provider, target))
      const saved = await sources.attach(tx, s, feature, {
        id: uid,
        provider,
        target,
        label: destination?.name ?? s.domain,
        ...(replace && { replace }),
        sealed,
        fingerprint,
      })
      if (saved && (login.provider === 'gsc' || login.provider === 'ga4'))
        await google.bind(tx, s, login, saved)
      return saved
    })
    if (id === false) return { ok: false, issue: 'mismatch' }
    if (id === undefined) return { ok: false, issue: 'setup' }
    if (!id) throw new Fault('conflict')
    return { ok: true, state: await refresh(actor, site, { feature, id, automatic: true }) }
  }
  async function disconnect(actor: Principal, site: WorkspaceId, raw: Disconnect) {
    const input = Disconnect.parse(raw)
    const close = await moduleCommand(input.feature, db, actor, site, async (tx, s) => {
      const source =
        tracking && input.feature === 'monitoring' ? await sources.status(tx, s, input.feature) : null
      if (!(await sources.detach(tx, s, input))) throw new Fault('conflict')
      return source?.id === input.id && managed(source)
    })
    if (close && tracking)
      await closeTracking(db, tracking, input.id).catch((error: unknown) =>
        logError('connect.tracking_close_failed', error),
      )
    return status(actor, site, input.feature)
  }
  async function visitorRead(
    actor: Principal,
    site: WorkspaceId,
    feature: SourceFeature,
    id: string,
    fetchedAt?: number,
    pending?: () => Promise<boolean>,
  ) {
    if (actor.kind === 'own_agent') throw new Fault('forbidden')
    const find = async (tx: Tx, s: Scope) => {
      const identity = await manage(tx, s)
      const ticket = await sources.visitorTicket(tx, s, feature, id)
      if (!ticket || (fetchedAt !== undefined && ticket.fetchedAt !== fetchedAt))
        throw new Fault('conflict')
      return { identity, ticket }
    }
    // A program may read the live figures without starting a local import.
    const found = z.custom<Awaited<ReturnType<typeof find>>>()
    const load = () =>
      actor.kind === 'session'
        ? moduleCommand(feature, db, actor, site, find)
        : moduleQuery(feature, db, actor, site, found, find)
    const { identity, ticket } = await load()
    const authorize = async () =>
      (!pending || (await pending())) && (await load()).ticket.stamp === ticket.stamp
    const connected = managed(ticket)
    // The local ticket survives withdrawal so historical reports stay readable.
    // A live reply or an installation check also needs the current grant.
    const finish = async () => {
      if (
        !(await authorize()) ||
        (connected && !(await connectedTracking.route(db, id, site, identity.domain)))
      )
        throw new Fault('forbidden')
    }
    return {
      authorize,
      connected,
      finish,
      read: () => readSource(actor, identity, id, ticket, authorize),
    }
  }
  async function checkOwner(read: () => Promise<SourceRead>, authorize: () => Promise<boolean>) {
    try {
      if (!runtime.check || !(await authorize())) return 'unavailable'
      const data = await read()
      if (
        data.login.provider !== 'gsc' ||
        !data.token ||
        !['sc-domain:' + data.identity.domain, 'https://' + data.identity.domain + '/'].includes(
          data.target,
        )
      )
        return 'unavailable'
      const status = await runtime.check(data, null, authorize)
      if (!(await authorize())) return 'unavailable'
      return status === 'google' || status === 'permission' ? status : 'unavailable'
    } catch {
      return 'unavailable'
    }
  }
  function schedulePublic(actor: Principal, site: WorkspaceId, input: PublicSchedule) {
    if (actor.kind !== 'session') throw new Fault('forbidden')
    const plan = PublicSchedule.parse(input)
    return workspaceCommand(db, actor, site, async (tx, s) => {
      if (!(await publicSchedules.schedule(tx, s.site, plan))) throw new Fault('conflict')
      return admissions.publicStatus(tx, s)
    })
  }
  async function runPublicSchedule(signal: AbortSignal) {
    if (signal.aborted) return
    const ticket = await publicSchedules.next(db)
    if (!ticket) return
    const authorize = async () =>
      !signal.aborted && (await publicSchedules.active(db, ticket)) && !signal.aborted
    const result = await checkOwner(
      () => readSource(ticket, ticket.identity, ticket.id, ticket, authorize),
      authorize,
    )
    if (!signal.aborted)
      await publicSchedules.finish(
        db,
        ticket,
        result === 'google' ? 'verified' : result === 'permission' ? 'denied' : 'unavailable',
      )
  }
  function publicStart(
    actor: Principal,
    site: WorkspaceId,
    request: string,
    input: PublicAudit,
    signal?: AbortSignal,
  ) {
    return startPublicAudit(
      db,
      actor,
      site,
      request,
      input,
      async (source, pending) => {
        const { authorize, read } = await visitorRead(
          actor,
          site,
          'googleSearch',
          source,
          undefined,
          pending,
        )
        return checkOwner(read, authorize)
      },
      signal,
    )
  }
  const inflight = new Map<string, { until: number; value: Promise<VisitorResult> }>()
  async function live(actor: Principal, site: WorkspaceId, input: VisitorQuery) {
    const { id, fetchedAt, offset } = VisitorQuery.parse(input)
    const { authorize, read, connected, finish } = await visitorRead(
      actor,
      site,
      'monitoring',
      id,
      fetchedAt,
    )
    const now = Date.now()
    for (const [k, v] of inflight) if (v.until <= now) inflight.delete(k)
    const cacheKey = [site, id, fetchedAt, offset].join('/')
    // The relay already combines overlapping reads. A retained answer here
    // could outlive its grant or replace a browser's authorized counter sync.
    let entry = connected ? undefined : inflight.get(cacheKey)
    if (!entry) {
      const value = (async () => {
        let live: RealTime | null = null
        try {
          if (runtime.live)
            live = await runtime.live(await read(), offset, authorize, actor.kind === 'session')
        } catch {
          /* Return no stale data from a failed provider call. */
        }
        return VisitorResult.parse({ workspaceId: site, id, fetchedAt, checkedAt: now, live })
      })()
      entry = { until: now + 20000, value }
      if (!connected) inflight.set(cacheKey, entry)
    }
    const result = await entry.value
    await finish()
    return result
  }
  async function verify(actor: Principal, site: WorkspaceId, input: CheckQuery) {
    const { id, feature } = CheckQuery.parse(input)
    const { authorize, read, finish } = await visitorRead(actor, site, feature, id)
    let auditProof: string | undefined
    let status: CheckResult['status'] = 'unavailable'
    try {
      const data = await read()
      if (data.login.provider === 'umami' && data.login.auth.kind === 'linked')
        auditProof = proof(key, id, data.identity.domain)
      if (runtime.check)
        status = await runtime.check(
          data,
          { ...script, proof: proof(key, id, data.identity.domain) },
          authorize,
        )
    } catch {
      /* An inaccessible page is not a negative ownership check. */
    }
    await finish()
    return CheckResult.parse({
      workspaceId: site,
      id,
      checkedAt: Date.now(),
      status,
      ...(status === 'installed' && auditProof ? { auditProof } : {}),
    })
  }
  function recordedVitals(actor: Principal, site: WorkspaceId, input: RecordedVitalsQuery) {
    return moduleQuery('monitoring', db, actor, site, RecordedVitals, async (tx, s) => {
      const report = await sources.recordedVitals(tx, s, RecordedVitalsQuery.parse(input))
      if (!report) throw new Fault('conflict')
      return report
    })
  }
  async function pageVitals(
    actor: Principal,
    site: WorkspaceId,
    input: VitalPageQuery,
  ): Promise<VitalPageResult> {
    const query = VitalPageQuery.parse(input)
    const { ticket, identity, stamp } = await moduleCommand(
      'monitoring',
      db,
      actor,
      site,
      async (tx, s) => {
        const identity = await manage(tx, s)
        const ticket = await sources.claimVitals(tx, s, query)
        if (!ticket) throw new Fault('conflict')
        return { identity, ticket, stamp: s.stamp }
      },
    )
    if ('ok' in ticket) return ticket
    const { lease, provider, target, sealed, measuredThrough } = ticket
    let result: VitalPageResult
    try {
      const connected = managed(ticket)
      if (!(connected ? tracking : providers.includes(provider)) || !runtime.vitals)
        throw new ProviderError('setup')
      const login =
        sealed === null
          ? { provider: 'tracking' as const }
          : Login.parse(openSealed(key, sealed, sourceContext(identity, query.id, provider, target)))
      if (login.provider !== provider) throw new ProviderError('mismatch')
      const vitals = await runtime.vitals(
        { identity, target, login, ...(connected && { connected: query.id }) },
        measuredThrough,
        query.page,
      )
      result = VitalPageResult.parse({ ok: true, vitals })
    } catch (error) {
      result = { ok: false, issue: problem(error) }
    }
    await moduleCommand('monitoring', db, actor, site, async (tx, s) => {
      await manage(tx, s)
      if (s.stamp !== stamp) throw new Fault('forbidden')
      if (!(await sources.publishVitals(tx, s, query, lease, result))) throw new Fault('conflict')
    })
    return result
  }
  function behavior(actor: Principal, site: WorkspaceId, input: BehaviorQuery) {
    return moduleQuery('monitoring', db, actor, site, Behavior, (tx, s) =>
      sources.behavior(tx, s, BehaviorQuery.parse(input)),
    )
  }
  return {
    status,
    list,
    connect,
    disconnect,
    refresh,
    update,
    schedule,
    runDaily,
    runImpact,
    period,
    localClicks,
    recordedVitals,
    pageVitals,
    live,
    verify,
    publicStart,
    schedulePublic,
    runPublicSchedule,
    publicStatus: (actor: Principal, site: WorkspaceId) => publicStatus(db, actor, site),
    revokePublic: (actor: Principal, site: WorkspaceId, input: PublicApproval) =>
      revokePublic(db, actor, site, input),
    behavior,
    accepts: (id: string, host: string) => db.entry((tx) => sources.accepts(tx, id, host)),
    collect: (id: string, host: string, path: string, rows: Interaction[]) =>
      db.entry((tx) => sources.collect(tx, id, host, path, rows)),
  }
}
export type WebsiteSources = ReturnType<typeof websiteSources>
