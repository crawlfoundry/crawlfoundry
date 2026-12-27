import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, Icon, type SymbolName } from '@crawlfoundry/ui'
import {
  evaluationRunning,
  type EvaluationKind,
  type EvaluationOrder,
  type EvaluationTrash,
} from '@crawlfoundry/contracts/evaluations'
import { usePage } from './context.ts'
import { MarketLink } from './provider-link.tsx'
import { useEvaluations } from './evaluations-api.ts'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import { chargeOf } from './keyword-discovery-result.ts'
import { usePurchaseStatus } from './keyword-discovery-progress.tsx'
import { useOrderUpdates } from './keyword-orders.tsx'
import type { Label } from './messages.ts'
import { CancelOrder } from './order-cancel.tsx'
import { euro } from './order-money.tsx'

// The purchases of one view: what runs, and how the ones of this tab ended. ended loads the view
// again as soon as one of them delivered.
export function useEvaluationOrders(kinds: readonly EvaluationKind[], ended: () => void) {
  const { site } = usePage()
  const api = useEvaluations()
  const query = useSiteQuery(['evaluation-orders'], (signal) => api.orders(signal), site.canStart)
  const orders = (query.data?.orders ?? []).filter(({ kind }) => kinds.includes(kind))
  const { refetch } = query
  const check = () => {
    refetch({ cancelRefetch: false }).catch(() => undefined)
  }
  const status = usePurchaseStatus(site.workspaceId + ':' + kinds.join(), orders, ended)
  useOrderUpdates(status.running, check)
  return {
    running: orders.filter(evaluationRunning),
    shown: status.shown,
    close: status.close,
    check,
    bought: (id: string) => {
      status.track(id)
      check()
    },
  }
}
export type Watch = ReturnType<typeof useEvaluationOrders>

const titles = {
  quoted: 'evRuns',
  queued: 'evRuns',
  running: 'evRuns',
  completed: 'evDone',
  partial: 'evPartly',
  failed: 'evFailed',
  unresolved: 'evUnresolved',
  expired: 'evExpired',
  cancelled: 'evCancelled',
} as const satisfies Record<EvaluationOrder['state'], Label>
const looks = {
  completed: ['done', 'teal'],
  partial: ['warning', 'amber'],
  unresolved: ['warning', 'amber'],
  failed: ['error', 'red'],
} as const satisfies Partial<Record<EvaluationOrder['state'], readonly [SymbolName, string]>>
// One window can buy both of these, and their orders run side by side.
const names: Partial<Record<EvaluationKind, Label>> = {
  'local.profiles': 'lpProfiles',
  'local.reviews': 'lpReviews',
}
function noteOf({ state, issue, reason }: EvaluationOrder): Label | undefined {
  if (state === 'unresolved') return 'kdReasonUnresolved'
  if (state !== 'partial' && state !== 'failed') return undefined
  if (reason === 'balance') return 'dvReasonBalance'
  if (reason === 'refused') return 'dvReasonAccount'
  return issue === 'unavailable' ? 'kdReasonUnavailable' : 'kdReasonBusy'
}

function OrderLine({ order, watch }: { order: EvaluationOrder; watch: Watch }) {
  const { t, locale } = usePage()
  const api = useEvaluations()
  const runs = evaluationRunning(order)
  const [icon, tone] = runs
    ? (['loading', 'blue'] as const)
    : (looks[order.state as keyof typeof looks] ?? (['info', 'neutral'] as const))
  const note = noteOf(order)
  const name = names[order.kind]
  const more = order.asked > 1 ? ' +' + (order.asked - 1).toLocaleString(locale) : ''
  const details = runs
    ? [t('evAtMost', { price: euro(order.maximumCents, locale) })]
    : chargeOf(order, { t, locale })
  return (
    <div className="kd-status" data-state={order.state}>
      <span className={'tile ' + tone}>
        <Icon name={icon} />
      </span>
      <div>
        <strong>{t(titles[order.state])}</strong>
        <span className="sub">
          {name && t(name) + ' · '}
          {order.subject && (
            <>
              <bdi>{order.subject}</bdi>
              {more} ·{' '}
            </>
          )}
          {details.join(' · ')}
        </span>
        {(runs || note) && (
          <span className="sub">
            {t(runs ? 'evRunsHint' : note!)} <MarketLink issue={order} />
          </span>
        )}
        {runs && (
          <CancelOrder
            allowed={order.canCancel}
            cancel={() => api.cancel(order.id)}
            done={watch.check}
          />
        )}
      </div>
      <Button
        variant="ghost"
        icon="close"
        className="icon-only"
        aria-label={t('close')}
        onClick={() => watch.close(order)}
      />
    </div>
  )
}

// Floats above the page, so nothing moves when a purchase starts or ends.
export function OrderLines({ watch, children }: { watch: Watch; children?: ReactNode }) {
  if (!watch.shown.length && !children) return null
  return (
    <div className="kd-toasts" role="status">
      {watch.shown.map((order) => (
        <OrderLine key={order.id} order={order} watch={watch} />
      ))}
      {children}
    </div>
  )
}

// Into the trash and back again. changed loads the view once more.
export function useEvaluationTrash(changed: () => void) {
  const { t } = usePage()
  const api = useEvaluations()
  const command = useCommand('evaluation-trash')
  const [gone, setGone] = useState<string[]>()
  const reload = useRef(changed)
  reload.current = changed
  useEffect(() => {
    if (!gone) return
    const timer = window.setTimeout(() => setGone(undefined), 12000)
    return () => window.clearTimeout(timer)
  }, [gone])
  const line = (gone || command.problem) && (
    <div className="kd-toast">
      {command.problem ?? (
        <>
          <Icon name="done" />
          <span>{t('evTrashed', { count: gone?.length ?? 0 })}</span>
          <Button
            variant="link"
            disabled={command.pending}
            onClick={() =>
              command.run(
                () => api.restore(gone ?? []),
                () => {
                  setGone(undefined)
                  reload.current()
                },
              )
            }
          >
            {t('evUndo')}
          </Button>
          <Button
            variant="ghost"
            icon="close"
            className="icon-only"
            aria-label={t('close')}
            onClick={() => setGone(undefined)}
          />
        </>
      )}
    </div>
  )
  return {
    line,
    pending: command.pending,
    remove: (wish: EvaluationTrash, done: () => void) =>
      command.run(
        () => api.trash(wish),
        ({ ids }) => {
          setGone(ids)
          done()
          reload.current()
        },
      ),
  }
}
