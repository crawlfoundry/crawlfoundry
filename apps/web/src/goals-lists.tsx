import type { ReactNode } from 'react'
import { BarValue, CardEmpty, DataTable, Panel, ShareList, TimeChart } from '@crawlfoundry/ui'
import type { GoalReport } from '@crawlfoundry/contracts/visitor-goals'
import { formatDay, range } from './analytics-labels.ts'
import { usePage } from './context.ts'
import type { GoalPart } from './goals.tsx'
import { eventName } from './goals-data.ts'
import { Moved } from './goals-tiles.tsx'
import { serviceName } from './overview-ai-data.ts'
import { Figure } from './overview-ai-parts.tsx'

// A long list scrolls inside its card, so all three keep one height.
const Rows = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="gl-rows" tabIndex={0} role="group" aria-label={label}>
    {children}
  </div>
)
const most = (values: number[]) => Math.max(0, ...values)

export function GoalLists({ report, channel }: Pick<GoalPart, 'report' | 'channel'>) {
  return (
    <div className="mv-grid gl-lists">
      <Reached goals={report.goals} />
      <Searches searches={report.searches} />
      <FromAi ai={report.ai} unit={report.unit} one={channel !== null} />
    </div>
  )
}
function Reached({ goals }: Pick<GoalReport, 'goals'>) {
  const { t, locale } = usePage()
  const rows = goals.map((row) => ({
    ...row,
    name: eventName(t, row.event, row.own ? row.label : null),
  }))
  const max = most(goals.map(({ value }) => value))
  return (
    <Panel className="mv-card rank-card" title={t('goals')}>
      <Rows label={t('goals')}>
        <DataTable
          caption={t('goals')}
          rows={rows}
          identify={(row) => row.event}
          empty={null}
          columns={[
            {
              id: 'name',
              title: t('glGoal'),
              mobile: true,
              sort: (row) => row.name,
              display: (row) => <bdi title={row.event}>{row.name}</bdi>,
            },
            {
              id: 'value',
              title: t('glCount'),
              numeric: true,
              mobile: true,
              sort: (row) => row.value,
              display: (row) => (
                <BarValue value={row.value} max={max} label={row.value.toLocaleString(locale)} />
              ),
            },
            {
              id: 'change',
              title: t('mvDelta'),
              numeric: true,
              mobile: true,
              sort: (row) => (row.before ? row.value / row.before : -1),
              display: (row) => <Moved measure="goals" value={row.value} before={row.before} />,
            },
          ]}
        />
      </Rows>
    </Panel>
  )
}
function Searches({ searches }: Pick<GoalReport, 'searches'>) {
  const { t, locale } = usePage()
  const max = most(searches.map(({ count }) => count))
  return (
    <Panel className="mv-card rank-card" title={t('glSearches')}>
      {searches.length ? (
        <Rows label={t('glSearches')}>
          <DataTable
            caption={t('glSearches')}
            rows={searches}
            identify={(row) => row.term}
            empty={null}
            columns={[
              {
                id: 'term',
                title: t('glTerm'),
                mobile: true,
                sort: (row) => row.term,
                display: (row) => <bdi>{row.term}</bdi>,
              },
              {
                id: 'count',
                title: t('glSearched'),
                numeric: true,
                mobile: true,
                sort: (row) => row.count,
                display: (row) => (
                  <BarValue value={row.count} max={max} label={row.count.toLocaleString(locale)} />
                ),
              },
            ]}
          />
        </Rows>
      ) : (
        <CardEmpty text={t('glNoSearch')} note={t('glNoSearchNote')} />
      )}
    </Panel>
  )
}
function FromAi({
  ai,
  unit,
  one,
}: Pick<GoalReport, 'ai' | 'unit'> & {
  // Only the visits of one channel are shown.
  one: boolean
}) {
  const { t, locale } = usePage()
  const number = (value: number) => value.toLocaleString(locale, { maximumFractionDigits: 1 })
  const title = t(unit === 'week' ? 'glWeekly' : 'msTrend', { metric: t('glAi') })
  const max = most(ai.services.map(({ visits }) => visits))
  return (
    <Panel className="mv-card rank-card gl-ai" title={t('glAi')}>
      {ai.series.some(({ visits }) => visits > 0) ? (
        <>
          <div className="gl-ai-head">
            <Figure value={number(ai.visits)} label={t('glAiVisits', { count: ai.visits })} />
            {ai.share !== null && (
              <Figure
                value={number(ai.share) + (locale === 'de' ? '\u00a0%' : '%')}
                label={t('glAiShare')}
              />
            )}
          </div>
          <TimeChart
            title={title}
            source="ai"
            height={64}
            legend={false}
            series={{
              label: title,
              points: ai.series.map(({ from, visits }) => ({ date: from, value: visits })),
            }}
            display={number}
            tick={(day) => formatDay(day, locale, false)}
            date={(day) => {
              const week = ai.series.find(({ from }) => from === day)
              return unit === 'week' && week ? range(t, locale, week) : formatDay(day, locale)
            }}
          />
          <Rows label={t('glAi')}>
            <ShareList
              caption={t('glAi')}
              wide={[0]}
              head={[t('ovaService'), t('msVisits')]}
              rows={ai.services.map(({ id, visits }) => ({
                id,
                name: <bdi>{serviceName(id)}</bdi>,
                cells: [<BarValue key="visits" value={visits} max={max} label={number(visits)} />],
              }))}
            />
          </Rows>
        </>
      ) : (
        <CardEmpty shape="line" text={t(one ? 'glNoAiHere' : 'glNoAi')} note={t('glNoAiNote')} />
      )}
    </Panel>
  )
}
