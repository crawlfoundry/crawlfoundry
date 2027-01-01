import { ClickPrice } from './order-money.tsx'
import { useState, type ReactNode } from 'react'
import type { DomainSnapshot, FeatureState } from '@crawlfoundry/contracts/documents'
import type { Comparison, Market } from '@crawlfoundry/contracts/keywords'
import { Badge, Button, DataTable, Icon, type Column } from '@crawlfoundry/ui'
import { displayDate, usePage } from './context.ts'
import { CutAddress } from './cut-address.tsx'
import { HitAddress } from './hit-address.tsx'
import { estimateClicks, readingLabel } from './keyword-library-data.ts'
import { Movement, Score, scoreName } from './keyword-library-view.tsx'
import { comparable, rankedPages } from './domains-data.ts'
import { RequestError } from './api.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { trafficChange, type DomainReading, type MeasuredReading } from './domain-overview-data.ts'
import {
  authorityGap,
  featureKeys,
  scaleText,
  type SnapshotReading,
} from './domain-overview-snapshot-data.ts'
import { formatDay } from './analytics-labels.ts'

export type Scope = { data: Comparison | DomainSnapshot; market: Market }
type Target = 3 | 10 | undefined

export const intentLabels = {
  informational: 'kwIntentInformational',
  navigational: 'kwIntentNavigational',
  transactional: 'kwIntentTransactional',
  commercial: 'kwIntentCommercial',
} as const

function Delta({ row }: { row: DomainReading }) {
  const { t } = usePage()
  return row.movement === 'lost' ? (
    <Badge tone="red">{t('dmDropped')}</Badge>
  ) : (
    <Movement value={row.movement} />
  )
}

function Evidence({ row, target }: { row: DomainReading; target: Target }) {
  const { t, locale } = usePage()
  const { difficulty, intent, cpc } = row.stats ?? {}
  return (
    <dl>
      <div>
        <dt>{t('kwPositionDiff')}</dt>
        <dd>
          <Delta row={row} />
        </dd>
      </div>
      <div>
        <dt>{t('kwIntent')}</dt>
        <dd>{intent ? t(intentLabels[intent]) : '–'}</dd>
      </div>
      <div>
        <dt>{t('kwDifficulty')}</dt>
        <dd>{difficulty == null ? '–' : difficulty + ' · ' + scoreName(difficulty, t)}</dd>
      </div>
      <div>
        <dt>{t('kwCpc')}</dt>
        <dd>
          <ClickPrice price={cpc} />
        </dd>
      </div>
      {row.kind === 'measured' ? (
        <div>
          <dt>{t('doEstimate')}</dt>
          <dd>{row.clicks?.toLocaleString(locale) ?? '–'}</dd>
        </div>
      ) : (
        row.channel === 'organic' && (
          <div>
            <dt>{t('doTraffic')}</dt>
            <dd>{row.traffic?.toLocaleString(locale) ?? '–'}</dd>
          </div>
        )
      )}
      {target && (
        <div>
          <dt>{t('doScenario')}</dt>
          <dd>{estimateClicks(row.volume, target)?.toLocaleString(locale) ?? '–'}</dd>
        </div>
      )}
      {row.absolute !== null && (
        <div>
          <dt>{t('doAbsolute')}</dt>
          <dd>{row.absolute}</dd>
        </div>
      )}
    </dl>
  )
}

const stateNames = {
  own: 'doOwnFeature',
  other: 'doOtherFeature',
  present: 'doFeaturePresent',
  absent: 'doFeatureAbsent',
  unknown: 'doFeatureUnknown',
} as const satisfies Record<FeatureState, string>

export function ImportedEvidence({
  row,
  data,
  target,
}: {
  row: SnapshotReading
  data: DomainSnapshot
  target: Target
}) {
  const { t, locale } = usePage()
  const { entry, hit, channel, previousHit } = row
  const gap = authorityGap(row, data.domain)
  const delta = trafficChange(row)
  const results = entry[channel] ?? []
  return (
    <div className="do-evidence stack compact">
      <div className="sub">
        <bdi>{data.source}</bdi> · {formatDay(data.date, locale)} · {t('kwDepth')} {data.depth}
      </div>
      <Evidence row={row} target={target} />
      <dl>
        {delta !== null && (
          <>
            <div>
              <dt>{t('doEarlierTraffic')}</dt>
              <dd>{row.previousTraffic?.toLocaleString(locale)}</dd>
            </div>
            <div>
              <dt>{t('doTrafficChange')}</dt>
              <dd>{delta.toLocaleString(locale, { signDisplay: 'exceptZero' })}</dd>
            </div>
          </>
        )}
        <div>
          <dt>{t('dmBrandFilter')}</dt>
          <dd>
            {t(
              entry.branded === undefined ? 'dmUnknownBrand' : entry.branded ? 'dmBranded' : 'dmGeneric',
            )}
          </dd>
        </div>
        {featureKeys.map((key) => {
          const state = entry.features?.[key]
          if (!state) return null
          return (
            <div key={key}>
              <dt>{t(key === 'ai' ? 'doAI' : key === 'snippet' ? 'doFeatured' : 'doLocalPack')}</dt>
              <dd>{t(stateNames[state])}</dd>
            </div>
          )
        })}
      </dl>
      {hit && <HitAddress hit={hit} />}
      {row.previousDate && (
        <div className="sub">
          {t('dmEarlier')} · {formatDay(row.previousDate, locale)} ·{' '}
          {previousHit ? t('ovRank', { number: previousHit.position }) : t('doMiss')}
          {previousHit && !hit?.cut && (previousHit.cut ? !hit : previousHit.url !== hit?.url) && (
            <>
              {' '}
              · <HitAddress hit={previousHit} />
            </>
          )}
        </div>
      )}
      {gap && (
        <div>
          {t('doAuthorityGap')} · {gap.value.toLocaleString(locale, { signDisplay: 'exceptZero' })}
          <div className="sub">
            {scaleText(gap.own, locale)} · <bdi>{new URL(gap.competitor.url).hostname}</bdi>{' '}
            {gap.competitor.authority?.value.toLocaleString(locale)}
          </div>
        </div>
      )}
      {target && (
        <div className="sub">
          {entry.branded === true && t('doBrandAdvice') + ' '}
          {featureKeys.some((key) => entry.features?.[key] === 'other') && t('doFeatureAdvice') + ' '}
          {gap && gap.value > 0 && t('doGapAdvice')}
        </div>
      )}
      {results.length > 0 && (
        <details>
          <summary>
            {t('kwSerp')} · {results.length.toLocaleString(locale)}
          </summary>
          <ul className="do-results">
            {results.map((result) => (
              <li key={result.position}>
                <strong>#{result.position}</strong>
                <HitAddress hit={result} />
                {result.authority && <span className="sub">{scaleText(result.authority, locale)}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

function Landing({
  row,
  data,
  market,
  target,
}: {
  data: Comparison
  market: Market
  row: MeasuredReading
  target: Target
}) {
  const { t, locale, site, client, openSite, search } = usePage()
  const query = useSiteQuery(
    ['domain-pages', row.id, row.version, row.latest, market, data.domains],
    async (signal) => {
      const detail = await client.keyword(row.id, signal)
      const pages = rankedPages(detail, data, row, market)
      if (!pages) throw new RequestError('conflict')
      return pages
    },
  )
  const prior = comparable(row)
  return (
    <div className="do-evidence stack compact">
      <div className="sub">
        {t(readingLabel(row.latest.source))} · {displayDate(row.latest.observedAt, locale)}
        {' · '}
        {t('kwDepth')} {row.latest.depth}
        {row.stats && <> · {t('doMetricsDate', { date: displayDate(row.stats.observedAt, locale) })}</>}
      </div>
      <Evidence row={row} target={target} />
      {row.absolute !== null && row.absolute !== row.position && (
        <span className="sub">{t('doDisplacement')}</span>
      )}
      <ResultPanel query={query}>
        {(pages) => (
          <>
            {pages.map(({ domain, hit }, index) => (
              <div key={domain}>
                <strong>
                  <bdi>{domain}</bdi> ·{' '}
                  {hit
                    ? t('ovRank', { number: hit.organic ?? '–' })
                    : row.latest.observed?.[index] === false
                      ? t('dmUncertain')
                      : t('kwNoHit', { n: row.latest.depth })}
                </strong>
                {hit && (
                  <div className="cell-label">
                    {hit.title && <bdi>{hit.title}</bdi>}
                    {hit.cut ? (
                      <CutAddress host={new URL(hit.url).hostname} />
                    ) : (
                      <a href={hit.url} target="_blank" rel="noopener noreferrer">
                        <bdi>{hit.url}</bdi>
                      </a>
                    )}
                  </div>
                )}
                {prior && (
                  <div className="sub">
                    {t('dmEarlier')} · {displayDate(prior.observedAt, locale)} ·{' '}
                    {prior.observed?.[index] === false
                      ? t('dmUncertain')
                      : prior.ranks[index] == null
                        ? t('kwNoHit', { n: prior.depth })
                        : t('ovRank', { number: prior.ranks[index] })}
                    {index === pages.length - 1 && row.previousUrl && row.previousUrl !== row.url && (
                      <>
                        {' '}
                        ·{' '}
                        <a href={row.previousUrl} target="_blank" rel="noopener noreferrer">
                          <bdi>{row.previousUrl}</bdi>
                        </a>
                      </>
                    )}
                  </div>
                )}
              </div>
            ))}
            <div>
              <Button
                variant="link"
                onClick={() =>
                  openSite(site, '/keyword', {
                    term: row.id,
                    origin: 'database',
                    zeit: search.zeit ?? '30',
                  })
                }
              >
                {t('kwDetails')} <Icon name="next" />
              </Button>
            </div>
          </>
        )}
      </ResultPanel>
    </div>
  )
}

export function RankingTable({
  rows,
  compact = false,
  includePrior = false,
  data,
  market,
  caption,
  target,
  pick,
}: Scope & {
  rows: DomainReading[]
  compact?: boolean
  includePrior?: boolean
  caption: string
  target?: Target
  pick?: (row: SnapshotReading) => ReactNode
}) {
  const { t, locale } = usePage()
  const [selected, expand] = useState<string>()
  const imported = 'kind' in data
  const paid = rows[0]?.kind === 'import' && rows[0].channel === 'paid'
  const columns: Column<DomainReading>[] = [
    {
      id: 'keyword',
      title: t('keyword'),
      mobile: true,
      sort: (row) => row.phrase,
      display: (row) => {
        const label = (
          <div className="cell-label do-term">
            <Button
              variant="link"
              aria-expanded={selected === row.id}
              aria-label={t('dmPagesFor', { keyword: row.phrase })}
              onClick={() => expand(selected === row.id ? undefined : row.id)}
            >
              <bdi>{row.phrase}</bdi>
              <Icon name={selected === row.id ? 'up' : 'expand'} />
            </Button>
            {includePrior && row.previousUrl && (
              <span className="sub" title={row.previousUrl}>
                {t('dmEarlier')} · <bdi>{row.previousUrl}</bdi>
              </span>
            )}
            {row.url && (
              <span className="sub" title={row.url}>
                <bdi>{row.url}</bdi>
              </span>
            )}
            {row.kind === 'import' && row.hit?.cut && (
              <CutAddress host={new URL(row.hit.url).hostname} />
            )}
            {compact && (row.traffic ?? row.clicks) !== null && (
              <span className="sub">
                {t(imported ? 'doTraffic' : 'doEstimateShort')} ·{' '}
                {(row.traffic ?? row.clicks)?.toLocaleString(locale)}
              </span>
            )}
          </div>
        )
        return pick && row.kind === 'import' ? (
          <div className="kwr-term">
            {pick(row)}
            {label}
          </div>
        ) : (
          label
        )
      },
    },
    {
      id: 'position',
      title: t('kwPosition'),
      mobile: true,
      numeric: true,
      sort: (row) => row.position ?? 101,
      display: (row) =>
        row.position ??
        (!row.observed
          ? t('dmUncertain')
          : row.kind === 'import'
            ? t('doMiss')
            : t('kwNoHit', { n: row.depth })),
    },
    {
      id: 'volume',
      title: t('klVolume'),
      numeric: true,
      mobile: true,
      sort: (row) => row.volume ?? -1,
      display: (row) => row.volume?.toLocaleString(locale) ?? '–',
    },
  ]
  if (!compact) {
    // Minor units can only be compared within a single currency.
    const currencies = new Set(rows.flatMap(({ stats }) => stats?.cpc?.currency ?? []))
    function estimate(row: DomainReading) {
      return target ? estimateClicks(row.volume, target) : (row.traffic ?? row.clicks)
    }
    columns.push(
      {
        id: 'change',
        title: t('kwPositionDiff'),
        numeric: true,
        sort: ({ movement }) =>
          movement === 'new' ? 100 : movement === 'lost' ? -100 : (movement ?? -101),
        display: (row) => <Delta row={row} />,
      },
      {
        id: 'intent',
        title: t('klIntent'),
        sort: ({ stats }) => (stats?.intent ? t(intentLabels[stats.intent]) : ''),
        display: ({ stats }) =>
          stats?.intent ? <Badge tone="neutral">{t(intentLabels[stats.intent])}</Badge> : '–',
      },
      {
        id: 'difficulty',
        title: t('kwDifficulty'),
        numeric: true,
        sort: ({ stats }) => stats?.difficulty ?? -1,
        display: ({ stats }) => (stats?.difficulty == null ? '–' : <Score value={stats.difficulty} />),
      },
      {
        id: 'cpc',
        title: 'CPC',
        numeric: true,
        ...(currencies.size === 1 ? { sort: (row: DomainReading) => row.stats?.cpc?.minor ?? -1 } : {}),
        display: ({ stats }) => <ClickPrice price={stats?.cpc} />,
      },
      paid
        ? {
            id: 'branded',
            title: t('dmBrandFilter'),
            sort: (row) =>
              row.kind === 'import' && row.entry.branded !== undefined ? Number(row.entry.branded) : -1,
            display: (row) =>
              row.kind === 'import' && row.entry.branded !== undefined
                ? t(row.entry.branded ? 'dmBranded' : 'dmGeneric')
                : '–',
          }
        : {
            id: 'clicks',
            title: target ? t('doScenario') : t(imported ? 'doTraffic' : 'doEstimateShort'),
            numeric: true,
            sort: (row) => estimate(row) ?? -1,
            display: (row) => {
              const value = estimate(row)?.toLocaleString(locale) ?? '–'
              const delta = target ? null : trafficChange(row)
              if (delta === null) return value
              return (
                <div className="cell-label">
                  {value}
                  <span className="sub">
                    <span className="sr">{t('doTrafficChange')} </span>
                    {delta.toLocaleString(locale, { signDisplay: 'exceptZero' })}
                  </span>
                </div>
              )
            },
          },
    )
  }
  return (
    <div className={compact ? 'do-compact' : 'do-table'}>
      <DataTable
        caption={caption}
        rows={rows}
        identify={(row) => row.id}
        columns={columns}
        empty={<p className="sub feature-pad">{t('docEmptyFilter')}</p>}
        detail={(row) =>
          row.id === selected &&
          (row.kind === 'import' && 'kind' in data ? (
            <ImportedEvidence row={row} data={data} target={target} />
          ) : (
            row.kind === 'measured' &&
            !('kind' in data) && <Landing row={row} data={data} market={market} target={target} />
          ))
        }
      />
    </div>
  )
}
