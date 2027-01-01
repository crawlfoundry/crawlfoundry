import { OrderAttention } from '@crawlfoundry/contracts/order-attention'
import { workspaceQuery } from '../access.ts'
import { attention } from '../order-attention.ts'
import { z } from 'zod'
import {
  OrganizationScheduleCalendar,
  OrganizationScheduleList,
  Recipients,
  ScheduleAdvice,
  ScheduleAdviceInput,
  ScheduleBudget,
  ScheduleBudgetInput,
  ScheduleById,
  ScheduleCalendar,
  ScheduleCalendarInput,
  ScheduleDetail,
  ScheduleList,
  ScheduleListInput,
  ScheduleRuns,
  ScheduleRunsInput,
  scheduleSample as sample,
  type ScheduleKind,
} from '@crawlfoundry/contracts/agent/automation'
import { instant } from '@crawlfoundry/contracts/agent/common'
import type { AutomationRunRecord, CalendarResponse } from '@crawlfoundry/contracts/automation'
import {
  type Schedule,
  type ScheduleBudget as Budget,
  SchedulePreviewInput,
} from '@crawlfoundry/contracts/schedules'
import { addresses, automationSchedule, endWithBudget, schedulesOf } from '../index.ts'
import { slice } from './paging.ts'
import { area, capability, connecting, tool, type Answer, type Call, type Reach } from './registry.ts'
import { kindOf, kindOfStored, scheduleDetail, scheduleRow, storedTool } from './schedule-shapes.ts'
import { restWork, workTools } from './schedule-work.ts'
import { nameOf } from './websites.ts'

const link = addresses.sitePaths.schedules
// What a run found belongs to the area it measures.
const hidden = (
  call: Call<Reach>,
  kinds: Iterable<ScheduleKind>,
  field = 'last',
): Pick<Answer<never>, 'missing'> => {
  const closed = new Set(
    [...kinds].filter((kind) => !call.as(kind === 'watch' ? 'automation' : kind, 'read')),
  )
  return closed.size ? { missing: [{ fields: [field], reason: 'no_right' }] } : {}
}
const chosen = ({ kinds, states }: z.infer<typeof ScheduleListInput>) => ({
  ...(kinds && { tools: kinds.map(storedTool) }),
  ...(states && { states }),
  limit: 500,
})
async function everySchedule(
  load: (cursor?: string) => Promise<{ items: Schedule[]; nextCursor: string | null }>,
) {
  const items: Schedule[] = []
  let cursor: string | null = null
  do {
    const page: Awaited<ReturnType<typeof load>> = await load(cursor ?? undefined)
    items.push(...page.items)
    cursor = page.nextCursor
  } while (cursor)
  return items
}

const list = capability({
  id: 'automation.schedules.list',
  right: 'read',
  paged: true,
  title: { de: 'Zeitpläne auflisten', en: 'List schedules' },
  text: {
    de: 'Alles, was auf dieser Website von allein läuft, mit nächstem Termin, Kosten und letztem Ergebnis.',
    en: 'Everything that runs by itself on this website, with next date, cost and last outcome.',
  },
  input: ScheduleListInput,
  output: ScheduleList,
  rest: { method: 'GET', path: '/schedules' },
  untrusted: ['items.name'],
  example: {},
  async run(call, input) {
    const { db, actor, site, page } = call
    const query = chosen(input)
    const items = await everySchedule((cursor) =>
      schedulesOf(db).list(actor, site.id, { ...query, ...(cursor && { cursor }) }),
    )
    const payer = !!call.as('automation', 'buy')
    const { items: rows, ...rest } = slice(
      page,
      items.map((item) => scheduleRow(item, payer)),
    )
    const kinds = rows.map((row) => row.kind)
    return { ...rest, data: { items: rows }, source: 'entered', link, ...hidden(call, kinds) }
  },
})
const one = capability({
  id: 'automation.schedules.get',
  right: 'read',
  title: { de: 'Ein Zeitplan', en: 'One schedule' },
  text: {
    de: 'Umfang, Rhythmus, Grenzen, Verbrauch, die nächsten Termine und Benachrichtigungen eines Zeitplans.',
    en: 'Scope, rhythm, limits, spending, the next dates and the alerts of one schedule.',
  },
  input: ScheduleById,
  output: ScheduleDetail,
  rest: { method: 'GET', path: '/schedules/{scheduleId}' },
  untrusted: ['name', 'scope'],
  example: { scheduleId: sample.crawl },
  async run(call, { scheduleId }) {
    const found = await schedulesOf(call.db).get(call.actor, call.site.id, scheduleId)
    return {
      data: scheduleDetail(found, !!call.as('automation', 'buy')),
      source: 'entered',
      link,
      ...hidden(call, [kindOf(found.tool)]),
    }
  },
})

// The order of a run, for runs_get.
export const orderOf = (run: AutomationRunRecord) => run.operationId ?? run.keywordOrderId
const runs = capability({
  id: 'automation.schedules.runs',
  right: 'read',
  paged: true,
  title: { de: 'Läufe eines Zeitplans', en: 'Runs of a schedule' },
  text: {
    de: 'Jeder Termin eines Zeitplans, auch ausgelassene und blockierte. Braucht das Leserecht im Bereich, den er misst.',
    en: 'Every date of a schedule, skipped and blocked ones included. Needs the right to read the area it measures.',
  },
  input: ScheduleRunsInput,
  output: ScheduleRuns,
  rest: { method: 'GET', path: '/schedules/{scheduleId}/runs' },
  example: { scheduleId: sample.crawl },
  async run({ db, actor, site, page, as }, { scheduleId, runStates }) {
    const payer = as('automation', 'buy')
    const { items, nextCursor } = await schedulesOf(db).runs(actor, site.id, {
      scheduleId,
      limit: Math.min(page.limit, 200),
      ...(runStates && { statuses: runStates }),
      ...(page.after && { cursor: page.after }),
    })
    return {
      data: {
        items: items.map((run) => ({
          id: run.id,
          slotAt: instant(run.slotAt),
          state: run.status,
          reason: run.reason,
          costCents: payer ? run.costCents : null,
          finishedAt: run.finishedAt === null ? null : instant(run.finishedAt),
          runId: orderOf(run),
          byHand: run.requestedBy != null,
        })),
      },
      next: nextCursor,
      asOf: items[0]?.slotAt,
      link,
    }
  },
})

function shownCalendar({ fromDate, toDate, summary, days }: CalendarResponse, payer: boolean) {
  return {
    from: fromDate,
    to: toDate,
    expectedCents: payer ? summary.totalMonthCostCents : null,
    dates: days
      .flatMap((day) => day.items)
      .sort((a, b) => a.slotAt - b.slotAt)
      .map((item) => ({
        site: { siteId: item.workspaceId, domain: item.domain },
        date: {
          at: instant(item.slotAt),
          scheduleId: item.scheduleId,
          kind: kindOfStored(item.toolKind),
          name: item.name,
          state: item.status,
          expectedCents: payer ? item.estimatedCostCents : null,
        },
      })),
  }
}
const calendar = capability({
  id: 'automation.schedules.calendar',
  right: 'read',
  paged: true,
  title: { de: 'Kalender der Zeitpläne', en: 'Calendar of schedules' },
  text: {
    de: 'Die Termine von vier Wochen nach Datum, vergangene mit ihrem Ausgang.',
    en: 'The dates of four weeks in order, past ones with their outcome.',
  },
  input: ScheduleCalendarInput,
  output: ScheduleCalendar,
  rest: { method: 'GET', path: '/schedules/calendar' },
  untrusted: ['items.name'],
  example: {},
  async run({ db, actor, site, page, as }, { from }) {
    const found = await schedulesOf(db).getCalendar(actor, {
      workspaceId: site.id,
      ...(from && { startDate: from }),
    })
    const { dates, ...head } = shownCalendar(found, !!as('automation', 'buy'))
    const { items, ...rest } = slice(
      page,
      dates.map(({ date }) => date),
    )
    return { ...rest, data: { ...head, items }, link }
  },
})
const recommendations = capability({
  id: 'automation.schedules.recommendations',
  right: 'read',
  title: { de: 'Zeitpläne vorschlagen', en: 'Suggest schedules' },
  text: {
    de: 'Was noch nicht regelmäßig gemessen wird, in sinnvoller Reihenfolge mit Preis je Lauf und Höchstbetrag je Monat.',
    en: 'What is not measured regularly yet, in the order it helps, with the price per run and the most per month.',
  },
  input: ScheduleAdviceInput,
  output: ScheduleAdvice,
  rest: { method: 'GET', path: '/schedules/recommendations' },
  example: { budgetCents: 1000 },
  async run({ db, actor, site, as }, { budgetCents = null }) {
    // schedules_preview ends them with the budget of the connection, so the total does as well.
    const buyer = as('automation', 'buy')
    const usual = SchedulePreviewInput.parse({ tool: 'tracking' })
    const { rhythm } = buyer ? await endWithBudget({ db, actor: buyer, site: site.id }, usual) : usual
    const advice = await schedulesOf(db).recommendations(
      actor,
      site.id,
      budgetCents,
      rhythm?.endDate ?? undefined,
    )
    const { items, unpriced, perMonthCents, withinBudgetCents } = advice
    return {
      data: {
        items: items.map(({ tool: name, rhythm, perRunCents, expectedRunCents, ...item }) => ({
          kind: kindOf(name),
          frequency: rhythm.frequency,
          perRunCents: expectedRunCents ?? perRunCents,
          ...item,
        })),
        perMonthCents,
        withinBudgetCents,
      },
      // Nobody measures these either, but there is nothing to buy them from.
      ...(unpriced.length && {
        missing: [
          {
            fields: ['items'],
            reason: 'not_configured' as const,
            next: `Not measured and not in items: ${unpriced.map(kindOf).join(', ')}. ${connecting.source}`,
          },
        ],
      }),
      source: 'calculated',
      link,
    }
  },
})
const recipients = capability({
  id: 'automation.recipients',
  right: 'read',
  title: { de: 'Mögliche Empfänger', en: 'Possible recipients' },
  text: {
    de: 'Personen, die Benachrichtigungen dieser Website bekommen können.',
    en: 'People who can receive the alerts of this website.',
  },
  input: z.strictObject({}),
  output: Recipients,
  rest: { method: 'GET', path: '/notification-recipients' },
  untrusted: ['items.name'],
  example: {},
  async run({ db, actor, site }) {
    const members = await schedulesOf(db).listMembers(actor, site.id)
    return {
      data: { items: members.map(({ userId: id, name, role }) => ({ id, name: nameOf(name), role })) },
    }
  },
})

// The month whose limits count now, in the zone of monthWindowMs and not in UTC.
export const thisMonth = (now = Date.now()) => {
  const { year, month } = automationSchedule.monthWindowMs(now)
  return automationSchedule.toIsoDate(year, month, 1).slice(0, 7)
}
const amounts = (item: Budget['total'], payer: boolean) => ({
  ...item,
  ...(!payer && { spentCents: null, plannedCents: null, limitCents: null, freeCents: null }),
})
const shownBudget = ({ month, items, total, crawls }: Budget, payer: boolean) => ({
  month,
  items: items.map(({ workspaceId: siteId, domain, tool: name, ...item }) => ({
    siteId,
    domain,
    kind: kindOf(name),
    ...amounts(item, payer),
  })),
  total: amounts(total, payer),
  crawls,
})
const organizationOf = ({ connection }: Pick<Call<Reach>, 'connection'>) => connection.organizationId
const budget = capability({
  id: 'automation.schedules.budget',
  right: 'read',
  title: { de: 'Kosten der Zeitpläne', en: 'Cost of schedules' },
  text: {
    de: 'Ausgegeben, noch geplant und höchstens möglich in einem Monat, je Art.',
    en: 'Spent, still planned and possible at most in one month, per kind.',
  },
  input: ScheduleBudgetInput,
  output: ScheduleBudget,
  rest: { method: 'GET', path: '/schedules/budget' },
  example: {},
  async run(call, { month = thisMonth() }) {
    const found = await schedulesOf(call.db).budget(call.actor, call.site.id, month)
    return { data: shownBudget(found, !!call.as('automation', 'buy')), source: 'calculated', link }
  },
})

const organizationList = capability({
  id: 'automation.organization.list',
  right: 'read',
  reach: 'organization',
  paged: true,
  title: { de: 'Zeitpläne aller Websites', en: 'Schedules of all websites' },
  text: {
    de: 'Die Zeitpläne aller Websites dieser Verbindung.',
    en: 'The schedules of every website of this connection.',
  },
  input: ScheduleListInput,
  output: OrganizationScheduleList,
  rest: { method: 'GET', path: '/schedules' },
  untrusted: ['items.name'],
  example: {},
  async run(call, input) {
    const query = chosen(input)
    const items = await everySchedule((cursor) =>
      schedulesOf(call.db).organization.list(call.actor, organizationOf(call), {
        ...query,
        ...(cursor && { cursor }),
      }),
    )
    const { items: found, ...rest } = slice(call.page, items)
    const payer = !!call.as('automation', 'buy')
    const rows = found.map((item) => ({
      siteId: item.workspaceId,
      domain: item.domain,
      ...scheduleRow(item, payer),
    }))
    return {
      ...rest,
      data: { items: rows },
      ...hidden(
        call,
        rows.map((row) => row.kind),
      ),
    }
  },
})
const organizationCalendar = capability({
  id: 'automation.organization.calendar',
  right: 'read',
  reach: 'organization',
  paged: true,
  title: { de: 'Kalender aller Websites', en: 'Calendar of all websites' },
  text: {
    de: 'Die Termine von vier Wochen über alle Websites dieser Verbindung.',
    en: 'The dates of four weeks across every website of this connection.',
  },
  input: ScheduleCalendarInput,
  output: OrganizationScheduleCalendar,
  rest: { method: 'GET', path: '/schedules/calendar' },
  untrusted: ['items.name'],
  example: {},
  async run(call, { from }) {
    const found = await schedulesOf(call.db).getCalendar(call.actor, {
      organizationId: organizationOf(call),
      ...(from && { startDate: from }),
    })
    const { dates, ...head } = shownCalendar(found, !!call.as('automation', 'buy'))
    const { items, ...rest } = slice(
      call.page,
      dates.map(({ site, date }) => ({ ...site, ...date })),
    )
    return { ...rest, data: { ...head, items } }
  },
})
const organizationBudget = capability({
  id: 'automation.organization.budget',
  right: 'read',
  reach: 'organization',
  title: { de: 'Kosten der Zeitpläne aller Websites', en: 'Cost of the schedules of all websites' },
  text: {
    de: 'Ausgegeben, noch geplant und höchstens möglich in einem Monat, je Website und Art.',
    en: 'Spent, still planned and possible at most in one month, per website and kind.',
  },
  input: ScheduleBudgetInput,
  output: ScheduleBudget,
  rest: { method: 'GET', path: '/schedules/budget' },
  example: {},
  async run(call, { month = thisMonth() }) {
    const desk = schedulesOf(call.db)
    const found = await desk.organization.budget(call.actor, organizationOf(call), month)
    return { data: shownBudget(found, !!call.as('automation', 'buy')), source: 'calculated' }
  },
})

const missingOrders = capability({
  id: 'automation.order_attention',
  right: 'read',
  title: { de: 'Offene Bestellungen', en: 'Orders needing attention' },
  text: {
    de: 'Was fehlt dieser Website noch und welche Kosten sind bekannt?',
    en: 'Missing orders and known charges on this website, grouped by cause.',
  },
  input: OrderAttention.pick({}),
  output: OrderAttention,
  untrusted: ['groups'],
  rest: { method: 'GET', path: '/orders/attention' },
  example: {},
  async run({ db, site, as, reader }) {
    const data = await workspaceQuery(db, reader, site.id, OrderAttention, async (tx, s) => {
      const { collect, finish } = attention(Date.now())
      await collect(tx, s, (area, right) => !!as(area, right))
      return finish(null)
    })
    return { data }
  },
})
export const automation = area(
  'automation',
  { de: 'Zeitpläne', en: 'Schedules' },
  {
    tools: [
      tool(
        {
          name: 'schedules_list',
          title: list.title,
          text: {
            de: 'Was auf der Website von allein läuft: list alle, one ein Zeitplan, runs seine Läufe, calendar Termine, budget Kosten im Monat, recommendations was noch fehlt, recipients wer Meldungen bekommen kann.',
            en: 'What runs by itself on the website: list all, one schedule in full, runs its past dates, calendar, budget of a month, recommendations of what is missing with prices, recipients of alerts. Free. Look here before you add a schedule, so that nothing is measured twice.',
          },
        },
        { view: { list, one, runs, calendar, budget, recommendations, recipients } },
      ),
      ...workTools,
    ],
    rest: [organizationList, organizationCalendar, organizationBudget, ...restWork, missingOrders],
  },
)
