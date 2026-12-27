import { useState } from 'react'
import { Button, Dialog } from '@crawlfoundry/ui'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import type { BundleOrder } from '@crawlfoundry/contracts/orders'
import { displayDate, usePage } from './context.ts'
import { MarketLink } from './provider-link.tsx'
import { useFailureLabel } from './failure-reasons.ts'
import { BuyReports, useAttention } from './order-attention.tsx'
import {
  OrderCost,
  OrderDetails,
  orderHint,
  orderStatusLabel,
  orderTitle,
  type SingleOrder,
} from './order-details.tsx'

// Everything one click ordered: how much arrived, why the rest did not, what it
// cost, and one button that orders only what is still missing.
export function BundleDetails({
  order,
  site,
  close,
}: {
  order: BundleOrder
  site: WorkspaceOverview
  close: () => void
}) {
  const { t, locale } = usePage()
  const failure = useFailureLabel()
  const [selected, choose] = useState<SingleOrder>()
  const { report } = useAttention({ workspaceId: order.workspaceId })
  const { domain, delivered, ordered, parts } = order.detail
  const reports = (report?.groups ?? []).flatMap((group) =>
    group.reports.filter((item) => item.bundle?.id === order.operationId),
  )
  const open = reports.filter((item) => item.state === 'open').length
  if (selected)
    return (
      <OrderDetails
        order={selected}
        site={site}
        close={() => choose(undefined)}
        openAudit={() => choose(undefined)}
      />
    )
  const reasons = Map.groupBy(
    parts.filter((part) => part.status !== 'completed'),
    (part) => orderHint(part, failure),
  )
  return (
    <Dialog
      dismissible
      title={domain ? orderTitle(order, t) + ' · ' + domain : orderTitle(order, t)}
      close={close}
      closeLabel={t('close')}
    >
      <div className="stack">
        <div className="feature-row split">
          <strong>{t('odBundleDone', { done: delivered, total: ordered })}</strong>
          <OrderCost order={order} />
        </div>
        {[...reasons].map(
          ([reason, items]) =>
            reason && (
              <p key={reason}>
                {t(reason)} <MarketLink issue={items.find((item) => item.detail.supplier)?.detail} />
              </p>
            ),
        )}
        <dl className="confirmation">
          {parts.map((part) => (
            <div key={part.operationId}>
              <dt>
                <Button variant="link" onClick={() => choose(part)}>
                  {[
                    orderTitle(part, t),
                    !domain && part.detail.domain,
                    part.detail.report?.rival && t('mrGapFor', { rival: part.detail.report.rival }),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Button>
              </dt>
              <dd>{t(orderStatusLabel(part.status))}</dd>
            </div>
          ))}
        </dl>
        <p className="sub">
          {t('odCreated')} {displayDate(order.createdAt, locale)}
        </p>
        {/* Stays while the ordered parts run, so it can close the dialog itself. */}
        {reports.length > 0 && <BuyReports group={{ open, reports }} close={close} />}
      </div>
    </Dialog>
  )
}
