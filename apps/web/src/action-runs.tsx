import { OperationState, jobsPerPage, type Operation, type JobPage } from '@crawlfoundry/contracts/audit'
import type { ActionPackage } from '@crawlfoundry/contracts/evidence'
import { Badge, Button, DataTable, Notice, Panel } from '@crawlfoundry/ui'
import { api, RequestError } from './api.ts'
import { jobCount, displayDate, statusTone, usePage } from './context.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { WorkState } from './evidence.tsx'

export function useOpenRun() {
  const { site, openSite, search } = usePage()
  return (run: Operation) =>
    openSite(site, '/lauf', {
      job: run.operationId,
      action: search.action,
      position: search.position,
      status: search.status,
      from: 'action',
    })
}

export function Runs({ tasks }: { tasks: ActionPackage[] }) {
  const { t, site, search, openSite, data, locale } = usePage()
  const openRun = useOpenRun()
  const status = OperationState.safeParse(search.status).data
  const filter = (status?: OperationState, position?: string) =>
    openSite(site, '/action', { action: 'laeufe', status, position })
  const count = (state?: OperationState) => jobCount(site, (s) => !state || state === s)
  const paged =
    !!data.view && (!!site.counts || site.operations.length > jobsPerPage || !!search.position)
  const query = useSiteQuery(
    ['action-runs', data.view, status, search.position],
    async (signal) => {
      if (!data.view) throw new RequestError('not_found')
      const result = await api.jobs(
        data.identity.session,
        {
          view: data.view,
          workspaceId: site.workspaceId,
          history: true,
          status,
          cursor: search.position,
        },
        signal,
      )
      if (result.rows.some((r) => r.workspaceId !== site.workspaceId || (status && r.status !== status)))
        throw new RequestError('proxy')
      return result
    },
    paged,
  )
  function table({ rows, previous, next }: Pick<JobPage, 'rows' | 'previous' | 'next'>) {
    return (
      <>
        <DataTable
          caption={t('acRuns')}
          rows={rows}
          identify={(r) => r.operationId}
          columns={[
            {
              id: 'run',
              title: t('run'),
              mobile: true,
              display: (r) => (
                <Button className="site-link" variant="link" onClick={() => openRun(r)}>
                  <span className="cell-label">
                    <strong>{t(r.packageId ? 'after' : 'audit')}</strong>
                    <span className="sub">{displayDate(r.createdAt, locale)}</span>
                  </span>
                </Button>
              ),
            },
            {
              id: 'status',
              title: t('status'),
              mobile: true,
              display: (r) => <Badge tone={statusTone[r.status]}>{t(r.status)}</Badge>,
            },
            {
              id: 'package',
              title: t('singlePackage'),
              display: (r) => {
                const task = tasks.find((task) => task.packageId === r.packageId)
                return task ? (
                  <Button
                    variant="link"
                    onClick={() =>
                      openSite(site, '/action', {
                        action: 'laeufe',
                        task: task.packageId,
                        status,
                        position: search.position,
                      })
                    }
                  >
                    {task.kind !== 'search' &&
                    task.state !== 'expired' &&
                    task.after?.state === 'retained' &&
                    task.after.auditId === r.auditId ? (
                      <WorkState state={task.state} />
                    ) : (
                      t('acOpenPackage')
                    )}
                  </Button>
                ) : (
                  '–'
                )
              },
            },
            {
              id: 'open',
              title: t('results'),
              display: (r) => (
                <Button variant="link" onClick={() => openRun(r)}>
                  {t('openRun')}
                </Button>
              ),
            },
          ]}
          empty={
            <Notice
              icon="jobs"
              title={t(status ? 'acNoRun' : 'emptyJobs')}
              action={status ? <Button onClick={() => filter()}>{t('acShowRuns')}</Button> : null}
            />
          }
        />
        {(previous || next || search.position) && (
          <div className="toolbar">
            <Button variant="link" disabled={!search.position} onClick={() => filter(status)}>
              {t('firstPage')}
            </Button>
            <div className="actions">
              <Button
                icon="left"
                disabled={!previous}
                onClick={() => filter(status, previous ?? undefined)}
              >
                {t('back')}
              </Button>
              <Button disabled={!next} onClick={() => filter(status, next ?? undefined)}>
                {t('next')}
              </Button>
            </div>
          </div>
        )}
      </>
    )
  }
  return (
    <Panel className="ac-runs">
      <div className="feature-pad feature-row" role="group" aria-label={t('acRunFilter')}>
        {[undefined, ...OperationState.options.filter((s) => count(s) > 0 || s === status)].map(
          (value) => (
            <Button
              key={value ?? 'all'}
              active={value === status}
              aria-pressed={value === status}
              onClick={() => filter(value)}
            >
              {t(value ?? 'acAll')} <span>{count(value)}</span>
            </Button>
          ),
        )}
      </div>
      {paged ? (
        <ResultPanel query={query}>{table}</ResultPanel>
      ) : (
        table({
          rows: site.operations.filter(
            (r) => r.workspaceId === site.workspaceId && (!status || r.status === status),
          ),
          previous: null,
          next: null,
        })
      )}
      {paged && query.isError && search.position && (
        <div className="feature-pad">
          <Button onClick={() => filter(status)}>{t('firstPage')}</Button>
        </div>
      )}
    </Panel>
  )
}
