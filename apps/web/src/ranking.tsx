import { useState } from 'react'
import { Button, Icon, Panel, Select, Tabs, type SymbolName, type Tone } from '@crawlfoundry/ui'
import {
  comparisonLimit,
  pageSize,
  type Filter,
  type KeywordRow,
  type Library,
} from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { RequestError } from './api.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { clickRates } from './keyword-library-data.ts'
import { rankingRow, rankingSummary, type Ranking } from './ranking-data.ts'
import { RankingViews } from './ranking-views.tsx'
import { RankFeatures } from './rank-features-view.tsx'
import { RankTrends } from './rank-trends.tsx'

export function RankingOverview({ data, filter }: { data: Library; filter: Filter }) {
  const { site, client, t, locale } = usePage()
  // Keep the list available for large libraries until a full analysis is requested.
  const [requested, request] = useState(false)
  const enabled = requested || data.total <= comparisonLimit
  const rest = useSiteQuery(
    ['rankings', data.revision, data.total, filter],
    async (signal) => {
      const rows = [...data.items]
      const ids = new Set(rows.map((row) => row.id))
      for (let page = 2; page <= Math.ceil(data.total / pageSize); page++) {
        const part = await client.library({ ...filter, page }, signal)
        signal.throwIfAborted()
        if (part.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
        if (
          part.page !== page ||
          part.total !== data.total ||
          part.revision !== data.revision ||
          !part.items.length
        )
          throw new RequestError('conflict')
        for (const row of part.items) {
          if (!row.tracked || ids.has(row.id)) throw new RequestError('conflict')
          ids.add(row.id)
          rows.push(row)
        }
      }
      if (ids.size !== data.total) throw new RequestError('conflict')
      return rows
    },
    enabled && data.total > pageSize,
  )
  if (data.total <= pageSize) return <Analysis rows={data.items} />
  if (!enabled)
    return (
      <Panel
        title={t('rnAnalysis')}
        tools={
          <Button icon="chart" onClick={() => request(true)}>
            {t('rnLoad', { n: data.total.toLocaleString(locale) })}
          </Button>
        }
      >
        <p className="feature-pad sub">{t('rnBounds')}</p>
      </Panel>
    )
  return <ResultPanel query={rest}>{(rows) => <Analysis rows={rows} />}</ResultPanel>
}

function Analysis({ rows }: { rows: KeywordRow[] }) {
  const { t, search, site, openSite, path, go } = usePage()
  const view = search.rnView ?? 'rnAll'
  const market = (row: KeywordRow) =>
    [
      row.market,
      row.language.toUpperCase(),
      t(row.device === 'desktop' ? 'kwDesktop' : 'kwMobile'),
      row.location,
    ]
      .filter(Boolean)
      .join(' · ')
  const keyOf = ({ market, language, device, location }: KeywordRow) =>
    JSON.stringify([market, language, device, location])
  const markets = new Map(rows.map((row) => [keyOf(row), row]))
  const scope = JSON.stringify([
    search.kwMarket,
    search.kwLanguage,
    search.kwDevice,
    search.kwLocation ?? null,
  ])
  const value = search.rnDepth ? String(search.rnDepth) : ''
  const scoped = markets.has(scope) ? rows.filter((row) => keyOf(row) === scope) : rows
  const depths = [...new Set(scoped.flatMap((row) => row.rankDepths ?? []))]
  if (search.rnDepth && !depths.includes(search.rnDepth)) depths.push(search.rnDepth)
  depths.sort((a, b) => a - b)
  const now = Date.now()
  const readings = scoped.map((row) => rankingRow(row, search.zeit ?? '30', now, search.rnDepth))
  const first = markets.size === 1 || markets.has(scope) ? scoped[0] : undefined
  return (
    <Panel
      className="rn-panel"
      title={t('rnAnalysis')}
      tools={
        <div className="feature-row">
          {markets.size > 1 ? (
            <Select
              label={t('rnScope')}
              value={markets.has(scope) ? scope : ''}
              options={[
                { value: '', label: t('rnScope') },
                ...[...markets].map(([key, row]) => ({ value: key, label: market(row) })),
              ]}
              change={(next) => {
                const target = markets.get(next)
                go(path, {
                  ...search,
                  kwMarket: target?.market,
                  kwLanguage: target?.language,
                  kwDevice: target?.device,
                  kwLocation: target?.location ?? undefined,
                  rnDepth: undefined,
                })
              }}
            />
          ) : (
            first && <span className="sub">{market(first)}</span>
          )}
          {depths.length > 1 || value ? (
            <Select
              label={t('kwDepth')}
              value={value}
              options={[
                { value: '', label: t('rnDepth') },
                ...depths.map((n) => ({ value: String(n), label: t('rnDepthValue', { n }) })),
              ]}
              change={(n) => go(path, { ...search, rnDepth: n ? Number(n) : undefined })}
            />
          ) : (
            depths[0] && <span className="sub">{t('rnDepthValue', { n: depths[0] })}</span>
          )}
        </div>
      }
    >
      <Summary rows={readings} />
      <RankFeatures rows={readings} />
      <div className="rn-body feature-row split">
        <details className="sub">
          <summary>{t('rnHow')}</summary>
          <div className="stack compact">
            <p>{t('rnModel')}</p>
            <p>{t('rnEstimate')}</p>
            <Rates />
            <p>{t('rnBounds')}</p>
          </div>
        </details>
        {site.modules?.includes('competition') &&
          (first ? (
            <Button
              variant="link"
              icon="globe"
              onClick={() =>
                openSite(site, '/domains', {
                  origin: 'tracking',
                  rnDepth: search.rnDepth,
                  zeit: search.zeit,
                  kwMarket: first.market,
                  kwLanguage: first?.language,
                  kwDevice: first?.device,
                  kwLocation: first?.location ?? undefined,
                })
              }
            >
              {t('rnCompare')}
            </Button>
          ) : (
            <span className="sub">{t('dmSelectRankingMarket')}</span>
          ))}
      </div>
      <Tabs
        label={t('rnAnalysis')}
        selected={view}
        change={(rnView) => go(path, { ...search, rnView, rnGroup: undefined })}
        items={[
          { id: 'rnAll', label: t('rnAll'), icon: 'chart' },
          { id: 'kwRankHistory', label: t('kwRankHistory'), icon: 'grid' },
          { id: 'rnPages', label: t('rnPages'), icon: 'pages' },
          { id: 'rnRivals', label: t('rnRivals'), icon: 'globe' },
          { id: 'rnChecks', label: t('rnChecks'), icon: 'list' },
        ]}
      />
      {view === 'rnAll' ? (
        <RankTrends key={JSON.stringify([scope, value, search.zeit])} rows={readings} />
      ) : (
        <RankingViews
          key={JSON.stringify([view, scope, value, search.zeit])}
          view={view}
          rows={readings}
        />
      )}
    </Panel>
  )
}

function Rates() {
  const { t, locale } = usePage()
  return (
    <p>
      {t('rnRates')} · {clickRates.map((rate) => rate.toLocaleString(locale) + ' %').join(' · ')}
    </p>
  )
}

function Summary({ rows }: { rows: Ranking[] }) {
  const { t, locale } = usePage()
  const { visibility, measured, eligible, average, found, clicks, volumes, counts } =
    rankingSummary(rows)
  function metric(
    label: string,
    icon: SymbolName,
    tone: Tone,
    value: number | null,
    note: string,
    percent = false,
  ) {
    return (
      <div className="kl-stat">
        <span className={'tile ' + tone}>
          <Icon name={icon} />
        </span>
        <div>
          <span className="sub">{label}</span>
          <strong>
            {value == null
              ? '–'
              : value.toLocaleString(locale, { maximumFractionDigits: 1 }) + (percent ? ' %' : '')}
          </strong>
          <span className="sub">{note}</span>
        </div>
      </div>
    )
  }
  const distribution = [
    ['top3', t('klRankThree')],
    ['top10', '4–10'],
    ['top20', '11–20'],
    ['further', '21+'],
    ['outside', t('rnMiss')],
    ['missing', t('rnMissing')],
  ] as const
  let offset = 0
  return (
    <>
      <div className="kl-summary">
        {metric(
          t('rnVisibility'),
          'eye',
          'teal',
          visibility,
          t('rnEligibleCount', { n: eligible }),
          true,
        )}
        {metric(t('rnClicks'), 'chart', 'purple', clicks, t('rnVolumeCount', { n: volumes }))}
        {metric(t('rnMean'), 'target', 'blue', average, t('rnFoundCount', { n: found }))}
        {metric(
          t('rnTop'),
          'trend',
          'amber',
          eligible ? counts.top3 + counts.top10 : null,
          t('rnMeasuredCount', { n: measured, total: rows.length }),
        )}
      </div>
      <div className="stack compact rn-body">
        <svg
          className="rn-bar"
          viewBox={'0 0 ' + String(rows.length) + ' 1'}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          {distribution.map(([key]) => {
            const start = offset
            offset += counts[key]
            return (
              <rect key={key} x={start} y={0} width={counts[key]} height={1} className={'rn-' + key} />
            )
          })}
        </svg>
        <div role="group" aria-label={t('rnBreakdown')} className="rn-legend sub">
          {distribution.map(([key, label]) => (
            <span key={key}>
              <i className={'rn-' + key} />
              {label} <strong>{counts[key].toLocaleString(locale)}</strong>
            </span>
          ))}
        </div>
      </div>
    </>
  )
}
