import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Button, Check, Dialog, Icon, Table } from '@crawlfoundry/ui'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import { workspaceApi } from './api.ts'
import { elapsed, usePage } from './context.ts'
import type { State } from './dashboard-data.ts'
import { services, serviceLabel, type Service, type SampleJob } from './dashboard-examples.ts'
import type { Order } from '@crawlfoundry/contracts/orders'
import { OrderCost } from './order-details.tsx'
import { JobTag } from './dashboard-metrics.tsx'
import { icons } from './dashboard-registry.tsx'
import { JobScheduleCell } from './automation-job-backref.tsx'

type Job = {
  id: string
  title: string
  label?: string
  description: string
  service: Service
  domain: string
  organization: string
  when: string
  state: State
  site?: WorkspaceOverview
  scheduleLink?: { scheduleId: string; scheduleName: string; toolKind: string }
  order?: Order
  openRun?: (() => void) | undefined
  step?: [number, number] | undefined
  open: () => void
}
export function JobRows({ rows }: { rows: Job[] }) {
  const { t, locale, data } = usePage()
  const qc = useQueryClient()
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set())
  const live = !!rows[0]?.order
  const allChecked = rows.length > 0 && rows.every((r) => checkedIds.has(r.id))

  if (live) {
    const selectedRows = rows.filter((r) => checkedIds.has(r.id))
    const cancelableAudits = selectedRows.filter(
      (r) =>
        r.order?.kind === 'audit' && (r.state === 'running' || r.state === 'queued') && r.site?.canStart,
    )
    const toggleAll = () => {
      if (allChecked) setCheckedIds(new Set())
      else setCheckedIds(new Set(rows.map((r) => r.id)))
    }
    const toggleOne = (id: string) => {
      setCheckedIds((prev) => {
        const next = new Set(prev)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      })
    }
    const cancelSelected = async () => {
      for (const r of cancelableAudits) {
        if (!r.order || !r.site) continue
        await workspaceApi(data.identity.session, r.site)
          .cancelAudit(r.order.operationId)
          .catch(() => undefined)
      }
      setCheckedIds(new Set())
      await qc.invalidateQueries({ queryKey: ['orders'] })
    }

    return (
      <>
        <div className="auto-table-wrap">
          <Table caption={t('jobs')}>
            <thead>
              <tr>
                <th className="auto-col-select">
                  <Check
                    label={t('autoSelectAll')}
                    hiddenLabel
                    checked={allChecked}
                    change={toggleAll}
                  />
                </th>
                <th>{t('job')}</th>
                <th>{t('site')}</th>
                <th>{t('autoSchedule')}</th>
                <th>{t('status')}</th>
                <th>{t('odCosts')}</th>
                <th>{t('odCreated')}</th>
                <th className="auto-col-actions">{t('autoColActions')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="auto-row">
                  <td>
                    <Check
                      label={row.title}
                      hiddenLabel
                      checked={checkedIds.has(row.id)}
                      change={() => toggleOne(row.id)}
                    />
                  </td>
                  <td>
                    <Button variant="link" className="db-job-name" onClick={row.open}>
                      <span
                        className="db-icon"
                        data-db-tone={
                          ['sea', 'iris', 'amber', 'sky', 'hot', 'sea'][services.indexOf(row.service)]
                        }
                      >
                        <Icon name={icons[row.service]} />
                      </span>
                      <span>
                        <b>{row.title}</b>
                        <small>{row.description}</small>
                      </span>
                    </Button>
                  </td>
                  <td>
                    <div className="auto-stack-sm">
                      <b>{row.domain}</b>
                      <small className="sub">{row.organization}</small>
                    </div>
                  </td>
                  <td>
                    {row.order && (
                      <JobScheduleCell
                        origin={row.order.origin}
                        {...(row.scheduleLink ? { link: row.scheduleLink } : {})}
                        {...(row.site ? { site: row.site } : {})}
                      />
                    )}
                  </td>
                  <td>
                    <JobTag state={row.state} />
                  </td>
                  <td>{row.order && <OrderCost order={row.order} />}</td>
                  <td>
                    <div className="auto-stack-sm">
                      <span>{row.when}</span>
                      {row.order && row.order.detail.finishedAt !== null && (
                        <small className="sub">
                          {t('odElapsed', {
                            time: elapsed(row.order.createdAt, row.order.detail.finishedAt, locale),
                          })}
                        </small>
                      )}
                    </div>
                  </td>
                  <td className="auto-col-actions">
                    <div className="auto-row-icons">
                      <Button
                        variant="ghost"
                        icon="eye"
                        aria-label={t('odReceipt')}
                        title={t('odReceipt')}
                        onClick={row.open}
                      />
                      {row.openRun && (
                        <Button
                          variant="ghost"
                          icon="external"
                          aria-label={t('openRun')}
                          title={t('openRun')}
                          onClick={row.openRun}
                        />
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
          {checkedIds.size > 0 && (
            <div className="auto-bulk-bar">
              <strong>{t('autoSelectedCount', { count: checkedIds.size })}</strong>
              <div className="actions">
                {selectedRows[0] && (
                  <Button variant="ghost" icon="eye" onClick={selectedRows[0].open}>
                    {t('odReceipt')}
                  </Button>
                )}
                {cancelableAudits.length > 0 && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      cancelSelected().catch(() => undefined)
                    }}
                  >
                    {t('autoCancelSelected')}
                  </Button>
                )}
                <Button variant="link" onClick={() => setCheckedIds(new Set())}>
                  {t('autoClearSelection')}
                </Button>
              </div>
            </div>
          )}
        </div>
      </>
    )
  }

  const cls = 'db-job'
  return (
    <>
      <div className={cls + ' db-labels'}>
        <span>{t('job')}</span>
        <span>{t('site')}</span>
        <span>{t('status')}</span>
        <span>{t('dbJobTime')}</span>
      </div>
      {rows.map((row) => (
        <div key={row.id} className={cls}>
          <Button variant="link" className="db-job-name" onClick={row.open}>
            <span
              className="db-icon"
              data-db-tone={['sea', 'iris', 'amber', 'sky', 'hot', 'sea'][services.indexOf(row.service)]}
            >
              <Icon name={icons[row.service]} />
            </span>
            <span>
              <b>{row.title}</b>
              <small>{row.description}</small>
              {row.label && (
                <span className="db-order-context">
                  {' '}
                  · {row.label} · {t('odReceipt')}
                </span>
              )}
            </span>
          </Button>
          <span className="db-where">
            <b>{row.domain}</b>
            <small>{row.organization}</small>
          </span>
          <JobTag state={row.state} />
          {row.order && (
            <span className="db-order-cost">
              <OrderCost order={row.order} />
            </span>
          )}
          <span className="db-time">
            {row.step ? (
              <>
                <progress value={row.step[0]} max={row.step[1]} aria-label={t('dbJobTime')} />
                {row.step.join('/')}
              </>
            ) : (
              <span>
                {row.when}
                {row.order && row.order.detail.finishedAt !== null && (
                  <small>
                    {t('odElapsed', {
                      time: elapsed(row.order.createdAt, row.order.detail.finishedAt, locale),
                    })}
                  </small>
                )}
              </span>
            )}
          </span>
          <Button
            className="db-more"
            variant="link"
            aria-label={t(row.order && !row.openRun ? 'odReceipt' : 'openRun')}
            icon="next"
            onClick={row.openRun ?? row.open}
          />
        </div>
      ))}
    </>
  )
}

export function SampleJobs({ jobs }: { jobs: SampleJob[] }) {
  const { t } = usePage()
  const [detail, show] = useState<SampleJob>()
  return (
    <>
      <JobRows
        rows={jobs.map((job) => ({
          id: job.site.id + job.title + job.state,
          title: t(job.title),
          state: job.state,
          service: job.service,
          description: t(job.agent) + ' · ' + t(serviceLabel(job.service)),
          domain: job.site.domain,
          organization: job.site.organization,
          step: job.step,
          when: job.when,
          open: () => show(job),
        }))}
      />
      {detail && (
        <Dialog title={t(detail.title)} closeLabel={t('close')} close={() => show(undefined)}>
          <div className="stack">
            <p>
              {t('dbExamples')} · {detail.site.organization} · {detail.site.domain}
            </p>
            <div className="actions">
              <JobTag state={detail.state} />
              {detail.when}
            </div>
            <h2>
              {t(detail.agent)} · {t(serviceLabel(detail.service))}
            </h2>
            {detail.step && (
              <span className="db-time">
                <progress value={detail.step[0]} max={detail.step[1]} aria-label={t('dbJobTime')} />
                {detail.step.join('/')}
              </span>
            )}
            {detail.title === 'dbWeekly' && detail.state === 'blocked' && <p>{t('dbBlockedCopy')}</p>}
          </div>
        </Dialog>
      )}
    </>
  )
}
