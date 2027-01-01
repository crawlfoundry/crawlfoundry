import { useState, type Ref } from 'react'
import type { Behavior } from '@crawlfoundry/contracts/sources'
import { Badge, Button, DataTable, Icon, Panel, type Column } from '@crawlfoundry/ui'
import { MeasurementExport } from './measurement-export.tsx'
import { usePage } from './context.ts'
import { range } from './analytics-labels.ts'
import { minimum, rankedPages, reachLabel, type Reviewed } from './behavior-data.ts'

const messages = {
  dead: 'bhDead',
  rage: 'bhRage',
  scroll: 'bhScroll',
  none: 'bhNone',
  partial: 'bhPartial',
  small: 'bhSmall',
} as const

export function BehaviorPages({
  id,
  data,
  page,
  title,
  open,
}: {
  id: string
  data: Behavior
  page: string
  title: Ref<HTMLSpanElement>
  open: (row: Reviewed, control: HTMLButtonElement) => void
}) {
  const { t, locale, client } = usePage()
  const [order, sort] = useState({ column: 'hint', descending: true })
  const [expand, toggle] = useState(false)
  const list = rankedPages(data.summaries ?? [], order, locale)
  if (!list.length) return null
  const count = (n: number | null) => n?.toLocaleString(locale) ?? '–'
  const columns: Column<Reviewed>[] = [
    {
      id: 'path',
      title: t('msPageOne'),
      mobile: true,
      sort: (row) => row.path,
      display: (row) => (
        <>
          <Button
            variant="link"
            aria-label={t('bhOpen', { path: row.path })}
            title={row.path}
            aria-current={page === row.path ? 'true' : undefined}
            onClick={(event) => open(row, event.currentTarget)}
          >
            <span>{row.path}</span>
            <Icon name="next" />
          </Button>
          <span className="bh-mobile">{t('scViewCount', { count: row.views })}</span>
        </>
      ),
    },
    {
      id: 'views',
      title: t('bhViews'),
      numeric: true,
      sort: (row) => row.views,
      display: (row) => count(row.views),
    },
    {
      id: 'reach',
      title: t('bhReach'),
      numeric: true,
      sort: (row) => row.reach ?? -1,
      display: (row) =>
        row.reach === null || row.scroll75 === null ? (
          '–'
        ) : (
          <span className="data-line" title={t('bhCount', { count: row.scroll75, views: row.views })}>
            <progress
              value={row.reach}
              max={1}
              aria-label={t('bhReach') + ' · ' + row.path}
              aria-valuetext={t('bhCount', { count: row.scroll75, views: row.views })}
            />
            <span>{reachLabel(row.reach, locale)}</span>
          </span>
        ),
    },
    {
      id: 'clicks',
      title: t('bhClicks'),
      numeric: true,
      sort: (row) => row.clicks ?? -1,
      display: (row) => count(row.clicks),
    },
    {
      id: 'dead',
      title: t('bhNoTarget'),
      numeric: true,
      sort: (row) => row.dead ?? -1,
      display: (row) => count(row.dead),
    },
    {
      id: 'rage',
      title: t('bhSequences'),
      numeric: true,
      sort: (row) => row.rage ?? -1,
      display: (row) => count(row.rage),
    },
    {
      id: 'hint',
      title: t('bhHint'),
      mobile: true,
      sort: (row) => row.hint,
      display: ({ hint }) =>
        hint === 'scroll' || hint === 'dead' || hint === 'rage' ? (
          <Badge tone={hint === 'scroll' ? 'blue' : 'amber'}>{t(messages[hint])}</Badge>
        ) : (
          <span className="sub">{t(messages[hint])}</span>
        ),
    },
  ]
  return (
    <Panel
      className="table-panel bh-pages"
      title={
        <span ref={title} className="bh-pages-header" tabIndex={-1}>
          {t('bhPages')}
        </span>
      }
      tools={
        <>
          <span className="bh-period">
            {data.period ? range(t, locale, data.period) : t('scPeriod')} · {t('bhDevices')}
          </span>
          <MeasurementExport
            title={t('bhPages')}
            file="behavior"
            period={data.period}
            partial={!!data.partial || !!data.dailyLimit || !!data.syncing}
            metrics={[
              ['views', t('bhViews')],
              ['reach_pct', t('bhReach') + ' (%)'],
              ['clicks', t('bhClicks')],
              ['dead', t('bhNoTarget')],
              ['rage', t('bhSequences')],
            ]}
            rows={list.map((r) => ({
              name: r.path,
              values: [r.views, r.reach === null ? null : 100 * r.reach, r.clicks, r.dead, r.rage],
            }))}
            verify={async (signal) =>
              JSON.stringify(await client.behavior({ id, page: null }, signal)) === JSON.stringify(data)
            }
          />
        </>
      }
    >
      <div className="bh-guide">
        {data.partial && <p>{t('bhLimited')}</p>}
        <details>
          <summary>{t('bhRules')}</summary>
          <p>{t('bhExplanation')}</p>
          <p>{t('bhClicksRule', minimum)}</p>
          <p>{t('bhDepthRule', minimum)}</p>
        </details>
      </div>
      <DataTable
        caption={t('bhPages')}
        columns={columns}
        rows={expand ? list : list.slice(0, 6)}
        identify={(row) => row.path}
        empty={null}
        serverSort={{ ...order, change: (column, descending) => sort({ column, descending }) }}
      />
      {list.length > 6 && (
        <div className="toolbar">
          <span className="sub">
            {t('msRowCount', { shown: expand ? list.length : 6, total: list.length })}
          </span>
          <Button variant="link" aria-expanded={expand} onClick={() => toggle(!expand)}>
            {t(expand ? 'msLess' : 'msExpand')}
          </Button>
        </div>
      )}
    </Panel>
  )
}
