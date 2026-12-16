import { Badge, DataTable, Panel, Table } from '@crawlfoundry/ui'
import type { Detail } from '@crawlfoundry/contracts/keywords'
import { usePage, displayDate } from './context.ts'
import { Movement, positionText } from './keyword-library-view.tsx'
import { multiplePages, nextStep, rankingDays, type Ranking } from './ranking-data.ts'
import { Evidence, Keyword, RankingList, Point, SavedResults } from './ranking-evidence.tsx'
import { PageGroups, RankingRivals } from './ranking-groups.tsx'

function Matrix({ rows, days }: { rows: Ranking[]; days: string[] }) {
  const { t, locale } = usePage()
  const years = new Set(days.map((day) => day.slice(0, 4)))
  const date = new Intl.DateTimeFormat(locale, {
    timeZone: 'UTC',
    day: '2-digit',
    month: '2-digit',
    ...(years.size > 1 && { year: '2-digit' }),
  })
  return (
    <>
      <p className="feature-pad sub">{t('rnDays')}</p>
      <div className="rn-matrix" tabIndex={0} role="region" aria-label={t('kwRankHistory')}>
        <Table caption={t('kwRankHistory')}>
          <thead>
            <tr>
              <th scope="col">{t('keyword')}</th>
              {days.map((day) => (
                <th scope="col" key={day} title={day}>
                  <time dateTime={day}>{date.format(new Date(day))}</time>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((entry) => (
              <tr key={entry.row.id}>
                <th scope="row">
                  <Keyword entry={entry} />
                </th>
                {days.map((day) => (
                  <td key={day}>
                    <Point entry={entry} reading={entry.daily.get(day)} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    </>
  )
}

const advice = {
  rnLost: 'rnReview',
  rnSwitch: 'rnInspect',
  rnStale: 'rnMeasure',
  rnOtherDepth: 'rnMeasure',
  rnFirst: 'rnMeasure',
  rnShallow: 'rnDeeper',
  rnOutside: 'rnReview',
  rnDrop: 'rnReview',
  rnReach: 'rnImprove',
  rnRepeat: 'rnAgain',
} as const

function Checks({ rows }: { rows: Ranking[] }) {
  const { t } = usePage()
  return (
    <DataTable
      caption={t('rnChecks')}
      rows={rows}
      identify={(entry) => entry.row.id}
      columns={[
        {
          id: 'keyword',
          title: t('keyword'),
          mobile: true,
          display: (entry) => <Keyword entry={entry} />,
        },
        {
          id: 'reason',
          title: t('rnReason'),
          mobile: true,
          display: (entry) => {
            const reason = nextStep(entry)
            return (
              <div className="stack compact">
                {reason && <strong>{t(reason)}</strong>}
                {entry.position && (
                  <div className="feature-row sub">
                    {entry.previous && <>{positionText(entry.previous, t)} → </>}
                    {positionText(entry.position, t)}
                    {entry.delta !== null && <Movement value={entry.delta} />}
                  </div>
                )}
                {entry.switched && entry.previous && entry.position && (
                  <div className="stack compact">
                    <div>
                      <Evidence point={entry.previous} />
                      <SavedResults entry={entry} point={entry.previous} />
                    </div>
                    <div>
                      <Evidence point={entry.position} />
                    </div>
                  </div>
                )}
                {reason && <div className="rn-advice">{t(advice[reason])}</div>}
                <SavedResults entry={entry} />
              </div>
            )
          },
        },
        {
          id: 'step',
          title: t('rnRecommendation'),
          display: (entry) => {
            const reason = nextStep(entry)
            return reason && t(advice[reason])
          },
        },
      ]}
      empty={<div className="feature-pad sub">{t('rnNoChecks')}</div>}
    />
  )
}

type View = 'kwRankHistory' | 'rnPages' | 'rnChecks' | 'rnRivals'
export function RankingViews({ view, rows }: { view: View; rows: Ranking[] }) {
  const { t } = usePage()
  if (view === 'rnPages') return <PageGroups rows={rows} />
  if (view === 'rnRivals') return <RankingRivals rows={rows} />
  if (view === 'kwRankHistory') {
    const days = rankingDays(rows)
    if (!days.length) return <div className="feature-pad sub">{t('rnPeriodEmpty')}</div>
    const ordered = rows.toSorted((a, b) => Number(!!b.position) - Number(!!a.position))
    return <RankingList rows={ordered}>{(visible) => <Matrix rows={visible} days={days} />}</RankingList>
  }
  const checks = rows
    .filter((entry) => nextStep(entry))
    .sort(
      (a, b) =>
        Number(b.lost) - Number(a.lost) ||
        Number(b.switched) - Number(a.switched) ||
        (b.row.metrics?.value.volume ?? -1) - (a.row.metrics?.value.volume ?? -1),
    )
  return <RankingList rows={checks}>{(visible) => <Checks rows={visible} />}</RankingList>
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
