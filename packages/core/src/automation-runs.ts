import { randomUUID } from 'node:crypto'
import { scheduledCrawl } from '@crawlfoundry/contracts/automation'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type {
  AutomationRunId,
  AutomationToolKind,
  NotificationBundling,
  NotificationEvent,
  NotificationRuleInput,
  RunLine,
  ScheduleId,
  ScheduleScope,
  TrackingScopeConfig,
} from '@crawlfoundry/contracts/automation'
import { AlertContent } from '@crawlfoundry/contracts/connect-link'
import { MailAddress } from '@crawlfoundry/contracts/mail'
import type { Keyword } from '@crawlfoundry/contracts/keywords'
import { OrderId, type RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { visibilityRunCents } from '@crawlfoundry/contracts/visibility'
import {
  agentPurchases,
  automation,
  bind,
  keywordOrders,
  providerSettings,
  type Database,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { balanceLines } from './supplier-prices.ts'
import { measurementRefresh } from './providers/provider-model-lists.ts'
import type { Transport } from './providers/provider-http.ts'
import { Fault } from './access.ts'
import { logError } from './log.ts'
import {
  addDaysYmd,
  computeNextRunAt,
  scheduleEndsAt,
  toIsoDate,
  zonedParts,
  zonedWallClockToUtcMs,
} from './automation-schedule.ts'
import { lowBudget } from './automation-alerts.ts'
import {
  alertText,
  failedText,
  finishedText,
  type Language,
  lowText,
  type Message,
  reasonText,
  words,
} from './automation-texts.ts'
import { linkEstimate, linkPlans, type MarketLookup } from './automation-links.ts'
import { visibilityEstimate, type VisibilityLookup } from './automation-visibility.ts'
import { affordable, metricCents } from './keyword-refresh.ts'
import { crossedLimits } from './watch-alerts.ts'
import { orderChunks, preparePlan, price, purchaseKey, rateScope, sumLines } from './keyword-quote.ts'

export type EstimateOutcome = {
  estimatedRunCents: number
  itemCount: number
  cachedCount: number
  priceValidUntil: number | null
  rateVersion: number | null
  lines?: RunLine[]
  linkLists?: { list: 'referrers' | 'lostLinks'; rows: number; maximumCents: number }[]
  // Where answers cost up to a maximum: the smallest limit that covers a run and the advised one.
  needCents?: number
  advisedCents?: number
}

export const trackingChunks = (site: WorkspaceId, keywords: readonly Keyword[]) =>
  orderChunks(site, 'tracking', keywords)

// Only a protected schedule measures a sudden loss a second time.
export const vulnerable = (
  tx: Tx,
  site: WorkspaceId,
  config: TrackingScopeConfig,
  keywords: readonly Keyword[],
  rates: RateCard | undefined,
) =>
  keywordOrders.vulnerable(
    tx,
    site,
    config.protect && rates ? keywords.map((k) => k.id) : [],
    rates ? rateScope(rates) : '',
    rates?.channel ?? 'selfhost',
    config.depth,
  )

const purchases = (
  site: WorkspaceId,
  chunk: readonly Keyword[],
  kind: 'tracking' | 'metrics' = 'tracking',
) => new Set(chunk.map((keyword) => purchaseKey(site, kind, keyword))).size

const free: EstimateOutcome = {
  estimatedRunCents: 0,
  itemCount: 0,
  cachedCount: 0,
  priceValidUntil: null,
  rateVersion: null,
}
// What one run costs that measures these keywords. known: those a protected schedule may
// have to measure a second time.
export function trackingCost(
  site: WorkspaceId,
  config: TrackingScopeConfig,
  keywords: readonly Keyword[],
  known: ReadonlySet<Keyword['id']>,
  rates: RateCard | undefined,
): EstimateOutcome {
  const quantities = trackingChunks(site, keywords).map((chunk) => ({
    units: purchases(site, chunk),
    rechecks: purchases(
      site,
      chunk.filter((k) => known.has(k.id)),
    ),
  }))
  // Each order rounds separately. Direct accounts pay the supplier and owe the wallet zero.
  const priced = (all: boolean) => {
    const costs = rates
      ? quantities.map(({ units, rechecks }) =>
          price(rates, 'tracking', config.depth, units, config.protect, all ? units : rechecks),
        )
      : []
    const own = rates?.channel === 'selfhost'
    const cents = costs.reduce((sum, cost) => sum + (own ? cost.exposureCents : cost.maximumCents), 0)
    return { costs, cents }
  }
  const { costs, cents: estimatedRunCents } = priced(false)
  const lines = sumLines(costs.map((cost) => cost.lines ?? []))
  if (estimatedRunCents > 2147483647) throw new Fault('limit_reached')
  return {
    estimatedRunCents,
    itemCount: keywords.length,
    // Once every keyword has a position, each can need its second measurement.
    advisedCents: Math.ceil(priced(true).cents * 1.25),
    cachedCount: keywords.length - quantities.reduce((sum, { units }) => sum + units, 0),
    ...(lines.length && { lines }),
    priceValidUntil: rates?.validUntil ?? null,
    rateVersion: rates?.priceVersion ?? null,
  }
}
export async function checkScheduledCrawl(tx: Tx, scope: Scope, config: ScheduleScope) {
  if (config.kind !== 'audit') return
  if (!scheduledCrawl(config)) {
    if (config.mode === 'render' || config.mode === 'sample' || config.render)
      throw new Fault('invalid_request', {
        fields: [{ path: config.render ? 'scope.render' : 'scope.mode', issue: 'not_supported' }],
      })
    const path = config.mode === 'list' || config.urls ? 'scope.urls' : 'scope'
    throw new Fault('invalid_request', { fields: [{ path, issue: 'invalid_value' }] })
  }
  const issue = await automation.auditScheduleIssue(tx, scope, config)
  if (issue) throw new Fault('invalid_request', { fields: [{ path: 'scope', issue }] })
}

export async function estimateScopeCost(
  tx: Tx,
  scope: Scope,
  toolKind: AutomationToolKind,
  config: ScheduleScope,
  rates: RateCard | undefined,
  getMarket?: MarketLookup,
  getVisibility?: VisibilityLookup,
): Promise<EstimateOutcome> {
  if (toolKind === 'audit') {
    if (config.kind !== 'audit') throw new Fault('invalid_request')
    await checkScheduledCrawl(tx, scope, config)
    return { ...free, itemCount: config.urls?.length ?? config.maxPages }
  }
  if (toolKind === 'tracking' && config.kind === 'tracking') {
    const keywords = await automation.loadTrackingKeywordsForSchedule(tx, scope.site, config)
    const known = await vulnerable(tx, scope.site, config, keywords, rates)
    const cost = trackingCost(scope.site, config, keywords, known, rates)
    if (!cost.lines || !rates || !(await agentPurchases.throughConnect(tx))) return cost
    return { ...cost, lines: balanceLines(cost.lines, rates.eurPerUsd) }
  }

  if (config.kind === 'metrics') {
    // The most a run can cost: every keyword whose figures the schedule keeps up to date.
    const keywords = await automation.metricKeywords(tx, scope.site, config, false)
    const parts = orderChunks(scope.site, 'metrics', keywords).map((chunk) =>
      purchases(scope.site, chunk, 'metrics'),
    )
    const estimatedRunCents = rates
      ? parts.reduce((sum, units) => sum + metricCents(rates, units), 0)
      : 0
    if (estimatedRunCents > 2147483647) throw new Fault('limit_reached')
    return {
      estimatedRunCents,
      itemCount: keywords.length,
      cachedCount: keywords.length - parts.reduce((sum, units) => sum + units, 0),
      priceValidUntil: rates?.validUntil ?? null,
      rateVersion: rates?.priceVersion ?? null,
    }
  }

  if (toolKind === 'links') {
    const plans = await linkEstimate(tx, scope, getMarket, config.kind === 'links' && config.lostLinks)
    const plan = plans?.[0]
    return {
      estimatedRunCents: plans?.reduce((sum, item) => sum + item.maximumCents, 0) ?? 0,
      ...(plans &&
        plans.length > 1 && {
          linkLists: plans.map(({ lost, rows, maximumCents }) => ({
            list: lost ? ('lostLinks' as const) : ('referrers' as const),
            rows,
            maximumCents,
          })),
        }),
      itemCount: plan?.rows ?? 0,
      cachedCount: 0,
      priceValidUntil: plan?.validUntil ?? null,
      rateVersion: plan?.priceVersion ?? null,
    }
  }

  if (config.kind === 'visibility') {
    const { terms, questions } = await visibilityEstimate(tx, scope, config, getVisibility)
    const cost = terms && visibilityRunCents(terms.lines, questions)
    return {
      estimatedRunCents: cost?.estimated ?? 0,
      ...(cost && { needCents: cost.need, advisedCents: cost.advised }),
      itemCount: questions * config.providers.length,
      cachedCount: 0,
      priceValidUntil: null,
      rateVersion: terms?.priceVersion ?? null,
    }
  }

  // Reports and the index watch cost nothing. The other tools belong to their areas.
  return free
}

export function nextDigestDueAt(
  nowMs: number,
  bundling: NotificationBundling,
  timeZone = 'Europe/Berlin',
): number | null {
  if (bundling === 'immediate') return null
  const p = zonedParts(nowMs, timeZone)
  const todayIso = toIsoDate(p.year, p.month, p.day)
  if (bundling === 'daily_08') {
    const today08 = zonedWallClockToUtcMs(
      { year: p.year, month: p.month, day: p.day },
      { hour: 8, minute: 0 },
      timeZone,
    )
    if (today08 > nowMs) return today08
    const tomorrow = addDaysYmd({ year: p.year, month: p.month, day: p.day }, 1)
    return zonedWallClockToUtcMs(tomorrow, { hour: 8, minute: 0 }, timeZone)
  }
  // weekly Monday 08:00 local time
  for (let offset = 0; offset <= 7; offset++) {
    const ymd = addDaysYmd({ year: p.year, month: p.month, day: p.day }, offset)
    const wd = new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day)).getUTCDay()
    if (wd === 1) {
      const cand = zonedWallClockToUtcMs(ymd, { hour: 8, minute: 0 }, timeZone)
      if (cand > nowMs && toIsoDate(ymd.year, ymd.month, ymd.day) >= todayIso) return cand
    }
  }
  return nowMs + 7 * 86_400_000
}

export function defaultRulesForCreator(
  rules: NotificationRuleInput[] | undefined,
  creatorId: string,
): NotificationRuleInput[] {
  const base = rules ?? [
    {
      event: 'failed',
      enabled: true,
      threshold: null,
      channels: ['in_app'],
      recipients: [creatorId],
      bundling: 'immediate',
    },
  ]
  return base.map((r) => ({
    ...r,
    recipients: r.recipients.length > 0 ? r.recipients : [creatorId],
  }))
}

async function sendAlert(
  tx: Tx,
  queue: Database['queue'],
  ids: string[],
  template: 'alert' | 'digest',
  key: string,
  recipient: string,
  language: Language,
  type: NotificationEvent,
  domain: string,
) {
  const to = MailAddress.parse(recipient)
  const data = AlertContent.parse({ type, domain, count: ids.length })
  await automation.enqueueAutomationMail(tx, queue, ids, {
    key,
    template,
    language,
    to,
    domain: data.domain,
  })
}

async function emitForDecision(
  tx: Tx,
  queue: Database['queue'],
  scheduleId: ScheduleId,
  event: NotificationEvent,
  text: Message,
  detail: Record<string, unknown> | null,
  nowMs: number,
  // What happened, the same after a retry. One mail per person, event and occasion.
  occasion: string,
  timeZone = 'Europe/Berlin',
  // A paused schedule must reach someone even when its creator lost access.
  reachReaders = false,
  // A limit answers only to the rule that set it.
  onlyRule?: string,
) {
  const ctx = await automation.notificationContext(tx, scheduleId)
  if (!ctx) return
  let delivered = 0

  const matchingRules = ctx.rules.filter(
    (r) => r.enabled && r.event === event && (!onlyRule || r.id === onlyRule),
  )
  // The rule was switched off since the run was read, or the member wants no such message.
  // Only an event nobody has decided about still reaches the creator.
  const off = onlyRule !== undefined || ctx.rules.some((r) => r.event === event)
  if (off && !matchingRules.length && !reachReaders) return
  const recipientsFallback = ctx.createdBy
  // memberEmails only lists members who may still read this website.
  const allowed = (userId: string) => Object.hasOwn(ctx.memberEmails, userId)
  const languageOf = (userId: string): Language => ctx.memberLanguages[userId] ?? 'de'

  const targets: Array<{
    ruleId: string | null
    channels: Array<'in_app' | 'email'>
    recipients: string[]
    bundling: NotificationBundling
  }> =
    matchingRules.length > 0
      ? matchingRules.map((r) => ({
          ruleId: r.id,
          channels: r.channels,
          recipients: r.recipients.length > 0 ? r.recipients : [recipientsFallback],
          bundling: r.bundling,
        }))
      : [
          {
            ruleId: null,
            channels: ['in_app'],
            recipients: [recipientsFallback],
            bundling: 'immediate',
          },
        ]

  // Prefer one immediate message when two rules match the same event.
  const selected = new Set<string>()
  for (const target of targets.sort(
    (a, b) => Number(b.bundling === 'immediate') - Number(a.bundling === 'immediate'),
  )) {
    const wantsInApp = target.channels.includes('in_app')
    const wantsEmail = target.channels.includes('email')
    if (!wantsInApp && !wantsEmail) continue
    for (const userId of new Set(target.recipients)) {
      if (!allowed(userId)) continue
      const language = languageOf(userId)
      const { title, message } = text(language)
      const email = wantsEmail && !selected.has(userId) ? ctx.memberEmails[userId] : undefined
      if (!email && !wantsInApp) continue
      if (email) selected.add(userId)
      const immediate = target.bundling === 'immediate'
      delivered++
      const id = await automation.recordNotification(tx, {
        workspaceId: ctx.workspaceId,
        organizationId: ctx.organizationId,
        scheduleId: ctx.scheduleId,
        ruleId: target.ruleId,
        recipientUserId: userId,
        event,
        title,
        message,
        detail: event === 'threshold_reached' ? detail : { ...detail, runId: occasion },
        deliveredInApp: wantsInApp,
        deliveredEmail: false,
        emailDigestStatus: email ? 'pending' : null,
        emailDigestDueAt: email
          ? immediate
            ? nowMs
            : nextDigestDueAt(nowMs, target.bundling, timeZone)
          : null,
      })
      if (email && immediate)
        await sendAlert(
          tx,
          queue,
          [id],
          'alert',
          `auto:${occasion}:${event}:${userId}`,
          email,
          language,
          event,
          ctx.domain,
        )
    }
  }
  if (delivered > 0 || !reachReaders) return
  for (const userId of Object.keys(ctx.memberEmails)) {
    await automation.recordNotification(tx, {
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      scheduleId: ctx.scheduleId,
      ruleId: null,
      recipientUserId: userId,
      event,
      ...text(languageOf(userId)),
      detail,
      deliveredInApp: true,
      deliveredEmail: false,
      emailDigestStatus: null,
      emailDigestDueAt: null,
    })
  }
}

// These look at what is stored and are over at once.
const done = new Set<string>(['admit_index', 'admit_watch'])
// Only admitted or rejected runs have a durable receipt.
function claimSummary(claim: automation.ClaimResult) {
  if (!('runId' in claim)) return null
  const started =
    claim.decision === 'admit_audit' ||
    claim.decision === 'admit_site_crawl' ||
    claim.decision === 'admit_tracking' ||
    claim.decision === 'admit_links' ||
    claim.decision === 'admit_visibility' ||
    claim.decision === 'admit_report'
  return {
    runId: claim.runId,
    status: started ? 'started' : done.has(claim.decision) ? 'completed' : claim.decision,
    ...(claim.decision === 'admit_audit' || claim.decision === 'admit_site_crawl'
      ? { operationId: claim.operationId }
      : {}),
    ...(claim.decision === 'admit_tracking' ? { keywordOrderId: claim.delivery.id } : {}),
    ...('reason' in claim ? { reason: claim.reason } : {}),
  }
}

// The rates for one workspace. Installation profiles derive a card per workspace.
export type RateLookup = (s?: { site: string; org?: string; customer?: string }) => RateCard | undefined

// The ranking orders of one run: every keyword of the scope in orders of at most 100.
async function trackingPlans(
  tx: Tx,
  schedule: Pick<automation.DueSchedule, 'id' | 'workspaceId' | 'organizationId' | 'toolKind' | 'scope'>,
  slotAt: number,
  nowMs: number,
  second: boolean,
  getRates?: RateLookup,
) {
  if (schedule.toolKind !== 'tracking' || schedule.scope.kind !== 'tracking') return null
  const scope = { site: schedule.workspaceId, org: schedule.organizationId }
  const rates = getRates?.(scope)
  if (!rates || rates.validUntil <= nowMs) return null
  const config = schedule.scope
  const keywords = await automation.loadTrackingKeywordsForSchedule(tx, scope.site, config)
  if (keywords.length === 0) return null
  const plans = (rechecks: ReadonlySet<Keyword['id']>) =>
    trackingChunks(scope.site, keywords).map((chunk) =>
      preparePlan(
        scope,
        OrderId.parse(randomUUID()),
        rates,
        {
          kind: 'tracking',
          depth: config.depth,
          fresh: config.fresh ?? false,
          targets: chunk.map((k) => ({ id: k.id, version: k.version })),
        },
        chunk,
        new Map(),
        nowMs,
        undefined,
        { protect: config.protect === true, rechecks },
      ),
    )
  const known = second
    ? await vulnerable(tx, scope.site, config, keywords, rates)
    : new Set<Keyword['id']>()
  const complete = plans(known)
  if (!known.size) return { orders: complete }
  // The limits of the schedule may cover the measurement but not a second one. A run
  // without it is worth more than none. Below that the claim refuses as before.
  const room = await automation.trackingRoom(tx, schedule.id, slotAt)
  const cents = complete.reduce(
    (sum, plan) => sum + (rates.channel === 'selfhost' ? plan.exposureCents : plan.quote.maximumCents),
    0,
  )
  const single = () => plans(new Set())
  return room !== null && cents > room ? { orders: single() } : { orders: complete, single }
}

// Figures that are too old, the oldest first and only as many as the limits of the schedule
// cover. The rest follows on the next date.
async function metricPlans(
  tx: Tx,
  schedule: SlotSchedule,
  slotAt: number,
  nowMs: number,
  getRates?: RateLookup,
) {
  if (schedule.scope.kind !== 'metrics') return null
  const scope = { site: schedule.workspaceId, org: schedule.organizationId }
  const rates = getRates?.(scope)
  if (!rates || rates.validUntil <= nowMs) return null
  const due = await automation.metricKeywords(tx, scope.site, schedule.scope, true)
  const room = await automation.trackingRoom(tx, schedule.id, slotAt)
  const covered = affordable(scope.site, rates, due, room ?? 0)
  // Not even one fits. The claim names the limit that refuses it.
  const chosen = covered.length ? covered : due.slice(0, 1)
  return orderChunks(scope.site, 'metrics', chosen).map((chunk) =>
    preparePlan(
      scope,
      OrderId.parse(randomUUID()),
      rates,
      {
        kind: 'metrics',
        depth: null,
        fresh: false,
        targets: chunk.map(({ id, version }) => ({ id, version })),
      },
      chunk,
      new Map(),
      nowMs,
    ),
  )
}

type TrackingOrders = Awaited<ReturnType<typeof trackingPlans>>

// The balance, the daily limit or the risk limit covers no second measurement.
export class SecondNotCovered extends Error {}

const uncovered: ReadonlySet<string> = new Set(['denied', 'insufficient_balance', 'agent_budget'])
// The money may still cover the measurement itself. The refused attempt is undone
// completely, its run included, then the same slot is claimed exactly once without the
// second measurement. "Run now" repeats its whole command instead: the database accepts
// a requester only for a run created directly in the transaction, not in a savepoint.
async function claimTracking(
  tx: Tx,
  queue: Database['queue'],
  scheduleId: ScheduleId,
  slotAt: number,
  plans: TrackingOrders,
  interactive: boolean,
) {
  const single = plans?.single
  if (single) {
    const attempt = async (inner: Tx) => {
      const claim = await automation.claimAndAdmitSlot(inner, queue, scheduleId, slotAt, plans.orders)
      if (claim?.decision === 'blocked_budget' && uncovered.has(claim.reason ?? ''))
        throw new SecondNotCovered()
      return claim
    }
    if (interactive) return attempt(tx)
    try {
      return await tx.transaction(attempt)
    } catch (error) {
      if (!(error instanceof SecondNotCovered)) throw error
    }
  }
  return automation.claimAndAdmitSlot(tx, queue, scheduleId, slotAt, single?.() ?? plans?.orders)
}

type SlotSchedule = Pick<
  automation.DueSchedule,
  'id' | 'workspaceId' | 'organizationId' | 'toolKind' | 'name' | 'scope' | 'rhythm'
>

// Nothing runs any more until a person looks at it.
const pauses = (tool: SlotSchedule['toolKind'], reason: string | null) =>
  reason === 'creator_permission' ||
  reason === 'agent_access' ||
  (tool === 'links' && reason === 'total_cap_exceeded') ||
  (tool === 'visibility' && reason === 'price_changed')

// One slot of one schedule, planned by the worker or started by "Run now". A planned date
// moves on under the claim's lock. "Run now" never moves the planned date.
export async function runSlot(
  tx: Tx,
  queue: Database['queue'],
  schedule: SlotSchedule,
  slotAt: number,
  nowMs: number,
  requester: Scope | null,
  getRates?: RateLookup,
  getMarket?: MarketLookup,
  second = true,
) {
  // A planned date whose successor is already due was missed. It stays visible as a gap and
  // the schedule moves to the latest due date. Missed report editions keep their own rule.
  if (!requester && schedule.toolKind !== 'reports') {
    let latest = slotAt
    let missed = 0
    for (
      let next = computeNextRunAt(schedule.rhythm, slotAt + 1, false);
      next !== null && next <= nowMs && missed < 100_000;
      next = computeNextRunAt(schedule.rhythm, next + 1, false)
    ) {
      latest = next
      missed++
    }
    if (missed > 0) {
      await automation.missSlot(tx, schedule.id, slotAt, latest, missed)
      return { decision: 'missed' as const }
    }
  }
  const claim =
    schedule.toolKind === 'audit' && schedule.scope.kind === 'audit'
      ? await automation.claimAndAdmitSlot(
          tx,
          queue,
          schedule.id,
          slotAt,
          scheduledCrawl(schedule.scope),
        )
      : schedule.toolKind === 'links'
        ? await automation.claimAndAdmitSlot(
            tx,
            queue,
            schedule.id,
            slotAt,
            await linkPlans(tx, schedule, nowMs, getMarket),
          )
        : schedule.toolKind === 'metrics'
          ? await automation.claimAndAdmitSlot(
              tx,
              queue,
              schedule.id,
              slotAt,
              await metricPlans(tx, schedule, slotAt, nowMs, getRates),
            )
          : await claimTracking(
              tx,
              queue,
              schedule.id,
              slotAt,
              await trackingPlans(tx, schedule, slotAt, nowMs, second, getRates),
              requester !== null,
            )
  if (!claim) throw new Fault('not_found')

  const lastRes = claimSummary(claim)
  if (!requester) {
    // A deferred date stays due and is tried again on the next tick.
    if (lastRes || (claim.decision === 'duplicate' && claim.stale === true))
      await automation.advanceSchedule(
        tx,
        schedule.id,
        computeNextRunAt(schedule.rhythm, slotAt + 1, false),
        lastRes ? nowMs : null,
        lastRes,
      )
  } else if (lastRes) {
    // Admission reserves against the schedule creator. Record the click with
    // the same authenticated workspace scope that authorized this command.
    await bind(tx, requester, 'start')
    await automation.noteRun(tx, schedule.id, nowMs, lastRes)
  }

  const zone = schedule.rhythm.timezone
  if (claim.decision === 'blocked_quota') {
    await emitForDecision(
      tx,
      queue,
      schedule.id,
      'budget_low',
      words(schedule.name, 'quota', (language) =>
        language === 'de'
          ? `Der Lauf ist gesperrt. Du hast die Monatsgrenze erreicht. Plane seltener.`
          : `Monthly limit reached. The run was blocked. Schedule fewer runs.`,
      ),
      { runId: claim.runId, reason: claim.reason },
      nowMs,
      claim.runId,
      zone,
    )
  } else if (claim.decision === 'blocked_budget') {
    await emitForDecision(
      tx,
      queue,
      schedule.id,
      'budget_low',
      words(
        schedule.name,
        pauses(schedule.toolKind, claim.reason) ? 'paused' : 'budget',
        (language) =>
          `${language === 'de' ? 'Geplante Ausführung wurde nicht gestartet.' : 'The scheduled run did not start.'} ${reasonText(claim.reason, language)}`,
      ),
      { runId: claim.runId, reason: claim.reason },
      nowMs,
      claim.runId,
      zone,
      pauses(schedule.toolKind, claim.reason),
    )
  } else if (claim.decision === 'failed') {
    await emitForDecision(
      tx,
      queue,
      schedule.id,
      'failed',
      words(
        schedule.name,
        pauses(schedule.toolKind, claim.reason) ? 'paused' : 'notStarted',
        (language) =>
          `${language === 'de' ? 'Geplante Ausführung konnte nicht gestartet werden.' : 'The scheduled run could not start.'} ${reasonText(claim.reason, language)}`,
      ),
      { runId: claim.runId, reason: claim.reason },
      nowMs,
      claim.runId,
      zone,
      pauses(schedule.toolKind, claim.reason),
    )
  } else if (claim.decision === 'completed') {
    await emitForDecision(
      tx,
      queue,
      schedule.id,
      'finished',
      words(schedule.name, 'started', (language) =>
        language === 'de' ? 'Automatisierte Ausführung abgeschlossen.' : 'The scheduled run finished.',
      ),
      { runId: claim.runId, costCents: claim.costCents },
      nowMs,
      claim.runId,
      zone,
    )
  }
  return claim
}

// One due slot in its own transaction. A slot that cannot start is closed as failed and the
// schedule moves to its next date, so it never blocks the others.
async function plannerSlot(
  db: Database,
  item: automation.DueSchedule,
  clock: () => number,
  getRates?: RateLookup,
  getMarket?: MarketLookup,
) {
  const n = clock()
  if (item.nextRunAt > n) return
  const end = scheduleEndsAt(item.rhythm)
  // The slot itself may still be in the allowed range after downtime. The
  // schedule's exclusive end also limits when a new order may be started.
  if (end !== null && item.nextRunAt < end && n >= end) {
    await automation.failSlot(db, item.id, item.nextRunAt, null, 'schedule_ended')
    return
  }
  try {
    await db.process((tx) => runSlot(tx, db.queue, item, item.nextRunAt, n, null, getRates, getMarket))
  } catch (error) {
    const next = computeNextRunAt(item.rhythm, item.nextRunAt + 1, false)
    const closed = await automation.failSlot(db, item.id, item.nextRunAt, next, 'start_error')
    if (!closed) throw error
  }
}

// Both the inline planner and the queue producer share one public lookup per cycle.
async function refreshDue(db: Database, due: automation.DueSchedule[], send?: Transport) {
  const refresh = measurementRefresh(send)
  // Admission checks the prices again, so a failed refresh never holds back the other schedules.
  async function attempt<T>(work: () => Promise<T>) {
    try {
      return await work()
    } catch (error) {
      logError('automation.prices_failed', error)
      return null
    }
  }
  const updates = await Promise.all(
    due
      .filter((item) => item.toolKind === 'visibility')
      .map(({ id, nextRunAt }) =>
        attempt(async () => {
          const stale = await db.process((tx) => providerSettings.staleMeasurements(tx, id, nextRunAt))
          return stale.length ? refresh(id, nextRunAt, stale) : null
        }),
      ),
  )
  for (const update of updates) if (update) await attempt(() => db.process(update))
}

export async function runAutomationPlannerTick(
  db: Database,
  getRates?: RateLookup,
  clock: () => number = Date.now,
  getMarket?: MarketLookup,
  publicPrices?: Transport,
) {
  const n = clock()
  const due = await automation.dueSchedules(db, n, 20)
  await refreshDue(db, due, publicPrices)
  for (const item of due) await plannerSlot(db, item, clock, getRates, getMarket)
  return due.length
}

export async function enqueueDueAutomationDeliveries(db: Database, clock: () => number = Date.now) {
  const n = clock()
  const due = await automation.dueSchedules(db, n, 25)
  await refreshDue(db, due)
  let queued = 0
  for (const item of due) {
    const id = await automation.enqueueSlotJob(db, {
      v: 1,
      scheduleId: item.id,
      slotAt: item.nextRunAt,
      toolKind: item.toolKind,
      estimatedRunCents: item.estimatedRunCents,
    })
    if (id) queued++
  }
  return queued
}

export async function processAutomationDelivery(
  db: Database,
  delivery: automation.AutomationDelivery,
  getRates?: RateLookup,
  clock: () => number = Date.now,
  getMarket?: MarketLookup,
) {
  // Exactly the queued schedule and date, idempotent under the (schedule_id, slot_at) barrier.
  const item = await automation.dueSlot(db, delivery.scheduleId, delivery.slotAt, clock())
  if (item?.toolKind === delivery.toolKind) await plannerSlot(db, item, clock, getRates, getMarket)
}

// All messages of one finished run in one transaction with its state. A restart either
// finds the run untouched or done, so nothing is lost and nothing is sent twice.
async function reportRun(db: Database, runId: AutomationRunId, nowMs: number) {
  await db.process(async (tx) => {
    const facts = await automation.alertFacts(tx, runId)
    if (!facts) return
    const crossed = await crossedLimits(tx, facts, nowMs)
    // Its answers are still being counted. The next tick asks again.
    if (!crossed) return
    const { scheduleId, scheduleName, status, rules } = facts
    const send = (
      event: NotificationEvent,
      title: Parameters<typeof words>[1],
      message: Parameters<typeof words>[2],
      detail: Record<string, unknown> | null,
      occasion: string = runId,
      rule?: string,
    ) =>
      emitForDecision(
        tx,
        db.queue,
        scheduleId,
        event,
        words(scheduleName, title, message),
        detail,
        nowMs,
        occasion,
        undefined,
        title === 'paused',
        rule,
      )
    if (pauses(facts.toolKind, facts.reason))
      await send('failed', 'paused', (language) => reasonText(facts.reason, language), facts.summary)
    else if (status === 'completed') {
      const outcome = {
        cents: facts.costCents ?? 0,
        partial: facts.toolKind === 'links' && facts.summary?.complete !== true,
        lostPartial: facts.summary?.lostPartial === true || facts.links?.partial === true,
        lostMissing: facts.summary?.lostMissing === true,
        noComparison: facts.toolKind === 'links' && !facts.links,
        unchecked: facts.toolKind === 'index' && !facts.index,
      }
      // Looking around is no news of its own.
      if (facts.toolKind !== 'watch')
        await send('finished', 'finished', (language) => finishedText(outcome, language), facts.summary)
    } else
      await send('failed', 'failed', (language) => failedText(facts.reason, language), facts.summary)
    for (const { rule, alert } of crossed)
      await send(
        'threshold_reached',
        'threshold',
        (language) => alertText(alert, language),
        { ...alert, runId },
        `${runId}:${rule}`,
        rule,
      )
    const { state, fresh } = lowBudget(facts)
    if (fresh.length && rules.some((rule) => rule.event === 'budget_low'))
      await send('budget_low', 'low', (language) => lowText(fresh, language), { runId, low: fresh })
    await automation.closeAlerts(tx, runId, state)
  })
}

async function sendDigest(db: Database, entries: automation.PendingDigestItem[]) {
  const first = entries[0]!
  await db.process((tx) =>
    sendAlert(
      tx,
      db.queue,
      entries.map((entry) => entry.id),
      'digest',
      `auto-digest:${first.recipientUserId}:${first.organizationId}:${first.id}`,
      first.recipientEmail,
      first.language,
      first.event,
      first.domain,
    ),
  )
}

export async function reconcileAutomationCompletions(db: Database, clock: () => number = Date.now) {
  const n = clock()
  const completed = await automation.completeRuns(db, n)
  // Also runs an earlier tick completed without getting to their messages. One broken run
  // never holds back the others. It is tried again on the next tick.
  const problems: unknown[] = []
  for (const id of await automation.pendingAlerts(db)) {
    try {
      await reportRun(db, id, n)
    } catch (error) {
      problems.push(error)
    }
  }

  // Flush due 08:00 / weekly email digests, one per recipient, site and event. Each has its own
  // transaction, so a broken one never holds back the others.
  const digests = Map.groupBy(await automation.pendingDigests(db, n), (entry) =>
    JSON.stringify([entry.recipientUserId, entry.organizationId, entry.workspaceId, entry.event]),
  )
  for (const entries of digests.values()) {
    try {
      await sendDigest(db, entries)
    } catch (error) {
      problems.push(error)
    }
  }

  if (problems.length) throw new AggregateError(problems, 'Schedule alerts failed')
  return completed.length
}
