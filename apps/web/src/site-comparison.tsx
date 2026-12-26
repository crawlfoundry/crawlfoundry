import { useState, type ReactNode } from 'react'
import { Button, CardEmpty, DataTable, type Column } from '@crawlfoundry/ui'
import type { SiteComparison } from '@crawlfoundry/contracts/site-comparison'
import { SpeedState } from './chrome-speed-parts.tsx'
import { sideOf } from './competitors-data.ts'
import { DomainName } from './competitors-parts.tsx'
import { usePage } from './context.ts'
import { useLocked } from './empty-state-owner.tsx'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { CleanShare, ResponseScale } from './site-comparison-parts.tsx'
import { ComparisonWindow, type ComparedRow } from './site-comparison-window.tsx'
import { unreadLabel } from './unread-label.ts'

// Pages of the website beside pages of its competitors, read by the own crawler. The answer knows
// every website from the start, so the table stands before the first page is read.
export function useSiteComparison() {
  const { client } = usePage()
  const query = useSiteQuery(
    ['site-comparison'],
    (signal) => client.siteComparison(signal),
    true,
    ({ comparison }) => comparison?.state === 'running',
  )
  const command = useCommand()
  const running = query.data?.comparison?.state === 'running'
  const reload = () => {
    query.refetch().catch(() => undefined)
  }
  return {
    query,
    reload,
    problem: command.problem,
    running,
    pending: command.pending || running,
    // Somebody who may start it, a crawler that is ready and somebody to compare with.
    possible: query.data?.mayRun === true && query.data.ready && query.data.sites.length > 1,
    start: () => command.run(client.compareSites, reload),
  }
}
export type SiteComparisonState = ReturnType<typeof useSiteComparison>

export function ComparedSites({
  state,
  rivals,
}: {
  state: SiteComparisonState
  // Opens the choice of competitors.
  rivals: ReactNode
}) {
  return (
    <ResultPanel query={state.query}>
      {(data) =>
        data.comparison ? (
          <Websites data={data} />
        ) : (
          <NothingYet data={data} state={state} rivals={rivals} />
        )
      }
    </ResultPanel>
  )
}

function NothingYet({
  data,
  state,
  rivals,
}: {
  data: SiteComparison
  state: SiteComparisonState
  rivals: ReactNode
}) {
  const { t } = usePage()
  const lock = useLocked(!data.mayRun)
  const alone = data.sites.length < 2
  return (
    <CardEmpty
      text={t(alone ? 'pgcNoRival' : 'pgcEmpty')}
      note={t(alone ? 'pgcNoRivalNote' : data.ready ? 'pgcEmptyNote' : 'pgcOffline')}
      action={
        lock.ask ??
        (alone ? (
          rivals
        ) : (
          <Button
            icon={state.pending ? 'loading' : 'compare'}
            disabled={state.pending || !state.possible}
            onClick={state.start}
          >
            {t('pgcStart')}
          </Button>
        ))
      }
    />
  )
}

function Websites({ data }: { data: SiteComparison }) {
  const { t } = usePage()
  const [sort, setSort] = useState({ column: 'response', descending: false })
  const [open, setOpen] = useState<string>()
  const rows = data.sites.map((site, i): ComparedRow => ({
    ...site,
    side: sideOf({ ...site, label: null }, i),
  }))
  const order = (row: ComparedRow) =>
    sort.column === 'name'
      ? row.host
      : !row.read
        ? null
        : sort.column === 'clean'
          ? row.pages.good / row.read
          : row.measures.response.value
  const sorted = rows.toSorted((a, b) => {
    const [x, y] = [order(a), order(b)]
    if (x === y) return 0
    if (x === null || y === null) return x === null ? 1 : -1
    return x < y === sort.descending ? 1 : -1
  })
  const columns: Column<ComparedRow>[] = [
    {
      ...{ id: 'name', title: t('csWebsite'), mobile: true, sort: () => 0 },
      display: ({ host, side, total }) => (
        <div className="rv-name">
          <Button variant="link" title={t('pgcShow')} disabled={!total} onClick={() => setOpen(host)}>
            <DomainName side={side} />
          </Button>
        </div>
      ),
    },
    {
      ...{ id: 'response', title: t('pgcAnswer'), mobile: true, sort: () => 0 },
      display: ({ measures }) => <ResponseScale value={measures.response.value} />,
    },
    {
      ...{ id: 'clean', title: t('pgcClean'), mobile: true, sort: () => 0 },
      display: (row) =>
        row.done < row.total ? (
          <SpeedState>{t('pgcProgress', { done: row.done, total: row.total })}</SpeedState>
        ) : row.read ? (
          <CleanShare site={row} />
        ) : (
          <SpeedState>{t(row.total ? unreadLabel(row.reason) : 'pgcNotYet')}</SpeedState>
        ),
    },
  ]
  return (
    <>
      <DataTable
        caption={t('pgcTitle')}
        rows={sorted}
        columns={columns}
        identify={({ host }) => host}
        marked={({ own }) => own}
        pick={({ host, total }) => total > 0 && setOpen(host)}
        empty={null}
        serverSort={{ ...sort, change: (column, descending) => setSort({ column, descending }) }}
      />
      {open && <ComparisonWindow rows={rows} first={open} close={() => setOpen(undefined)} />}
    </>
  )
}

export function CompareAgain({ state }: { state: SiteComparisonState }) {
  const { t } = usePage()
  const text = t(state.pending ? 'pgcReading' : 'pgcAgain')
  return (
    <Button
      variant="ghost"
      icon={state.pending ? 'loading' : 'refresh'}
      className="icon-only"
      disabled={state.pending || !state.possible}
      aria-label={text}
      title={text}
      onClick={state.start}
    />
  )
}
