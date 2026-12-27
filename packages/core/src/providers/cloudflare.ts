import { z } from 'zod'
import type { Window } from '@crawlfoundry/contracts/analytics'
import type { AnalyticsValues, Rankings, TrafficReport } from '@crawlfoundry/contracts/monitoring'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import { sameWebsite, type Destination, type Login } from '@crawlfoundry/contracts/sources'
import { ProviderError } from '../sources.ts'
import { aiDays, aiHosts, aiRowLimit, aiVisits, optional } from './ai-visits.ts'
import { breakdown, label, periodDays, type Breakdown } from './external-analytics.ts'
import {
  dayName,
  dashboardWindows,
  ranking,
  missing,
  type Windows,
  windowLength,
  lastDay,
  dayMs,
} from './periods.ts'
import { asJson, result, type Transport } from './provider-http.ts'

const endpoint = 'https://api.cloudflare.com/client/v4'
const accountId = z
  .string()
  .regex(/^[0-9a-f]{32}$/i)
  .toLowerCase()
const errors = z
  .array(
    z.object({ message: z.string().optional(), code: z.union([z.number(), z.string()]).optional() }),
  )
  .nullish()
const row = z.object({
  count: z.int().nonnegative(),
  sum: z.object({ visits: z.int().nonnegative().nullable() }).optional(),
  dimensions: z.object({ value: z.string().nullable() }).optional(),
})
const list = z.array(row).max(500)
const envelope = z.object({ errors, data: z.unknown().optional() })
const viewer = z.object({
  viewer: z.object({ accounts: z.array(z.record(z.string(), z.unknown())).max(1) }),
})
const dimensions = [
  ['page', 'requestPath'],
  ['device', 'deviceType'],
  ['browser', 'userAgentBrowser'],
  ['os', 'userAgentOS'],
  ['country', 'countryName'],
  ['referrer', 'refererHost'],
] as const
const timestamp = (at: number) => new Date(at).toISOString().slice(0, 19) + 'Z'
const empty = { ...missing, visits: 0, views: 0 }
class RetentionLimit extends ProviderError {
  constructor() {
    super('unavailable')
  }
}

function check(issues: z.infer<typeof errors>) {
  if (!issues?.length) return
  const details = issues.map((e) => (e.message ?? '') + ' ' + (e.code ?? '')).join(' ')
  if (/quota|rate.?limit|too many requests/i.test(details)) throw new ProviderError('quota')
  if (/older than|retention|notOlderThan/i.test(details)) throw new RetentionLimit()
  if (/auth|permission|access|token|forbidden/i.test(details)) throw new ProviderError('access')
  throw new ProviderError('invalid')
}

function filter(from: number, to: number, host: string, referrers?: string[]) {
  const conditions = [
    '{datetime_geq:"' + timestamp(from) + '",datetime_lt:"' + timestamp(to) + '"}',
    '{requestHost:' + JSON.stringify(host) + '}',
    '{bot:0}',
    ...(referrers ? ['{refererHost_in:' + JSON.stringify(referrers) + '}'] : []),
  ]
  return '{AND:[' + conditions.join(',') + ']}'
}

function values(item: z.infer<typeof row> | undefined): AnalyticsValues {
  if (!item) return empty
  return { ...missing, views: item.count, visits: item.sum?.visits ?? null }
}
function single(items: z.infer<typeof list>) {
  if (items.length > 1) throw new ProviderError('invalid')
  return values(items[0])
}

export function cloudflare(login: Extract<Login, { provider: 'cloudflare' }>, send: Transport) {
  const headers = { authorization: 'Bearer ' + login.token, 'content-type': 'application/json' }
  async function query(account: string, selections: Record<string, string>) {
    const body = Object.entries(selections)
      .map(([name, value]) => name + ':rumPageloadEventsAdaptiveGroups' + value)
      .join(' ')
    const query =
      '{viewer{accounts(filter:{accountTag:"' +
      accountId.parse(account) +
      '"}){accountTag ' +
      body +
      '}}}'
    const response = await result(
      send,
      { url: endpoint + '/graphql', headers, method: 'POST', body: asJson({ query }).body },
      envelope,
    )
    check(response.errors)
    const accountData = viewer.parse(response.data).viewer.accounts[0]
    if (!accountData) throw new ProviderError('access')
    if (accountData.accountTag !== undefined && accountData.accountTag !== account)
      throw new ProviderError('mismatch')
    return (key: string) => list.parse(accountData[key])
  }
  async function accounts() {
    if (login.account) return [accountId.parse(login.account)]
    const response = await result(
      send,
      { url: endpoint + '/accounts?per_page=5', headers },
      z.object({ errors, success: z.boolean().optional(), result: z.unknown().optional() }),
    )
    check(response.errors)
    if (response.success === false) throw new ProviderError('access')
    const ids = z
      .array(z.object({ id: accountId }))
      .max(5)
      .parse(response.result)
    if (!ids.length) throw new ProviderError('access')
    return ids.map((v) => v.id)
  }
  async function hasHost(account: string, host: string, now: number) {
    const criteria = filter(Date.parse(dashboardWindows(lastDay(now), 30).current.from), now, host)
    const read = await query(account, {
      hosts: '(limit:1,filter:' + criteria + '){count dimensions{value:requestHost}}',
    })
    const rows = read('hosts')
    return rows.length === 1 && WebsiteDomain.safeParse(rows[0]?.dimensions?.value).data === host
  }
  async function sites(domain: string): Promise<Destination[]> {
    const host = WebsiteDomain.parse(domain)
    const sites: Destination[] = []
    for (const account of await accounts()) {
      if (await hasHost(account, host, Date.now())) {
        sites.push({ id: account + '|' + host, name: host + ' · …' + account.slice(-6), domain: host })
      }
    }
    return sites
  }

  async function summaries(target: string, domain: string, now: number, periods: Windows) {
    const [account = '', host = '', ...extra] = target.split('|')
    if (
      extra.length ||
      !account ||
      !host ||
      accountId.safeParse(account).data !== account ||
      WebsiteDomain.safeParse(host).data !== host ||
      !sameWebsite(host, domain) ||
      (login.account && login.account.toLowerCase() !== account)
    )
      throw new ProviderError('mismatch')
    if (!(await hasHost(account, host, now))) throw new ProviderError('mismatch')
    const windowFilter = (period: Window, referrers?: string[]) =>
      // Whole days. A report saved while the running day still counted ends at its
      // measurement.
      filter(Date.parse(period.from), Math.min(now, Date.parse(period.to) + dayMs), host, referrers)
    async function periodData(period: Window) {
      const criteria = windowFilter(period)
      const read = await query(account, {
        totals: '(limit:1,filter:' + criteria + '){count sum{visits}}',
        daily:
          '(limit:' +
          windowLength(period) +
          ',filter:' +
          criteria +
          ',orderBy:[date_ASC]){count sum{visits} dimensions{value:date}}',
      })
      const days = periodDays(
        period,
        read('daily').map((item) => [item.dimensions?.value ?? '', values(item)]),
        empty,
      )
      const stats = single(read('totals'))
      return { period, values: stats, days }
    }
    async function lists(period: Window) {
      const criteria = windowFilter(period)
      const read = await query(
        account,
        Object.fromEntries(
          dimensions.map(([key, dimension]) => [
            key,
            '(limit:100,filter:' +
              criteria +
              ',orderBy:[count_DESC]){count dimensions{value:' +
              dimension +
              '}}',
          ]),
        ),
      )
      const groups: Partial<Record<keyof Rankings, Breakdown>> = {}
      for (const [key] of dimensions) {
        groups[key] = breakdown(
          key,
          read(key).map((item) => [item.dimensions?.value, item.count]),
          domain,
          login.token,
          true,
        )
      }
      return groups
    }

    const current = await periodData(periods.current)
    let previous: TrafficReport['previous'] = null
    try {
      previous = await periodData(periods.previous)
    } catch (e) {
      if (!(e instanceof RetentionLimit)) throw e
    }
    return { current, previous, lists, account, host, windowFilter }
  }
  async function history(target: string, domain: string, now: number, periods: Windows) {
    const { current, previous, account, windowFilter } = await summaries(target, domain, now, periods)
    // A Cloudflare visit is a page view opened from elsewhere, so the path of one
    // with this referrer is the page the visit started on.
    const ai = await optional(async () => {
      const list = (limit: number, order: string, criteria: string, dimension: string) =>
        `(limit:${limit},filter:${criteria},orderBy:[${order}]){count sum{visits} dimensions{value:${dimension}}}`
      async function reading(period: Window) {
        const criteria = windowFilter(period, aiHosts)
        const read = await query(account, {
          sources: list(aiRowLimit, 'sum_visits_DESC', criteria, 'refererHost'),
          pages: list(aiRowLimit, 'sum_visits_DESC', criteria, 'requestPath'),
          days: list(windowLength(period), 'date_ASC', criteria, 'date'),
        })
        const rows = (key: string) =>
          read(key).map((item): [string | null, number] => {
            const visits = item.sum?.visits
            if (visits == null) throw new ProviderError('invalid')
            return [item.dimensions?.value ?? null, visits]
          })
        return { sources: rows('sources'), pages: rows('pages'), days: rows('days') }
      }
      const now = await reading(current.period)
      return aiVisits(
        'visits',
        aiDays(
          current.period,
          now.days.map(([day, n]) => [day ?? '', n]),
        ),
        now,
        previous && (await reading(previous.period)),
        (raw) => label('entry', raw, domain, login.token),
      )
    })
    return { kind: 'traffic' as const, current, previous, ai }
  }
  async function report(target: string, domain: string, now: number): Promise<TrafficReport> {
    const periods = dashboardWindows(lastDay(now), 30)
    const { current, previous, lists, account, host } = await summaries(target, domain, now, periods)
    const currentGroups = await lists(periods.current)
    const priorGroups = previous?.values.views ? await lists(periods.previous) : {}
    const groups: Rankings = {}
    for (const [key] of dimensions) {
      const data = currentGroups[key]
      if (data) groups[key] = ranking(data, priorGroups[key], current.values.views)
    }
    const live = await optional(async () => {
      const last = filter(now - 1800000, now, host)
      // The running day is no part of the report. Its own tile reads it separately.
      const running = filter(Date.parse(dayName(now)), now, host)
      const latest = await query(account, {
        recent: '(limit:1,filter:' + last + '){count}',
        day: '(limit:1,filter:' + running + '){count sum{visits}}',
        pages:
          '(limit:10,filter:' + last + ',orderBy:[count_DESC]){count dimensions{value:requestPath}}',
      })
      const today = single(latest('day'))
      const pages = breakdown(
        'page',
        latest('pages').map((item) => [item.dimensions?.value, item.count]),
        domain,
        login.token,
        true,
      )
      // Web Analytics has page loads and visits, but no unique visitors, bounces,
      // durations or session-level browsing history.
      return {
        active: null,
        today: { ...missing, views: today.views, visits: today.visits },
        last30: single(latest('recent')).views,
        topPage: ranking(pages)[0]?.name ?? null,
        latest: [],
      }
    }, true)
    return {
      kind: 'traffic',
      measuredThrough: now,
      current,
      previous,
      groups,
      groupMetric: 'views',
      vitals: null,
      live,
    }
  }
  return { sites, report, history }
}
