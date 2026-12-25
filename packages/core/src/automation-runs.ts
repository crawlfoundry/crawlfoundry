import { randomUUID } from 'node:crypto'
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
import type { Keyword } from '@crawlfoundry/contracts/keywords'
import { OrderId, type RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { visibilityRunCents } from '@crawlfoundry/contracts/visibility'
import {
  automation,
  bind,
  keywordOrders,
  type Database,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import {
  addDaysYmd,
  computeNextRunAt,
  scheduleEndsAt,
  toIsoDate,
  zonedParts,
  zonedWallClockToUtcMs,
} from './automation-schedule.ts'
import { alertText, evaluateAlert, lowBudget } from './automation-alerts.ts'
import { linkEstimate, linkPlans, type MarketLookup } from './automation-links.ts'
import { visibilityEstimate, type VisibilityLookup } from './automation-visibility.ts'
import { preparePlan, price, purchaseKey, rateScope, sumLines } from './keyword-quote.ts'

type EstimateOutcome = {
  estimatedRunCents: number
  itemCount: number
  cachedCount: number
  priceValidUntil: number | null
  rateVersion: number | null
  lines?: RunLine[]
}

// An order holds at most 100 keywords. A ranking run is split into orders of that size,
// and keywords that share one purchase stay in the same order.
const orderSize = 100
export function trackingChunks(site: WorkspaceId, keywords: readonly Keyword[]): Keyword[][] {
  const groups = new Map<string, Keyword[]>()
  for (const keyword of keywords) {
    const key = purchaseKey(site, 'tracking', keyword)
    const group = groups.get(key)
    if (group) group.push(keyword)
    else groups.set(key, [keyword])
  }
  const chunks: Keyword[][] = []
  let current: Keyword[] = []
  for (const group of groups.values()) {
    if (current.length > 0 && current.length + group.length > orderSize) {
      chunks.push(current)
      current = []
    }
    current.push(...group)
  }
  if (current.length > 0) chunks.push(current)
  return chunks
}

// Only a protected schedule measures a sudden loss a second time.
const vulnerable = (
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

const purchases = (site: WorkspaceId, chunk: readonly Keyword[]) =>
  new Set(chunk.map((keyword) => purchaseKey(site, 'tracking', keyword))).size

export async function estimateScopeCost(
  tx: Tx,
  scope: Scope,
  toolKind: AutomationToolKind,
  config: ScheduleScope,
  rates: RateCard | undefined,
  getMarket?: MarketLookup,
  getVisibility?: VisibilityLookup,
): Promise<EstimateOutcome> {
  if (toolKind === 'audit' || toolKind === 'reports' || toolKind === 'index') {
    return {
      estimatedRunCents: 0,
      itemCount: 0,
      cachedCount: 0,
      priceValidUntil: null,
      rateVersion: null,
    }
  }

  if (toolKind === 'tracking' && config.kind === 'tracking') {
    const keywords = await automation.loadTrackingKeywordsForSchedule(tx, scope.site, config)
    const known = await vulnerable(tx, scope.site, config, keywords, rates)
    const quantities = trackingChunks(scope.site, keywords).map((chunk) => ({
      units: purchases(scope.site, chunk),
      rechecks: purchases(
        scope.site,
        chunk.filter((k) => known.has(k.id)),
      ),
    }))
    // Each order rounds separately. Direct accounts pay the supplier and owe the wallet zero.
    const costs = rates
      ? quantities.map(({ units, rechecks }) =>
          price(rates, 'tracking', config.depth, units, config.protect, rechecks),
        )
      : []
    const estimatedRunCents = costs.reduce(
      (sum, cost) => sum + (rates?.channel === 'selfhost' ? cost.exposureCents : cost.maximumCents),
      0,
    )
    const lines = sumLines(costs.map((cost) => cost.lines ?? []))
    if (estimatedRunCents > 2147483647) throw new Fault('limit_reached')
    return {
      estimatedRunCents,
      itemCount: keywords.length,
      cachedCount: keywords.length - quantities.reduce((sum, { units }) => sum + units, 0),
      ...(lines.length && { lines }),
      priceValidUntil: rates?.validUntil ?? null,
      rateVersion: rates?.priceVersion ?? null,
    }
  }

  if (toolKind === 'links') {
    const plan = await linkEstimate(tx, scope, getMarket)
    return {
      estimatedRunCents: plan?.maximumCents ?? 0,
      itemCount: plan?.rows ?? 0,
      cachedCount: 0,
      priceValidUntil: plan?.validUntil ?? null,
      rateVersion: plan?.priceVersion ?? null,
    }
  }

  if (config.kind === 'visibility') {
    const { terms, questions } = await visibilityEstimate(tx, scope, config, getVisibility)
    return {
      estimatedRunCents: terms ? visibilityRunCents(terms.lines, questions).estimated : 0,
      itemCount: questions * config.providers.length,
      cachedCount: 0,
      priceValidUntil: null,
      rateVersion: terms?.priceVersion ?? null,
    }
  }

  const nominal: Record<
    Exclude<AutomationToolKind, 'audit' | 'tracking' | 'reports' | 'links' | 'visibility' | 'index'>,
    number
  > = {
    competitors: 250,
    market: 450,
  }
  return {
    estimatedRunCents: nominal[toolKind as keyof typeof nominal] ?? 0,
    itemCount: 1,
    cachedCount: 0,
    priceValidUntil: null,
    rateVersion: null,
  }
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

async function emitForDecision(
  tx: Tx,
  queue: Database['queue'],
  scheduleId: ScheduleId,
  event: NotificationEvent,
  title: string,
  message: string,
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

  for (const target of targets) {
    const wantsInApp = target.channels.includes('in_app')
    const wantsEmail = target.channels.includes('email')
    if (!wantsInApp && !wantsEmail) continue
    for (const userId of new Set(target.recipients)) {
      if (!allowed(userId)) continue
      let emailSent = false
      let digestStatus: 'pending' | null = null
      let digestDue: number | null = null

      const email = wantsEmail ? ctx.memberEmails[userId] : undefined
      if (email && target.bundling === 'immediate') {
        const res = await automation.enqueueAutomationMail(tx, queue, {
          key: `auto:${occasion}:${event}:${userId}`,
          to: email,
          subject: `[CrawlFoundry] ${title}`,
          text: `${message}\n\nWebsite: ${ctx.domain}\nZeitplan: ${ctx.scheduleName}`,
        })
        emailSent = res.queued
      } else if (wantsEmail && target.bundling !== 'immediate') {
        digestStatus = 'pending'
        digestDue = nextDigestDueAt(nowMs, target.bundling, timeZone)
      }

      delivered++
      await automation.recordNotification(tx, {
        workspaceId: ctx.workspaceId,
        organizationId: ctx.organizationId,
        scheduleId: ctx.scheduleId,
        ruleId: target.ruleId,
        recipientUserId: userId,
        event,
        title,
        message,
        detail,
        deliveredInApp: wantsInApp,
        deliveredEmail: emailSent,
        emailDigestStatus: digestStatus,
        emailDigestDueAt: digestDue,
      })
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
      title,
      message,
      detail,
      deliveredInApp: true,
      deliveredEmail: false,
      emailDigestStatus: null,
      emailDigestDueAt: null,
    })
  }
}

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
    status: started ? 'started' : claim.decision === 'admit_index' ? 'completed' : claim.decision,
    ...(claim.decision === 'admit_audit' || claim.decision === 'admit_site_crawl'
      ? { operationId: claim.operationId }
      : {}),
    ...(claim.decision === 'admit_tracking' ? { keywordOrderId: claim.delivery.id } : {}),
    ...('reason' in claim ? { reason: claim.reason } : {}),
  }
}

// Why a scheduled run did not start, in the words of the notification.
const reasonTexts: Record<string, string> = {
  site_busy: 'Für die Website lief bereits ein Crawl. Der Termin wurde übersprungen.',
  creator_permission:
    'Die Person, die den Zeitplan angelegt hat, darf auf dieser Website keine Crawls mehr starten. Der Zeitplan ist pausiert.',
  crawl_limit: 'Das Tageslimit für Crawls dieser Website ist erreicht.',
  no_price:
    'Für diesen Abruf gibt es gerade keinen gültigen Preis. Prüfe den Anbieter in den Einstellungen.',
  order_unresolved:
    'Eine frühere Bestellung derselben Daten ist noch ungeklärt. Kläre sie unter Käufe, dann läuft der Zeitplan weiter.',
  crawler_offline: 'Der Crawler war zwei Stunden lang nicht erreichbar.',
  budget_counter_exceeded: 'Ein Crawl-Budget der Website oder des Kontos ist ausgeschöpft.',
  site_unavailable: 'Die Website kann nicht gecrawlt werden.',
  site_quota_exceeded: 'Das Monatskontingent dieser Website ist erreicht.',
  account_quota_exceeded: 'Das Monatskontingent des Kontos ist erreicht.',
  no_prompts: 'Es gibt keine beobachteten Fragen mehr.',
  no_answers:
    'Kein Anbieter hat eine Antwort geliefert. Berechnet wurde nichts, was nicht geliefert wurde.',
  removed: 'Der Lauf wurde entfernt.',
  index_off: 'Der Google-Index dieser Website wird nicht überwacht.',
  run_cap_exceeded:
    'Der erwartete Preis liegt über dem Höchstbetrag je Lauf. Passe den Zeitplan an, dann läuft er weiter.',
  month_cap_exceeded: 'Der Höchstbetrag für diesen Monat reicht für keinen vollständigen Lauf mehr.',
  total_cap_exceeded:
    'Der bestätigte Höchstbetrag insgesamt reicht für keinen vollständigen Lauf mehr. Bestätige den Zeitplan neu, dann läuft er weiter.',
  price_changed: 'Die Preise haben sich geändert. Bestätige den Zeitplan mit den neuen Preisen.',
  sale_closed:
    'Der Verkauf für die gewählten Anbieter ist gerade gesperrt. Es wurde nichts berechnet. Sobald er wieder offen ist, läuft der Zeitplan weiter.',
  account_changed:
    'Die Antworten aus den Apps kämen jetzt aus einem anderen Konto. Bestätige den Zeitplan neu, dann läuft er weiter.',
  denied: 'Das Guthaben oder ein Kostenlimit reicht nicht aus.',
  permission: 'Der Bereich KI-Sichtbarkeit ist für diese Website ausgeschaltet.',
}
function reasonText(reason: string | null) {
  return (reason && reasonTexts[reason]) ?? `Grund: ${reason ?? 'unbekannt'}.`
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

type TrackingOrders = Awaited<ReturnType<typeof trackingPlans>>

// The balance, the daily limit or the risk limit covers no second measurement.
export class SecondNotCovered extends Error {}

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
      if (claim?.decision === 'blocked_budget' && claim.reason === 'denied') throw new SecondNotCovered()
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
    schedule.toolKind === 'links'
      ? await automation.claimAndAdmitSlot(
          tx,
          queue,
          schedule.id,
          slotAt,
          await linkPlans(tx, schedule, nowMs, getMarket),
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
      `${schedule.name}: Kontingent erreicht`,
      `Geplante Ausführung wurde wegen Monatskontingent blockiert (${claim.reason}).`,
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
      `${schedule.name}: Kostenlimit oder Guthaben erreicht`,
      `Geplante Ausführung wurde nicht gestartet. ${reasonText(claim.reason)}`,
      { runId: claim.runId, reason: claim.reason },
      nowMs,
      claim.runId,
      zone,
    )
  } else if (claim.decision === 'failed') {
    await emitForDecision(
      tx,
      queue,
      schedule.id,
      'failed',
      `${schedule.name}: ${claim.reason === 'creator_permission' ? 'Zeitplan pausiert' : 'Ausführung fehlgeschlagen'}`,
      `Geplante Ausführung konnte nicht gestartet werden. ${reasonText(claim.reason)}`,
      { runId: claim.runId, reason: claim.reason },
      nowMs,
      claim.runId,
      zone,
      claim.reason === 'creator_permission',
    )
  } else if (claim.decision === 'completed') {
    await emitForDecision(
      tx,
      queue,
      schedule.id,
      'finished',
      `${schedule.name}: Abgeschlossen`,
      `Automatisierte Ausführung abgeschlossen.`,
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

export async function runAutomationPlannerTick(
  db: Database,
  getRates?: RateLookup,
  clock: () => number = Date.now,
  getMarket?: MarketLookup,
) {
  const n = clock()
  const due = await automation.dueSchedules(db, n, 20)
  for (const item of due) await plannerSlot(db, item, clock, getRates, getMarket)
  return due.length
}

export async function enqueueDueAutomationDeliveries(db: Database, clock: () => number = Date.now) {
  const n = clock()
  const due = await automation.dueSchedules(db, n, 25)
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

const lowTexts = {
  balance: 'Das Guthaben des Kontos ist fast aufgebraucht.',
  cap: 'Das Monatslimit dieses Zeitplans ist zu mindestens 80 Prozent verbraucht.',
  quota: 'Das Monatskontingent für geplante Site Audits ist zu mindestens 80 Prozent verbraucht.',
}

// All messages of one finished run in one transaction with its state. A restart either
// finds the run untouched or done, so nothing is lost and nothing is sent twice.
async function reportRun(db: Database, runId: AutomationRunId, nowMs: number) {
  await db.process(async (tx) => {
    const facts = await automation.alertFacts(tx, runId)
    if (!facts) return
    const { scheduleId, scheduleName, status, rules } = facts
    const send = (
      event: NotificationEvent,
      title: string,
      message: string,
      detail: Record<string, unknown> | null,
      occasion: string = runId,
      rule?: string,
    ) =>
      emitForDecision(
        tx,
        db.queue,
        scheduleId,
        event,
        `${scheduleName}: ${title}`,
        message,
        detail,
        nowMs,
        occasion,
        undefined,
        false,
        rule,
      )
    if (status === 'completed')
      await send(
        'finished',
        'Lauf abgeschlossen',
        `Automatisierter Lauf beendet (${facts.costCents ?? 0} Cent).` +
          (facts.toolKind === 'links' && facts.summary?.complete !== true
            ? ' Die Liste der verweisenden Domains ist nur ein Auszug. Verluste lassen sich damit nicht sicher erkennen.'
            : '') +
          (facts.toolKind === 'index' && !facts.index
            ? ' Seit dem letzten Lauf wurde keine Seite geprüft.'
            : ''),
        facts.summary,
      )
    else
      await send(
        'failed',
        'Lauf fehlgeschlagen',
        `Automatisierter Lauf fehlgeschlagen (${facts.reason ?? 'unbekannt'}).`,
        facts.summary,
      )
    for (const rule of rules) {
      if (rule.event !== 'threshold_reached') continue
      const alert = evaluateAlert(facts, rule.threshold)
      if (alert)
        await send(
          'threshold_reached',
          'Schwellenwert erreicht',
          alertText(alert),
          { ...alert, runId },
          `${runId}:${rule.id}`,
          rule.id,
        )
    }
    const { state, fresh } = lowBudget(facts)
    if (fresh.length && rules.some((rule) => rule.event === 'budget_low'))
      await send('budget_low', 'Budget niedrig', fresh.map((key) => lowTexts[key]).join(' '), {
        runId,
        low: fresh,
      })
    await automation.closeAlerts(tx, runId, state)
  })
}

// A mail body may have 100,000 characters. Longer digests name the rest by number.
const digestLength = 90_000

async function sendDigest(db: Database, entries: automation.PendingDigestItem[]) {
  const first = entries[0]!
  const lines: string[] = []
  let length = 0
  for (const e of entries) {
    const line = `- [${e.domain}] ${e.scheduleName}: ${e.title} (${e.message})`
    length += line.length + 1
    if (length > digestLength) break
    lines.push(line)
  }
  const rest = entries.length - lines.length
  if (rest) lines.push('', `… und ${rest} weitere Meldungen in Crawl Foundry.`)
  await db.process(async (tx) => {
    const mail = await automation.enqueueAutomationMail(tx, db.queue, {
      // The first entry keeps a second organization in the same hour from being dropped as a duplicate.
      key: `auto-digest:${first.recipientUserId}:${first.organizationId}:${first.id}`,
      to: first.recipientEmail,
      subject: `[CrawlFoundry] Automatisierungs-Zusammenfassung (${entries.length})`,
      text: `Zusammenfassung Ihrer geplanten Läufe:\n\n${lines.join('\n')}`,
    })
    // A full mail queue is tried again on the next tick. Without mail settings nothing can be
    // sent, so the entries close and are not retried forever.
    if (mail.full) return
    await automation.markDigestSent(
      tx,
      entries.map((e) => e.id),
      mail.queued,
    )
  })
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

  // Flush due 08:00 / weekly email digests, one per recipient and organization. Each has its own
  // transaction, so a broken one never holds back the others.
  const digests = Map.groupBy(
    await automation.pendingDigests(db, n),
    (entry) => `${entry.recipientUserId}:${entry.organizationId}`,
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
