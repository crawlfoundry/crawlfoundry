import type { KeywordOrder, Measurement, OrderState } from '@crawlfoundry/contracts/keyword-orders'
import { Badge, Button, Dialog, type Tone } from '@crawlfoundry/ui'
import { displayDate, usePage } from './context.ts'
import type { Label } from './messages.ts'
import { BudgetAmounts, euro, usd } from './order-money.tsx'

export const kinds = { metrics: 'koMetrics', serp: 'kwSerp', tracking: 'koTracking' } as const
export const channels = { cloud: 'koCloud', connect: 'koConnect', selfhost: 'koOwn' } as const
export const orderStates = {
  queued: ['koQueued', 'neutral'],
  running: ['koRunning', 'blue'],
  waiting: ['koWaiting', 'blue'],
  acceptance_unknown: ['koAcceptance', 'amber'],
  completed: ['koCompleted', 'teal'],
  partial: ['koPartial', 'amber'],
  blocked: ['koBlocked', 'amber'],
  failed: ['koFailed', 'red'],
  unresolved: ['koUnresolved', 'amber'],
} as const satisfies Record<OrderState, [Label, Tone]>
export function activeOrder(order: KeywordOrder) {
  return ['queued', 'running', 'waiting', 'acceptance_unknown'].includes(order.state)
}
export function OrderLabel({ kind, depth }: { kind: Measurement; depth: 10 | 100 | null }) {
  const { t } = usePage()
  return (
    <>
      {t(kinds[kind])}
      {depth && ' · ' + t('koDepth', { count: depth })}
    </>
  )
}
export function State({ order }: { order: KeywordOrder }) {
  const { t } = usePage()
  const [name, tone] = orderStates[order.state]
  return <Badge tone={tone}>{t(name)}</Badge>
}
export function OrderSummary({ order }: { order: KeywordOrder }) {
  const { t, locale } = usePage()
  const own = order.channel === 'selfhost'
  const followUp = {
    acceptance_unknown: 'koAwait',
    unresolved: 'koFollowUp',
    blocked: 'koBlockedHint',
    partial: 'koPartialHint',
    failed: 'koFollowUp',
    waiting: 'koAwait',
    completed: null,
    running: null,
    queued: null,
  } as const
  const hint = followUp[order.state]
  return (
    <article className="ko-summary">
      <div className="feature-row split">
        <strong>
          <OrderLabel kind={order.kind} depth={order.depth} />
        </strong>
        <State order={order} />
      </div>
      <div className="sub">
        {displayDate(order.createdAt, locale)} · {t(channels[order.channel])}
        {order.simulated && (
          <>
            {' '}
            · <Badge tone="amber">{t('koSimulated')}</Badge>
          </>
        )}
      </div>
      <div>
        {t('koCount', { count: order.requested })} · {t('koDelivered', { count: order.delivered })}
        {order.cached > 0 && ' · ' + t('koReuseCount', { count: order.cached })}
      </div>
      <div className="feature-row split">
        <span className="sub">
          {t(own ? 'koPlatformPrice' : 'koPrice')} · {euro(order.maximumCents, locale)}
        </span>
        <strong>
          {order.chargedCents === null
            ? t('koOpenAmount')
            : t(own ? 'odPlatform' : 'koBilled') + ' · ' + euro(order.chargedCents, locale)}
        </strong>
      </div>
      {own && (
        <dl className="confirmation">
          {order.externalUsd != null && (
            <>
              <dt>{t('odEstimate')}</dt>
              <dd>{usd(order.externalUsd, locale)}</dd>
            </>
          )}
          <dt>{t('odExternal')}</dt>
          <dd>
            {order.actualUsd == null
              ? t(activeOrder(order) ? 'koOpenAmount' : 'odNoAmount')
              : usd(order.actualUsd, locale)}
          </dd>
          {order.budget && (
            <BudgetAmounts
              budget={order.budget}
              missing={t(activeOrder(order) ? 'koOpenAmount' : 'odNoAmount')}
            />
          )}
        </dl>
      )}
      {own && order.actualUsd == null && <p className="sub">{t('koOwnBilling')}</p>}
      {order.finishedAt !== null && (
        <p className="sub">{t('koFinished', { date: displayDate(order.finishedAt, locale) })}</p>
      )}
      {hint && <p>{t(hint)}</p>}
      {order.nextCheckAt !== null && (
        <p className="sub">{t('koNext', { date: displayDate(order.nextCheckAt, locale) })}</p>
      )}
      {order.reducedUrls && <p className="sub">{t('koReduced')}</p>}
      <details open={order.state === 'unresolved' || order.state === 'failed'}>
        <summary>{t('koOrderId')}</summary>
        <code>{order.id}</code>
      </details>
    </article>
  )
}

export function HistoryDialog({
  orders,
  close,
  check,
  busy,
}: {
  orders: KeywordOrder[]
  close: () => void
  check: () => void
  busy: boolean
}) {
  const { t, site } = usePage()
  return (
    <Dialog title={t('koHistoryTitle', { domain: site.domain })} close={close} closeLabel={t('close')}>
      <div className="ko-history">
        <div className="feature-row split">
          <span className="sub">{t(orders.length ? 'koHistoryHint' : 'koNoHistory')}</span>
          <Button variant="link" icon="refresh" disabled={busy} onClick={check}>
            {t('koCheck')}
          </Button>
        </div>
        {orders.map((order) => (
          <OrderSummary key={order.id} order={order} />
        ))}
      </div>
    </Dialog>
  )
}
