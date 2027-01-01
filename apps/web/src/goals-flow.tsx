import { useState } from 'react'
import {
  BarValue,
  Button,
  CardEmpty,
  DataTable,
  Dialog,
  FlowChart,
  Panel,
  UrlLink,
} from '@crawlfoundry/ui'
import type { GoalMeasure, GoalReport, GoalValues } from '@crawlfoundry/contracts/visitor-goals'
import { usePage } from './context.ts'
import type { GoalPart } from './goals.tsx'
import { flowHeight, measured, measureNames } from './goals-data.ts'
import { Paged } from './paged.tsx'
import { groupName } from './visitor-breakdown.tsx'

// Beside the visits: goals and how many of a hundred reach one, or what was sold.
const goalColumns = ['goals', 'rate'] as const
const saleColumns = ['purchases', 'revenue'] as const
// All others have no name of their own.
const named = (name: string | null) => (name === null ? '' : '=' + name)
const largest = (rows: GoalValues[], key: GoalMeasure) =>
  Math.max(0, ...rows.map((row) => row[key] ?? 0))

export function GoalFlow({ report, measure, channel, show }: GoalPart) {
  const { t, locale, site } = usePage()
  const [open, setOpen] = useState(false)
  const { channels, flow, currency } = report
  const sales = (measure === 'purchases' || measure === 'revenue') && report.sells.revenue
  const [count, bar] = sales ? saleColumns : goalColumns
  const number = (key: GoalMeasure, value: number | null) => measured(key, value, currency, locale)
  const nameOf = (name: string | null) =>
    name === null ? t('glOtherChannel') : groupName('channel', name, locale, t)
  const most = largest(flow, bar)
  const pageOf = (path: string | null) => path ?? t('glOtherPages')
  return (
    <Panel title={t('glFlow')}>
      {!flow.length ? (
        <CardEmpty text={t('glNoFlow')} />
      ) : (
        <FlowChart
          label={t('glChannels')}
          caption={t('glEntries')}
          height={flowHeight(channels.length)}
          chosen={channel === null ? undefined : named(channel)}
          sources={channels.map(({ name, visits, revenue, rate }) => ({
            id: named(name),
            name: nameOf(name),
            note: t('glVisitsAnd', {
              visits: number('visits', visits),
              more: sales ? number('revenue', revenue) : t('glPer100', { value: number('rate', rate) }),
            }),
            choose:
              name === null ? undefined : () => show({ glChannel: channel === name ? undefined : name }),
          }))}
          links={flow.flatMap((row) =>
            row.from.map(({ name, visits }) => ({
              ...{ from: named(name), to: named(row.path), value: visits },
              title: t('glBand', {
                ...{ channel: nameOf(name), page: pageOf(row.path) },
                count: number('visits', visits),
              }),
            })),
          )}
          head={[
            t('glEntry'),
            t('msVisits'),
            t(count === 'goals' ? 'goals' : measureNames[count]),
            t(bar === 'rate' ? 'glRateShort' : measureNames[bar]),
          ]}
          targets={flow.map((row) => ({
            id: named(row.path),
            name:
              row.path === null ? (
                <Button
                  variant="link"
                  aria-haspopup="dialog"
                  title={t('glAllPages')}
                  onClick={() => setOpen(true)}
                >
                  {t('glOtherPages')}
                </Button>
              ) : row.path.startsWith('/') ? (
                <UrlLink url={'https://' + site.domain + row.path} />
              ) : (
                <bdi>{row.path}</bdi>
              ),
            cells: [
              number('visits', row.visits),
              number(count, row[count]),
              <BarValue key="bar" value={row[bar] ?? 0} max={most} label={number(bar, row[bar])} />,
            ],
          }))}
        />
      )}
      {open && <EntryPages report={report} close={() => setOpen(false)} />}
    </Panel>
  )
}

function EntryPages({ report, close }: { report: GoalReport; close: () => void }) {
  const { t, locale, site } = usePage()
  const { pages, sells, currency } = report
  const columns: GoalMeasure[] = [
    ...(['visits', 'goals', 'rate'] as const),
    ...(sells.purchases ? (['purchases'] as const) : []),
    ...(sells.revenue ? (['revenue'] as const) : []),
  ]
  return (
    <Dialog title={t('glEntries')} closeLabel={t('close')} close={close}>
      <div className="gl-window gl-entries">
        <Paged items={pages} most={10}>
          {(_, _first, page) => (
            <DataTable
              caption={t('glEntries')}
              rows={pages}
              page={page}
              identify={(row) => row.path ?? ''}
              empty={<CardEmpty text={t('glNoFlow')} />}
              columns={[
                {
                  id: 'path',
                  title: t('glEntry'),
                  mobile: true,
                  sort: (row) => row.path ?? '\uffff',
                  display: ({ path }) =>
                    path === null ? (
                      t('glOtherPages')
                    ) : path.startsWith('/') ? (
                      <UrlLink url={'https://' + site.domain + path} />
                    ) : (
                      <bdi>{path}</bdi>
                    ),
                },
                ...columns.map((key) => ({
                  id: key,
                  title: t(
                    key === 'goals' ? 'goals' : key === 'rate' ? 'glRateShort' : measureNames[key],
                  ),
                  numeric: true,
                  mobile: key === 'goals',
                  sort: (row: GoalValues) => row[key] ?? -1,
                  display: (row: GoalValues) =>
                    key === 'visits' ? (
                      <BarValue
                        value={row.visits}
                        max={largest(pages, key)}
                        label={measured(key, row.visits, currency, locale)}
                      />
                    ) : (
                      measured(key, row[key], currency, locale)
                    ),
                })),
              ]}
            />
          )}
        </Paged>
      </div>
    </Dialog>
  )
}
