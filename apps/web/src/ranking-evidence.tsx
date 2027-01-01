import { ClickPrice } from './order-money.tsx'
import { useState, type ReactNode } from 'react'
import { Badge, Button, Dialog, Panel } from '@crawlfoundry/ui'
import {
  sameFeatures,
  type Detail,
  type KeywordRow,
  type Position,
  type Result,
} from '@crawlfoundry/contracts/keywords'
import { RequestError } from './api.ts'
import { displayDate, usePage } from './context.ts'
import { CutAddress } from './cut-address.tsx'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { SearchResults } from './keyword-detail-results.tsx'
import { readingLabel } from './keyword-library-data.ts'
import { MarketInfo, positionText } from './keyword-library-view.tsx'

// Saved search results behind a measured position, used by the keyword detail
// and the order review. The rankings page itself lives in rankings.tsx.

function Reading({ point }: { point: Position }) {
  const { t, locale } = usePage()
  const date = new Date(point.observedAt).toISOString()
  return (
    <div className="sub">
      <time dateTime={date} title={date}>
        {displayDate(point.observedAt, locale)}
      </time>
      {' · '}
      {t(readingLabel(point.source))} · {t('rnDepthValue', { n: point.depth })}
    </div>
  )
}

function RankUrl({ url, rank }: { url: string; rank: number }) {
  const { t } = usePage()
  return (
    <div className="rn-url">
      <Badge>{t('ovRank', { number: rank })}</Badge> <bdi>{url}</bdi>
    </div>
  )
}

function Evidence({ point, uncertain }: { point: Position; uncertain: boolean }) {
  const { t } = usePage()
  return (
    <>
      {point.url && point.organic != null ? (
        <RankUrl url={point.url} rank={point.organic} />
      ) : point.organic != null ? (
        <div className="rn-url">
          <Badge>{t('ovRank', { number: point.organic })}</Badge> <CutAddress />
        </div>
      ) : uncertain ? (
        t('srpUnknown')
      ) : (
        t('kwNoHit', { n: point.depth })
      )}
      <Reading point={point} />
    </>
  )
}

type Observation = {
  row: KeywordRow
  point: Position | Pick<Position, 'observedAt' | 'source' | 'depth'>
}

export function ObservedResults({ children, ...observation }: Observation & { children?: ReactNode }) {
  const { t, locale } = usePage()
  const [open, show] = useState<boolean>()
  const { row, point } = observation
  const date = displayDate(point.observedAt, locale)
  const title = [t('rnSavedResults'), row.phrase, date].join(' · ')
  return (
    <>
      <Button
        variant="link"
        className={children ? 'rn-point-link' : 'rn-open'}
        aria-label={children && 'organic' in point ? positionText(point, t) + ' · ' + title : title}
        aria-haspopup="dialog"
        onClick={() => show(true)}
      >
        {children ?? t('kwSerp')}
      </Button>
      {open !== undefined && <SavedPanel {...observation} open={open} close={() => show(false)} />}
    </>
  )
}

// Only mount a query for inspected points. Keep it while the originating row stays visible.
function SavedPanel({ row, point, open, close }: Observation & { open: boolean; close: () => void }) {
  const { t, locale, site, client } = usePage()
  const { id, version } = row
  const { observedAt, source, depth: minimumDepth } = point
  const query = useSiteQuery(['ranking-results', id, version, point], async (signal) => {
    const data = await client.keywordResults({ id, version, observedAt, source, minimumDepth }, signal)
    if (data.workspaceId !== site.workspaceId || data.id !== id) throw new RequestError('forbidden')
    if (
      data.version !== version ||
      data.position.observedAt !== observedAt ||
      data.position.source !== source ||
      data.position.depth < minimumDepth ||
      ('organic' in point && !samePosition(point, data.position))
    )
      throw new RequestError('conflict')
    return data
  })
  if (!open) return null
  return (
    <Dialog title={t('rnSavedResults')} closeLabel={t('close')} close={close}>
      <div className="rn-results">
        <ResultPanel query={query}>
          {(data) => (
            <div className="stack">
              <div className="stack compact rn-facts">
                <strong>
                  <bdi>{row.phrase}</bdi>
                </strong>
                <MarketInfo row={row} />
                <Evidence point={data.position} uncertain={!!data.results.value.unknown} />
                <div className="sub">
                  {t('rfContext')} · {row.topic ?? '–'}
                </div>
                <div className="sub">
                  {row.metrics && (
                    <>
                      {t('rfMetrics', { date: displayDate(row.metrics.observedAt, locale) })} ·{' '}
                      {t(readingLabel(row.metrics.source))} ·{' '}
                    </>
                  )}
                  {t('kwVolume')} · {row.metrics?.value.volume?.toLocaleString(locale) ?? '–'} ·{' '}
                  {t('kwCpc')} · <ClickPrice price={row.metrics?.value.cpc} />
                </div>
              </div>
              <SearchResults data={data} />
            </div>
          )}
        </ResultPanel>
      </div>
    </Dialog>
  )
}

function samePosition(a: Position | null, b: Position | null) {
  return !!(
    a &&
    b &&
    a.observedAt === b.observedAt &&
    a.source === b.source &&
    a.depth === b.depth &&
    sameFeatures(a.features, b.features) &&
    a.absolute === b.absolute &&
    a.organic === b.organic &&
    a.url === b.url
  )
}

function belongsTo(url: string, domain: string) {
  const host = new URL(url).hostname
  return host === domain || host.endsWith('.' + domain)
}

// Only simultaneous organic hits can support a multiple-URL warning.
export function multiplePages(results: Pick<Result, 'url' | 'organic' | 'cut'>[], domain: string) {
  const pages = new Map<string, number>()
  for (const { url, organic, cut } of results) {
    if (organic == null || cut || pages.has(url)) continue
    if (belongsTo(url, domain)) pages.set(url, organic)
  }
  return pages.size > 1 ? [...pages] : []
}

export function MultiplePages({ data }: { data: Detail }) {
  const { t, locale, site } = usePage()
  const result = data.results
  if (!result) return null
  const pages = multiplePages(result.value.results, site.domain)
  if (!pages.length) return null
  return (
    <Panel
      className="rn-multiple"
      title={t('rnMultiple')}
      tools={<span className="sub">{displayDate(result.observedAt, locale)}</span>}
    >
      <div className="feature-pad stack compact">
        <p>{t('rnCannibal')}</p>
        {pages.map(([url, rank]) => (
          <div key={url} className="feature-row">
            <Badge tone="amber">{rank}</Badge>
            {url}
          </div>
        ))}
      </div>
    </Panel>
  )
}
