import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  JobQuery,
  jobsPerPage,
  type WorkspaceOverview,
  type Operation,
} from '@crawlfoundry/contracts/audit'
import { Button, Notice, Loading } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { keepRows } from './feature-state.tsx'
import { api, errorLabel, RequestError } from './api.ts'

type Row = Operation & { site: WorkspaceOverview }

export function useJobList(active: boolean) {
  const { data, site, search, generation, feed, t, path, go } = usePage()
  const query = JobQuery.safeParse({
    view: data.view,
    history: true,
    workspaceId: site.workspaceId,
    cursor: search.position,
  })
  const paged =
    active && !!data.view && (!!site.counts || site.operations.length > jobsPerPage || !!search.position)
  const queryKey = ['jobs', generation, query.data]
  const request = useQuery({
    queryKey,
    placeholderData: keepRows(queryKey),
    enabled: paged && query.success,
    queryFn: ({ signal }) =>
      query.success ? api.jobs(data.identity.session, query.data, signal) : null,
    retry: false,
    gcTime: 0,
  })
  const conflict = request.error instanceof RequestError && request.error.code === 'conflict'
  useEffect(() => {
    if (!active || !conflict) return
    if (search.position) go(path, { ...search, position: undefined }, true)
    feed.refresh()
  }, [active, conflict, feed, search.position])
  const result = request.data
  const rows: Row[] = active
    ? (paged ? (result?.rows ?? []) : site.operations).map((job) => ({ ...job, site }))
    : []
  return {
    rows,
    paged,
    total: paged ? result?.total : rows.length,
    // Rows still on their way have no next ones yet, the shown ones already led here.
    next: request.isPlaceholderData ? undefined : result?.next,
    previous: request.isPlaceholderData ? undefined : result?.previous,
    status:
      paged && (!query.success || request.isError) ? (
        <Notice
          tone="red"
          title={t(!query.success ? 'notAvailable' : errorLabel(request.error))}
          action={
            <Button
              onClick={() => {
                if (!query.success) feed.restart()
                else request.refetch().catch(() => undefined)
              }}
            >
              {t('retry')}
            </Button>
          }
        />
      ) : paged && !result ? (
        <Loading label={t('loading')} />
      ) : null,
  }
}
export function JobNavigation({
  list,
}: {
  list: Pick<ReturnType<typeof useJobList>, 'previous' | 'next'>
}) {
  const { t, search, go, path } = usePage()
  if (!list.next && !list.previous && !search.position) return null
  const show = (position?: string | null) => go(path, { ...search, position: position ?? undefined })
  return (
    <div className="toolbar">
      <Button variant="link" disabled={!search.position} onClick={() => show()}>
        {t('firstPage')}
      </Button>
      <div className="actions">
        <Button icon="left" disabled={!list.previous} onClick={() => show(list.previous)}>
          {t('back')}
        </Button>
        <Button disabled={!list.next} onClick={() => show(list.next)}>
          {t('next')}
        </Button>
      </div>
    </div>
  )
}
