import { useState } from 'react'
import { Badge, Button, DataTable, Panel, Select } from '@crawlfoundry/ui'
import {
  coordinateKey,
  DocumentId,
  type AreaInfo,
  type AreaMeasurement,
} from '@crawlfoundry/contracts/documents'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'
import {
  areaStats,
  areaTime,
  compareAreaMeasurements,
  formatAverage,
  fraction,
  rankText,
  type AreaRecord,
  type Band,
  type ComparisonPointRow,
} from './area-data.ts'

type Selection = { domain: string; band: Band; point: string | undefined }

export function DomainComparison({
  area,
  body,
  competitors,
  domain,
  band,
  point,
  choose,
}: Selection & {
  area: AreaInfo
  body: AreaMeasurement
  competitors: readonly string[]
  choose: (domain: string) => void
}) {
  const { t, locale } = usePage()
  const candidates = [area.domain, ...competitors]
  if (candidates.length <= 1) return null
  const rows = candidates.flatMap((name) => {
    const stats = areaStats(area, name, band, body)
    if (!stats) return []
    const position = stats.points.find((p) => p.key === point)
    return [{ name, ...stats, rank: position ? rankText(position) : '–' }]
  })
  return (
    <Panel title={t('arCompare')} className="table-panel ar-domains">
      <DataTable
        caption={t('arCompare')}
        rows={rows}
        identify={(row) => row.name}
        empty={null}
        columns={[
          {
            id: 'domain',
            title: t('arDomain'),
            mobile: true,
            display: ({ name, average }) => (
              <div>
                <Button
                  variant="link"
                  aria-label={t('arShow', { domain: name })}
                  aria-pressed={name === domain}
                  onClick={() => choose(name)}
                >
                  <bdi>{name}</bdi>
                </Button>
                <div className="sub">
                  {t('arAvgPosition')}: {formatAverage(average, locale)}
                </div>
              </div>
            ),
          },
          {
            id: 'top3',
            mobile: true,
            title: t('klRankThree'),
            numeric: true,
            display: (row) => fraction(row.top3),
          },
          {
            id: 'top10',
            mobile: true,
            title: t('kwTopTen'),
            numeric: true,
            display: (row) => fraction(row.top10),
          },
          {
            id: 'rank',
            title: t('kwPosition'),
            numeric: true,
            mobile: true,
            display: (row) => row.rank,
          },
        ]}
      />
    </Panel>
  )
}

export function useOptionalAreaBody(
  id: string | undefined,
  _loaded: AreaMeasurement | undefined,
  enabled: boolean,
) {
  const { client, site } = usePage()
  const needsFetch = enabled && Boolean(id)
  return useSiteQuery(
    ['area-compare-body', id],
    async (signal) => {
      const key = DocumentId.safeParse(id)
      if (!key.success) return null
      const doc = await client.document('areaMeasurement', key.data, signal).catch((error: unknown) => {
        if (error instanceof RequestError && error.code === 'not_found') return null
        throw error
      })
      if (!doc || doc.kind !== 'areaMeasurement' || doc.workspaceId !== site.workspaceId) return null
      return doc.body.kind === 'areaMeasurement' ? doc.body : null
    },
    needsFetch,
  )
}

export function deltaLabel(row: ComparisonPointRow, t: ReturnType<typeof usePage>['t']) {
  if (row.status === 'gap') return t('arDeltaGap')
  if (row.status === 'outside') return '–'
  if (row.status === 'same') return t('arDeltaSame')
  if (row.delta !== null) return row.delta > 0 ? `+${row.delta}` : String(row.delta)
  return row.status === 'improved' ? t('arEntered') : t('arExited')
}

function PairedBadges({
  pair,
  observedAt,
}: {
  pair: NonNullable<ReturnType<typeof compareAreaMeasurements>>
  observedAt: number
}) {
  const { t, locale } = usePage()
  const describe = ({ currentHits, previousHits, eligible }: typeof pair.top3) =>
    eligible ? previousHits + '/' + eligible + ' → ' + currentHits + '/' + eligible : '–'
  const describeAvg = () =>
    pair.average.matched > 0
      ? formatAverage(pair.average.previousAvg, locale) +
        ' → ' +
        formatAverage(pair.average.currentAvg, locale)
      : '–'
  return (
    <div className="stack compact">
      <strong>{t('arPrevious', { date: areaTime(observedAt, locale) })}</strong>
      <div className="feature-row">
        <Badge tone="teal">
          {t('klRankThree')} · {describe(pair.top3)}
        </Badge>
        <Badge tone="teal">
          {t('kwTopTen')} · {describe(pair.top10)}
        </Badge>
        <Badge tone="neutral">
          {t('arAvgPosition')} · {describeAvg()}
        </Badge>
        <span className="sub">{t('arPaired')}</span>
      </div>
    </div>
  )
}

function ComparisonDetailPanel({ rows }: { rows: ComparisonPointRow[] }) {
  const { t } = usePage()
  return (
    <details className="ar-compare-details">
      <summary>{t('arCompareDetails')}</summary>
      <Panel title={t('arCompareDetails')} className="table-panel">
        <DataTable
          caption={t('arCompareDetails')}
          rows={rows}
          identify={(row) => row.key}
          empty={null}
          columns={[
            {
              id: 'point',
              title: t('arLocation'),
              mobile: true,
              display: (row) => t('arPoint', { n: row.index + 1 }),
            },
            {
              id: 'previous',
              title: t('arCompareBaseline'),
              numeric: true,
              mobile: true,
              display: (row) => rankText({ checked: row.previousChecked, rank: row.previousRank }),
            },
            {
              id: 'current',
              title: t('arCompareCurrent'),
              numeric: true,
              mobile: true,
              display: (row) => rankText({ checked: row.currentChecked, rank: row.currentRank }),
            },
            {
              id: 'delta',
              title: t('arDelta'),
              numeric: true,
              mobile: true,
              display: (row) => deltaLabel(row, t),
            },
          ]}
        />
      </Panel>
    </details>
  )
}

export function AreaHistory({
  current,
  body,
  entries,
  domain,
  band,
  point,
  choose,
}: Selection & {
  current: AreaRecord
  body: AreaMeasurement
  entries: AreaRecord[]
  choose: (id: string) => void
}) {
  const { t, locale } = usePage()
  const [pickedCurrId, setPickedCurrId] = useState<string>(current.id)
  const [pickedPrevId, setPickedPrevId] = useState<string>('')
  const rows = entries.map((entry) => {
    const { id, area } = entry
    const entryBody = id === current.id ? body : undefined
    const stats = areaStats(area, domain, band, entryBody)
    const marker = stats?.points.find((p) => p.key === point)
    return { id, entry, area, stats, marker }
  })
  const selectedCurr =
    rows.find((row) => row.id === pickedCurrId) ?? rows.find((row) => row.id === current.id) ?? rows[0]
  const defaultBaseline =
    rows.find(
      (row) =>
        selectedCurr && row.id !== selectedCurr.id && row.area.observedAt < selectedCurr.area.observedAt,
    ) ?? rows.find((row) => selectedCurr && row.id !== selectedCurr.id)
  const selectedPrev =
    rows.find((row) => row.id === pickedPrevId && row.id !== selectedCurr?.id) ?? defaultBaseline
  const selected = current.area.points.findIndex((p) => coordinateKey(p) === point)

  const isKnownDomain = [current.area.domain, ...current.area.rivals].includes(domain)
  const needsCurrBody = selectedCurr && selectedCurr.id !== current.id && !isKnownDomain
  const needsPrevBody = selectedPrev && selectedPrev.id !== current.id && !isKnownDomain
  const currBodyQuery = useOptionalAreaBody(selectedCurr?.id, undefined, Boolean(needsCurrBody))
  const prevBodyQuery = useOptionalAreaBody(selectedPrev?.id, undefined, Boolean(needsPrevBody))
  const resolvedCurrBody = selectedCurr?.id === current.id ? body : (currBodyQuery.data ?? undefined)
  const resolvedPrevBody = selectedPrev?.id === current.id ? body : (prevBodyQuery.data ?? undefined)

  const pair =
    selectedCurr && selectedPrev
      ? compareAreaMeasurements(
          selectedCurr.area,
          selectedPrev.area,
          domain,
          band,
          resolvedCurrBody,
          resolvedPrevBody,
        )
      : null
  const loadingComparison =
    Boolean(needsCurrBody && currBodyQuery.isPending) ||
    Boolean(needsPrevBody && prevBodyQuery.isPending)
  const hasComparison = Boolean(
    pair && (pair.top3.eligible || pair.top10.eligible || pair.average.matched),
  )

  return (
    <>
      <Panel
        className="table-panel ar-history"
        title={t('arHistory')}
        tools={<bdi className="sub">{domain}</bdi>}
      >
        <div className="stack compact feature-pad">
          {rows.length >= 2 && selectedCurr && selectedPrev && (
            <div className="feature-row">
              <Select
                label={t('arCompareBaseline')}
                value={selectedPrev.id}
                change={setPickedPrevId}
                options={rows
                  .filter((row) => row.id !== selectedCurr.id)
                  .map((row) => ({ value: row.id, label: areaTime(row.area.observedAt, locale) }))}
              />
              <Select
                label={t('arCompareCurrent')}
                value={selectedCurr.id}
                change={setPickedCurrId}
                options={rows.map((row) => ({
                  value: row.id,
                  label: areaTime(row.area.observedAt, locale),
                }))}
              />
            </div>
          )}
          {selectedCurr &&
            selectedPrev &&
            (loadingComparison ? (
              <p className="sub">{t('loading')}</p>
            ) : hasComparison && pair ? (
              <PairedBadges pair={pair} observedAt={selectedPrev.area.observedAt} />
            ) : (
              <p className="sub">{t('arNone')}</p>
            ))}
          <p className="sub">
            {t(entries.length === 1 && entries[0]?.id === current.id ? 'arNoSeries' : 'arHistoryNote')}
          </p>
        </div>
        <DataTable
          caption={t('arHistory')}
          rows={rows}
          identify={(row) => row.id}
          empty={null}
          columns={[
            {
              id: 'date',
              title: t('arObservation'),
              mobile: true,
              display: (row) => {
                const date = areaTime(row.area.observedAt, locale)
                return (
                  <div>
                    {row.id === current.id ? (
                      <strong>{date}</strong>
                    ) : (
                      <Button variant="link" onClick={() => choose(row.id)}>
                        {date}
                      </Button>
                    )}
                    {!row.stats && <div className="sub">{t('arAbsent')}</div>}
                    {row.stats && selected >= 0 && (
                      <div className="sub ar-mobile">
                        {t('arPoint', { n: selected + 1 })} · {row.marker ? rankText(row.marker) : '–'}
                      </div>
                    )}
                  </div>
                )
              },
            },
            {
              id: 'coverage',
              title: t('arCoverage'),
              numeric: true,
              mobile: true,
              display: ({ stats }) => (stats?.planned ? stats.complete + '/' + stats.planned : '–'),
            },
            {
              id: 'top3',
              title: t('klRankThree'),
              numeric: true,
              mobile: true,
              display: ({ stats }) => (stats ? fraction(stats.top3) : '–'),
            },
            {
              id: 'top10',
              title: t('kwTopTen'),
              numeric: true,
              mobile: true,
              display: ({ stats }) => (stats ? fraction(stats.top10) : '–'),
            },
            {
              id: 'avg',
              title: t('arAvgPosition'),
              numeric: true,
              display: ({ stats }) => (stats ? formatAverage(stats.average, locale) : '–'),
            },
            {
              id: 'point',
              title: selected < 0 ? t('kwPosition') : t('arPoint', { n: selected + 1 }),
              numeric: true,
              display: ({ marker }) => (marker ? rankText(marker) : '–'),
            },
          ]}
        />
      </Panel>
      {hasComparison && pair && <ComparisonDetailPanel rows={pair.rows} />}
    </>
  )
}
