import type {
  KeywordOrder,
  Measurement,
  OrderState,
  RankDepth,
} from '@crawlfoundry/contracts/keyword-orders'
import { useState, type ReactNode } from 'react'
import { Badge, Button, Dialog, Icon, Pager, Table, type Tone } from '@crawlfoundry/ui'
import { displayDate, usePage } from './context.ts'
import type { Label } from './messages.ts'
import { BudgetAmounts, decimal, euro, usd, usdCeiling } from './order-money.tsx'
import { detailPagerText } from './keyword-detail-pager.ts'
import { CancelOrder } from './order-cancel.tsx'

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
  cancelled: ['koCancelled', 'neutral'],
} as const satisfies Record<OrderState, [Label, Tone]>
export function activeOrder(order: KeywordOrder) {
  return ['queued', 'running', 'waiting', 'acceptance_unknown'].includes(order.state)
}
export function OrderLabel({ kind, depth }: { kind: Measurement; depth: RankDepth | null }) {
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
    cancelled: null,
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
            · <Badge tone="blue">{t('koSimulated')}</Badge>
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
          {order.state === 'cancelled' && order.chargedCents !== null
            ? order.chargedCents === 0
              ? t('koNothingCharged')
              : t('koChargedAmount', { amount: euro(order.chargedCents, locale) })
            : order.chargedCents === null
              ? t('koOpenAmount')
              : t(own ? 'odPlatform' : 'koBilled') + ' · ' + euro(order.chargedCents, locale)}
        </strong>
      </div>
      {own && (
        <dl className="confirmation">
          {order.externalUsd != null && (
            <>
              <dt>{t('odEstimate')}</dt>
              <dd>{usdCeiling(order.externalUsd, locale)}</dd>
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

const kindIcons = { metrics: 'chart', serp: 'search', tracking: 'target' } as const
const historyPage = 10

// Every request of the website as one compact table, ten rows a page. The
// chosen row shows its amounts and request ID below the table.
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
  const { t, site, locale } = usePage()
  const [paging, setPaging] = useState({ page: 1, size: historyPage })
  const [chosen, choose] = useState<string | undefined>(orders[0]?.id)
  const pages = Math.max(1, Math.ceil(orders.length / paging.size))
  const page = Math.min(paging.page, pages)
  const shown = orders.slice((page - 1) * paging.size, page * paging.size)
  const order = orders.find((o) => o.id === chosen)
  return (
    <Dialog
      title={t('koHistoryTitle', { domain: site.domain })}
      close={close}
      closeLabel={t('close')}
      actions={
        <Button
          variant="ghost"
          icon="refresh"
          className="icon-only"
          aria-label={t('koCheck')}
          title={t('koCheck')}
          disabled={busy}
          onClick={check}
        />
      }
    >
      <div className="ko-history ko-log">
        {orders.length === 0 ? (
          <p className="sub">{t('koNoHistory')}</p>
        ) : (
          <>
            <Table caption={t('koHistory')}>
              <thead>
                <tr>
                  <th>{t('koColKind')}</th>
                  <th>{t('koColDate')}</th>
                  <th>{t('koColScope')}</th>
                  <th>{t('koColState')}</th>
                  <th className="num">{t('koColCost')}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((o) => (
                  <tr key={o.id} className={o.id === chosen ? 'on' : undefined}>
                    <th scope="row">
                      <Button
                        variant="ghost"
                        className="ko-row"
                        aria-pressed={o.id === chosen}
                        onClick={() => choose(o.id)}
                      >
                        <Icon name={kindIcons[o.kind]} />
                        <OrderLabel kind={o.kind} depth={o.depth} />
                      </Button>
                    </th>
                    <td>{displayDate(o.createdAt, locale)}</td>
                    <td>
                      {t('koExtent', {
                        count: o.requested,
                        fresh: Math.max(0, o.requested - o.cached),
                      })}
                    </td>
                    <td>
                      <State order={o} />
                    </td>
                    <td className="num">
                      {o.chargedCents === null ? (
                        <span className="sub">{t('koOpen')}</span>
                      ) : (
                        euro(o.chargedCents, locale)
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
            {orders.length > historyPage && (
              <Pager
                page={page}
                pageSize={paging.size}
                total={orders.length}
                sizes={[historyPage]}
                change={(next) => setPaging({ page: next.page, size: next.pageSize })}
                text={detailPagerText(t, locale)}
              />
            )}
            {order && <OrderFacts order={order} check={check} />}
          </>
        )}
      </div>
    </Dialog>
  )
}

// Amounts of one request in two columns. Own provider accounts add the
// provider price, rate and the budget held and used.
function OrderFacts({ order, check }: { order: KeywordOrder; check: () => void }) {
  const { t, locale, client } = usePage()
  const [copied, copy] = useState(false)
  const open = t(activeOrder(order) ? 'koOpenAmount' : 'odNoAmount')
  const facts: [string, ReactNode][] = [
    [t('koChannel'), t(channels[order.channel]) + (order.simulated ? ' · ' + t('koSimulated') : '')],
    [t('koDeliveredShort'), t('koDelivered', { count: order.delivered })],
    [t('koPrice'), euro(order.maximumCents, locale)],
    [t('koBilled'), order.chargedCents === null ? open : euro(order.chargedCents, locale)],
  ]
  if (order.externalUsd != null) facts.push([t('odEstimate'), usdCeiling(order.externalUsd, locale)])
  if (order.channel === 'selfhost')
    facts.push([t('odExternal'), order.actualUsd == null ? open : usd(order.actualUsd, locale)])
  if (order.budget) {
    facts.push([t('mlRate'), '1 USD = ' + decimal(order.budget.eurPerUsd, locale) + ' EUR'])
    facts.push([t('odBudgetHeld'), euro(order.budget.maximumCents, locale)])
    facts.push([
      t('odBudgetUsed'),
      order.budget.usedCents === null ? open : euro(order.budget.usedCents, locale),
    ])
  }
  if (order.finishedAt !== null) facts.push([t('koDone'), displayDate(order.finishedAt, locale)])
  if (order.nextCheckAt !== null) facts.push([t('koNextShort'), displayDate(order.nextCheckAt, locale)])
  return (
    <section className="ko-facts" aria-label={t('koDetails')}>
      <dl>
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
        <div className="ko-id">
          <dt>{t('koOrderId')}</dt>
          <dd>
            <code>{order.id}</code>
            <Button
              variant="ghost"
              icon={copied ? 'done' : 'copy'}
              className="icon-only"
              aria-label={t(copied ? 'koCopied' : 'koCopy')}
              title={t(copied ? 'koCopied' : 'koCopy')}
              onClick={() => {
                navigator.clipboard?.writeText(order.id).then(
                  () => copy(true),
                  () => copy(false),
                )
              }}
            />
          </dd>
        </div>
      </dl>
      <CancelOrder
        key={order.id}
        allowed={order.canCancel === true}
        cancel={() => client.cancelKeywordOrder(order.id)}
        done={check}
      />
    </section>
  )
}
