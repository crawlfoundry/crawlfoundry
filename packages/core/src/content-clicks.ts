import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { instant, type MissingReason } from '@crawlfoundry/contracts/agent/common'
import { PageClicks, PageClicksInput } from '@crawlfoundry/contracts/agent/content'
import { spanOf } from '@crawlfoundry/contracts/agent/search-api'
import type { SearchValue, Window } from '@crawlfoundry/contracts/analytics'
import { searchCoverage } from '@crawlfoundry/contracts/content-signals'
import { split } from '@crawlfoundry/contracts/measured-calendar'
import { windowDays } from '@crawlfoundry/contracts/monitoring'
import type { PeriodSelection } from '@crawlfoundry/contracts/sources'
import { measuredReports, type Database, type Principal } from '@crawlfoundry/database'
import { z } from 'zod'
import { inventory, optional } from './content.ts'
import { Fault } from './fault.ts'
import { moduleQuery } from './modules.ts'
import type { WebsiteSources } from './sources.ts'

// The clicks of one page over time. They are the periods the Google report keeps for a chosen
// page. Reading them is free, and a missing one is read from Google only when asked.

type Series = {
  period: Window
  availableFrom?: string | undefined
  availableTo?: string | undefined
  values: SearchValue
}
const delivered = ({ period, availableFrom, availableTo }: Series) => ({
  from: availableFrom ?? period.from,
  to: availableTo ?? period.to,
})
const figures = (series: Series) => {
  const { clicks, impressions, position } = series.values
  return { ...delivered(series), clicks, impressions, position }
}
type Found =
  | { url: string; missing: MissingReason }
  | { url: string; missing: null; key: string; selection: PeriodSelection }

export async function pageClicks(
  db: Database,
  sources: Pick<WebsiteSources, 'period'>,
  // searcher reads Search Console. loader may also ask Google. In the app all of them are one.
  hands: { reader: Principal; searcher?: Principal | undefined; loader?: Principal | undefined },
  site: WorkspaceId,
  raw: PageClicksInput,
) {
  const { pageId, period = '3m', load = false } = PageClicksInput.parse(raw)
  const { reader, searcher, loader } = hands
  if (load && !loader) throw new Fault('forbidden')
  const found = await moduleQuery(
    'content',
    db,
    reader,
    site,
    z.custom<Found>(),
    async (tx, s): Promise<Found | undefined> => {
      const known = await inventory(tx, s)
      const page = known.pages.find(({ urlId }) => urlId === pageId)
      if (!page) return undefined
      const { report, basis } = known
      const { url } = page
      const gap = basis.missing.find(({ part }) => part === 'search')
      if (!report || !basis.search)
        return { url, missing: searcher ? (gap?.reason ?? 'not_measured') : 'no_right' }
      const { row } = known.search.values(page.path)
      const index = row ? (report.groups.page ?? []).indexOf(row) : -1
      // Google names the strongest pages only. A page beyond them is unknown, not without clicks.
      if (index < 0)
        return { url, missing: searchCoverage(report, 'page') ? 'nothing_found' : 'not_delivered' }
      const key = await optional(tx, s, 'googleSearch', (part) =>
        measuredReports.periodKey(part, s, 'googleSearch'),
      )
      if (!key?.value || !searcher)
        return { url, missing: key && searcher ? 'not_measured' : 'no_right' }
      const { fetchedAt: snapshotAt } = basis.search
      return { url, missing: null, key: key.value, selection: { group: 'page', index, snapshotAt } }
    },
  )
  const none = { pageId, url: found.url, current: null, previous: null, weeks: [], readAt: null }
  if (found.missing !== null)
    return PageClicks.parse({ ...none, stale: false, issue: null, missing: found.missing })
  const saved = await sources.period(load ? loader! : searcher!, site, {
    ...{ feature: 'googleSearch', key: found.key, span: spanOf[period] },
    ...{ refresh: load, selection: found.selection },
  })
  const { series, stale, issue, fetchedAt } = saved
  if (series?.kind !== 'search' || !fetchedAt)
    return PageClicks.parse({ ...none, stale, issue, missing: 'not_measured' })
  const { current, previous } = series
  const days = new Map(current.days.map(({ date, clicks }) => [date, clicks]))
  return PageClicks.parse({
    ...none,
    ...{ current: figures(current), previous: previous ? figures(previous) : null },
    // Google leaves out days without an impression, so a day it delivered without a row had none.
    weeks: split(delivered(current), 'week').map((week) => ({
      ...week,
      days: windowDays(week),
      clicks: [...days].reduce(
        (sum, [date, clicks]) => (date >= week.from && date <= week.to ? sum + clicks : sum),
        0,
      ),
    })),
    ...{ readAt: instant(fetchedAt), stale, issue, missing: null },
  })
}
