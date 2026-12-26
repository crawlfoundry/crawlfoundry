// Stored reports of Search Console and of the own counter, as a read leaves them behind.
import { randomUUID } from 'node:crypto'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  shiftDay,
  windowDays,
  windowEnding,
  type GoogleReport,
  type SearchResult,
  type TrafficReport,
} from '@crawlfoundry/contracts/monitoring'
import { digest } from '@crawlfoundry/core'
import type { TestSystem } from '../setup.ts'

type System = Pick<TestSystem, 'admin'> & { epoch: string }
export const readAt = Date.parse('2026-04-01T06:00:00Z')
export const through = '2026-03-31'
export const windows = windowEnding(Date.parse(through), 30)
export const daily = <D extends object>({ from, to }: { from: string; to: string }, row: D) =>
  Array.from({ length: windowDays({ from, to }) }, (_, i) => ({ date: shiftDay(from, i), ...row }))
export const searchSeries = (
  period: { from: string; to: string },
  clicks: number,
  availableTo?: string,
) => {
  const days = daily(
    { from: period.from, to: availableTo ?? period.to },
    { clicks, impressions: 100, position: 6 },
  )
  return {
    period,
    ...(availableTo && { availableTo }),
    values: { clicks: clicks * days.length, impressions: 100 * days.length, position: 6 },
    days,
  }
}
type Values = [clicks: number, impressions: number, position: number]
export const result = (name: string, now: Values, before?: Values): SearchResult => {
  const value = ([clicks, impressions, position]: Values) => ({ clicks, impressions, position })
  return { name, ...value(now), previous: before ? value(before) : null }
}
export const searchOn = (domain: string): GoogleReport => ({
  kind: 'search',
  totals: 'direct',
  partial: true,
  current: searchSeries(windows.current, 4),
  previous: searchSeries(windows.previous, 2),
  groups: {
    query: [
      result('gartenschere kaufen', [40, 900, 3], [90, 1000, 2]),
      result('rosen schneiden', [30, 600, 9], [10, 500, 12]),
      result('hecke pflanzen', [1, 800, 5], [2, 700, 5]),
      result('rasen düngen', [20, 300, 1.5]),
    ],
    page: [
      result('https://' + domain + '/scheren', [41, 1100, 4], [90, 1000, 2]),
      result('https://' + domain + '/rosen/', [30, 600, 9], [10, 500, 12]),
    ],
    device: [
      result('MOBILE', [60, 1700, 5], [70, 1500, 5]),
      result('DESKTOP', [31, 900, 5], [32, 700, 5]),
    ],
  },
  queryPages: [
    { ...result('gartenschere kaufen', [40, 600, 3]), page: 'https://' + domain + '/scheren' },
    { ...result('gartenschere kaufen', [0, 300, 8]), page: 'https://' + domain + '/rosen/' },
    { ...result('rosen schneiden', [30, 600, 9]), page: 'https://' + domain + '/rosen/' },
  ],
  sitemaps: [],
})
export const search = searchOn('garten.example')
export const visits = { visitors: 40, visits: 60, views: 90, bounce: 50, duration: 30 }
export const traffic: TrafficReport = {
  kind: 'traffic',
  measuredThrough: Date.parse('2026-04-01T06:00:00Z'),
  current: {
    period: windows.current,
    values: visits,
    days: daily(windows.current, { visitors: 2, visits: 2, views: 3, bounce: 50, duration: 30 }),
  },
  previous: {
    period: windows.previous,
    values: { ...visits, visitors: 50 },
    days: daily(windows.previous, { visitors: 2, visits: 2, views: 3, bounce: 50, duration: 30 }),
  },
  groupMetric: 'visitors',
  groups: {
    page: [
      { name: '/scheren', value: 30, before: 20, share: 75 },
      { name: '/rosen', value: 10, before: 0, share: 25 },
    ],
    channel: [{ name: 'Organic Search', value: 25, before: 30, share: 62.5 }],
  },
  goals: {
    events: { value: 5, before: 4 },
    purchases: { value: 1, before: 0 },
    revenue: { currency: 'EUR', value: 49.9, before: 0 },
    byEvent: [{ name: 'form_sent', value: 5, before: 4 }],
    channels: [{ name: 'Organic Search', visits: 25, events: 3 }],
    entries: [{ path: '/scheren', visits: 28, events: 2 }],
    entryChannels: [{ path: '/scheren', channel: 'Organic Search', visits: 25 }],
    searches: [{ term: 'schere', count: 3 }],
  },
  live: null,
  vitals: { lcp: 3000, inp: 150, cls: null, count: 40 },
}

// Visits from AI services come with a saved period only.
export const aiVisits = {
  ...{ unit: 'visits', value: 6, before: 2 },
  days: Array.from({ length: windowDays(windows.current) }, () => 1),
  services: [{ id: 'chatgpt', value: 6, before: 2 }],
  pages: [{ path: '/scheren', value: 6, before: 2 }],
}

export const storeReport = ({ admin }: System, source: string, snapshot: object) =>
  admin.query('UPDATE data.measurement_source SET snapshot=$2,fetched_at=$3 WHERE id=$1', [
    ...[source, snapshot, readAt],
  ])
export const savePeriod = ({ admin }: System, source: string, span: number, series: object) =>
  admin.query(
    `INSERT INTO data.dashboard_period(source,span,selection,binding,attempted_at,fetched_at,series)
     SELECT id,$2,'{}',data.period_binding(s),$3,$3,$4 FROM data.measurement_source s WHERE id=$1`,
    [source, span, readAt - 1, series],
  )
// The own counter with a stored report.
export async function connectVisitors(
  { admin, epoch }: System,
  site: WorkspaceId,
  source: string = randomUUID(),
) {
  await admin.query(
    `INSERT INTO data.measurement_source(workspace_id,organization_id,customer_id,feature,id,epoch,
       provider,target,label,fingerprint,created_at,fetched_at,snapshot)
     SELECT id,organization_id,customer_id,'monitoring',$2,$3,'tracking',$2::uuid::text,'Garten',$4,1,$5,$6
     FROM app.workspace WHERE id=$1`,
    [site, source, epoch, digest('tracking' + source), readAt, traffic],
  )
  return source
}
export const saveBehavior = (
  { admin }: System,
  source: string,
  rows: { path: string; event: string; target: string; n: number }[],
) =>
  admin.query(
    `INSERT INTO data.page_behavior(source,day,path,event,target,count)
     SELECT $1,$2,path,event,target,n FROM jsonb_to_recordset($3) x(path text,event text,target text,n integer)`,
    [source, Math.floor(Date.now() / 86400000), JSON.stringify(rows)],
  )
