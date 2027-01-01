import type {
  KeywordOrder,
  Measurement,
  OrderState,
  RankDepth,
} from '@crawlfoundry/contracts/keyword-orders'
import { suppliedLasts, supplierNames, type SupplierOrder } from '@crawlfoundry/contracts/data-suppliers'
import type { Cancellation } from '@crawlfoundry/contracts/cancellation'
import { useState, type ReactNode } from 'react'
import { Badge, Button, Dialog, Icon, Table, type Tone } from '@crawlfoundry/ui'
import { channelPayer } from './balance-wording.ts'
import { displayDate, usePage } from './context.ts'
import type { Label } from './messages.ts'
import { useFailureLabel } from './failure-reasons.ts'
import { BudgetAmounts, euro, Price, SupplierAmount } from './order-money.tsx'
import { CancelOrder } from './order-cancel.tsx'
import { Paged } from './paged.tsx'
import { MarketLink } from './provider-link.tsx'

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
export function activeOrder(order: Pick<KeywordOrder, 'state'>) {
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
export function State({ order }: { order: Pick<KeywordOrder, 'state'> }) {
  const { t } = usePage()
  const [name, tone] = orderStates[order.state]
  return <Badge tone={tone}>{t(name)}</Badge>
}
export function OrderSummary({ order }: { order: KeywordOrder }) {
  const { t, locale } = usePage()
  const own = !order.simulated && order.channel === 'selfhost'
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
  const failure = useFailureLabel()
  const hint =
    order.failure && order.state !== 'unresolved' ? failure(order.failure) : followUp[order.state]
  return (
    <article className="ko-summary">
      <div className="feature-row split">
        <strong>
          <OrderLabel kind={order.kind} depth={order.depth} />
        </strong>
        <State order={order} />
      </div>
      <div className="sub">
        {displayDate(order.createdAt, locale)} ·{' '}
        {t(channels[order.channel], undefined, channelPayer[order.channel])}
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
          {!order.budget && order.externalUsd != null && (
            <>
              <dt>{t('odEstimate')}</dt>
              <dd>
                <SupplierAmount value={order.externalUsd} maximum />
              </dd>
            </>
          )}
          {!order.budget && (
            <>
              <dt>{t('odExternal')}</dt>
              <dd>
                {order.actualUsd == null ? (
                  t(activeOrder(order) ? 'koOpenAmount' : 'odNoAmount')
                ) : (
                  <SupplierAmount value={order.actualUsd} />
                )}
              </dd>
            </>
          )}
          {order.budget && (
            <BudgetAmounts
              budget={order.budget}
              usd={order.externalUsd}
              actualUsd={order.actualUsd}
              missing={t(activeOrder(order) ? 'koOpenAmount' : 'odNoAmount')}
            />
          )}
        </dl>
      )}
      {own && order.actualUsd == null && (
        <p className="sub">{t('koOwnBilling', undefined, 'supplier')}</p>
      )}
      {order.finishedAt !== null && (
        <p className="sub">{t('koFinished', { date: displayDate(order.finishedAt, locale) })}</p>
      )}
      {hint && (
        <p>
          {t(hint, undefined, channelPayer[order.channel])} <MarketLink issue={order} />
        </p>
      )}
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

// Every request of the website as one compact table, a few rows a page. The
// chosen row shows its amounts and request ID below the table.
export function HistoryDialog({
  orders,
  supplied = [],
  close,
  check,
  busy,
}: {
  orders: KeywordOrder[]
  // Purchases from the second supplier, each with its own receipt.
  supplied?: SupplierOrder[]
  close: () => void
  check: () => void
  busy: boolean
}) {
  const { t, site, locale } = usePage()
  const all = [
    ...orders.map((order) => ({ order, at: order.createdAt })),
    ...supplied.map((order) => ({ order, at: order.acceptedAt })),
  ].sort((a, b) => b.at - a.at)
  const [chosen, choose] = useState<string | undefined>(all[0]?.order.id)
  const order = orders.find((o) => o.id === chosen)
  const supply = supplied.find((o) => o.id === chosen)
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
      <div className={'ko-history ko-log' + (supplied.length ? ' two' : '')}>
        {all.length === 0 ? (
          <p className="sub">{t('koNoHistory')}</p>
        ) : (
          <>
            <Paged items={all} most={10}>
              {(shown) => (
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
                    {shown.map(({ order: o, at }) => (
                      <tr key={o.id} className={o.id === chosen ? 'on' : undefined}>
                        <th scope="row">
                          <Button
                            variant="ghost"
                            className="ko-row"
                            aria-pressed={o.id === chosen}
                            onClick={() => choose(o.id)}
                          >
                            <Icon name={'kind' in o ? kindIcons[o.kind] : 'chart'} />
                            {'kind' in o ? (
                              <OrderLabel kind={o.kind} depth={o.depth} />
                            ) : (
                              t(o.gaps ? 'kdoGapsDone' : 'koMetrics')
                            )}
                          </Button>
                        </th>
                        <td>{displayDate(at, locale)}</td>
                        <td>
                          {'kind' in o
                            ? t('koExtent', {
                                count: o.requested,
                                fresh: Math.max(0, o.requested - o.cached),
                              })
                            : t('koExtent', { count: o.keywords, fresh: o.asked })}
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
              )}
            </Paged>
            {order && <OrderFacts order={order} check={check} />}
            {supply && <SupplyFacts order={supply} check={check} />}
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
  const open = t(activeOrder(order) ? 'koOpenAmount' : 'odNoAmount')
  const facts: [string, ReactNode][] = [
    [
      t('koChannel'),
      t(channels[order.channel], undefined, channelPayer[order.channel]) +
        (order.simulated ? ' · ' + t('koSimulated') : ''),
    ],
    [t('koDeliveredShort'), t('koDelivered', { count: order.delivered })],
    [t('koPrice'), euro(order.maximumCents, locale)],
    [t('koBilled'), order.chargedCents === null ? open : euro(order.chargedCents, locale)],
  ]
  if (!order.budget && order.externalUsd != null)
    facts.push([t('odEstimate'), <SupplierAmount key="estimate" value={order.externalUsd} maximum />])
  if (!order.budget && !order.simulated && order.channel === 'selfhost')
    facts.push([
      t('odExternal'),
      order.actualUsd == null ? open : <SupplierAmount key="actual" value={order.actualUsd} />,
    ])
  if (order.budget) {
    const { eurPerUsd: rate, maximumCents, usedCents } = order.budget
    facts.push([
      t('odBudgetHeld'),
      <Price key="held" invoice={{ usd: order.externalUsd, rate }}>
        {euro(maximumCents, locale)}
      </Price>,
    ])
    facts.push([
      t('odBudgetUsed'),
      usedCents === null ? (
        open
      ) : (
        <Price key="used" invoice={{ usd: order.actualUsd, charged: true, rate }}>
          {euro(usedCents, locale)}
        </Price>
      ),
    ])
  }
  if (order.finishedAt !== null) facts.push([t('koDone'), displayDate(order.finishedAt, locale)])
  if (order.nextCheckAt !== null) facts.push([t('koNextShort'), displayDate(order.nextCheckAt, locale)])
  return (
    <Facts
      id={order.id}
      facts={facts}
      canCancel={order.canCancel === true}
      cancel={() => client.cancelKeywordOrder(order.id)}
      check={check}
    />
  )
}

// What the second supplier delivered, what it cost and who paid.
function SupplyFacts({ order, check }: { order: SupplierOrder; check: () => void }) {
  const { t, locale, client, site } = usePage()
  const running = activeOrder(order)
  function payer() {
    if (order.channel === 'connect') return t('cnBalanceAt')
    if (order.channel === 'cloud') return t('ppBalanceOf', { name: site.organization })
    return t('kdoAccount', { supplier: supplierNames[order.supplier] })
  }
  const facts: [string, ReactNode][] = [
    [t('kdoPaid'), payer()],
    [
      t('kdoWithValues'),
      running ? t('koOpenAmount') : t('kdoOf', { delivered: order.delivered, asked: order.asked }),
    ],
    [t('koPrice'), euro(order.maximumCents, locale)],
    [
      t('koBilled'),
      order.chargedCents === null
        ? t(running ? 'koOpenAmount' : 'odNoAmount')
        : order.chargedCents === 0
          ? t('koNothingCharged')
          : euro(order.chargedCents, locale),
    ],
  ]
  if (order.state === 'completed' && order.asked > order.delivered)
    facts.push([
      t('kdoNoData'),
      t('kdoNoDataText', { count: order.asked - order.delivered, days: suppliedLasts.unknown }),
    ])
  if (order.reason) {
    facts.push([
      t('kdoReason'),
      <>
        {t(`kdoWhy_${order.reason}`)} <MarketLink issue={order} />
      </>,
    ])
  }
  if (!running && order.heldCents > 0) facts.push([t('kdoHeld'), euro(order.heldCents, locale)])
  if (order.finishedAt !== null) facts.push([t('koDone'), displayDate(order.finishedAt, locale)])
  return (
    <Facts
      id={order.id}
      facts={facts}
      canCancel={order.canCancel}
      cancel={() => client.cancelKeywordData(order.id)}
      check={check}
    />
  )
}

function Facts({
  id,
  facts,
  canCancel,
  cancel,
  check,
}: {
  id: string
  facts: [string, ReactNode][]
  canCancel: boolean
  cancel: () => Promise<Cancellation>
  check: () => void
}) {
  const { t } = usePage()
  const [copied, copy] = useState(false)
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
            <code>{id}</code>
            <Button
              variant="ghost"
              icon={copied ? 'done' : 'copy'}
              className="icon-only"
              aria-label={t(copied ? 'koCopied' : 'koCopy')}
              title={t(copied ? 'koCopied' : 'koCopy')}
              onClick={() => {
                navigator.clipboard?.writeText(id).then(
                  () => copy(true),
                  () => copy(false),
                )
              }}
            />
          </dd>
        </div>
      </dl>
      <CancelOrder key={id} allowed={canCancel} cancel={cancel} done={check} />
    </section>
  )
}
