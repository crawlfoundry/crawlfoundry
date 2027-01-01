import { z } from 'zod'
import type { Cents, OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  CreateScheduleInput,
  type NewScheduleTool,
  type NotificationRule,
  type NotificationRuleInput,
  type RhythmChange,
  ScheduleId,
  TrackingScopeConfig,
  UpdateScheduleInput,
} from '@crawlfoundry/contracts/automation'
import { AreaScheduleCommand } from '@crawlfoundry/contracts/documents'
import { MarketSeriesCommand } from '@crawlfoundry/contracts/market-series'
import {
  AlertInput,
  BulkSchedules,
  type BulkSchedulesResult,
  Month,
  SaveAlert,
  SaveSchedule,
  Schedule,
  ScheduleAdvice,
  type ScheduleBudget,
  SchedulePage,
  SchedulePreview,
  SchedulePreviewInput,
  ScheduleQuery,
  ScheduleRunPage,
  ScheduleRunQuery,
  type NewTool,
} from '@crawlfoundry/contracts/schedules'
import {
  agentPurchases,
  automation,
  bind,
  purchaseCover,
  modules,
  schedules,
  StorageError,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { resolveScope, workspaceCommand, workspaceQuery } from './access.ts'
import type { areaScheduleService } from './area-schedules.ts'
import {
  automationService,
  changeRules,
  moduleForTool,
  type PriceLookups,
  runWorkspaceCommand,
  scheduleChanges,
  takeSchedule,
} from './automation.ts'
import { monthWindowMs, plannedSlots } from './automation-schedule.ts'
import {
  missingKeywords,
  organizationScopes,
  paidOutside,
  plannedRuns,
  siteAuditPlans,
} from './automation-views.ts'
import { Fault } from './fault.ts'
import type { marketSeriesService } from './market-series.ts'
import {
  asUpdate,
  dearer,
  type Draft,
  draftSchedule,
  isPaid,
  keptDraft,
  kindOf,
  needsPreview,
  price,
  ruleInputs,
  expectedRunCents,
  tightest,
} from './schedule-draft.ts'
import { sameDayPlans } from './schedule-overlap.ts'
import { dates, planConfirmation, present, type Row, schedulePage } from './schedule-view.ts'
import { trashService } from './trash.ts'

// How many positions may need a second measurement changes with every measurement in between. The
// limit of a run covers it. The price of the run itself has to be the one that was shown.
const ownRunCents = ({ estimatedRunCents, lines }: Draft['cost']) =>
  expectedRunCents(estimatedRunCents, lines)
// What confirming a preview does, exactly as shown. The price is compared once more.
const priced = { estimate: z.int().nonnegative(), priceVersion: z.int().nullable() }
const Terms = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('create'), input: CreateScheduleInput, ...priced }),
  z.strictObject({ kind: z.literal('update'), id: ScheduleId, input: UpdateScheduleInput, ...priced }),
  z.strictObject({ kind: z.literal('local'), id: ScheduleId, command: AreaScheduleCommand }),
  z.strictObject({ kind: z.literal('domain'), id: ScheduleId, command: MarketSeriesCommand }),
])
type Terms = z.infer<typeof Terms>
type ChangeInput = Extract<z.output<typeof SaveSchedule>, { scheduleId: ScheduleId }>

const offerMs = 300_000
const asInput = (rule: NotificationRule): NotificationRuleInput => {
  const { id, event, enabled, threshold, channels, recipients, bundling } = rule
  return { id, event, enabled, threshold, channels, recipients, bundling }
}

// Named alerts change, the others join. Whoever asks to be told is told, also about the schedule of
// somebody else.
type AlertEdits = { alertId?: string | undefined; alert: z.output<typeof AlertInput> }[]
const edited = (edits: AlertEdits, actor: string) => (rules: NotificationRule[]) => {
  const next = rules.map(asInput)
  for (const { alertId, alert } of edits) {
    const [input] = ruleInputs([alert])
    if (!alertId) {
      if (next.length >= 8) throw new Fault('limit_reached')
      const { recipients } = input!
      next.push({ ...input!, recipients: recipients.length ? recipients : [actor] })
      continue
    }
    const at = next.findIndex((rule) => rule.id === alertId)
    if (at < 0) throw new Fault('not_found')
    next[at] = { ...input!, id: alertId }
  }
  return next
}

export function scheduleService(
  db: Database,
  {
    automation: base,
    areas,
    series,
    operatorPrices,
    ...look
  }: PriceLookups & {
    automation: ReturnType<typeof automationService>
    // Without them local grids and domain data are changed only in their own area.
    areas?: ReturnType<typeof areaScheduleService>
    series?: ReturnType<typeof marketSeriesService>
    // Prices of questions the operator pays (visibilityService.schedulePrices).
    operatorPrices?: () => Record<string, number>
  },
) {
  const changes = scheduleChanges(look)
  const needed = <T>(area: T | undefined) => {
    if (!area) throw new Fault('conflict')
    return area
  }

  async function rows(tx: Tx, scope: Scope, startMs: number, endMs: number): Promise<Row[]> {
    const own = new Map((await schedules.series(tx, scope)).map((item) => [item.id, item]))
    const all = await automation.listUnifiedSchedules(tx, scope, startMs, endMs, operatorPrices?.())
    return all.map((row) => ({ row, series: own.get(row.id) }))
  }
  async function current(tx: Tx, scope: Scope) {
    const now = Date.now()
    const { startMs, endMs } = monthWindowMs(now)
    const items = []
    for (const row of await rows(tx, scope, startMs, endMs)) {
      const item = present(row, now)
      const { scope: config, state } = item
      if (config?.kind === 'tracking' && config.protect && state !== 'ended') {
        const { estimatedRunCents, lines, rateVersion, itemCount } = await price(
          tx,
          scope,
          'tracking',
          TrackingScopeConfig.parse(config),
          look,
        )
        if (!itemCount) Object.assign(item, missingKeywords())
        else if (rateVersion !== null) item.expectedRunCents = expectedRunCents(estimatedRunCents, lines)
      } else if (config?.kind === 'tracking') {
        const keywords = await automation.loadTrackingKeywordsForSchedule(
          tx,
          scope.site,
          TrackingScopeConfig.parse(config),
        )
        if (!keywords.length) Object.assign(item, missingKeywords())
      }
      items.push(item)
    }
    return items
  }

  function list(actor: Principal, site: WorkspaceId, raw: ScheduleQuery = {}) {
    const query = ScheduleQuery.parse(raw)
    return workspaceQuery(db, actor, site, SchedulePage, async (tx, scope) =>
      schedulePage(await current(tx, scope), query),
    )
  }
  function get(actor: Principal, site: WorkspaceId, id: ScheduleId) {
    return workspaceQuery(db, actor, site, Schedule, async (tx, scope) => {
      const found = (await current(tx, scope)).find((item) => item.id === id)
      if (!found) throw new Fault('not_found')
      return found
    })
  }

  const readPlan = async (tx: Tx, scope: Scope, id: ScheduleId) => {
    const { startMs, endMs } = monthWindowMs(Date.now())
    const found = await automation.getSchedule(tx, scope, id, startMs, endMs)
    if (!found) throw new Fault('not_found')
    return found
  }
  // Where a schedule lives. A plan of an earlier version is changed only in its area.
  async function locate(actor: Principal, site: WorkspaceId, id: ScheduleId) {
    const schedule = await get(actor, site, id)
    const { tool, version } = schedule
    if (schedule.rhythm) return { schedule, own: null }
    if (version === null || (tool !== 'local' && tool !== 'domain')) throw new Fault('conflict')
    const target = { id, version }
    const change = (action: 'pause' | 'end') =>
      tool === 'local'
        ? needed(areas).change(actor, site, AreaScheduleCommand.parse({ action, ...target }))
        : needed(series).change(actor, site, { action, ...target })
    return { schedule, own: { tool, version, change } }
  }

  // --- Preview -------------------------------------------------------------------------------------

  async function offer(tx: Tx, scope: Scope, terms: Terms, validUntil: number | null) {
    const expiresAt = Math.min(Date.now() + offerMs, validUntil ?? Infinity)
    return { previewId: await schedules.offer(tx, scope, terms, expiresAt), expiresAt }
  }

  async function quota(tx: Tx, scope: Scope, draft: Draft, except?: ScheduleId) {
    if (draft.kind !== 'audit') return null
    const now = Date.now()
    const { startMs, endMs } = monthWindowMs(now, draft.rhythm.timezone)
    const unified = await automation.listUnifiedSchedules(tx, scope, startMs, endMs)
    const snap = await automation.auditQuotaSnapshot(tx, scope, startMs, endMs)
    const plans = await automation.auditOrgPlans(tx, scope, startMs, endMs)
    const added = plannedSlots(draft.rhythm, null, now, endMs)
    const planned = plannedRuns(siteAuditPlans(unified), now, endMs, except) + added
    const account = plannedRuns(plans, now, endMs, except) + added
    const site = siteAuditPlans(unified)
    let conflict = quotaConflict(snap.siteUsedThisMonth + planned, snap.accountUsedThisMonth + account)
    function quotaConflict(perSite: number, perAccount: number) {
      if (perSite > snap.siteLimit)
        return { runs: perSite, limit: snap.siteLimit, scope: 'site' as const }
      if (perAccount > snap.accountLimit)
        return { runs: perAccount, limit: snap.accountLimit, scope: 'account' as const }
      return undefined
    }
    // A daily plan saved near month end may fit only for the remaining days.
    let start = endMs
    for (let i = 0; !conflict && i < 12; i++) {
      const end = monthWindowMs(start, draft.rhythm.timezone).endMs
      const runs = plannedSlots(draft.rhythm, null, start, end)
      if (runs)
        conflict = quotaConflict(
          plannedRuns(site, start, end, except) + runs,
          plannedRuns(plans, start, end, except) + runs,
        )
      start = end
    }
    return {
      siteUsed: snap.siteUsedThisMonth,
      sitePlanned: planned,
      siteLimit: snap.siteLimit,
      accountUsed: snap.accountUsedThisMonth,
      accountPlanned: account,
      accountLimit: snap.accountLimit,
      exceeded: !!conflict,
      ...(conflict && { conflict }),
    }
  }

  async function describe(tx: Tx, scope: Scope, tool: NewTool, draft: Draft, id: ScheduleId | null) {
    const { cost, change, rhythm, paid, problems } = draft
    const now = Date.now()
    const { startMs, endMs } = monthWindowMs(now, rhythm.timezone)
    const wallet = paid && !(await paidOutside(tx, scope, draft.config, look))
    const connected =
      paid && !wallet && tool !== 'visibility' && (await agentPurchases.throughConnect(tx))
    const paidFrom: SchedulePreview['paidFrom'] = !paid
      ? null
      : wallet
        ? 'wallet'
        : connected
          ? 'connect'
          : 'supplier'
    const cover = await purchaseCover(tx, scope, cost.estimatedRunCents)
    const { payerName } = await automation.auditQuotaSnapshot(tx, scope, startMs, endMs)
    const crawls = await quota(tx, scope, draft, id ?? undefined)
    const shown = [...problems]
    const runsThisMonth = plannedSlots(rhythm, null, now, endMs)
    if (wallet && cover.coveredCents < cost.estimatedRunCents) shown.push('balance')
    if (crawls?.exceeded) shown.push('quota')
    return {
      scheduleId: id,
      tool,
      name: change.name,
      scope: draft.config,
      rhythm,
      frequency: rhythm.frequency,
      chosen: draft.chosen,
      next: draft.next,
      runs: draft.runs,
      currency: 'EUR' as const,
      paidFrom,
      payer: paid && !connected ? payerName : null,
      // Only the billing sees the balance, everyone else whether it is enough.
      availableCents: wallet && cover.opened ? cover.availableCents : null,
      expected: {
        perRunCents: cost.estimatedRunCents,
        thisMonthCents: cost.estimatedRunCents * runsThisMonth,
        runsThisMonth,
        items: cost.itemCount,
        reusedItems: cost.cachedCount,
        ...(cost.lines && { lines: cost.lines }),
        ...(cost.linkLists && { linkLists: cost.linkLists }),
        priceVersion: cost.rateVersion,
      },
      limits: {
        perRunCents: change.capPerRunCents ?? null,
        perMonthCents: change.capPerMonthCents ?? null,
        totalCents: change.capTotalCents ?? null,
        maximumRuns: null,
      },
      tightest: tightest(draft, wallet ? cover.coveredCents : null),
      quota: crawls,
      problems: shown,
    }
  }

  async function previewPlan(
    actor: Principal,
    site: WorkspaceId,
    kind: NewScheduleTool,
    tool: NewTool,
    input: z.output<typeof SchedulePreviewInput>,
  ) {
    const { scheduleId } = input
    return runWorkspaceCommand(kind, db, actor, site, async (tx, scope) => {
      const existing = scheduleId ? await readPlan(tx, scope, scheduleId) : undefined
      if (existing && input.version !== undefined && input.version !== existing.version)
        throw new Fault('conflict', { reason: 'changed_since' })
      const after = existing && !input.resume && asUpdate(existing, input)
      const kept =
        after &&
        existing.state !== 'ended' &&
        !planConfirmation(existing) &&
        !(await dearer(tx, scope, existing, after, look))
      const draft = kept
        ? await keptDraft(tx, scope, existing, after, look)
        : await draftSchedule(tx, scope, kind, input, existing, look)
      const alsoMeasured = await sameDayPlans(tx, scope, draft, scheduleId)
      const shown = {
        ...(await describe(tx, scope, tool, draft, scheduleId ?? null)),
        ...(alsoMeasured.length && { alsoMeasured }),
      }
      if (!draft.paid || kept || shown.problems.length)
        return SchedulePreview.parse({ previewId: null, expiresAt: null, ...shown })
      await changes.check(tx, scope, draft.change, kind, existing)
      const { rateVersion: priceVersion, priceValidUntil } = draft.cost
      const terms = { estimate: ownRunCents(draft.cost), priceVersion }
      const held = await offer(
        tx,
        scope,
        existing
          ? {
              kind: 'update',
              id: existing.id,
              input: { ...draft.change, version: existing.version },
              ...terms,
            }
          : {
              kind: 'create',
              input: CreateScheduleInput.parse({ ...draft.change, toolKind: kind }),
              ...terms,
            },
        priceValidUntil,
      )
      return SchedulePreview.parse({ ...held, ...shown })
    })
  }

  // A local grid or domain data continues as it was set up. Only its price can be new.
  async function previewSeries(
    actor: Principal,
    site: WorkspaceId,
    schedule: Schedule,
    tool: 'local' | 'domain',
  ) {
    const { id, version } = schedule
    if (schedule.state === 'active' || version === null) throw new Fault('conflict')
    const own = await workspaceQuery(db, actor, site, schedules.SeriesSchedule, async (tx, scope) =>
      (await schedules.series(tx, scope)).find((item) => item.id === id),
    )
    const target = { id, version, action: 'resume' as const, confirmed: true as const }
    const terms = tool === 'local' ? await localTerms() : await domainTerms()
    const { command, perRunCents, totalCents, availableCents, validUntil, supplier, problem } = terms
    const next = own.resumeAt
    const held =
      command && next !== null
        ? await workspaceCommand(db, actor, site, (tx, scope) =>
            offer(tx, scope, Terms.parse({ kind: tool, id, command }), validUntil),
          )
        : { previewId: null, expiresAt: null }
    const left = own.maximumRuns - own.runs
    return SchedulePreview.parse({
      ...held,
      scheduleId: id,
      tool,
      name: schedule.name,
      scope: null,
      rhythm: null,
      frequency: schedule.frequency,
      chosen: [],
      next: next === null ? [] : [next],
      runs: left,
      currency: 'EUR',
      paidFrom: terms.connected ? 'connect' : supplier ? 'supplier' : 'wallet',
      payer: null,
      availableCents: supplier ? null : availableCents,
      expected: {
        perRunCents: perRunCents ?? 0,
        thisMonthCents: 0,
        runsThisMonth: 0,
        items: 1,
        reusedItems: 0,
        priceVersion: null,
      },
      limits: { perRunCents, perMonthCents: null, totalCents, maximumRuns: own.maximumRuns },
      tightest: problem === 'balance' ? 'balance' : null,
      quota: null,
      problems: problem ? [problem] : [],
    })

    async function localTerms() {
      const item = await find((page) => needed(areas).list(actor, site, page))
      const quote = await needed(areas).preview(actor, site, {
        config: item.config,
        cadence: item.cadence,
        maximumRuns: item.maximumRuns,
        capPerRunCents: item.capPerRunCents,
        capTotalCents: item.capTotalCents,
        resume: { id: item.id, version: item.version },
      })
      const { maximumCents, totalCents: total, priceVersion, externalUsd, totalExternalUsd } = quote
      const usable = quote.priced && !quote.reason && quote.offerId
      return {
        command: usable && {
          ...target,
          offerId: quote.offerId,
          resumeAt: own.resumeAt,
          maximumRuns: item.maximumRuns,
          priceVersion,
          maximumCents,
          totalCents: total,
          externalUsd,
          totalExternalUsd,
        },
        perRunCents: maximumCents,
        totalCents: total,
        availableCents: quote.availability?.availableCents ?? null,
        validUntil: quote.validUntil,
        supplier: quote.channel === 'selfhost',
        connected:
          quote.channel === 'connect' ||
          (quote.channel === 'selfhost' &&
            !quote.simulated &&
            (await db.read(actor, agentPurchases.throughConnect))),
        problem: usable
          ? null
          : ({ rates: 'no_price', budget: 'below_expected', balance: 'balance' } as const)[
              quote.reason ?? 'rates'
            ],
      }
    }
    async function domainTerms() {
      const item = await find((page) => needed(series).list(actor, site, page))
      return {
        command: item.canResume && {
          ...target,
          totalCents: item.totalCents,
          totalExternalUsd: item.totalExternalUsd,
        },
        perRunCents: item.maximumCents,
        totalCents: item.totalCents,
        availableCents: item.availableCents,
        validUntil: item.validUntil,
        supplier: item.totalExternalUsd !== null,
        connected: item.payer === 'connect',
        problem: item.canResume ? null : ('no_price' as const),
      }
    }
    async function find<T extends { id: string }>(
      load: (page: number) => Promise<{ items: T[]; total: number }>,
    ) {
      for (let page = 1, seen = 0; ; page++) {
        const { items, total } = await load(page)
        const found = items.find((item) => item.id === id)
        if (found) return found
        seen += items.length
        if (!items.length || seen >= total) throw new Fault('not_found')
      }
    }
  }

  async function preview(actor: Principal, site: WorkspaceId, raw: SchedulePreviewInput) {
    const input = SchedulePreviewInput.parse(raw)
    if (input.tool) return previewPlan(actor, site, kindOf[input.tool], input.tool, input)
    const { schedule, own } = await locate(actor, site, input.scheduleId!)
    if (own) {
      if (input.name ?? input.scope ?? input.rhythm ?? input.alerts ?? input.limits)
        throw new Fault('invalid_request')
      return previewSeries(actor, site, schedule, own.tool)
    }
    const { tool } = schedule
    if (tool === 'local' || tool === 'domain') throw new Fault('conflict')
    return previewPlan(actor, site, kindOf[tool], tool, input)
  }

  // --- Saving --------------------------------------------------------------------------------------

  async function confirm(actor: Principal, site: WorkspaceId, previewId: string) {
    const take = async (tx: Tx, scope: Scope) => {
      const held = await schedules.takeOffer(tx, scope, previewId)
      if (!held) throw new Fault('conflict')
      return { done: held.scheduleId, terms: Terms.parse(held.terms) }
    }
    const { done, terms } = await workspaceCommand(db, actor, site, take)
    if (done) return get(actor, site, done)
    if (terms.kind === 'local' || terms.kind === 'domain') {
      if (terms.kind === 'local') await needed(areas).change(actor, site, terms.command)
      else await needed(series).change(actor, site, terms.command)
      await workspaceCommand(db, actor, site, (tx, scope) =>
        schedules.closeOffer(tx, scope, previewId, terms.id),
      )
      return get(actor, site, terms.id)
    }
    const { kind: tool } = terms.input.scope!
    const id = await runWorkspaceCommand(tool, db, actor, site, async (tx, scope) => {
      const again = await take(tx, scope)
      if (again.done) return again.done
      const cost = await price(tx, scope, tool, terms.input.scope!, look)
      const need = cost.needCents ?? cost.estimatedRunCents
      if (
        ownRunCents(cost) !== terms.estimate ||
        cost.rateVersion !== terms.priceVersion ||
        need > (terms.input.capPerRunCents ?? 0)
      )
        throw new Fault('conflict')
      let saved
      if (terms.kind === 'create') saved = await changes.create(tx, scope, terms.input, true)
      else {
        const { version, ...input } = terms.input
        await takeSchedule(tx, scope, terms.id, version)
        saved = await changes.update(tx, scope, await readPlan(tx, scope, terms.id), input, {
          renew: true,
        })
      }
      await schedules.closeOffer(tx, scope, previewId, saved.id)
      return saved.id
    })
    return get(actor, site, id)
  }

  async function change(
    actor: Principal,
    site: WorkspaceId,
    input: ChangeInput,
    edits: AlertEdits = [],
  ) {
    const { schedule, own } = await locate(actor, site, input.scheduleId)
    if (own) throw needsPreview()
    const { version, limits } = input
    const { kind } = schedule.scope!
    await runWorkspaceCommand(kind, db, actor, site, async (tx, scope) => {
      await takeSchedule(tx, scope, input.scheduleId, version)
      const before = await readPlan(tx, scope, input.scheduleId)
      const after = asUpdate(before, input)
      if (!isPaid(before.toolKind)) {
        if (limits) throw new Fault('invalid_request')
      } else if (await dearer(tx, scope, before, after, look)) throw needsPreview()
      // A program does not bring a paid run forward (jobs.guard_agent_schedule).
      const planned = actor.kind !== 'session' && isPaid(before.toolKind) && before.state === 'active'
      const notBefore = (planned && before.nextRunAt) || undefined
      if (Object.keys(after).length) await changes.update(tx, scope, before, after, { notBefore })
      if (edits.length) await changeRules(tx, scope, input.scheduleId, edited(edits, scope.actor))
    })
    return get(actor, site, input.scheduleId)
  }

  // alerts of a change replaces all of them, edits touches only what it names.
  async function save(
    actor: Principal,
    site: WorkspaceId,
    raw: SaveSchedule,
    edits: Pick<SaveAlert, 'alertId' | 'alert'>[] = [],
  ) {
    const input = SaveSchedule.parse(raw)
    if ('previewId' in input) return confirm(actor, site, input.previewId)
    if ('scheduleId' in input) {
      const alerts = edits.map(({ alertId, alert }) => ({ alertId, alert: AlertInput.parse(alert) }))
      return change(actor, site, input, alerts)
    }
    const { tool, ...rest } = input
    const kind = kindOf[tool]
    const { id } = await runWorkspaceCommand(kind, db, actor, site, async (tx, scope) => {
      const draft = await draftSchedule(tx, scope, kind, rest, undefined, look)
      return changes.create(tx, scope, CreateScheduleInput.parse({ ...draft.change, toolKind: kind }))
    })
    return get(actor, site, id)
  }

  // --- State ---------------------------------------------------------------------------------------

  // Only the coming dates. A run that already started ends as usual (agent_plans.sql).
  async function pause(actor: Principal, site: WorkspaceId, id: ScheduleId) {
    const { own } = await locate(actor, site, id)
    if (own) await own.change('pause')
    else await base.pauseSchedule(actor, site, id)
    return get(actor, site, id)
  }

  // Within what someone agreed to. Missed dates are not made up for.
  async function resume(actor: Principal, site: WorkspaceId, id: ScheduleId) {
    const { schedule, own } = await locate(actor, site, id)
    if (own) throw needsPreview()
    const { scope: config, limits } = schedule
    if (isPaid(config!.kind)) {
      const cents = await workspaceQuery(
        db,
        actor,
        site,
        z.int(),
        async (tx, scope) => (await price(tx, scope, config!.kind, config!, look)).estimatedRunCents,
      )
      if (cents > (limits.perRunCents ?? 0)) throw needsPreview()
    }
    await base.resumeSchedule(actor, site, id)
    return get(actor, site, id)
  }

  // Counts towards the month and the total and leaves the next date alone.
  async function run(actor: Principal, site: WorkspaceId, id: ScheduleId) {
    if ((await locate(actor, site, id)).own)
      throw new Fault('invalid_request', { fields: [{ path: 'scheduleId', issue: 'not_supported' }] })
    return base.runNow(actor, site, id)
  }

  // Its runs and receipts stay. Domain data ends and stays readable in its area, and so does a
  // local grid while one of its measurements still runs. Everything else waits in the trash.
  async function remove(actor: Principal, site: WorkspaceId, id: ScheduleId) {
    const { schedule, own } = await locate(actor, site, id)
    if (own && schedule.state !== 'ended') await own.change('end')
    if (own?.tool === 'domain') return { schedule, trash: null }
    const kind = own ? 'local.grid' : 'automation.schedule'
    try {
      const [trash = null] = await trashService(db).put(actor, site, { kind, items: [id] })
      return { schedule, trash }
    } catch (error) {
      if (!own || !(error instanceof Fault) || error.code !== 'conflict') throw error
      return { schedule, trash: null }
    }
  }

  async function bulk(
    actor: Principal,
    raw: BulkSchedules,
    siteOf: (id: ScheduleId) => WorkspaceId | undefined,
  ): Promise<BulkSchedulesResult> {
    const { action, ids } = BulkSchedules.parse(raw)
    const result: BulkSchedulesResult = { done: [], started: [], failed: [] }
    for (const id of new Set(ids)) {
      try {
        const site = siteOf(id)
        if (!site) throw new Fault('not_found')
        if (action === 'run') result.started.push(await run(actor, site, id))
        else await { pause, resume, delete: remove }[action](actor, site, id)
        result.done.push(id)
      } catch (error) {
        if (!(error instanceof Fault || error instanceof StorageError)) throw error
        result.failed.push({ id, error: error.code })
      }
    }
    return result
  }

  // --- Runs and alerts -----------------------------------------------------------------------------

  // Every run of one schedule, also blocked and skipped dates and those of a deleted schedule.
  function runs(actor: Principal, site: WorkspaceId, raw: ScheduleRunQuery) {
    const { scheduleId, statuses, limit, cursor } = ScheduleRunQuery.parse(raw)
    const [at, id] = cursor?.split('.') ?? []
    return workspaceQuery(db, actor, site, ScheduleRunPage, async (tx, scope) => {
      const before = at && id ? { at: Number(at), id } : null
      const found = await schedules.runs(tx, scope, scheduleId, { statuses, before, size: limit + 1 })
      if (!found) throw new Fault('not_found')
      const items = found.slice(0, limit)
      const last = items.at(-1)
      return { items, nextCursor: found.length > limit && last ? `${last.slotAt}.${last.id}` : null }
    })
  }

  function saveAlert(actor: Principal, site: WorkspaceId, raw: SaveAlert) {
    const { scheduleId, alertId, alert } = SaveAlert.parse(raw)
    return workspaceCommand(db, actor, site, async (tx, scope) => {
      const known = new Set<string>()
      const saved = await changeRules(tx, scope, scheduleId, (rules) => {
        rules.forEach((rule) => known.add(rule.id))
        return edited([{ alertId, alert }], scope.actor)(rules)
      })
      return saved.find((rule) => (alertId ? rule.id === alertId : !known.has(rule.id)))!
    })
  }
  function removeAlert(actor: Principal, site: WorkspaceId, scheduleId: ScheduleId, alertId: string) {
    return workspaceCommand(db, actor, site, async (tx, scope) => {
      await changeRules(tx, scope, scheduleId, (rules) => {
        if (!rules.some((rule) => rule.id === alertId)) throw new Fault('not_found')
        return rules.filter((rule) => rule.id !== alertId).map(asInput)
      })
      return { deleted: true as const }
    })
  }

  // --- Advice and budget ---------------------------------------------------------------------------

  // In the order it helps: free crawls first, then rankings, links and AI answers.
  // endDate: when the budget of a connection ends before the usual year.
  function recommendations(
    actor: Principal,
    site: WorkspaceId,
    budgetCents: number | null = null,
    endDate?: string,
  ) {
    const input = endDate ? { rhythm: { endDate } } : {}
    return workspaceQuery(db, actor, site, ScheduleAdvice, async (tx, scope) => {
      const has = new Set(
        (await current(tx, scope)).flatMap((item) => (item.state === 'ended' ? [] : [item.tool])),
      )
      const items: z.input<typeof ScheduleAdvice>['items'] = []
      const unpriced: NewTool[] = []
      let sum = 0
      let within = 0
      for (const tool of ['audit', 'tracking', 'backlinks', 'visibility'] as const) {
        const draft = has.has(tool) ? null : await advise(tx, scope, tool, input)
        if (draft === 'not_configured' || (draft && draft.problems.includes('no_price')))
          unpriced.push(tool)
        if (!draft || draft === 'not_configured' || draft.problems.length) continue
        const perMonthCents = draft.change.capPerMonthCents ?? 0
        const withinBudget = budgetCents === null || within + perMonthCents <= budgetCents
        sum += perMonthCents
        if (withinBudget) within += perMonthCents
        items.push({
          tool,
          rhythm: draft.rhythm,
          items: draft.cost.itemCount,
          perRunCents: draft.cost.estimatedRunCents,
          expectedRunCents: expectedRunCents(draft.cost.estimatedRunCents, draft.cost.lines),
          perMonthCents,
          totalCents: draft.change.capTotalCents ?? null,
          withinBudget,
        })
      }
      return { items, unpriced, perMonthCents: sum, withinBudgetCents: within, budgetCents }
    })
  }
  async function advise(tx: Tx, scope: Scope, tool: NewTool, input: { rhythm?: RhythmChange }) {
    const kind = kindOf[tool]
    const feature = moduleForTool[kind]
    try {
      if (feature) await modules.ensure(tx, scope, feature)
      return await draftSchedule(tx, scope, kind, input, undefined, look)
    } catch (error) {
      if (error instanceof Fault && error.code === 'not_configured') return error.code
      // Switched off: nothing to recommend.
      if (error instanceof StorageError || error instanceof Fault) return null
      throw error
    }
  }

  function organizationList(
    actor: Principal,
    organization: OrganizationId | undefined,
    raw: ScheduleQuery = {},
  ) {
    const query = ScheduleQuery.parse(raw)
    return db.read(actor, async (tx) => {
      const items: z.input<typeof Schedule>[] = []
      for (const scope of await organizationScopes(tx, organization)) {
        await bind(tx, scope, 'read')
        items.push(...(await current(tx, scope)))
      }
      return SchedulePage.parse(schedulePage(items, query))
    })
  }

  async function organizationBulk(
    actor: Principal,
    organization: OrganizationId | undefined,
    input: BulkSchedules,
  ) {
    const sites = await db.read(actor, async (tx) => {
      const found = new Map<string, WorkspaceId>()
      for (const scope of await organizationScopes(tx, organization)) {
        await bind(tx, scope, 'read')
        for (const { id } of await current(tx, scope)) found.set(id, scope.site)
      }
      return found
    })
    return bulk(actor, input, (id) => sites.get(id))
  }

  // What the paid schedules of all websites spent, still plan and may spend at most in one month.
  function budget(
    actor: Principal,
    chosen: { organization: OrganizationId | undefined } | { site: WorkspaceId },
    raw: string,
  ) {
    const month = Month.parse(raw)
    const { startMs, endMs } = monthWindowMs(Date.parse(`${month}-15T12:00:00Z`))
    const now = Date.now()
    type Amounts = ScheduleBudget['total']
    const add = (sum: Amounts, spent: number, planned: number, limit: number | null): Amounts => {
      const limitCents = sum.limitCents === null || limit === null ? null : sum.limitCents + limit
      const spentCents = sum.spentCents + spent
      const plannedCents = sum.plannedCents + planned
      return {
        schedules: sum.schedules + 1,
        spentCents: spentCents as Cents,
        plannedCents: plannedCents as Cents,
        limitCents: limitCents as Cents | null,
        freeCents: (limitCents === null
          ? null
          : Math.max(0, limitCents - spentCents - plannedCents)) as Cents | null,
      }
    }
    const zero = 0 as Cents
    const empty = {
      schedules: 0,
      spentCents: zero,
      plannedCents: zero,
      limitCents: zero,
      freeCents: zero,
    }
    return db.read(actor, async (tx): Promise<ScheduleBudget> => {
      const scopes =
        'site' in chosen
          ? [await resolveScope(tx, chosen.site, 'read')]
          : await organizationScopes(tx, chosen.organization)
      const items: ScheduleBudget['items'] = []
      let total: Amounts = empty
      const crawls = { used: 0, planned: 0, limit: 0, perSite: 0 }
      for (const scope of scopes) {
        await bind(tx, scope, 'read')
        if (scope === scopes[0]) {
          const snap = await automation.auditQuotaSnapshot(tx, scope, startMs, endMs)
          const plans = await automation.auditOrgPlans(tx, scope, startMs, endMs)
          crawls.used = snap.accountUsedThisMonth
          crawls.limit = snap.accountLimit
          crawls.perSite = snap.siteLimit
          crawls.planned = plannedRuns(plans, Math.max(now, startMs), endMs)
        }
        const byTool = new Map<Schedule['tool'], Amounts>()
        for (const item of await rows(tx, scope, startMs, endMs)) {
          if (!isPaid(item.row.toolKind)) continue
          const { tool, limits, spent } = present(item, now)
          const expected = dates(item, Math.max(now, startMs), endMs).length
          const { monthSpentCents, estimatedRunCents } = item.row
          const left = spent.totalLeftCents == null ? Infinity : monthSpentCents + spent.totalLeftCents
          const most = item.series
            ? monthSpentCents + (limits.perRunCents ?? estimatedRunCents) * expected
            : limits.perMonthCents && Math.min(limits.perMonthCents, left)
          const amounts = [monthSpentCents, estimatedRunCents * expected, most] as const
          byTool.set(tool, add(byTool.get(tool) ?? empty, ...amounts))
          total = add(total, ...amounts)
        }
        for (const [tool, amounts] of byTool)
          items.push({ workspaceId: scope.site, domain: scope.domain, tool, ...amounts })
      }
      return { month, items, total, crawls }
    })
  }

  return {
    list,
    get,
    preview,
    save,
    pause,
    resume,
    run,
    remove,
    bulk: (actor: Principal, site: WorkspaceId, input: BulkSchedules) => bulk(actor, input, () => site),
    runs,
    saveAlert,
    removeAlert,
    recommendations,
    budget: (actor: Principal, site: WorkspaceId, month: string) => budget(actor, { site }, month),
    organization: {
      list: organizationList,
      bulk: organizationBulk,
      budget: (actor: Principal, organization: OrganizationId | undefined, month: string) =>
        budget(actor, { organization }, month),
    },
  }
}

// Capabilities only get the database of their call. The server names the services behind it once.
type Desk = Pick<ReturnType<typeof automationService>, 'getCalendar' | 'listMembers'> &
  ReturnType<typeof scheduleService>
const offered = new WeakMap<Database, Desk>()
export function offerSchedules(
  db: Database,
  deps: Omit<Parameters<typeof scheduleService>[1], 'automation'>,
) {
  const { getRates, operatorPrices, getMarket, getVisibility } = deps
  const automation = automationService(db, getRates, operatorPrices, getMarket, getVisibility)
  const { getCalendar, listMembers } = automation
  offered.set(db, { ...scheduleService(db, { ...deps, automation }), getCalendar, listMembers })
}
export function schedulesOf(db: Database) {
  const desk = offered.get(db)
  if (!desk) throw new Error('Schedules are not set up for this database')
  return desk
}
