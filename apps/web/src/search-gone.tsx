import type { GoogleReport } from '@crawlfoundry/contracts/monitoring'
import { Button, DataTable, Notice, Pager, Share, UrlLink, type Column } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { useFreeTask } from './free-task.ts'
import { pagerText } from './overview-pager.ts'

type Gone = NonNullable<NonNullable<GoogleReport['gone']>['query']>[number]
// The report keeps this many at most, the ones with the most clicks.
const kept = 500

// Queries or pages that brought clicks in the period before and none are seen of now.
export function GoneRows({
  rows,
  by,
  field,
  needle,
  measuredAt,
  paging,
}: {
  rows: readonly Gone[]
  by: 'query' | 'page'
  // The name of the first column.
  field: string
  needle: string
  measuredAt: number | null | undefined
  paging: {
    page: number
    size: number
    change: (next: { page: number; pageSize: number }) => void
  }
}) {
  const { t, locale } = usePage()
  const task = useFreeTask()
  const n = (value: number, digits = 0) =>
    value.toLocaleString(locale, { maximumFractionDigits: digits })
  const term = needle.toLocaleLowerCase(locale)
  const list = rows.filter(({ name }) => name.toLocaleLowerCase(locale).includes(term))
  const most = Math.max(1, ...rows.map(({ clicks }) => clicks))
  const page = Math.min(paging.page, Math.max(1, Math.ceil(list.length / paging.size)))
  const place = (row: Gone) => (row.position === null ? '–' : n(row.position, 1))
  const columns: Column<Gone>[] = [
    {
      ...{ id: 'name', title: field, mobile: true, sort: (row) => row.name },
      display: ({ name }) => (by === 'page' ? <UrlLink url={name} /> : <bdi>{name}</bdi>),
    },
    {
      ...{ id: 'lost', title: t('gpLostClicks'), mobile: true, sort: (row) => row.clicks },
      display: ({ clicks }) => (
        <span className="gp-lost">
          <b>−{n(clicks)}</b>
          <span aria-hidden="true">
            <Share value={(100 * clicks) / most} />
          </span>
        </span>
      ),
    },
    {
      ...{ id: 'before', title: t('gpViewsBefore'), numeric: true, sort: (row) => row.impressions },
      display: ({ impressions }) => n(impressions),
    },
    {
      ...{ id: 'place', title: t('gpPlaceBefore'), numeric: true, mobile: true },
      sort: (row) => row.position ?? Infinity,
      display: place,
    },
    ...(task.offered
      ? [
          {
            ...{ id: 'task', title: t('gpTask') },
            header: <span className="sr">{t('gpTask')}</span>,
            display: (row: Gone) => (
              <GoneTask
                name={row.name}
                create={() =>
                  task.create({
                    subject: 'gone:' + encodeURIComponent(row.name).slice(0, 200),
                    goal: t(by === 'page' ? 'gpTaskPage' : 'gpTaskQuery', {
                      name: row.name.slice(0, 300),
                    }),
                    rationale: t('gpTaskWhy', { clicks: n(row.clicks) }),
                    ...(by === 'page' && { pages: [row.name] }),
                    evidence: [
                      { label: t('gpLostClicks'), value: row.clicks },
                      { label: t('gpViewsBefore'), value: row.impressions },
                      { label: t('gpPlaceBefore'), value: place(row) },
                    ],
                    ...(measuredAt && { measuredAt }),
                  })
                }
              />
            ),
          },
        ]
      : []),
  ]
  return (
    <>
      <DataTable
        caption={t('gpGone')}
        rows={list}
        columns={columns}
        page={{ number: page, size: paging.size }}
        identify={({ name }) => name}
        empty={<Notice title={t(needle ? 'docEmptyFilter' : 'gpGoneNone')} />}
      />
      {list.length > 0 && (
        <div className="gp-list-foot">
          <span className="sub">
            {t(by === 'page' ? 'gpGonePages' : 'gpGoneQueries', {
              ...{ count: list.length, most: String(list.length >= kept) },
              clicks: n(list.reduce((sum, { clicks }) => sum + clicks, 0)),
            })}
          </span>
          {list.length > 10 && (
            <Pager
              page={page}
              pageSize={paging.size}
              total={list.length}
              sizes={[10, 25, 50, 100]}
              text={pagerText(t, locale)}
              change={paging.change}
            />
          )}
        </div>
      )}
    </>
  )
}

// It creates the task and opens it.
function GoneTask({
  name,
  create,
}: {
  name: string
  create: () => ReturnType<ReturnType<typeof useFreeTask>['create']>
}) {
  const { t, openSite, site } = usePage()
  const command = useCommand('gone-task')
  return (
    <>
      <Button
        className="icon-only"
        variant="ghost"
        icon={command.pending ? 'loading' : 'plus'}
        title={t('gpTask')}
        aria-label={t('gpTask') + ': ' + name}
        disabled={command.pending}
        onClick={() =>
          command.run(create, ({ packageId }) => openSite(site, '/action', { task: packageId }))
        }
      />
      {command.problem}
    </>
  )
}

// How many of all clicks the queries of the list account for. Null where nothing can be said.
export function explainedShare(data: GoogleReport) {
  const rows = data.groups.query
  const { clicks } = data.current.values
  if (!rows?.length || !clicks) return null
  const share = rows.reduce((sum, row) => sum + row.clicks, 0) / clicks
  return share <= 1 ? Math.floor(share * 100) : null
}
