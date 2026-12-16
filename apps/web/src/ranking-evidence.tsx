import { useState, type ReactNode } from 'react'
import { Badge, Button, Dialog } from '@crawlfoundry/ui'
import { pageSize, type KeywordRow, type Position } from '@crawlfoundry/contracts/keywords'
import { RequestError } from './api.ts'
import { displayDate, usePage } from './context.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { SearchResults } from './keyword-detail-results.tsx'
import { currency, readingLabel } from './keyword-library-data.ts'
import { MarketInfo, positionText } from './keyword-library-view.tsx'
import { matchesResults, samePosition, type Ranking } from './ranking-data.ts'

export function RankingList<T>({
  rows,
  children,
}: {
  rows: T[]
  children: (visible: T[]) => ReactNode
}) {
  const { t } = usePage()
  const [limit, setLimit] = useState(pageSize)
  return (
    <>
      {children(rows.slice(0, limit))}
      {rows.length > limit && (
        <div className="rn-foot feature-row split">
          <span className="sub">
            {limit} / {rows.length}
          </span>
          <Button icon="down" onClick={() => setLimit(limit + pageSize)}>
            {t('rnMore')}
          </Button>
        </div>
      )}
    </>
  )
}

export function Keyword({ entry }: { entry: Ranking }) {
  const { openSite, site, search } = usePage()
  return (
    <div className="kl-name">
      <Button
        variant="link"
        onClick={() =>
          openSite(site, '/keyword', {
            term: entry.row.id,
            origin: 'tracking',
            zeit: search.zeit,
            rnDepth: search.rnDepth,
          })
        }
      >
        <bdi>{entry.row.phrase}</bdi>
      </Button>
      <MarketInfo row={entry.row} />
    </div>
  )
}

export function Reading({ point }: { point: Position }) {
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

export function RankUrl({ url, rank }: { url: string; rank: number }) {
  const { t } = usePage()
  return (
    <div className="rn-url">
      <Badge>{t('ovRank', { number: rank })}</Badge> <bdi>{url}</bdi>
    </div>
  )
}

export function Evidence({ point }: { point: Position }) {
  const { t } = usePage()
  return (
    <>
      {point.url && point.organic != null ? (
        <RankUrl url={point.url} rank={point.organic} />
      ) : (
        t('kwNoHit', { n: point.depth })
      )}
      <Reading point={point} />
    </>
  )
}

export function SavedResults({
  entry,
  point = entry.position,
  children,
}: {
  entry: Ranking
  point?: Position | null
  children?: ReactNode
}) {
  const { search } = usePage()
  if (!point) return children ?? null
  // An exact-depth selection can point to an older SERP even for the last visible day.
  const current =
    !search.rnDepth && samePosition(point, entry.position) && samePosition(point, entry.row.position)
  return (
    <ObservedResults row={entry.row} point={point} {...(current && { entry })}>
      {children}
    </ObservedResults>
  )
}

type Observation = {
  row: KeywordRow
  point: Position | Pick<Position, 'observedAt' | 'source' | 'depth'>
  entry?: Ranking
}

export function ObservedResults({ children, ...observation }: Observation & { children?: ReactNode }) {
  const { t, locale } = usePage()
  const [open, show] = useState<boolean>()
  const { row, point, entry } = observation
  const date = displayDate(point.observedAt, locale)
  const title = entry
    ? t('rnShowResults', { phrase: row.phrase, date })
    : [t('rnSavedResults'), row.phrase, date].join(' · ')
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
function SavedPanel({
  row,
  point,
  entry,
  open,
  close,
}: Observation & { open: boolean; close: () => void }) {
  const { t, locale, site, client } = usePage()
  const { id, version } = row
  const { observedAt, source, depth: minimumDepth } = point
  const query = useSiteQuery(['ranking-results', id, version, point, !!entry], async (signal) => {
    if (entry) {
      const data = await client.keyword(id, signal)
      if (data.workspaceId !== site.workspaceId || data.entry.id !== id)
        throw new RequestError('forbidden')
      if (!entry.position || !matchesResults(entry, data)) throw new RequestError('conflict')
      return { position: entry.position, results: data.results }
    }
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
      <ResultPanel query={query}>
        {(data) => (
          <div className="stack rn-results">
            <div className="stack compact">
              <strong>
                <bdi>{row.phrase}</bdi>
              </strong>
              <MarketInfo row={row} />
              <Evidence point={data.position} />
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
                {t('kwCpc')} · {currency(row.metrics?.value.cpc, locale)}
              </div>
            </div>
            <SearchResults data={data} />
          </div>
        )}
      </ResultPanel>
    </Dialog>
  )
}

export function Point({
  reading,
  entry,
  row,
}: { reading: Position | undefined } & (
  { entry: Ranking; row?: never } | { entry?: never; row: KeywordRow }
)) {
  const { t, locale } = usePage()
  const rank = reading?.organic
  const tone = !reading
    ? 'missing'
    : rank == null
      ? 'outside'
      : rank <= 3
        ? 'top3'
        : rank <= 10
          ? 'top10'
          : rank <= 20
            ? 'top20'
            : 'further'
  const title = reading
    ? [
        displayDate(reading.observedAt, locale),
        t(readingLabel(reading.source)),
        t('rnDepthValue', { n: reading.depth }),
        positionText(reading, t),
        reading.url,
      ]
        .filter(Boolean)
        .join(' · ')
    : t('rnMissing')
  const point = (
    <span className={'rn-point rn-' + tone} title={title}>
      <span aria-hidden="true">{reading ? (rank ?? '>' + String(reading.depth)) : '–'}</span>
      <span className="sr">{title}</span>
    </span>
  )
  if (!reading) return point
  return entry ? (
    <SavedResults entry={entry} point={reading}>
      {point}
    </SavedResults>
  ) : (
    <ObservedResults row={row} point={reading}>
      {point}
    </ObservedResults>
  )
}
