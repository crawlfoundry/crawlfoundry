import { useQuery } from '@tanstack/react-query'
import { Button, Icon } from '@crawlfoundry/ui'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { formatDay } from './analytics-labels.ts'
import { euro } from './order-money.tsx'
import { useProfileApi } from './domain-profile-api.ts'
import { Ghost } from './domain-view-charts.tsx'
import type { AnalysisPrices } from '@crawlfoundry/contracts/competitors'
import { priceOf, type Line } from './competitors-data.ts'
import { FetchNote, noFetchText } from './competitors-parts.tsx'

// Whether the competitor analysis of the own website was opened by an own fetch.
// Market data that other areas saved never opens a half analysis.
export function useAnalysisOpened(domain: string | undefined, market: Market) {
  const { site, generation } = usePage()
  const api = useProfileApi()
  const status = useQuery({
    queryKey: ['ca-opened', generation, site.workspaceId, site.accessRevision, domain, market],
    enabled: !!domain && !!site.modules?.includes('keywords'),
    retry: false,
    queryFn: ({ signal }) => api.status({ domain: domain!, group: 'keywords', market }, signal),
  })
  return {
    // Unknown while loading or without keyword data: the analysis shows as before.
    opened: status.data ? status.data.opened.competitors !== null : true,
    loading: status.isPending && status.fetchStatus !== 'idle',
    mark: async () => {
      if (domain) await api.opened({ domain, surface: 'competitors' })
    },
    refetch: () => {
      status.refetch().catch(() => undefined)
    },
  }
}

const partLabel = {
  rivals: 'caPartRivals',
  history: 'caPartHistory',
  linkTotals: 'caPartLinks',
  linkHistory: 'caPartLinkHistory',
} as const

// The entry before the first own fetch: what the analysis brings, which market
// data other areas already saved and what the fetch costs without them.
export function AnalysisEntry({
  domain,
  market,
  lines,
  stored,
  prices,
  canBuy,
  busy,
  buy,
  open,
}: {
  domain: string
  market: Market
  // Every line the overview of the analysis reads.
  lines: Line[]
  stored: (line: Line) => string | undefined
  prices: AnalysisPrices | undefined
  canBuy: boolean
  busy: boolean
  buy: (lines: Line[]) => void
  // Opens the analysis without a purchase.
  open: () => Promise<unknown>
}) {
  const { t, locale } = usePage()
  const { run, pending, problem } = useCommand('competitor-entry')
  const present = lines.flatMap((line) => {
    const date = stored(line)
    return date ? [{ line, date }] : []
  })
  const parts = (Object.keys(partLabel) as (keyof typeof partLabel)[]).flatMap((module) => {
    const mine = present.filter((p) => p.line.module === module)
    if (!mine.length) return []
    const newest = mine
      .map((p) => p.date)
      .sort()
      .at(-1)!
    return [{ module, count: mine.length, date: newest }]
  })
  const due = lines.filter((l) => !stored(l) && priceOf(prices, [l]) !== undefined)
  const dueCents = priceOf(prices, due) ?? 0
  const fullCents = lines.reduce((sum, l) => sum + (priceOf(prices, [l]) ?? 0), 0)
  return (
    <section className="panel dv-empty">
      <Ghost heights={[40, 62, 48, 74, 58, 82, 66, 90, 72, 96, 80, 88]} wide />
      <h2>{t('caEntryTitle', { domain })}</h2>
      <p className="sub">{t('caEntryLead')}</p>
      {parts.length > 0 && (
        <ul className="dv-present" aria-label={t('dvPresent')}>
          {parts.map((p) => (
            <li key={p.module}>
              <Icon name="check" />
              {t('caEntryPart', {
                part: t(partLabel[p.module]),
                count: p.count,
                date: formatDay(p.date, locale),
              })}
            </li>
          ))}
        </ul>
      )}
      {canBuy && due.length > 0 ? (
        <div className="dv-empty-buy">
          <Button variant="primary" icon="download" disabled={busy} onClick={() => buy(due)}>
            {t('dvFetchAll') + ' · ' + euro(dueCents, locale)}
          </Button>
          {fullCents > dueCents && (
            <span className="sub">{t('dvReused', { full: euro(fullCents, locale) })}</span>
          )}
        </div>
      ) : parts.length > 0 && !busy ? (
        <div className="dv-empty-buy">
          <Button
            variant="primary"
            icon="next"
            disabled={pending}
            onClick={() => run(open, () => undefined)}
          >
            {t('caEntryOpen')}
          </Button>
          <span className="sub">{t('dvOpenViewInfo')}</span>
        </div>
      ) : (
        <FetchNote label={busy ? 'dvRunningInfo' : noFetchText(prices, domain, market, lines)} />
      )}
      {problem}
    </section>
  )
}
