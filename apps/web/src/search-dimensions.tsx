import { BarValue, Panel, ShareList, ShareStack, StackChart } from '@crawlfoundry/ui'
import type { GoogleReport, SearchGroup } from '@crawlfoundry/contracts/monitoring'
import { usePage } from './context.ts'
import { dimensions } from './analytics-labels.ts'
import { Difference } from './monitor-report-trends.tsx'
import { localizeRows, searchRows, type SearchRow } from './search-performance-data.ts'
import { byReach, coveredColumns, shareColumns } from './search-dimensions-data.ts'

type Part = Exclude<SearchGroup, 'query' | 'page'>
const shown = 6

function useRows(data: GoogleReport, group: Part) {
  const { t, locale } = usePage()
  return byReach(localizeRows(searchRows(data, group), group, locale, t))
}

// One list of a dimension: a bar on the leading metric, the change and the other metric.
function Rows({
  title,
  rows,
  rest = [],
  tones = [],
  caption = false,
}: {
  title: string
  rows: SearchRow[]
  // Rows beyond the shown ones, folded into the last line.
  rest?: SearchRow[]
  // Ids whose mark matches the chart above, in the chart's order.
  tones?: string[]
  caption?: boolean
}) {
  const { t, locale } = usePage()
  const metric = rows.some((row) => row.clicks > 0) ? 'clicks' : 'impressions'
  const max = Math.max(0, ...rows.map((row) => row[metric]))
  const number = (value: number) => value.toLocaleString(locale)
  const bar = (row: SearchRow, key: 'clicks' | 'impressions') =>
    metric === key ? (
      <BarValue key={key} value={row[key]} max={max} label={number(row[key])} />
    ) : (
      number(row[key])
    )
  return (
    <ShareList
      showHead
      caption={title}
      showCaption={caption}
      className="gd-list"
      wide={[metric === 'clicks' ? 0 : 2]}
      head={[title, t('msClicks'), t('mvDelta'), t('msImpressions')]}
      rows={[
        ...rows.map((row) => ({
          id: row.id,
          title: row.name,
          tone: tones.includes(row.id) ? tones.indexOf(row.id) + 1 : undefined,
          name: <bdi>{row.name}</bdi>,
          cells: [
            bar(row, 'clicks'),
            <Difference key="change" metric={metric} now={row[metric]} previous={row.prior?.[metric]} />,
            bar(row, 'impressions'),
          ],
        })),
        ...(rest.length
          ? [
              {
                id: 'rest',
                name: <span className="sub">{t('mvOthers', { count: rest.length })}</span>,
                cells: [
                  number(rest.reduce((sum, row) => sum + row.clicks, 0)),
                  '',
                  number(rest.reduce((sum, row) => sum + row.impressions, 0)),
                ],
              },
            ]
          : []),
      ]}
    />
  )
}

// Devices and countries: shares over time when the days are there, else the split of the period.
function ShareCard({
  data,
  group,
  limit = shown,
}: {
  data: GoogleReport
  group: 'device' | 'country'
  // Rows before the rest is folded, so the neighbouring cards end level.
  limit?: number
}) {
  const { t, locale } = usePage()
  const title = t(dimensions[group])
  const all = useRows(data, group)
  if (!all.length) return null
  const rows = all.slice(0, limit)
  const daily = data.daily?.[group]
  const stacked = rows.filter((row) => daily?.parts.some((part) => part.name === row.id))
  const names = stacked.map((row) => row.id)
  const clicks = daily && names.length ? shareColumns(daily, names, 'clicks') : []
  const impressions = daily && names.length ? shareColumns(daily, names, 'impressions') : []
  const chart = coveredColumns(clicks)
    ? ({ metric: 'clicks', columns: clicks } as const)
    : coveredColumns(impressions)
      ? ({ metric: 'impressions', columns: impressions } as const)
      : undefined
  const split = rows.some((row) => row.clicks > 0) ? 'clicks' : 'impressions'
  const label = chart
    ? t(chart.metric === 'clicks' ? 'gdDailyClicks' : 'gdDailyImpressions')
    : t('gdTotalShare')
  return (
    <Panel
      className="mv-card gd-card"
      title={title}
      tools={<span className="sub gd-note">{label}</span>}
    >
      {chart ? (
        <StackChart
          title={title + ' · ' + label}
          columns={chart.columns}
          parts={stacked.map((row) => row.name)}
          tick={(date) =>
            new Date(date + 'T00:00:00Z').toLocaleDateString(locale, {
              day: 'numeric',
              month: 'numeric',
              timeZone: 'UTC',
            })
          }
          display={(value) => value.toLocaleString(locale)}
        />
      ) : (
        <ShareStack label={title + ' · ' + label} values={rows.map((row) => row[split])} />
      )}
      <Rows
        title={title}
        rows={rows}
        rest={all.slice(limit)}
        tones={chart ? names : rows.map((row) => row.id)}
      />
    </Panel>
  )
}

// Search types and appearances are short lists: they share one card, side by side.
function KindCard({ data }: { data: GoogleReport }) {
  const { t } = usePage()
  const types = useRows(data, 'type')
  const looks = useRows(data, 'appearance')
  const lists = [
    { title: t('msSourceType'), rows: types },
    { title: t(dimensions.appearance), rows: looks },
  ].filter((list) => list.rows.length)
  if (!lists.length) return null
  return (
    <Panel
      className="mv-card gd-card gd-kinds"
      title={lists.length > 1 ? t('gdTypesAndLooks') : lists[0]!.title}
    >
      <div className="gd-pair">
        {lists.map((list) => (
          <Rows
            key={list.title}
            title={list.title}
            rows={list.rows.slice(0, shown)}
            rest={list.rows.slice(shown)}
            caption={lists.length > 1}
          />
        ))}
      </div>
    </Panel>
  )
}

// Devices and countries side by side, search types and appearances below. A topic
// without a single value takes no room.
export function SearchDimensions({ data }: { data: GoogleReport }) {
  return (
    <>
      <div className="mv-grid gd-grid">
        <ShareCard data={data} group="device" />
        <ShareCard data={data} group="country" limit={4} />
      </div>
      <KindCard data={data} />
    </>
  )
}
