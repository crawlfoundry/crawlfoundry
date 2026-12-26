import { useState } from 'react'
import {
  BarValue,
  Button,
  Check,
  DataTable,
  Pager,
  Panel,
  SelectionBar,
  type Column,
} from '@crawlfoundry/ui'
import {
  speedBatch,
  speedValue,
  type SpeedPage,
  type SpeedPages,
} from '@crawlfoundry/contracts/chrome-speed'
import { coreMetrics } from '@crawlfoundry/contracts/vitals'
import { formatDay } from './analytics-labels.ts'
import { SpeedPageDialog } from './chrome-speed-page.tsx'
import { pageDays, pagesQuery, sinceOf, type SpeedRow } from './chrome-speed-data.ts'
import { PagePath, SpeedDelta, SpeedScale, SpeedState } from './chrome-speed-parts.tsx'
import { useSpeedFetch } from './chrome-speed-fetch.tsx'
import { useSpeedTasks } from './chrome-speed-tasks.ts'
import { Sparkline } from './competitors-chart.tsx'
import { sideOf } from './competitors-data.ts'
import { usePage, type Search } from './context.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { pagerText } from './overview-pager.ts'
import { SearchBox } from './search-box.tsx'

const chips = ['slow', 'few', 'unread'] as const
const line = sideOf({ host: '', label: null, own: true }, 0)

// Every known page of the website with search, quick filters and what can be done with it.
export function SpeedPagesPanel({ days, site: own }: { days: string[]; site: SpeedRow | undefined }) {
  const { client, search, go } = usePage()
  const query = pagesQuery(search)
  const list = useSiteQuery(['chrome-speed-pages', { part: 'pages', ...query }], (signal) =>
    client.chromeSpeedPages(query, signal),
  )
  const set = (next: Partial<Search>, replace = false) =>
    go('/audit', { ...search, page: undefined, ...next }, replace)
  return (
    <ResultPanel query={list}>
      {(data) => <Pages data={data} days={days} own={own} query={query} set={set} />}
    </ResultPanel>
  )
}

function Pages({
  data,
  days,
  own,
  query,
  set,
}: {
  data: SpeedPages
  days: string[]
  own: SpeedRow | undefined
  query: ReturnType<typeof pagesQuery>
  set: (next: Partial<Search>, replace?: boolean) => void
}) {
  const { t, locale, search } = usePage()
  const [picked, pick] = useState<string[]>([])
  const [open, show] = useState<string>()
  const { fetch, pending, problem, toast, say } = useSpeedFetch()
  const tasks = useSpeedTasks(say)
  const n = (value: number) => value.toLocaleString(locale)
  const { items, counts, clicks } = data
  const mayFetch = data.mayRun && data.ready
  const most = Math.max(0, ...items.map((page) => page.clicks ?? 0))
  const newest = days.at(-1)
  const state = (page: SpeedPage) => {
    if (page.state !== 'measured') return t(`csShort_${page.state}`)
    // Values of an earlier window stay, but say so.
    return page.to && newest && page.to < newest
      ? t('csAsOfDay', { date: formatDay(page.to, locale) })
      : undefined
  }
  const shown = items.map(({ path }) => path)
  const all = shown.length > 0 && shown.every((path) => picked.includes(path))
  const columns: Column<SpeedPage>[] = [
    {
      id: 'select',
      title: t('csPickAll'),
      mobile: true,
      header: (
        <Check
          hiddenLabel
          label={t('csPickAll')}
          checked={all}
          change={(on) =>
            pick(
              on ? [...new Set([...picked, ...shown])] : picked.filter((path) => !shown.includes(path)),
            )
          }
        />
      ),
      display: ({ path }) => (
        <Check
          hiddenLabel
          label={t('csPick', { page: path })}
          checked={picked.includes(path)}
          change={(on) => pick(on ? [...picked, path] : picked.filter((one) => one !== path))}
        />
      ),
    },
    {
      id: 'path',
      title: t('csPage'),
      mobile: true,
      sort: () => 0,
      display: (page) => {
        const note = state(page)
        return (
          <div className="rv-name">
            <Button variant="link" title={page.path} onClick={() => show(page.path)}>
              <PagePath path={page.path} />
            </Button>
            {note && <SpeedState>{note}</SpeedState>}
          </div>
        )
      },
    },
    ...coreMetrics.map((metric): Column<SpeedPage> => ({
      id: metric,
      title: metric.toUpperCase(),
      mobile: true,
      sort: () => 0,
      display: (page) => <SpeedScale metric={metric} value={speedValue(page, metric)?.p75 ?? null} />,
    })),
    {
      id: 'change',
      title: t('csCourseShort'),
      numeric: true,
      sort: () => 0,
      display: (page) =>
        page.change !== null && (
          <span className="rv-course">
            <Sparkline values={page.course} side={line} label={t('csCourseOf', { metric: 'LCP' })} />
            <SpeedDelta metric="lcp" change={page.change} since={sinceOf(pageDays(page), page.course)} />
          </span>
        ),
    },
    ...(clicks
      ? [
          {
            id: 'clicks',
            title: t('csClicks', {
              count: 1 + Math.round((Date.parse(clicks.to) - Date.parse(clicks.from)) / 86400000),
            }),
            sort: () => 0,
            display: (page) => (
              <BarValue value={page.clicks ?? 0} max={most} label={n(page.clicks ?? 0)} />
            ),
          } satisfies Column<SpeedPage>,
        ]
      : []),
  ]
  const chosen = items.find(({ path }) => path === open)
  const narrowed = !!(query.find ?? query.show)
  const clear = () => pick([])
  return (
    <>
      <Panel className="rv-pages">
        <div className="table-filter-row" role="group" aria-label={t('csPages')}>
          <SearchBox
            label={t('csFind')}
            stored={search.spText ?? ''}
            change={(spText) => set({ spText }, true)}
          />
          <span className="table-quick" role="group" aria-label={t('csPages')}>
            <Button
              variant="ghost"
              className="table-chip"
              aria-pressed={!query.show}
              onClick={() => set({ spShow: undefined })}
            >
              {t('csShow_all')} <b>{n(counts.all)}</b>
            </Button>
            {chips.map((id) => (
              <Button
                key={id}
                variant="ghost"
                className="table-chip"
                aria-pressed={query.show === id}
                onClick={() => set({ spShow: query.show === id ? undefined : id })}
              >
                {t(`csShow_${id}`)} <b>{n(counts[id])}</b>
              </Button>
            ))}
          </span>
          {mayFetch && (
            <span className="table-filter-end">
              <Button
                icon={pending ? 'loading' : 'refresh'}
                disabled={pending || !counts.unread}
                title={t('csNextHint', { count: speedBatch })}
                onClick={() => fetch({ all: 'unread' })}
              >
                {t('csNext')}
              </Button>
            </span>
          )}
        </div>
        {problem}
        {tasks.problem}
        <DataTable
          caption={t('csPages')}
          rows={items}
          columns={columns}
          identify={({ path }) => path}
          serverSort={{
            column: query.sort,
            descending: query.dir === 'desc',
            change: (column, descending) => set({ spSort: (descending ? '-' : '') + column }),
          }}
          empty={
            <div className="rv-none">
              <strong>{t(narrowed ? 'csNoMatch' : 'csNoPages')}</strong>
              {narrowed ? (
                <Button onClick={() => set({ spText: undefined, spShow: undefined })}>
                  {t('ixClear')}
                </Button>
              ) : (
                <p className="sub">{t('csNoPagesHint')}</p>
              )}
            </div>
          }
        />
        {data.total > 25 && (
          <Pager
            page={query.page}
            pageSize={query.size}
            total={data.total}
            text={pagerText(t, locale)}
            change={({ page, pageSize }) =>
              set({
                page: page > 1 ? page : undefined,
                spSize: pageSize === 50 ? '50' : pageSize === 100 ? '100' : undefined,
              })
            }
          />
        )}
        {picked.length > 0 && !chosen && (
          <SelectionBar
            label={t('csSelection')}
            count={t('csPicked', { count: picked.length })}
            extra={
              picked.length > speedBatch && (
                <span className="sub">{t('csPickedMost', { count: speedBatch })}</span>
              )
            }
            actions={[
              ...(mayFetch
                ? [
                    {
                      id: 'fetch',
                      label: t('csFetch'),
                      short: t('csFetch'),
                      icon: 'refresh' as const,
                      priority: 1,
                      disabled: picked.length > speedBatch,
                      busy: pending,
                      run: () => fetch({ pages: picked }, clear),
                    },
                  ]
                : []),
              ...(tasks.possible
                ? [
                    {
                      id: 'task',
                      label: t('csTask'),
                      short: t('csTask'),
                      icon: 'list' as const,
                      priority: 2,
                      disabled: picked.length > speedBatch,
                      busy: tasks.pending,
                      run: () => tasks.open(picked, clear),
                    },
                  ]
                : []),
            ]}
            close={clear}
            closeLabel={t('csPickNone')}
            moreLabel={t('more')}
          />
        )}
      </Panel>
      {chosen && (
        <SpeedPageDialog
          page={chosen}
          audit={data.audit}
          own={own}
          mayFetch={mayFetch}
          close={() => show(undefined)}
        />
      )}
      {toast}
    </>
  )
}
