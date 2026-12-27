import { useEffect, useRef, useState } from 'react'
import { Button, Icon, type SymbolName } from '@crawlfoundry/ui'
import type { DiscoveryOrder } from '@crawlfoundry/contracts/keyword-discovery'
import { usePage } from './context.ts'
import { MarketLink } from './provider-link.tsx'
import { active, orderStatus } from './keyword-discovery-result.ts'

// Purchases this browser tab started and the person has not closed yet. A reload
// still shows how each one ended.
function useTracked(scope: string) {
  const key = 'kd-purchases:' + scope
  const read = (): string[] => {
    try {
      const value: unknown = JSON.parse(sessionStorage.getItem(key) ?? '[]')
      return Array.isArray(value) ? value.filter((id) => typeof id === 'string') : []
    } catch {
      return []
    }
  }
  const [ids, setIds] = useState(read)
  useEffect(() => setIds(read()), [key])
  function store(next: string[]) {
    setIds(next)
    try {
      if (next.length) sessionStorage.setItem(key, JSON.stringify(next))
      else sessionStorage.removeItem(key)
    } catch {
      // Without storage the purchase is shown until the next reload.
    }
  }
  return {
    ids,
    add: (id: string) => store([...read().filter((x) => x !== id), id].slice(-20)),
    drop: (id: string) => store(read().filter((x) => x !== id)),
  }
}

// The purchases to show: everything still running in this research and what this
// tab bought until it is closed. ended reports each order once when it finishes.
type Watched = Pick<DiscoveryOrder, 'id' | 'state'>
export function usePurchaseStatus<Order extends Watched>(
  scope: string,
  orders: readonly Order[],
  ended: () => void,
) {
  const tracked = useTracked(scope)
  const [hidden, setHidden] = useState<string[]>([])
  const before = useRef<{ scope: string; ids: Set<string> }>({ scope, ids: new Set() })
  const open: string[] = orders.filter(active).map((order) => order.id)
  useEffect(() => {
    const last = before.current
    before.current = { scope, ids: new Set(open) }
    if (last.scope !== scope) return
    const done = [...last.ids].filter((id) => !open.includes(id))
    if (!done.length) return
    // A closed line comes back with the result of the purchase.
    setHidden((ids) => ids.filter((id) => !done.includes(id)))
    ended()
  }, [scope, open.join()])
  return {
    running: open.length > 0,
    shown: orders
      .filter((order) => (active(order) || tracked.ids.includes(order.id)) && !hidden.includes(order.id))
      .slice(0, 3),
    track: tracked.add,
    close: (order: Order) => {
      if (active(order)) {
        tracked.add(order.id)
        setHidden((ids) => [...ids, order.id])
      } else tracked.drop(order.id)
    },
  }
}

const looks = {
  completed: ['done', 'teal'],
  partial: ['warning', 'amber'],
  unresolved: ['warning', 'amber'],
  failed: ['error', 'red'],
} as const satisfies Partial<Record<DiscoveryOrder['state'], readonly [SymbolName, string]>>

// One purchase from the click to its end. It stays until the person closes it.
export function PurchaseLine({
  order,
  silent,
  receipt,
  results,
  close,
}: {
  order: DiscoveryOrder
  // Bought without the dialog, so the line says so.
  silent: boolean
  receipt: () => void
  // Absent when the purchase added no rows to the table.
  results: (() => void) | undefined
  close: () => void
}) {
  const { t, locale } = usePage()
  const { title, details, note } = orderStatus(order, { t, locale })
  const [icon, tone] = active(order)
    ? (['loading', 'blue'] as const)
    : (looks[order.state as keyof typeof looks] ?? (['info', 'neutral'] as const))
  const { done, total } = order.progress ?? { done: 0, total: 0 }
  return (
    <div className="kd-status" data-state={order.state}>
      <span className={'tile ' + tone}>
        <Icon name={icon} />
      </span>
      <div>
        <strong>{title}</strong>
        <span className="sub">
          {[...(silent && active(order) ? [t('kdQuiet')] : []), ...details].join(' · ')}
        </span>
        {active(order) && total > 1 && (
          <progress value={done} max={total} aria-label={t('kdRunsSteps', { done, total })} />
        )}
        {note && <span className="sub">{note}</span>}
        <div className="kd-status-links">
          {note && <MarketLink issue={order} />}
          {results && (
            <Button variant="link" onClick={results}>
              {t('kdShowNew')}
            </Button>
          )}
          <Button variant="link" onClick={receipt}>
            {t('kdReceipt')}
          </Button>
        </div>
      </div>
      <Button
        variant="ghost"
        icon="close"
        className="icon-only"
        aria-label={t('close')}
        onClick={close}
      />
    </div>
  )
}
