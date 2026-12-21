import { randomUUID } from 'node:crypto'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type {
  AutomationToolKind,
  NotificationBundling,
  NotificationEvent,
  NotificationRuleInput,
  ScheduleId,
  ScheduleScope,
} from '@crawlfoundry/contracts/automation'
import type { Keyword } from '@crawlfoundry/contracts/keywords'
import { OrderId, type RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { automation, bind, type Database, type Scope, type Tx } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import {
  addDaysYmd,
  computeNextRunAt,
  scheduleEndsAt,
  toIsoDate,
  zonedParts,
  zonedWallClockToUtcMs,
} from './automation-schedule.ts'
import { basis, preparePlan, purchaseKey } from './keyword-quote.ts'
import { ceilingCents } from './pricing.ts'

type EstimateOutcome = {
  estimatedRunCents: number
  itemCount: number
  cachedCount: number
  priceValidUntil: number | null
  rateVersion: number | null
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

const purchases = (site: WorkspaceId, chunk: readonly Keyword[]) =>
  new Set(chunk.map((keyword) => purchaseKey(site, 'tracking', keyword))).size

export async function estimateScopeCost(
  tx: Tx,
  scope: Scope,
  toolKind: AutomationToolKind,
  config: ScheduleScope,
  rates: RateCard | undefined,
): Promise<EstimateOutcome> {
  if (toolKind === 'audit' || toolKind === 'reports') {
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
    const quantities = trackingChunks(scope.site, keywords).map((chunk) => purchases(scope.site, chunk))
    // Each order rounds separately. Direct accounts pay the supplier and owe the wallet zero.
    const estimatedRunCents = rates
      ? quantities.reduce((sum, quantity) => {
          const price = basis(rates, 'tracking', config.depth, quantity)
          return (
            sum +
            (rates.channel === 'selfhost' ? ceilingCents(price.purchase.totalEur) : price.maximumCents)
          )
        }, 0)
      : 0
    if (estimatedRunCents > 2147483647) throw new Fault('limit_reached')
    return {
      estimatedRunCents,
      itemCount: keywords.length,
      cachedCount: keywords.length - quantities.reduce((sum, count) => sum + count, 0),
      priceValidUntil: rates?.validUntil ?? null,
      rateVersion: rates?.priceVersion ?? null,
    }
  }

  const nominal: Record<Exclude<AutomationToolKind, 'audit' | 'tracking' | 'reports'>, number> = {
    competitors: 250,
    market: 450,
    links: 350,
    visibility: 150,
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
  timeZone = 'Europe/Berlin',
  // A paused schedule must reach someone even when its creator lost access.
  reachReaders = false,
) {
  const ctx = await automation.notificationContext(tx, scheduleId)
  if (!ctx) return
  let delivered = 0

  const matchingRules = ctx.rules.filter((r) => r.enabled && r.event === event)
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
          key: `auto:${scheduleId}:${event}:${userId}:${nowMs}`,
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
    claim.decision === 'admit_report'
  return {
    runId: claim.runId,
    status: started ? 'started' : claim.decision,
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
  crawler_offline: 'Der Crawler war zwei Stunden lang nicht erreichbar.',
  budget_counter_exceeded: 'Ein Crawl-Budget der Website oder des Kontos ist ausgeschöpft.',
  site_unavailable: 'Die Website kann nicht gecrawlt werden.',
  site_quota_exceeded: 'Das Monatskontingent dieser Website ist erreicht.',
  account_quota_exceeded: 'Das Monatskontingent des Kontos ist erreicht.',
}
function reasonText(reason: string | null) {
  return (reason && reasonTexts[reason]) ?? `Grund: ${reason ?? 'unbekannt'}.`
}

// The rates for one workspace. Installation profiles derive a card per workspace.
export type RateLookup = (s?: { site: string; org?: string; customer?: string }) => RateCard | undefined

function thresholdBreached(
  summary: Record<string, unknown> | null,
  threshold: { metric: string; value: number } | null,
): boolean {
  if (!threshold || !summary) return false
  if (threshold.metric === 'errors_min') {
    const findings = typeof summary.findingCount === 'number' ? summary.findingCount : 0
    return findings >= threshold.value
  }
  return false
}

// The ranking orders of one run: every keyword of the scope in orders of at most 100.
async function trackingPlans(
  tx: Tx,
  schedule: Pick<automation.DueSchedule, 'workspaceId' | 'organizationId' | 'toolKind' | 'scope'>,
  nowMs: number,
  getRates?: RateLookup,
) {
  if (schedule.toolKind !== 'tracking' || schedule.scope.kind !== 'tracking') return null
  const scope = { site: schedule.workspaceId, org: schedule.organizationId }
  const rates = getRates?.(scope)
  if (!rates || rates.validUntil <= nowMs) return null
  const config = schedule.scope
  const keywords = await automation.loadTrackingKeywordsForSchedule(tx, scope.site, config)
  if (keywords.length === 0) return null
  return trackingChunks(scope.site, keywords).map((chunk) =>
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
    ),
  )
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
  const plans = await trackingPlans(tx, schedule, nowMs, getRates)
  const claim = await automation.claimAndAdmitSlot(tx, queue, schedule.id, slotAt, plans)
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
      'threshold_reached',
      `${schedule.name}: Kontingent erreicht`,
      `Geplante Ausführung wurde wegen Monatskontingent blockiert (${claim.reason}).`,
      { runId: claim.runId, reason: claim.reason },
      nowMs,
      zone,
    )
  } else if (claim.decision === 'blocked_budget') {
    await emitForDecision(
      tx,
      queue,
      schedule.id,
      'budget_low',
      `${schedule.name}: Kostenlimit oder Guthaben erreicht`,
      `Geplante Ausführung wurde wegen Kostenlimit blockiert (${claim.reason}).`,
      { runId: claim.runId, reason: claim.reason },
      nowMs,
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
    await db.process((tx) => runSlot(tx, db.queue, item, item.nextRunAt, n, null, getRates))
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
) {
  const n = clock()
  const due = await automation.dueSchedules(db, n, 20)
  for (const item of due) await plannerSlot(db, item, clock, getRates)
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
) {
  // Exactly the queued schedule and date, idempotent under the (schedule_id, slot_at) barrier.
  const item = await automation.dueSlot(db, delivery.scheduleId, delivery.slotAt, clock())
  if (item?.toolKind === delivery.toolKind) await plannerSlot(db, item, clock, getRates)
}

export async function reconcileAutomationCompletions(db: Database, clock: () => number = Date.now) {
  const n = clock()
  const completed = await automation.completeRuns(db, n)
  if (completed.length > 0) {
    await db.process(async (tx) => {
      const queue = db.queue
      for (const item of completed) {
        const event: NotificationEvent = item.status === 'completed' ? 'finished' : 'failed'
        const title =
          item.status === 'completed'
            ? `${item.scheduleName}: Lauf abgeschlossen`
            : `${item.scheduleName}: Lauf fehlgeschlagen`
        const msg =
          item.status === 'completed'
            ? `Automatisierter Lauf beendet (${item.costCents ?? 0} Cent).`
            : `Automatisierter Lauf fehlgeschlagen (${item.reason ?? 'unbekannt'}).`
        await emitForDecision(tx, queue, item.scheduleId, event, title, msg, item.summary, n)

        const thresholdRule = item.rules.find(
          (r) =>
            r.enabled && r.event === 'threshold_reached' && thresholdBreached(item.summary, r.threshold),
        )
        if (thresholdRule) {
          await emitForDecision(
            tx,
            queue,
            item.scheduleId,
            'threshold_reached',
            `${item.scheduleName}: Schwellenwert erreicht`,
            `Ein definierter Schwellenwert wurde überschritten.`,
            item.summary,
            n,
          )
        }

        const budgetLow =
          (item.capPerMonthCents !== null &&
            item.capPerMonthCents > 0 &&
            item.monthSpentCents >= Math.floor(item.capPerMonthCents * 0.8)) ||
          (item.availableCents !== null && item.availableCents < 500)
        if (budgetLow) {
          const budgetRule = item.rules.find((r) => r.enabled && r.event === 'budget_low')
          if (budgetRule) {
            await emitForDecision(
              tx,
              queue,
              item.scheduleId,
              'budget_low',
              `${item.scheduleName}: Budget niedrig`,
              `Monatsbudget oder Kontoguthaben liegt unter der Warnschwelle.`,
              { monthSpentCents: item.monthSpentCents, availableCents: item.availableCents },
              n,
            )
          }
        }
      }
    })
  }

  // Flush due 08:00 / weekly email digests
  const pending = await automation.pendingDigests(db, n)
  if (pending.length > 0) {
    const grouped = new Map<string, typeof pending>()
    for (const p of pending) {
      const bucket = `${p.recipientUserId}:${p.organizationId}`
      const list = grouped.get(bucket) ?? []
      list.push(p)
      grouped.set(bucket, list)
    }
    await db.process(async (tx) => {
      const queue = db.queue
      const sentIds: string[] = []
      for (const [, entries] of grouped) {
        const first = entries[0]!
        const lines = entries.map((e) => `- [${e.domain}] ${e.scheduleName}: ${e.title} (${e.message})`)
        await automation.enqueueAutomationMail(tx, queue, {
          // One digest per recipient, organization and first entry, so a second
          // organization in the same hour is not dropped as a duplicate.
          key: `auto-digest:${first.recipientUserId}:${first.organizationId}:${first.id}`,
          to: first.recipientEmail,
          subject: `[CrawlFoundry] Automatisierungs-Zusammenfassung (${entries.length})`,
          text: `Zusammenfassung Ihrer geplanten Läufe:\n\n${lines.join('\n')}`,
        })
        // Without mail settings nothing can be sent. The entries close so they are not retried forever.
        sentIds.push(...entries.map((e) => e.id))
      }
      await automation.markDigestSent(tx, sentIds)
    })
  }

  return completed.length
}
