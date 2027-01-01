import { ScheduleId } from '@crawlfoundry/contracts/automation'
import {
  AddAlert,
  AlertById,
  ChangeAlert,
  ChangeSchedule,
  CreateSchedule,
  DeletedAlert,
  DeletedSchedules,
  DeleteSchedules,
  type NewAlert,
  OrganizationScheduleOutcomes,
  PreviewedSchedule,
  PreviewSchedule,
  ScheduleAlert,
  ScheduleById,
  ScheduleDetail,
  ScheduleOutcomes,
  scheduleSample as sample,
  SetScheduleState,
  StartedRun,
} from '@crawlfoundry/contracts/agent/automation'
import { instant } from '@crawlfoundry/contracts/agent/common'
import { Cents, type WorkspaceId } from '@crawlfoundry/contracts/access'
import type { AgentArea } from '@crawlfoundry/contracts/agent/common'
import type { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import {
  FreeTool,
  type Schedule,
  type SchedulePage,
  type SchedulePreview,
  SchedulePreviewInput,
} from '@crawlfoundry/contracts/schedules'
import {
  addresses,
  automationSchedule,
  besideOthers,
  endWithBudget,
  expectedRunCents,
  Fault,
  monthlyRuns,
  schedulesOf,
  watchLimits,
} from '../index.ts'
import { StorageError } from '@crawlfoundry/database'
import { wrong } from './execute.ts'
import { purchaseService, capability, tool, type Call } from './registry.ts'
import {
  editedAlert,
  isFree,
  kindOf,
  scheduleDetail,
  shownAlert,
  shownScope,
  storedAlert,
  storedAlerts,
  storedScope,
  storedTool,
} from './schedule-shapes.ts'

const link = addresses.sitePaths.schedules
// What could cost more than was agreed starts with its price.
const dearer = 'use_schedules_preview'
const isRefusal = (error: unknown) => error instanceof Fault || error instanceof StorageError
const needsPreview = (error: unknown) =>
  error instanceof Fault && !!error.details.fields?.some(({ path }) => path === 'previewId')
// A connection goes on only with what it set up itself (jobs.guard_agent_schedule). named: what
// was sent and can make it dearer.
const refusal = (error: unknown, { tool }: Pick<Schedule, 'tool'>, named: string[]) =>
  needsPreview(error) || (!isFree(tool) && error instanceof StorageError && error.code === 'forbidden')
    ? new Fault('invalid_request', { fields: named.map((path) => ({ path, issue: dearer })) })
    : error
async function guided<T>(
  schedule: Pick<Schedule, 'tool'>,
  work: Promise<T>,
  named: string[] = ['scheduleId'],
) {
  try {
    return await work
  } catch (error) {
    throw refusal(error, schedule, named)
  }
}
// What a schedule that watches tells belongs to the area it looks at.
const looksAt: Partial<Record<NewAlert['on'], AgentArea[]>> = {
  clicks_drop: ['search_console'],
  visits_drop: ['visitors'],
  measurement_stopped: ['search_console', 'visitors'],
  local_found_drop: ['local'],
  local_top3_drop: ['local'],
  tasks_waiting: ['actions'],
}
const mayWatch = (call: Pick<Call, 'as'>, { on }: Pick<NewAlert, 'on'>) =>
  (looksAt[on] ?? []).every((area) => call.as(area, 'read'))
function watchable(call: Pick<Call, 'as'>, alerts: Pick<NewAlert, 'on'>[]) {
  if (!alerts.every((alert) => mayWatch(call, alert))) throw new Fault('forbidden')
}
// Local grids and domain data are set up in their own area.
function ours({ scope, tool }: Schedule) {
  if (!scope) throw wrong('scheduleId', tool === 'local' ? 'use_local_tools' : 'not_supported')
}

// Said once before the purchase. Two schedules or a run by hand may be what the user wants.
function repeatedNote({ scope, alsoMeasured = [] }: SchedulePreview): { note?: string } {
  if (scope?.kind !== 'tracking') return {}
  const others = alsoMeasured
    .slice(0, 3)
    .map(({ name, items }) => `${JSON.stringify(name)} (${items} of the same keywords)`)
  const twice = others.length
    ? ` Already measured on the same days by ${others.join(', ')}, so both are paid for. Tell the user.`
    : ''
  return {
    note: `Every run, also one by hand, measures and costs again, however new the last value is.${twice}`,
  }
}
type Beside = Awaited<ReturnType<typeof besideOthers>>
// beside: only for a schedule that runs on the budget of the connection.
function planOf(shown: SchedulePreview, beside: Beside = null): PreviewedSchedule['plan'] {
  const { expected, limits, rhythm } = shown
  const each = expectedRunCents(expected.perRunCents, expected.lines)
  let planned = rhythm ? monthlyRuns(rhythm) : 0
  if (rhythm?.endDate) {
    const first = shown.next[0]
    const runs =
      first === undefined ? [] : automationSchedule.upcomingRuns(rhythm, first, shown.runs ?? Infinity)
    const months = Map.groupBy(runs, (at) => automationSchedule.dayIn(rhythm.timezone, at).slice(0, 7))
    planned = Math.max(0, ...Array.from(months.values(), (dates) => dates.length))
  }
  const paid = (cents: number | null) =>
    each && cents !== null ? Math.min(planned, Math.floor(cents / each)) : planned
  const covered = Math.min(paid(limits.perMonthCents), paid(beside?.leftCents ?? null))
  const { note } = repeatedNote(shown)
  const crowded =
    beside && covered < paid(limits.perMonthCents)
      ? `The budget of this connection covers only ${covered} of ${planned} runs a month, because its other schedules need up to ${beside.othersCents} cents of it. Runs beyond the budget are skipped. Tell the user.`
      : undefined
  const notes = [note, crowded].filter((text) => text !== undefined)
  return {
    kind: kindOf(shown.tool),
    scheduleId: shown.scheduleId,
    name: shown.name,
    scope: shownScope(shown.scope),
    rhythm,
    chosen: shown.chosen,
    next: shown.next.map(instant),
    runs: shown.runs,
    items: expected.items,
    ...(expected.linkLists && { linkLists: expected.linkLists }),
    expectedRunCents: each,
    expectedThisMonthCents: Cents.parse(each * Math.min(expected.runsThisMonth, covered)),
    runsPerMonth: { planned, covered },
    limits,
    tightest: shown.tightest,
    problems: shown.problems,
    ...(notes.length && { note: notes.join(' ') }),
  }
}
const stepOf = (state: PurchasePreview['state']): PreviewedSchedule['step'] =>
  state === 'ready' || state === 'needs_approval' ? 'purchases_confirm' : 'change_request'
const preview = capability({
  id: 'automation.schedules.preview',
  right: 'buy',
  prices: true,
  title: { de: 'Zeitplan mit Kosten vorbereiten', en: 'Preview a schedule that costs money' },
  text: {
    de: 'Zeigt Umfang, Termine und Kosten eines neuen oder geänderten Zeitplans für Rankings, gekaufte Kennzahlen, Backlinks oder KI-Antworten, mit Höchstbeträgen je Lauf, je Monat und insgesamt und seinem Ende. Kauft und ändert nichts. Pflicht ist nur kind, alles andere hat einen üblichen Wert. step nennt das nächste Werkzeug.',
    en: 'Shows scope, dates and cost of a new or changed schedule: rankings, keywords (renews search volume and other figures bought before), backlinks or ai_visibility. purchase.schedule has the most it can cost per run, per month and in total, and its end. Buys and changes nothing. Only kind is needed, everything else has a usual value named in plan.chosen. Set limits.perMonthCents to what the user wants to spend per month. To change or resume a schedule, name scheduleId instead. step is the next tool: purchases_confirm with previewId starts the schedule, which then runs until its end without asking again.',
  },
  input: PreviewSchedule,
  output: PreviewedSchedule,
  rest: { method: 'POST', path: '/schedules/preview' },
  untrusted: ['plan.name', 'plan.scope', 'plan.note', 'purchase.omitted.phrases'],
  example: {
    kind: 'rankings',
    limits: { perMonthCents: 500 },
    alerts: [{ on: 'rank_drop', value: 6 }],
  },
  async run({ db, actor, site, purchases }, { kind, scheduleId, scope, alerts, ...rest }) {
    if (!kind === !scheduleId) throw wrong(kind ? 'scheduleId' : 'kind', kind ? 'custom' : 'required')
    if (scheduleId && alerts) throw wrong('alerts', 'not_supported')
    const desk = schedulesOf(db)
    const before = scheduleId ? await desk.get(actor, site.id, scheduleId) : null
    if (before) ours(before)
    if (before && isFree(before.tool)) throw wrong('scheduleId', 'use_schedules_save')
    const tool = before?.tool ?? storedTool(kind ?? 'rankings')
    const stored = storedScope(kindOf(tool), scope, before?.scope)
    const rules = storedAlerts(alerts, false)
    // Both parts of the answer price the same input.
    const input = await endWithBudget(
      { db, actor, site: site.id },
      SchedulePreviewInput.parse({
        ...(before ? { scheduleId } : { tool }),
        ...rest,
        ...(stored && { scope: stored }),
        ...(rules && { alerts: rules }),
      }),
    )
    const shown = await desk.preview(actor, site.id, input)
    // The end with the budget is a choice of the server as well.
    const { frequency, endDate } = rest.rhythm ?? {}
    const ends: SchedulePreview['chosen'] = endDate || frequency === 'once' ? [] : ['end']
    const unnamed = before ? [] : [...(rest.rhythm ? [] : (['rhythm'] as const)), ...ends]
    const chosen = [...new Set([...shown.chosen, ...unnamed])]
    const plan = { ...planOf(shown), chosen }
    if (shown.problems.includes('no_price')) throw new Fault('not_configured')
    const poor = shown.problems.includes('balance')
    // Nothing gets dearer, or it is not possible like this.
    if (!shown.previewId && !poor) {
      const step: PreviewedSchedule['step'] = shown.problems.length ? 'change_request' : 'schedules_save'
      return { data: { previewId: null, step, plan, purchase: null }, link }
    }
    // Its own ID stays here. Only the purchase can be confirmed.
    const purchase = await purchaseService(purchases).preview(
      { actor, site: site.id },
      'automation.schedule',
      input,
    )
    // What a person approves is not paid from the budget.
    const beside =
      purchase.state === 'ready'
        ? await besideOthers({ db, actor, site: site.id }, scheduleId ?? null)
        : null
    return {
      data: {
        previewId: purchase.previewId,
        step: stepOf(purchase.state),
        plan: { ...planOf(shown, beside), chosen },
        purchase,
      },
      link,
    }
  },
})

const create = capability({
  id: 'automation.schedules.create',
  right: 'write',
  additive: true,
  title: { de: 'Kostenlosen Zeitplan anlegen', en: 'Add a free schedule' },
  text: {
    de: 'Legt einen kostenlosen Zeitplan an: audit crawlt die Website, reports erstellt einen Bericht, search_console wertet die Indexprüfungen aus, watch sieht sich täglich vorhandene Messwerte an und meldet nur, etwa weniger Klicks oder ausbleibende Daten. Braucht das Recht, dasselbe von Hand zu starten.',
    en: 'adds a free one: audit crawls the website, reports issues a report, search_console evaluates the index checks, watch looks at stored values and only reports. Needs the right to start the same by hand.',
  },
  input: CreateSchedule,
  output: ScheduleDetail,
  rest: { method: 'POST', path: '/schedules' },
  untrusted: ['name', 'scope'],
  example: { kind: 'watch', alerts: [{ on: 'clicks_drop', value: 20 }] },
  async run(call, { kind, scope, alerts, ...rest }) {
    const { db, actor, site } = call
    if (kind === 'reports' && !scope?.reportId) throw wrong('scope.reportId', 'required')
    const stored = storedScope(kind, scope)
    const usual = watchLimits.map(({ metric: on, value }) => ({ on, value }))
    const named = alerts?.map((alert, n) => {
      if (alert.alertId) throw wrong(`alerts.${n}.alertId`, 'not_supported')
      return editedAlert(alert, [], `alerts.${n}.`)
    })
    const wanted =
      named ?? (kind === 'watch' ? usual.filter((alert) => mayWatch(call, alert)) : undefined)
    if (kind === 'watch' && !wanted?.length) throw wrong('alerts', 'required')
    watchable(call, wanted ?? [])
    const rules = storedAlerts(wanted, true)
    const saved = await schedulesOf(db).save(actor, site.id, {
      tool: FreeTool.parse(storedTool(kind)),
      ...rest,
      ...(stored && { scope: stored }),
      ...(rules && { alerts: rules }),
    })
    return { data: scheduleDetail(saved, !!call.as('automation', 'buy')), source: 'entered', link }
  },
})
const change = capability({
  id: 'automation.schedules.change',
  right: 'write',
  idempotent: true,
  title: { de: 'Zeitplan ändern', en: 'Change a schedule' },
  text: {
    de: 'Ändert Name, Umfang, Rhythmus, Grenzen oder Benachrichtigungen eines Zeitplans, solange er dadurch nicht teurer werden kann. Benachrichtigungen, die nicht genannt sind, bleiben.',
    en: 'changes any schedule, as long as it cannot cost more. Alerts that are not named stay.',
  },
  input: ChangeSchedule,
  output: ScheduleDetail,
  rest: { method: 'PATCH', path: '/schedules/{scheduleId}' },
  untrusted: ['name', 'scope'],
  example: { scheduleId: sample.crawl, name: 'Technik jede Woche' },
  async run(call, { scheduleId, version, scope, alerts = [], ...rest }) {
    const { db, actor, site } = call
    const desk = schedulesOf(db)
    const before = await desk.get(actor, site.id, scheduleId)
    ours(before)
    if (rest.limits && isFree(before.tool)) throw wrong('limits', 'not_supported')
    const stored = storedScope(kindOf(before.tool), scope, before.scope)
    const wanted = alerts.map((alert, n) => editedAlert(alert, before.alerts, `alerts.${n}.`))
    watchable(call, wanted)
    const causes = (['scope', 'rhythm', 'limits'] as const).filter(
      (name) => (name === 'scope' ? scope : rest[name]) !== undefined,
    )
    const saved = await guided(
      before,
      desk.save(
        actor,
        site.id,
        {
          scheduleId,
          version: version ?? before.version ?? 1,
          ...rest,
          ...(stored && { scope: stored }),
        },
        wanted.map((alert, n) => ({
          alertId: alerts[n]?.alertId,
          alert: storedAlert(alert, `alerts.${n}.`),
        })),
      ),
      causes.length ? causes : undefined,
    )
    return { data: scheduleDetail(saved, !!call.as('automation', 'buy')), source: 'entered', link }
  },
})
const addAlert = capability({
  id: 'automation.alerts.add',
  right: 'write',
  additive: true,
  title: { de: 'Benachrichtigung anlegen', en: 'Add an alert' },
  text: {
    de: 'Meldet künftig ein Ereignis eines Zeitplans, etwa wenn ein Keyword mehr als fünf Plätze verliert (rank_drop mit value 6).',
    en: 'adds an alert to a schedule, such as a keyword that lost more than five places (rank_drop with value 6).',
  },
  input: AddAlert,
  output: ScheduleAlert,
  rest: { method: 'POST', path: '/schedules/{scheduleId}/alerts' },
  example: { scheduleId: sample.crawl, on: 'errors_min', value: 5 },
  async run(call, { scheduleId, ...alert }) {
    const { db, actor, site } = call
    watchable(call, [alert])
    const saved = await schedulesOf(db).saveAlert(actor, site.id, {
      scheduleId,
      alert: storedAlert(alert),
    })
    return { data: shownAlert(saved), link }
  },
})
const changeAlert = capability({
  id: 'automation.alerts.change',
  right: 'write',
  idempotent: true,
  title: { de: 'Benachrichtigung ändern', en: 'Change an alert' },
  text: {
    de: 'Ändert Schwelle, Empfänger oder Weg einer Benachrichtigung oder schaltet sie ab.',
    en: 'changes value, recipients or channels of an alert or switches it off.',
  },
  input: ChangeAlert,
  output: ScheduleAlert,
  rest: { method: 'PATCH', path: '/schedules/{scheduleId}/alerts/{alertId}' },
  example: { scheduleId: sample.crawl, alertId: sample.alert, bundling: 'daily_08' },
  async run(call, { scheduleId, ...wanted }) {
    const { db, actor, site } = call
    const desk = schedulesOf(db)
    const { alerts } = await desk.get(actor, site.id, scheduleId)
    const alert = editedAlert(wanted, alerts)
    watchable(call, [alert])
    const saved = await desk.saveAlert(actor, site.id, {
      scheduleId,
      alertId: wanted.alertId,
      alert: storedAlert(alert),
    })
    return { data: shownAlert(saved), link }
  },
})

type Outcome = { id: string; result: 'done' | 'failed'; error: string | null }
const failed = (id: string, error: unknown) => {
  if (!isRefusal(error)) throw error
  const { fields, reason } = error instanceof Fault ? error.details : {}
  return { id, result: 'failed' as const, error: fields?.[0]?.issue ?? reason ?? error.code }
}
async function setState(
  { db, actor, site }: Pick<Call, 'db' | 'actor'> & { site: { id: WorkspaceId } },
  id: ScheduleId,
  state: 'active' | 'paused',
) {
  const desk = schedulesOf(db)
  const before = await desk.get(actor, site.id, id)
  if (state === 'active') {
    ours(before)
    if (before.state === 'active') return before
    return guided(before, desk.resume(actor, site.id, id))
  }
  return before.state === 'paused' ? before : desk.pause(actor, site.id, id)
}
async function outcomeOf(
  { db, actor }: Pick<Call, 'db' | 'actor'>,
  site: { id: WorkspaceId },
  raw: string,
  state: 'active' | 'paused',
) {
  const id = ScheduleId.parse(raw)
  const outcome: Outcome = { id, result: 'done', error: null }
  try {
    const { state: now, next } = await setState({ db, actor, site }, id, state)
    return { ...outcome, state: now, nextAt: next[0] === undefined ? null : instant(next[0]) }
  } catch (error) {
    return { ...outcome, ...failed(id, error), state: null, nextAt: null }
  }
}
const state = capability({
  id: 'automation.schedules.state',
  right: 'write',
  idempotent: true,
  title: { de: 'Zeitpläne pausieren und fortsetzen', en: 'Pause and resume schedules' },
  text: {
    de: 'Pausiert bis zu 100 Zeitpläne oder setzt sie fort und nennt das Ergebnis je Zeitplan. Verpasste Termine werden nicht nachgeholt. Ein Lauf, der schon begonnen hat, endet wie üblich. Lokale Messreihen setzt du über local_preview mit schedule und resume fort. Für andere bezahlte Zeitpläne einer fremden Verbindung nutzt du schedules_preview mit resume.',
    en: 'Pauses up to 100 schedules or resumes them, with one result per schedule. Missed dates are not made up for and a run that already started ends as usual. To resume local grids use local_preview with action schedule, gridId, version and resume true. use_schedules_preview as error means that it costs money and this connection did not set it up: call schedules_preview with scheduleId and resume true.',
  },
  input: SetScheduleState,
  output: ScheduleOutcomes,
  rest: { method: 'POST', path: '/schedules/state' },
  example: { scheduleIds: [sample.resting], state: 'active' },
  async run(call, { scheduleIds, state }) {
    const items = []
    for (const id of new Set(scheduleIds)) items.push(await outcomeOf(call, call.site, id, state))
    return { data: { items }, link }
  },
})
// The same for every website the connection reaches.
const organizationState = capability({
  id: 'automation.organization.state',
  right: 'write',
  reach: 'organization',
  idempotent: true,
  title: {
    de: 'Zeitpläne mehrerer Websites pausieren und fortsetzen',
    en: 'Pause and resume everywhere',
  },
  text: {
    de: 'Pausiert bis zu 100 Zeitpläne beliebiger Websites der Organisation oder setzt sie fort, mit Ergebnis je Zeitplan.',
    en: 'Pauses up to 100 schedules of any website of the organization or resumes them, with one result per schedule.',
  },
  input: SetScheduleState,
  output: OrganizationScheduleOutcomes,
  rest: { method: 'POST', path: '/schedules/state' },
  example: { scheduleIds: [sample.resting], state: 'active' },
  async run(call, { scheduleIds, state }) {
    const { db, actor, connection } = call
    const sites = new Map<string, WorkspaceId>()
    let cursor: string | null = null
    do {
      const page: SchedulePage = await schedulesOf(db).organization.list(
        actor,
        connection.organizationId,
        { limit: 500, ...(cursor && { cursor }) },
      )
      for (const { id, workspaceId } of page.items) sites.set(id, workspaceId)
      cursor = page.nextCursor
    } while (cursor)
    const items = []
    for (const id of new Set(scheduleIds)) {
      const siteId = sites.get(id) ?? null
      const outcome = siteId
        ? await outcomeOf(call, { id: siteId }, id, state)
        : { ...failed(id, new Fault('not_found')), state: null, nextAt: null }
      items.push({ ...outcome, siteId })
    }
    return { data: { items } }
  },
})
const single = (wanted: 'active' | 'paused') =>
  capability({
    id: `automation.schedules.${wanted === 'active' ? 'resume' : 'pause'}`,
    right: 'write',
    idempotent: true,
    title:
      wanted === 'active'
        ? { de: 'Einen Zeitplan fortsetzen', en: 'Resume one schedule' }
        : { de: 'Einen Zeitplan pausieren', en: 'Pause one schedule' },
    text:
      wanted === 'active'
        ? {
            de: 'Setzt einen Zeitplan im vereinbarten Rahmen fort. Verpasste Termine werden nicht nachgeholt.',
            en: 'Resumes a schedule within what was agreed. Missed dates are not made up for.',
          }
        : {
            de: 'Hält einen Zeitplan an. Ein Lauf, der schon begonnen hat, endet wie üblich.',
            en: 'Stops the coming dates. A run that already started ends as usual.',
          },
    input: ScheduleById,
    output: ScheduleDetail,
    rest: {
      method: 'POST',
      path: `/schedules/{scheduleId}/${wanted === 'active' ? 'resume' : 'pause'}`,
    },
    untrusted: ['name', 'scope'],
    example: { scheduleId: wanted === 'active' ? sample.resting : sample.crawl },
    async run(call, { scheduleId }) {
      const saved = await setState(call, ScheduleId.parse(scheduleId), wanted)
      return { data: scheduleDetail(saved, !!call.as('automation', 'buy')), link }
    },
  })

const runNow = capability({
  id: 'automation.schedules.run',
  right: 'run',
  title: { de: 'Zeitplan jetzt ausführen', en: 'Run a schedule now' },
  text: {
    de: 'Startet einen zusätzlichen Lauf. Er zählt in die Monats- und die Gesamtgrenze, der nächste Termin bleibt. Den Stand liefert runs_get mit runId.',
    en: 'Starts one extra run of an active schedule and leaves its next date alone. It counts towards the monthly and total limit, so it never costs more than was confirmed. Only for free schedules and those this connection set up. Follow it with runs_get and runId. state blocked or skipped names the reason.',
  },
  input: ScheduleById,
  output: StartedRun,
  rest: { method: 'POST', path: '/schedules/{scheduleId}/runs', status: 202 },
  additive: true,
  example: { scheduleId: sample.crawl },
  async run({ db, actor, site }, { scheduleId }) {
    const desk = schedulesOf(db)
    const before = await desk.get(actor, site.id, scheduleId)
    ours(before)
    const run = await guided(before, desk.run(actor, site.id, ScheduleId.parse(scheduleId)))
    return {
      data: {
        scheduleId,
        state: run.status,
        reason: run.reason,
        runId: run.operationId ?? run.keywordOrderId,
      },
      link,
    }
  },
})

const remove = capability({
  id: 'automation.schedules.delete',
  right: 'delete',
  title: { de: 'Zeitpläne löschen', en: 'Delete schedules' },
  text: {
    de: 'Beendet bis zu 100 Zeitpläne und legt sie 30 Tage in den Papierkorb. Ihre Läufe, Belege und Messwerte bleiben.',
    en: 'ends up to 100 schedules and moves them to the trash for 30 days. Their runs, receipts and measured values stay. items_restore with kind automation.schedule or local.grid brings one back.',
  },
  input: DeleteSchedules,
  output: DeletedSchedules,
  rest: { method: 'DELETE', path: '/schedules' },
  untrusted: ['items.name'],
  example: { scheduleIds: [sample.spare] },
  async run({ db, actor, site }, { scheduleIds }) {
    const items = []
    for (const id of new Set(scheduleIds.map((id) => ScheduleId.parse(id)))) {
      try {
        const { schedule, trash } = await schedulesOf(db).remove(actor, site.id, id)
        items.push({
          id,
          result: trash ? ('deleted' as const) : ('ended' as const),
          error: null,
          name: schedule.name,
          restorableUntil: trash && instant(trash.expiresAt),
        })
      } catch (error) {
        items.push({ ...failed(id, error), name: null, restorableUntil: null })
      }
    }
    return { data: { items }, link }
  },
})
const removeAlert = capability({
  id: 'automation.alerts.delete',
  right: 'delete',
  title: { de: 'Benachrichtigung löschen', en: 'Delete an alert' },
  text: {
    de: 'Löscht eine Benachrichtigung endgültig. Zum Abschalten reicht enabled false.',
    en: 'deletes an alert for good. To silence it for a while, change enabled instead.',
  },
  input: AlertById,
  output: DeletedAlert,
  rest: { method: 'DELETE', path: '/schedules/{scheduleId}/alerts/{alertId}' },
  example: { scheduleId: sample.crawl, alertId: sample.spareAlert },
  async run({ db, actor, site }, { scheduleId, alertId }) {
    await schedulesOf(db).removeAlert(actor, site.id, ScheduleId.parse(scheduleId), alertId)
    return { data: { id: alertId }, link }
  },
})

export const workTools = [
  tool({ name: 'schedules_preview', title: preview.title, text: preview.text }, preview),
  tool(
    {
      name: 'schedules_save',
      title: { de: 'Zeitpläne und Benachrichtigungen speichern', en: 'Save schedules and alerts' },
      text: {
        de: 'Legt kostenlose Zeitpläne an, ändert Zeitpläne, ohne dass sie teurer werden, und verwaltet ihre Benachrichtigungen. set_state pausiert bis zu 100 Zeitpläne oder setzt sie fort. Für lokale Messreihen nutzt du zum Fortsetzen local_preview mit schedule.',
        en: 'Adds free schedules (create), changes any schedule and its alerts (change) and pauses or resumes up to 100 of them (set_state). Spends nothing. For local grids resume through local_preview with action schedule. Other paid changes start with schedules_preview.',
      },
    },
    { action: { create, change, set_state: state } },
  ),
  tool({ name: 'schedules_run', title: runNow.title, text: runNow.text }, runNow),
  tool({ name: 'alerts_delete', title: removeAlert.title, text: removeAlert.text }, removeAlert),
]
export const restWork = [
  single('paused'),
  single('active'),
  organizationState,
  remove,
  addAlert,
  changeAlert,
]
