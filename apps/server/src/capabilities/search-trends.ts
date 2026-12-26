import { instant } from '@crawlfoundry/contracts/agent/common'
import { Deleted, FileReady, Restored } from '@crawlfoundry/contracts/agent/items'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import {
  trendSample as sample,
  TrendExport,
  TrendOnly,
  TrendRows,
  TrendsInput,
  TrendsPreview,
  TrendView,
} from '@crawlfoundry/contracts/agent/search-trends'
import { addresses, evaluationOrders, Fault, searchTrend, searchTrends } from '@crawlfoundry/core'
import { asFile, fromTrash, toTrash } from './items.ts'
import { span } from './keyword-insights.ts'
import { nextPage } from './paging.ts'
import { previewed } from './purchases.ts'
import { capability, tool } from './registry.ts'

// Monthly searches over years with their season. Reading them is free, only the preview leads
// to a purchase.
const link = addresses.sitePaths.trends
type Found = Awaited<ReturnType<typeof searchTrends>>['rows'][number]
const described = ({ id, at, strong, ...row }: Omit<Found, 'index'>) => ({
  ...{ trendId: id, measuredAt: instant(at), strongMonths: strong },
  ...row,
})

const list = capability({
  id: 'research.trends',
  right: 'read',
  paged: true,
  title: { de: 'Suchtrends mit Saison', en: 'Search trends with season' },
  text: {
    de: 'Gekaufte Mehrjahrestrends, der neueste je Begriff: Suchen im Monat, Änderung zum Vorjahr, starke Monate und ab wann man vorbereiten sollte. soon nennt, was jetzt oder ab nächstem Monat vorzubereiten ist. plan ist der Zeitplan der nächsten zwölf Monate.',
    en: 'Bought courses over years, the newest for each phrase: searches a month, change on the year, strong months and when to prepare. soon names what to prepare now or from next month on. plan is the schedule of the next twelve months.',
  },
  input: TrendsInput,
  output: TrendRows,
  brief: [
    ...(['trendId', 'phrase', 'average', 'yearChange', 'season'] as const),
    ...['strongMonths', 'advice', 'prepareFrom', 'peaksIn'],
  ],
  rest: { method: 'GET', path: '/search-trends' },
  untrusted: ['items.phrase'],
  example: { sort: 'prepareFrom' },
  async run({ db, actor, site, page }, query) {
    const found = await searchTrends(db, actor, site.id, query, span(page))
    const { rows, total, withheld, all, soon, growing } = found
    if (withheld) throw new Fault('not_shared')
    const times = rows.map(({ at }) => at)
    return {
      data: {
        items: rows.map(({ index, ...row }) => ({ ...described(row), monthIndex: index })),
        counts: { all, soon, growing },
      },
      total,
      next: nextPage(page, total),
      asOf: times.length ? Math.max(...times) : null,
      source: 'purchased',
      link,
    }
  },
})
const one = capability({
  id: 'research.trend',
  right: 'read',
  title: { de: 'Ein Suchtrend', en: 'One search trend' },
  text: {
    de: 'Ein Begriff über die Jahre: jeder Monat, jedes Jahr und jeder Kalendermonat gegen den Durchschnitt von 100.',
    en: 'One phrase over the years: every month, every year and every calendar month against the average of 100.',
  },
  input: TrendOnly,
  output: TrendView,
  rest: { method: 'GET', path: '/search-trends/{trendId}' },
  untrusted: ['phrase'],
  example: { trendId: sample.trend },
  async run({ db, actor, site }, { trendId }) {
    const { months, index, years, ...row } = await searchTrend(db, actor, site.id, trendId)
    return {
      data: {
        ...described(row),
        ...{ years, index: index.map((value, n) => ({ month: n + 1, value })), months },
      },
      asOf: row.at,
      source: 'purchased',
      link,
    }
  },
})
const remove = capability({
  id: 'research.trend.delete',
  right: 'delete',
  title: { de: 'Suchtrend löschen', en: 'Delete a search trend' },
  text: {
    de: 'Legt einen gespeicherten Suchtrend für 30 Tage in den Papierkorb.',
    en: 'Moves a stored search trend to the trash for 30 days.',
  },
  input: TrendOnly,
  output: Deleted,
  rest: { method: 'DELETE', path: '/search-trends/{trendId}' },
  untrusted: ['label'],
  example: { trendId: sample.spare },
  run: async (call, { trendId }) => ({ data: await toTrash(call, 'research.trend', trendId), link }),
})
const restore = capability({
  id: 'research.trend.restore',
  right: 'write',
  title: { de: 'Suchtrend zurückholen', en: 'Restore a search trend' },
  text: {
    de: 'Holt einen Suchtrend aus dem Papierkorb zurück.',
    en: 'Brings a search trend back from the trash.',
  },
  input: TrendOnly,
  output: Restored,
  rest: { method: 'POST', path: '/search-trends/{trendId}/restore' },
  untrusted: ['label'],
  example: { trendId: sample.deleted },
  run: async (call, { trendId }) => ({ data: await fromTrash(call, 'research.trend', trendId), link }),
})
const file = capability({
  id: 'research.trends.export',
  right: 'read',
  title: { de: 'Suchtrends als Datei', en: 'Search trends as a file' },
  text: {
    de: 'Schreibt Suchtrends mit denselben Filtern in eine Datei (CSV, Excel oder JSON) und nennt ihren Link.',
    en: 'Writes search trends with the same filters into a file (CSV, Excel or JSON) and names its link.',
  },
  input: TrendExport,
  output: FileReady,
  rest: { method: 'GET', path: '/search-trends/export' },
  example: { season: 'strong', format: 'csv' },
  run: async (call, { format, ...filter }) => ({
    data: await asFile(call, 'research.trends', format, filter),
    link,
  }),
})
export const trendsPreview = capability({
  id: 'research.trends.preview',
  right: 'buy',
  title: { de: 'Preis für Suchtrends', en: 'Price of search trends' },
  text: {
    de: 'Zeigt vor dem Kauf, was die monatlichen Suchen seit 2019 für bis zu 700 Begriffe kosten. Kauft nichts. Trends der letzten 30 Tage werden kostenlos genutzt.',
    en: 'Shows before buying what the monthly searches since 2019 cost for up to 700 phrases. Buys nothing. Then purchases_confirm with previewId. Trends younger than 30 days are reused for free. Read them with trends_get. The usual volume of twelve months is in keyword_data_preview.',
  },
  input: TrendsPreview,
  output: PurchasePreview,
  rest: { method: 'POST', path: '/search-trends/preview' },
  idempotent: true,
  additive: true,
  example: { phrases: ['gartenhaus streichen'], market: 'DE', language: 'de' },
  run: (call, wish) => previewed(call, 'research.trends', evaluationOrders['research.trends'](wish)),
})
export const trends = {
  tools: [
    tool(
      {
        name: 'trends_get',
        title: { de: 'Saison und Mehrjahrestrend', en: 'Season and trend over years' },
        text: {
          de: 'Wann ein Begriff gesucht wird. list: gespeicherte Suchtrends mit starken Monaten und dem Monat, ab dem man vorbereiten sollte. one: ein Begriff mit allen Monaten seit 2019. Kostenlos. Neue bepreist research_preview mit action trends.',
          en: 'When people search for a phrase. list: stored trends with their strong months and the month to start preparing, filter advice prepare for what is due now. one: a phrase with every month since 2019. Free. research_preview with action trends names the price of new ones.',
        },
      },
      { view: { list, one } },
    ),
  ],
  rest: [file, restore, remove],
}
