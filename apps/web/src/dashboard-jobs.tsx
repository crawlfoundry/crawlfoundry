import { useState } from 'react'
import { Button, Dialog, Icon } from '@crawlfoundry/ui'
import { elapsed, usePage } from './context.ts'
import type { State } from './dashboard-data.ts'
import { services, serviceLabel, type Service, type SampleJob } from './dashboard-examples.ts'
import type { Order } from '@crawlfoundry/contracts/orders'
import { OrderCost } from './order-details.tsx'
import { JobTag } from './dashboard-metrics.tsx'
import { icons } from './dashboard-registry.tsx'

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
  order?: Order
  openRun?: (() => void) | undefined
  step?: [number, number] | undefined
  open: () => void
}
export function JobRows({ rows }: { rows: Job[] }) {
  const { t, locale } = usePage()
  const live = !!rows[0]?.order
  const cls = live ? 'db-job db-order' : 'db-job'
  return (
    <>
      <div className={cls + ' db-labels'}>
        <span>{t('job')}</span>
        <span>{t('site')}</span>
        <span>{t('status')}</span>
        {live && <span>{t('odCosts')}</span>}
        <span>{t(live ? 'odCreated' : 'dbJobTime')}</span>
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
