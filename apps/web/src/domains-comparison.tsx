import { useState } from 'react'
import { Badge, Button, DataTable, Panel, Segments, Select, type Column } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { domainComparison, type DomainSample, type MatchGroup } from './domains-data.ts'
import { ComparisonProof } from './domains-proof.tsx'
import { rivalPoints } from './domains-rival-data.ts'
import { RivalPlot } from './domains-rival-group.tsx'
import { RankMatrix } from './domains-matrix.tsx'
import type { SnapshotComparison } from './domains-snapshot-data.ts'
import type { Channel } from './domain-overview-snapshot-data.ts'
import { rankGroups } from './domain-overview-data.ts'
import { readingLabel } from './keyword-library-data.ts'

function Evidence({ rows }: Pick<DomainSample, 'rows'>) {
  const { t, locale } = usePage()
  const dates = rows.map(({ latest }) => latest.observedAt)
  const depths = rows.map(({ latest }) => latest.depth)
  const sources = [...new Set(rows.map(({ latest }) => latest.source))]
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' })
  return (
    <div className="dm-scope stack compact sub">
      <div className="feature-row">
        <strong>{t('dmTerms', { count: rows.length })}</strong>
        <span>{date.formatRange(Math.min(...dates), Math.max(...dates))} UTC</span>
        <span>
          {t('kwDepth')} {Math.min(...depths)}
          {Math.min(...depths) !== Math.max(...depths) && '–' + Math.max(...depths)}
        </span>
        <span>
          {t('dmSource')} · {sources.map((source) => t(readingLabel(source))).join(', ')}
        </span>
      </div>
      <div>{t('dmCoverage')}</div>
    </div>
  )
}

const views = ['dmShares', 'dmRivalPlot', 'dmMatrix', 'dmBands', 'dmQuality'] as const
type View = (typeof views)[number]
type Row = ReturnType<typeof domainComparison>['domains'][number]

export function DirectComparison({
  data,
  active,
  focus,
  imported,
}: {
  data: DomainSample
  active: string
  focus: (domain: string) => void
  imported?: { channel: Channel; paid: SnapshotComparison['paid']; source: string }
}) {
  const { t, locale } = usePage()
  const paid = imported?.paid
  const [anchor, compare] = useState(0)
  const [view, show] = useState<View>('dmShares')
  const [proof, inspect] = useState<{ index: number; initial: MatchGroup }>()
  const { domains: rows, matches, paired } = domainComparison(data, anchor)
  const reference = rows[anchor]
  if (!reference) return null
  const ratio = (count: number, total: number) => (total ? t('dmOf', { count, total }) : '–')
  const percent = (n: number | null) =>
    n?.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 }) ?? '–'
  function evidence(row: Row, group: MatchGroup, count: number | null, label?: string) {
    if (!count) return label ?? count ?? '–'
    return (
      <Button
        variant="link"
        aria-label={[label, t('dmProofFor', { group: t(group), domain: row.domain, count })]
          .filter(Boolean)
          .join(' · ')}
        onClick={() => inspect({ index: row.index, initial: group })}
      >
        {label ?? count}
      </Button>
    )
  }
  const domain: Column<Row> = {
    id: 'domain',
    title: t('docDomain'),
    mobile: true,
    display: (row) => (
      <>
        {row.index === 0 ? (
          <strong>{row.domain}</strong>
        ) : row.domain === active ? (
          <Badge tone="blue">{row.domain}</Badge>
        ) : (
          <Button variant="link" onClick={() => focus(row.domain)}>
            {row.domain}
          </Button>
        )}
        <div className="sub">
          {row.checked ? t('dmSampleHits', { count: row.found, total: row.checked }) : t('dmUncertain')}
        </div>
      </>
    ),
  }
  const shares: Column<Row>[] = [
    {
      id: 'share',
      title: t('dmShare'),
      numeric: true,
      mobile: true,
      sort: (row) => row.share ?? -1,
      display: (row) => evidence(row, 'dmFound', row.found, percent(row.share)),
    },
    {
      id: 'top3',
      title: t('dmTop3'),
      numeric: true,
      sort: (row) => (row.top3Base ? row.top3 : -1),
      display: (row) => ratio(row.top3, row.top3Base),
    },
    {
      id: 'top10',
      title: t('kwTopTen'),
      numeric: true,
      sort: (row) => (row.top10Base ? row.top10 : -1),
      display: (row) => ratio(row.top10, row.top10Base),
    },
    {
      id: 'trend',
      title: t('dmTrend'),
      numeric: true,
      sort: (row) => (row.trend ? row.trend.now - row.trend.before : 0),
      display: ({ trend, trendSize }) =>
        trend ? (
          <>
            {trend.before} → {trend.now}
            {trendSize !== paired && <div className="sub">{t('mkTerms', { count: trendSize })}</div>}
          </>
        ) : (
          '–'
        ),
    },
    {
      id: 'shared',
      title: t('dmOverlap'),
      numeric: true,
      mobile: true,
      sort: (row) => row.shared ?? -1,
      display: (row) =>
        row.shared === null ? (
          '–'
        ) : (
          <>
            {evidence(row, 'dmShared', row.shared)}
            <div className="sub">{percent(row.overlap)}</div>
          </>
        ),
    },
    {
      id: 'gaps',
      title: t('dmGaps'),
      numeric: true,
      mobile: true,
      sort: (row) => row.gaps ?? -1,
      display: (row) => evidence(row, 'dmGaps', row.gaps),
    },
  ]
  const quality: Column<Row>[] = [
    {
      id: 'pages',
      title: t('dmDistinct'),
      numeric: true,
      sort: (row) => row.pages ?? -1,
      display: (row) => row.pages ?? '–',
    },
    {
      id: 'url',
      title: t('dmLinksKnown'),
      mobile: true,
      numeric: true,
      sort: (row) => row.knownUrls,
      display: (row) => ratio(row.knownUrls, row.found),
    },
    {
      id: 'intent',
      title: t('kwIntent'),
      mobile: true,
      numeric: true,
      sort: (row) => row.knownIntent,
      display: (row) => ratio(row.knownIntent, row.found),
    },
    {
      id: 'paid',
      title: t('dmPaid'),
      mobile: true,
      display: ({ index }) => {
        const summary = paid?.[index]
        return summary?.checked ? ratio(summary.found, summary.checked) : t('dmNotMeasured')
      },
    },
  ]
  const bands: Column<Row>[] = [
    {
      id: 'bands',
      title: t('kwPosition'),
      mobile: true,
      display: ({ index }) => (
        <dl className="dm-group-bands">
          {rankGroups.map(({ id, label, from, to }) => {
            const count = data.rows.filter(({ latest }) => {
              const rank = latest.ranks[index]
              return rank != null && rank >= from && rank <= to
            }).length
            return (
              <div key={id}>
                <dt className="sub">{label}</dt>
                <dd>
                  {count ||
                    (data.rows.some(
                      ({ latest }) => latest.observed?.[index] !== false && latest.depth >= to,
                    )
                      ? 0
                      : '–')}
                </dd>
              </div>
            )
          })}
        </dl>
      ),
    },
  ]
  return (
    <Panel
      className="table-panel feature-data dm-direct"
      title={t('dmDirect')}
      tools={
        <Segments<View>
          label={t('dmDirect')}
          value={view}
          change={show}
          options={views
            .filter((value) => imported?.channel !== 'paid' || value !== 'dmRivalPlot')
            .map((value) => ({ value, label: t(value) }))}
        />
      }
    >
      {!paid && <Evidence rows={data.rows} />}
      {view === 'dmShares' && rows.length > 2 && (
        <div className="feature-row dm-reference">
          <span className="sub">{t('dmReference')}</span>
          <Select
            label={t('dmReference')}
            value={String(anchor)}
            options={rows.map(({ domain }, i) => ({ value: String(i), label: i + 1 + ' · ' + domain }))}
            change={(index) => compare(Number(index))}
          />
        </div>
      )}
      {view === 'dmMatrix' ? (
        <RankMatrix data={data} source={imported?.source} />
      ) : view === 'dmRivalPlot' ? (
        <RivalPlot
          reference={data.domains[0] ?? ''}
          points={rivalPoints(data)}
          total={data.rows.length}
          analyze={focus}
        />
      ) : (
        <>
          <DataTable
            key={view}
            caption={t(view === 'dmShares' ? 'dmDirect' : view)}
            rows={rows}
            identify={(row) => row.domain}
            empty={null}
            columns={[domain, ...(view === 'dmShares' ? shares : view === 'dmBands' ? bands : quality)]}
          />
          <div className="feature-footer sub">
            {view === 'dmShares' ? (
              <div className="stack compact">
                <div>{t('dmShareHelp', { matches, paired })}</div>
                <div>{t('dmDirectHelp', { domain: reference.domain })}</div>
              </div>
            ) : (
              t(view === 'dmBands' ? 'dmBandHelp' : paid ? 'dmImportQuality' : 'dmQualityHelp')
            )}
          </div>
        </>
      )}
      {proof && (
        <ComparisonProof
          {...proof}
          data={data}
          anchor={anchor}
          imported={imported}
          close={() => inspect(undefined)}
        />
      )}
    </Panel>
  )
}
