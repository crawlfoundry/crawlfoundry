import * as records from './team-records.ts'
import { instant, type AgentArea } from '@crawlfoundry/contracts/agent/common'
import { FileReady } from '@crawlfoundry/contracts/agent/items'
import {
  ActivityExportInput,
  Balance,
  BalanceInput,
  CustomerMonth,
  Days,
  DaysInput,
  InvoiceList,
  InvoiceListInput,
  Limits,
  LimitsInput,
  MemberList,
  MemberListInput,
  PurchaseList,
  PurchaseListInput,
  Spending,
  SpendingExportInput,
  SpendingInput,
  TimelineInput,
  TimelineList,
  type StartedBy,
  type Sum,
} from '@crawlfoundry/contracts/agent/team'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { BillingRequest } from '@crawlfoundry/contracts/billing-report'
import type { Trigger } from '@crawlfoundry/contracts/activity'
import type { ExportFormat } from '@crawlfoundry/contracts/exports'
import type { SpendSum, SpendTool } from '@crawlfoundry/contracts/spending-report'
import {
  addresses,
  Fault,
  exportService,
  exportSources,
  organizationForPrograms,
  organizationReader,
} from '../index.ts'
import { wrong } from './execute.ts'
import { pages, periodOf, reach, slice } from './paging.ts'
import { area, capability, tool, type Call } from './registry.ts'
import { budgetOf, buys, domainOf, nameOf, websiteOf } from './websites.ts'

// Money, activity and people of the organization. A connection sees its own websites.

type Organization = Call<'organization'>
const zone = 'UTC'
const euro = (cents: number) => ({ cents, currency: 'EUR' as const })
const team = ({ db, actor, connection }: Organization) =>
  organizationForPrograms(db, actor, connection.organizationId)
const siteOf = (call: Organization, name: string | undefined) =>
  name === undefined ? undefined : WorkspaceId.parse(websiteOf(call, name).id)
const starter = (trigger: Trigger): StartedBy =>
  trigger.by === 'connection'
    ? { kind: trigger.by, name: nameOf(trigger.client), person: nameOf(trigger.name) }
    : { kind: trigger.by, name: nameOf(trigger.name) }

const balance = capability({
  id: 'team.balance',
  right: 'read',
  reach: 'organization',
  title: { de: 'Guthaben', en: 'Balance' },
  text: {
    de: 'Verfügbares und reserviertes Guthaben. Nur für Verbindungen, die kaufen dürfen.',
    en: 'Available and reserved balance. Only for connections that may buy.',
  },
  input: BalanceInput,
  output: Balance,
  rest: { method: 'GET', path: '/balance' },
  example: {},
  async run(call) {
    const fields = ['available', 'reserved']
    if (!buys(call))
      return {
        data: { available: null, reserved: null },
        missing: [{ fields, reason: 'no_right' }],
        link: '/funds',
      }
    const { availableCents, reservedCents } = await team(call).balance()
    return {
      data: {
        available: availableCents === undefined ? null : euro(availableCents),
        reserved: reservedCents === undefined ? null : euro(reservedCents),
      },
      asOf: Date.now(),
      source: 'calculated',
      link: '/funds',
    }
  },
})
const limits = capability({
  id: 'team.limits',
  right: 'read',
  reach: 'organization',
  paged: true,
  title: { de: 'Grenzen', en: 'Limits' },
  text: {
    de: 'Grenzen und Verbrauch für Websites und vollständig freigegebene Kunden. Geldbeträge und Grenzen der Organisation siehst du nur mit Kaufrecht.',
    en: 'Limits and usage for websites and fully covered clients. Amounts and organization limits require purchase rights.',
  },
  input: LimitsInput,
  output: Limits,
  rest: { method: 'GET', path: '/limits' },
  example: {},
  async run(call) {
    const { items, ...rest } = slice(call.page, await team(call).limits())
    return {
      ...rest,
      data: {
        items: items
          .filter((item) => 'domain' in item)
          .map(({ domain, ...limit }) => ({ website: domain, ...limit })),
        customers: items.filter((item) => 'customer' in item),
      },
      ...(!buys(call) && {
        missing: [{ fields: ['items', 'customers'], reason: 'no_right' as const }],
      }),
      asOf: Date.now(),
      source: 'calculated',
      link: '/funds',
    }
  },
})
const sum = (value: SpendSum): Sum => ({
  jobs: value.jobs,
  charged: value.hidden ? null : euro(value.cents),
  providerUsd: value.hidden ? null : Number(value.usd) || null,
})
const spending = capability({
  id: 'team.spending',
  right: 'read',
  reach: 'organization',
  title: { de: 'Ausgaben', en: 'Spending' },
  text: {
    de: 'Ausgaben der Websites dieser Verbindung nach Werkzeug, Website, heutiger Kundenzuordnung oder Ergebnis, auf Wunsch im Verlauf. Dazu ihr Restbudget.',
    en: 'Spending of the websites of this connection by tool, website, current client or result, over time on request. budget is what this connection may still spend without asking.',
  },
  input: SpendingInput,
  output: Spending,
  rest: { method: 'GET', path: '/spending' },
  example: { period: '1m', compare: 'previous', interval: 'week', group: 'site' },
  async run(call, { group = 'tool', tool: kind, website, ...input }) {
    const { db, actor, connection } = call
    const span = periodOf(call, input, '1m')
    const site = siteOf(call, website)
    const [found, budget] = await Promise.all([
      organizationReader(db).spendingOverview(actor, connection.organizationId, {
        zone,
        group,
        ...span,
        ...(kind && { tool: kind }),
        ...(site && { site }),
        limit: 50,
      }),
      budgetOf(call),
    ])
    return {
      data: {
        budget,
        total: sum(found.total),
        previous: found.previous && sum(found.previous),
        parts: found.groups.map((part) => ({
          ...sum(part),
          key: part.key,
          website: part.domain,
          previous: part.previous && sum(part.previous),
        })),
        more: found.more,
        course:
          found.course && found.course.map((part) => ({ ...sum(part), from: part.from, to: part.to })),
      },
      period: span,
      asOf: found.asOf,
      source: 'calculated',
      link: '/funds',
    }
  },
})
// Same areas as jobs.run_area. Chat and Connect have no separate purchase right.
const purchaseAreas = {
  audit: 'audit',
  metrics: 'keywords',
  serp: 'keywords',
  localVolume: 'keywords',
  tracking: 'rankings',
  domainSnapshot: 'domains',
  marketLinks: 'backlinks',
  visibility: 'ai_visibility',
  answerLab: 'ai_visibility',
  studyWording: 'competitors',
  contentComparison: 'content',
  companyBrief: 'knowledge',
  websiteAnalysis: 'knowledge',
  reviewAnswer: 'local',
  area: 'local',
  discovery: 'research',
  agent: 'actions',
  chat: null,
  connect: null,
} satisfies Record<SpendTool, AgentArea | null>
const purchases = capability({
  id: 'team.purchases',
  right: 'read',
  reach: 'organization',
  paged: true,
  title: { de: 'Einzelne Posten', en: 'Single items' },
  text: {
    de: 'Jeder bezahlte Auftrag der Websites mit Betrag, Ergebnis und Auslöser, der neueste zuerst.',
    en: 'Every paid job of the websites with amount, result and who started it, the newest first.',
  },
  input: PurchaseListInput,
  output: PurchaseList,
  rest: { method: 'GET', path: '/spending/jobs' },
  untrusted: ['items.by.name', 'items.by.person'],
  example: { period: '3m' },
  async run(call, { tool: kind, result, website, ...input }) {
    const { db, actor, connection } = call
    const span = periodOf(call, input, '1m', reach.open)
    const site = siteOf(call, website)
    const { items, ...rest } = await pages(
      call.page,
      500,
      async (page, size) => {
        const { rows, total } = await organizationReader(db).spendingJobs(
          actor,
          connection.organizationId,
          {
            zone,
            period: span.period,
            asOf: Date.now(),
            sort: 'time',
            descending: true,
            page,
            size: size as 500,
            ...(kind && { tool: kind }),
            ...(result && { result }),
            ...(site && { site }),
          },
        )
        return { items: rows, total: total.jobs }
      },
      500,
      10_000,
    )
    return {
      ...rest,
      data: {
        items: items.map((job) => {
          const area = job.tool && purchaseAreas[job.tool]
          const payer = area ? call.as(area, 'buy') : job.tool && buys(call)
          return {
            id: job.operationId,
            tool: job.tool,
            website: job.domain,
            startedAt: instant(job.startedAt),
            endedAt: job.endedAt === null ? null : instant(job.endedAt),
            result: job.result,
            size: job.size,
            by: job.trigger && starter(job.trigger),
            charged: payer && job.cents !== null ? euro(job.cents) : null,
            reserved: payer && job.heldCents !== null ? euro(job.heldCents) : null,
            providerUsd: payer && job.usd !== null ? Number(job.usd) : null,
          }
        }),
      },
      period: span,
      source: 'calculated',
      link: '/funds',
    }
  },
})
const billing = capability({
  id: 'team.billing_report',
  right: 'read',
  reach: 'organization',
  paged: true,
  title: { de: 'Monatsabrechnung', en: 'Monthly client bill' },
  text: {
    de: 'Monatskosten je damaligem Kunden. Du brauchst Zugriff auf die ganze Organisation und Kaufrechte. Ohne Angabe gilt der gespeicherte Aufschlag. 100 entspricht 1 %.',
    en: 'Costs by client at the time of each order. Requires the whole organization and purchase rights. Omit markupBps for the saved markup. 100 means 1%.',
  },
  input: BillingRequest,
  output: CustomerMonth,
  rest: { method: 'GET', path: '/spending/billing-report' },
  untrusted: ['customer.name'],
  example: { customerId: '00000000-0000-4000-8000-000000000001', month: '2024-02' },
  async run(call, input) {
    if (!buys(call)) throw new Fault('forbidden')
    const { db, actor, connection } = call
    const { lines, customer, month, markupBps, baseCents, totalCents, undeliveredCents } =
      await organizationReader(db).billingReport(actor, connection.organizationId, input)
    const { items, ...page } = slice(call.page, lines)
    return {
      ...page,
      data: { customer, month, markupBps, baseCents, totalCents, undeliveredCents, items },
      source: 'calculated',
      link: '/funds',
    }
  },
})
// The page of the app holds eight.
const invoicesPerPage = 8
const invoices = capability({
  id: 'team.invoices',
  right: 'read',
  reach: 'organization',
  paged: true,
  title: { de: 'Rechnungen', en: 'Invoices' },
  text: {
    de: 'Rechnungen über gekauftes Guthaben, Beträge in Cent. Nur für die ganze Organisation.',
    en: 'Invoices for purchased balance, amounts in cents. Requires the whole organization.',
  },
  input: InvoiceListInput,
  output: InvoiceList,
  rest: { method: 'GET', path: '/invoices' },
  example: {},
  async run(call) {
    const { items, ...rest } = await pages(
      call.page,
      invoicesPerPage,
      (page) => team(call).invoices(page),
      invoicesPerPage,
    )
    return {
      ...rest,
      data: {
        items: items.map((invoice) => ({
          id: invoice.id,
          number: 'number' in invoice ? invoice.number : null,
          kind: invoice.kind,
          issuedAt: instant(invoice.issuedAt),
          net: invoice.netCents,
          tax: invoice.taxCents,
          gross: invoice.grossCents,
          currency: 'EUR' as const,
        })),
      },
      source: 'entered',
      link: '/invoices',
    }
  },
})

const days = capability({
  id: 'team.activity_days',
  right: 'read',
  reach: 'organization',
  paged: true,
  title: { de: 'Aktivität je Tag', en: 'Activity by day' },
  text: {
    de: 'Wie viele Änderungen, Aufgaben und Aufträge es je Tag gab.',
    en: 'How many changes, tasks and jobs there were on each day.',
  },
  input: DaysInput,
  output: Days,
  rest: { method: 'GET', path: '/activity/days' },
  example: { period: '1m' },
  async run(call, { website, search, ...input }) {
    const { db, actor, connection } = call
    const span = periodOf(call, input, '1m')
    const site = siteOf(call, website)
    const found = await organizationReader(db).activityOverview(actor, connection.organizationId, {
      zone,
      period: span.period,
      ...(site && { workspaceId: site }),
      ...(search && { term: search }),
    })
    const rows = found.days.flatMap(({ date, changes, tasks, states }) => {
      const jobs = Object.values(states).reduce((all, n) => all + n, 0)
      return changes + tasks + jobs ? [{ date, changes, tasks, jobs, failed: states.failed ?? 0 }] : []
    })
    const { items, ...rest } = slice(call.page, rows.toReversed())
    return { ...rest, data: { items }, period: span, source: 'calculated', link: '/activity' }
  },
})
const timeline = capability({
  id: 'team.activity',
  right: 'read',
  reach: 'organization',
  paged: true,
  title: { de: 'Verlauf', en: 'Timeline' },
  text: {
    de: 'Wer oder was wann etwas getan hat, der neueste Eintrag zuerst.',
    en: 'Who or what did something and when, the newest entry first.',
  },
  input: TimelineInput,
  output: TimelineList,
  rest: { method: 'GET', path: '/activity' },
  untrusted: ['items.by.name', 'items.by.person'],
  example: { period: '1m', kind: 'tasks' },
  async run(call, { website, search, kind, by, ...input }) {
    const { page } = call
    const span = periodOf(call, input, '1m')
    const site = siteOf(call, website)
    const [at = '', key = ''] = page.after?.split('_') ?? []
    if (page.after !== null && !(/^\d{1,16}$/.test(at) && key)) throw wrong('cursor', 'invalid_value')
    const { rows, total } = await team(call).activity({
      zone,
      period: span.period,
      limit: page.limit,
      ...(site && { workspaceId: site }),
      ...(search && { term: search }),
      ...(kind && { group: kind }),
      ...(by && { by }),
      ...(page.after !== null && { after: { at: Number(at), key } }),
    })
    const items = rows.slice(0, page.limit)
    const last = items.at(-1)
    return {
      data: {
        items: items.map((row) => ({
          id: row.id,
          at: instant(row.at),
          kind: row.group,
          event: row.event,
          website: domainOf(call, row.workspaceId),
          number: row.number,
          status: row.status,
          by: starter(row.trigger),
        })),
      },
      total,
      next: last && rows.length > items.length ? `${last.at}_${last.id}${last.event}` : null,
      period: span,
      source: 'calculated',
      link: '/activity',
    }
  },
})
const members = capability({
  id: 'team.members',
  right: 'read',
  reach: 'organization',
  paged: true,
  title: { de: 'Personen', en: 'People' },
  text: {
    de: 'Wer an den Websites dieser Verbindung arbeitet, mit der Kennung zum Zuweisen von Aufgaben. Ohne E-Mail.',
    en: 'Who works on the websites of this connection, with the ID to assign tasks. Without e-mail.',
  },
  input: MemberListInput,
  output: MemberList,
  rest: { method: 'GET', path: '/members' },
  untrusted: ['items.name'],
  example: {},
  async run(call, { website }) {
    const site = siteOf(call, website)
    const people = (await team(call).people()).filter(({ sites }) => !site || sites.includes(site))
    const { items, ...rest } = slice(call.page, people)
    return {
      ...rest,
      data: {
        items: items.map(({ id, name, role, level, sites }) => ({
          id,
          name: nameOf(name),
          role,
          level,
          websites: sites.flatMap((entry) => domainOf(call, entry) ?? []),
        })),
      },
      source: 'entered',
      link: '/team',
    }
  },
})

async function asFile(
  { db, actor, connection, origin }: Organization,
  kind: string,
  format: ExportFormat = 'csv',
  filter: Record<string, unknown> = {},
) {
  const org = connection.organizationId
  const file = await exportService(db, exportSources(db)).organization.create(actor, org, {
    kind,
    format,
    filter,
  })
  const { id, name, rows, bytes, expiresAt } = file
  const url = addresses.appUrl(origin, `/api/v1/organizations/${org}/exports/${id}`)
  return { id, name, format, rows, bytes, url, expiresAt: instant(expiresAt) }
}
const spendingFile = capability({
  id: 'team.spending_export',
  right: 'read',
  reach: 'organization',
  title: { de: 'Ausgaben als Datei', en: 'Spending as a file' },
  text: {
    de: 'Schreibt die einzelnen Posten eines Zeitraums in eine Datei und nennt ihren Link.',
    en: 'Writes the single items of a period into a file and names its link.',
  },
  input: SpendingExportInput,
  output: FileReady,
  rest: { method: 'GET', path: '/spending/export' },
  example: { period: '1m', format: 'csv' },
  async run(call, { format, tool: kind, result, website, ...input }) {
    const { period } = periodOf(call, input, '1m')
    const site = siteOf(call, website)
    const filter = {
      zone,
      period,
      ...(kind && { tool: kind }),
      ...(result && { result }),
      ...(site && { site }),
    }
    return {
      data: await asFile(call, 'team.spending', format, filter),
      period: { period },
      link: '/funds',
    }
  },
})
const activityFile = capability({
  id: 'team.activity_export',
  right: 'read',
  reach: 'organization',
  title: { de: 'Verlauf als Datei', en: 'Timeline as a file' },
  text: {
    de: 'Schreibt den Verlauf eines Zeitraums in eine Datei und nennt ihren Link.',
    en: 'Writes the timeline of a period into a file and names its link.',
  },
  input: ActivityExportInput,
  output: FileReady,
  rest: { method: 'GET', path: '/activity/export' },
  example: { period: '1m', format: 'csv' },
  async run(call, { format, kind, search, website, ...input }) {
    const { period } = periodOf(call, input, '1m')
    const site = siteOf(call, website)
    const filter = {
      zone,
      period,
      ...(kind && { group: kind }),
      ...(search && { term: search }),
      ...(site && { workspaceId: site }),
    }
    return {
      data: await asFile(call, 'team.activity', format, filter),
      period: { period },
      link: '/activity',
    }
  },
})

export const organizationTeam = area(
  'team',
  { de: 'Team', en: 'Team' },
  {
    tools: [
      tool(
        {
          name: 'team_spending',
          title: { de: 'Ausgaben ansehen', en: 'See spending' },
          text: {
            de: 'Ausgaben, Guthaben und Grenzen. Mit billing siehst du die Monatsabrechnung je Kunde mit Aufschlag. Kostenlos. Beträge in Cent, costEur in Euro.',
            en: 'Spending, balance and limits. Use billing for a monthly client bill with markup. Free of charge. Amounts in cents except costEur in euros. Only a person in the app can raise limits or add funds.',
          },
        },
        { view: { spending, purchases, balance, limits, invoices, billing } },
      ),
      tool(
        {
          name: 'team_activity',
          title: { de: 'Aktivität ansehen', en: 'See activity' },
          text: {
            de: 'Wer oder was wann etwas getan hat und wer an den Websites arbeitet. Kostenlos. Was seit dem letzten Mal neu ist, zeigt updates_list.',
            en: 'Who or what did something and when, and who works on the websites. Free of charge. For news since your last visit use updates_list.',
          },
        },
        { view: { days, timeline, members } },
      ),
    ],
    rest: [
      spendingFile,
      activityFile,
      records.file,
      records.members,
      records.modules,
      records.installations,
      records.closures,
    ],
  },
)
