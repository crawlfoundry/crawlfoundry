import type { GoogleReport, SavedPeriod, SearchResult } from '@crawlfoundry/contracts/monitoring'
import { Button } from '@crawlfoundry/ui'
import { comparableClicks } from './content-data.ts'
import { usePage } from './context.ts'
import { LoadProblem, useCommand, useExpired } from './evidence.tsx'
import { selectedSpan } from './period.ts'

export function useSearchWorkExpired(snapshotAt: number | null | undefined) {
  return useExpired(snapshotAt ? snapshotAt + 86400000 : Infinity)
}

export function CreateSearchWork({
  report,
  row,
  group,
  saved,
}: {
  report: GoogleReport | null
  row: SearchResult | null | undefined
  group: 'page' | 'queryPage'
  saved: SavedPeriod | undefined
}) {
  const { site, client, search, t, openSite } = usePage()
  const command = useCommand()
  const source = site.indicators?.search
  const key = source?.history?.key
  const snapshotAt = source?.fetchedAt
  const expired = useSearchWorkExpired(snapshotAt)
  const span = selectedSpan(search.zeit) ?? 30
  if (
    !site.canStart ||
    !key ||
    !snapshotAt ||
    expired ||
    source.stale ||
    source.history?.previousAccount ||
    !report ||
    !row?.previous ||
    !comparableClicks(report) ||
    source.current?.period.to !== report.current.period.to ||
    (saved
      ? saved.span !== span || saved.at < snapshotAt
      : source.current.period.from !== report.current.period.from) ||
    report.unavailable?.includes(group) ||
    report.limited?.includes(group) ||
    (report.partial && report.totals !== 'direct') ||
    !(
      row.clicks < row.previous.clicks ||
      (row.position !== null && row.previous.position !== null && row.position > row.previous.position)
    )
  )
    return null
  const index =
    group === 'page'
      ? report.groups.page?.indexOf(row)
      : report.queryPages?.findIndex((pair) => pair === row)
  if (index === undefined || index < 0) return null
  const selection = { group, index, snapshotAt, ...(saved ? { saved } : {}) }
  return (
    <>
      <Button
        icon="list"
        onClick={() =>
          command.run(
            () => client.createSearchWork({ key, span, period: report.current.period, selection }),
            (task) => {
              if (task.workspaceId === site.workspaceId)
                openSite(site, '/action', { task: task.packageId })
            },
          )
        }
        disabled={command.busy}
      >
        {t('acSearchAdd')}
      </Button>
      {command.error !== undefined && (
        <LoadProblem error={command.error} {...(command.retryable ? { retry: command.retry } : {})} />
      )}
    </>
  )
}
