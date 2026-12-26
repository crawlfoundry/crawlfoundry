import { useState } from 'react'
import { Button } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { useOrderUpdates, type OrderAccess } from './keyword-orders.tsx'
import { activeOrder, HistoryDialog, orderStates } from './keyword-orders-history.tsx'

// Data purchases as one icon in the page head: a coloured dot marks the state
// of the newest or open purchase, the name and the dialog say which.
export function OrderStatus({ status }: { status: OrderAccess }) {
  const { t } = usePage()
  const { data, check, busy } = status
  const [open, show] = useState(false)
  const { supplied } = status
  const pending = data?.orders.find(activeOrder) ?? supplied.find(activeOrder)
  const visible =
    data && (data.orders.length > 0 || supplied.length > 0 || (data.enabled && data.canOrder))
  useOrderUpdates(!!visible && (!!pending || open), check)
  if (!visible) return null
  const latest =
    data.orders.find((order) => order.state === 'unresolved' || order.state === 'acceptance_unknown') ??
    pending ??
    data.orders[0] ??
    supplied[0]
  const [name, tone] = latest ? orderStates[latest.state] : [undefined, undefined]
  const label = name ? t('koHistory') + ' · ' + t(name) : t('koHistory')
  return (
    <>
      <Button
        icon="history"
        className={'icon-only kl-orders' + (tone ? ' tone-' + tone : '')}
        title={label}
        onClick={() => {
          show(true)
          check()
        }}
      >
        <span className="sr">{t('koHistory')}</span>
        {name && <span className="sr"> · {t(name)}</span>}
        {tone && <i className="kl-orders-dot" aria-hidden="true" />}
      </Button>
      {open && (
        <HistoryDialog
          orders={data.orders}
          supplied={supplied}
          busy={busy}
          close={() => show(false)}
          check={check}
        />
      )}
    </>
  )
}
