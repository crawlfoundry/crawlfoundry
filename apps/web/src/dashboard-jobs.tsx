import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Button, Check, Dialog, Icon, Table } from '@crawlfoundry/ui'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import { Paged } from './paged.tsx'
import { RequestError } from './api.ts'
import { stopRun } from './dashboard-api.ts'
import { LoadProblem, useCommand } from './evidence.tsx'
import { elapsed, usePage } from './context.ts'
import type { State } from './dashboard-data.ts'
import type { Service } from './dashboard-services.ts'
import type { Order } from '@crawlfoundry/contracts/orders'
import { OrderCost, orderTitle } from './order-details.tsx'
import { JobTag } from './dashboard-metrics.tsx'
import { icons, serviceViz } from './dashboard-registry.tsx'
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
function sentCount(order: Order) {
  const d = order.detail
  if ('sentAt' in d && d.sentAt === null) return 0
  return 'sent' in d ? d.sent : undefined
}

export function StopOrders({
  orders,
  close,
  done,
}: {
  orders: Order[]
  close: () => void
  done: (ids: Set<string>) => void
}) {
  const { data, t, feed, generation } = usePage()
  const qc = useQueryClient()
  const command = useCommand()
  const stop = async () => {
    const stopped = new Set<string>()
    try {
      for (const order of orders) {
        if (feed.getSnapshot().generation !== generation) throw new RequestError('conflict')
        const { operationId, workspaceId, organizationId } = order
        const place = workspaceId
          ? data.sites.find((s) => s.workspaceId === workspaceId)
          : data.directory?.organizations.find((o) => o.organizationId === organizationId)
        if (!place || place.organizationId !== organizationId) throw new RequestError('forbidden')
        const receipt = await stopRun(
          data.identity.session,
          place.accessRevision,
          operationId,
          workspaceId ? { workspaceId } : { organizationId: place.organizationId },
        )
        if (
          receipt.id !== operationId ||
          receipt.workspaceId !== workspaceId ||
          receipt.kind !== order.kind
        )
          throw new RequestError('proxy')
        stopped.add(operationId)
      }
    } finally {
      done(stopped)
      await qc.invalidateQueries({ queryKey: ['orders'] })
      await qc.invalidateQueries({ queryKey: ['website-states'] })
    }
  }
  return (
    <Dialog
      title={t('autoCancelSelected')}
      close={() => {
        if (!command.busy) close()
      }}
      closeLabel={t('close')}
      dismissible={!command.busy}
    >
      <p>{t('dbCancelHint')}</p>
      <Paged items={orders} most={10}>
        {(shown) => (
          <ul>
            {shown.map((order) => {
              const sent = sentCount(order)
              return (
                <li key={order.operationId}>
                  {orderTitle(order, t)} · {order.operationId.slice(0, 8)} ·{' '}
                  {sent == null ? t('dbSentUnknown') : t('dbSent', { count: sent })}
                </li>
              )
            })}
          </ul>
        )}
      </Paged>
      {!!command.error && <LoadProblem error={command.error} />}
      <div className="actions end">
        <Button disabled={command.busy} onClick={close}>
          {t('close')}
        </Button>
        {!command.error && (
          <Button disabled={command.busy} onClick={() => command.run(stop, close)}>
            {t('autoCancelSelected')}
          </Button>
        )}
      </div>
    </Dialog>
  )
}

export function JobRows({ rows }: { rows: Job[] }) {
  const { t, locale } = usePage()
  const [confirm, setConfirm] = useState<Order[]>()
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set())
  const live = !!rows[0]?.order
  const allChecked = rows.length > 0 && rows.every((r) => checkedIds.has(r.id))

  if (live) {
    const selectedRows = rows.filter((r) => checkedIds.has(r.id))
    const cancellable = selectedRows.flatMap((r) => (r.order?.cancellable ? [r.order] : []))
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
    return (
      <>
        {confirm && (
          <StopOrders
            orders={confirm}
            close={() => setConfirm(undefined)}
            done={(ids) =>
              setCheckedIds(
                new Set(
                  selectedRows
                    .filter((row) => row.order && !ids.has(row.order.operationId))
                    .map((row) => row.id),
                ),
              )
            }
          />
        )}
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
                      <span className="db-icon" data-viz={serviceViz[row.service]}>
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
          {selectedRows.length > 0 && (
            <div className="auto-bulk-bar">
              <strong>{t('autoSelectedCount', { count: selectedRows.length })}</strong>
              <div className="actions">
                {selectedRows[0] && (
                  <Button variant="ghost" icon="eye" onClick={selectedRows[0].open}>
                    {t('odReceipt')}
                  </Button>
                )}
                {cancellable.length > 0 && (
                  <Button variant="ghost" onClick={() => setConfirm(cancellable)}>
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
            <span className="db-icon" data-viz={serviceViz[row.service]}>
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
