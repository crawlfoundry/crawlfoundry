import { Badge, Button, DataTable, Panel } from '@crawlfoundry/ui'
import { coordinateKey, type AreaInfo } from '@crawlfoundry/contracts/documents'
import { usePage } from './context.ts'
import {
  areaStats,
  areaTime,
  fraction,
  pairedArea,
  rankText,
  type AreaRecord,
  type Band,
} from './area-data.ts'

type Selection = { domain: string; band: Band; point: string | undefined }

export function DomainComparison({
  area,
  domain,
  band,
  point,
  choose,
}: Selection & {
  area: AreaInfo
  choose: (domain: string) => void
}) {
  const { t } = usePage()
  if (!area.rivals.length) return null
  const rows = [area.domain, ...area.rivals].flatMap((name) => {
    const stats = areaStats(area, name, band)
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
            display: ({ name }) => (
              <Button
                variant="link"
                aria-label={t('arShow', { domain: name })}
                aria-pressed={name === domain}
                onClick={() => choose(name)}
              >
                <bdi>{name}</bdi>
              </Button>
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

function Paired({
  current,
  earlier,
  domain,
  band,
}: Pick<Selection, 'domain' | 'band'> & { current: AreaInfo; earlier: AreaInfo }) {
  const { t, locale } = usePage()
  const pair = pairedArea(current, earlier, domain, band)
  if (!pair?.top3.eligible && !pair?.top10.eligible) return <p className="sub">{t('arNone')}</p>
  const describe = ({ currentHits, previousHits, eligible }: typeof pair.top3) =>
    eligible ? previousHits + '/' + eligible + ' → ' + currentHits + '/' + eligible : '–'
  return (
    <div className="stack compact">
      <strong>{t('arPrevious', { date: areaTime(earlier.observedAt, locale) })}</strong>
      <div className="feature-row">
        <Badge tone="teal">
          {t('klRankThree')} · {describe(pair.top3)}
        </Badge>
        <Badge tone="blue">
          {t('kwTopTen')} · {describe(pair.top10)}
        </Badge>
        <span className="sub">{t('arPaired')}</span>
      </div>
    </div>
  )
}

export function AreaHistory({
  current,
  entries,
  domain,
  band,
  point,
  choose,
}: Selection & {
  current: AreaRecord
  entries: AreaRecord[]
  choose: (id: string) => void
}) {
  const { t, locale } = usePage()
  const rows = entries.map(({ id, area }) => {
    const stats = areaStats(area, domain, band)
    const marker = stats?.points.find((p) => p.key === point)
    return { id, area, stats, marker }
  })
  const earlier = rows.find((row) => row.stats && row.area.observedAt < current.area.observedAt)
  const selected = current.area.points.findIndex((p) => coordinateKey(p) === point)
  return (
    <Panel
      className="table-panel ar-history"
      title={t('arHistory')}
      tools={<bdi className="sub">{domain}</bdi>}
    >
      <div className="stack compact feature-pad">
        {earlier && <Paired current={current.area} earlier={earlier.area} domain={domain} band={band} />}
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
            id: 'point',
            title: selected < 0 ? t('kwPosition') : t('arPoint', { n: selected + 1 }),
            numeric: true,
            display: ({ marker }) => (marker ? rankText(marker) : '–'),
          },
        ]}
      />
    </Panel>
  )
}
