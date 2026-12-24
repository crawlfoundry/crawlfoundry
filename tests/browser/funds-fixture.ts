import assert from 'node:assert/strict'
import type { BrowserContext, Page } from 'playwright'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { Funds } from '@crawlfoundry/contracts/funds'
import { sumUsd } from '@crawlfoundry/contracts/order-money'
import {
  SpendingJobs,
  SpendingJobsRequest,
  SpendingReport,
  SpendingRequest,
  spendingDays,
  type SpendingJob,
  type SpendResult,
  type SpendTool,
} from '@crawlfoundry/contracts/spending-report'

// Answers both spending requests from one list of jobs, like the server does. So the
// page can only agree with itself when it asks for the right thing.
type Site = { workspaceId: string; domain: string }
export type Spend = {
  ago: number
  tool: SpendTool | null
  site: Site | null
  result?: SpendResult
  cents?: number | null
  held?: number
  usd?: string | null
  undelivered?: string
  open?: string
}
type Money = { wallet: boolean; supplier: boolean; month?: SpendingReport['month'] }

const pad = (n: number, size = 2) => String(n).padStart(size, '0')
// The browser runs in the time zone of this process.
export function dayAgo(ago: number) {
  const at = new Date()
  at.setDate(at.getDate() - ago)
  return [at.getFullYear(), pad(at.getMonth() + 1), pad(at.getDate())].join('-')
}
// Always in the past, also right after midnight.
function moment(ago: number, n: number) {
  const at = new Date()
  if (ago) {
    at.setDate(at.getDate() - ago)
    at.setHours(8 + (n % 10), (n * 17) % 60, 0, 0)
  }
  return at.getTime() - 60_000
}
const sum = (jobs: SpendingJob[]) => ({
  jobs: jobs.length,
  cents: jobs.reduce((total, job) => total + (job.cents ?? 0), 0),
  usd: sumUsd(jobs.map((job) => job.usd ?? '0')),
})
const byDay = (jobs: SpendingJob[]) =>
  [...Map.groupBy(jobs, (job) => job.date)]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, list]) => ({ date, ...sum(list) }))

export function spendingAnswers(organizationId: string, money: Money, list: Spend[]) {
  const asOf = Date.now()
  const jobs = list.map((spend, n): SpendingJob => {
    const { tool, site, result = 'delivered' } = spend
    const startedAt = moment(spend.ago, n)
    return {
      operationId: ('00000000-0000-4000-8000-' + pad(n + 1, 12)) as SpendingJob['operationId'],
      tool,
      workspaceId: (site?.workspaceId ?? null) as WorkspaceId | null,
      domain: site?.domain ?? null,
      date: dayAgo(spend.ago),
      startedAt,
      endedAt: result === 'running' ? null : startedAt + 30_000,
      result,
      size: tool && { unit: tool === 'audit' ? 'pages' : 'keywords', count: 20 + n },
      trigger: tool && { by: 'person', name: 'Jana' },
      cents: (spend.cents ?? null) as SpendingJob['cents'],
      heldCents: (spend.held ?? null) as SpendingJob['heldCents'],
      usd: spend.usd ?? null,
      undeliveredUsd: spend.undelivered ?? null,
      openUsd: spend.open ?? null,
    }
  })
  const unpaid = jobs.filter((job) => job.undeliveredUsd !== null)
  const largest = <T extends ReturnType<typeof sum>>(parts: T[]) =>
    parts.sort((a, b) => b.cents - a.cents || Number(b.usd) - Number(a.usd) || b.jobs - a.jobs)
  const results = { running: 0, delivered: 0, partial: 0, none: 0, cancelled: 0, unclear: 0 }
  for (const job of jobs) results[job.result]++
  const report = SpendingReport.parse({
    organizationId,
    asOf,
    wallet: money.wallet,
    supplier: money.supplier,
    days: Array.from({ length: spendingDays }, (_, i) => {
      const date = dayAgo(spendingDays - 1 - i)
      return { date, ...sum(jobs.filter((job) => job.date === date)) }
    }),
    totals: {
      ...sum(jobs),
      results,
      undeliveredUsd: sumUsd(unpaid.map((job) => job.undeliveredUsd ?? '0')),
      undelivered: unpaid.length,
    },
    tools: largest(
      [...Map.groupBy(jobs, (job) => job.tool)].map(([tool, rows]) => ({
        tool,
        ...sum(rows),
        days: byDay(rows),
      })),
    ),
    sites: largest(
      [...Map.groupBy(jobs, (job) => job.workspaceId ?? ('none' as const))].map(([site, rows]) => ({
        site,
        domain: rows[0]!.domain,
        ...sum(rows),
        days: byDay(rows),
      })),
    ),
    month: money.month ?? null,
  })
  function select(request: SpendingJobsRequest) {
    const { day, tool, site, result, undelivered, sort, descending, page, size } = request
    const rows = jobs.filter(
      (job) =>
        (!day || job.date === day) &&
        (!tool || (job.tool ?? 'none') === tool) &&
        (!site || (job.workspaceId ?? 'none') === site) &&
        (!result || job.result === result) &&
        (!undelivered || job.undeliveredUsd !== null),
    )
    const key = (job: SpendingJob) =>
      ({
        tool: job.tool ?? '',
        site: job.domain ?? '',
        time: job.endedAt ?? job.startedAt,
        cents: job.cents ?? -1,
        usd: Number(job.usd ?? -1),
      })[sort]
    rows.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0) * (descending ? -1 : 1))
    return SpendingJobs.parse({
      organizationId,
      total: {
        ...sum(rows),
        undeliveredUsd: sumUsd(rows.map((job) => job.undeliveredUsd ?? '0')),
      },
      rows: rows.slice((page - 1) * size, page * size),
    })
  }
  return { report, select }
}

// Returns every selection of jobs that was asked for. `loaded` is any open page of the app.
export async function answerSpending(
  context: BrowserContext,
  loaded: Page,
  current: () => ReturnType<typeof spendingAnswers>,
) {
  const release = await loaded.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  const headers = { 'X-Crawl-Release': release }
  const requests: SpendingJobsRequest[] = []
  await context.route('**/api/v1/organizations/*/spending', async (route) => {
    SpendingRequest.parse(route.request().postDataJSON())
    await route.fulfill({ headers, json: current().report })
  })
  await context.route('**/api/v1/organizations/*/spending/jobs', async (route) => {
    const request = SpendingJobsRequest.parse(route.request().postDataJSON())
    requests.push(request)
    await route.fulfill({ headers, json: current().select(request) })
  })
  return requests
}

// 30 days with every kind of row the page knows.
export function sampleSpending(sites: Site[], money: Pick<Money, 'wallet' | 'supplier'>): Spend[] {
  const [first, second = first] = sites
  const tools = ['audit', 'tracking', 'marketLinks', 'metrics', 'serp', 'domainSnapshot'] as const
  const price = (n: number) => ((n * 37) % 90) + 4
  const paid = (n: number) => ({
    ...(money.wallet ? { cents: price(n) } : {}),
    ...(money.supplier ? { usd: '0.' + pad(price(n + 3)) + '125' } : {}),
  })
  const usual = Array.from({ length: 34 }, (_, n): Spend => {
    const tool = tools[(n * 5 + (n >> 2)) % tools.length]!
    return { ago: (n * 11) % 30, tool, site: (n % 3 ? first : second) ?? null, ...paid(n) }
  })
  return [
    ...usual,
    {
      ago: 0,
      tool: 'audit',
      site: first ?? null,
      result: 'running',
      ...(money.wallet ? { held: 120 } : {}),
    },
    { ago: 1, tool: 'serp', site: first ?? null, result: 'cancelled' },
    { ago: 4, tool: null, site: null, ...paid(8) },
    ...(money.supplier
      ? ([
          {
            ago: 2,
            tool: 'metrics',
            site: first ?? null,
            result: 'partial',
            usd: '0.4',
            undelivered: '0.125',
          },
          {
            ago: 6,
            tool: 'serp',
            site: second ?? null,
            result: 'none',
            usd: '0.05',
            undelivered: '0.05',
          },
          { ago: 9, tool: 'tracking', site: second ?? null, result: 'unclear' },
        ] satisfies Spend[])
      : []),
  ]
}

// The balance and limits beside it.
export const sampleFunds = (organizationId: string, changes: Partial<Funds> = {}): unknown => ({
  organizationId,
  asOf: Date.now(),
  wallet: null,
  usage: { from: 1, reservations: 0, captures: 0, releases: 0, chargedCents: 0 },
  limits: [],
  bookings: [],
  more: false,
  ...changes,
})
