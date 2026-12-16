import { Fragment, useState, type ReactNode } from 'react'
import type { Checkout, CheckoutBook, CheckoutCommand, Pack } from '@crawlfoundry/contracts/checkout'
import { Badge, Button, Dialog, Field, Notice } from '@crawlfoundry/ui'
import { displayDate, useSessionPage } from './context.ts'
import { choices, refundAmount, status, type Step } from './checkout-data.ts'
import type { Label } from './messages.ts'

type Euro = (value: number) => string
const actions = {
  pay: 'coConfirm',
  requestRefund: 'coAsk',
  refund: 'coRefund',
  cancelRefund: 'coReject',
  dispute: 'coDispute',
  win: 'coWin',
  lose: 'coLose',
} as const
const notes = {
  pay: 'coNote',
  requestRefund: 'coRequestHint',
  refund: 'coRefundHint',
  cancelRefund: 'coRejectHint',
  dispute: 'coDisputeHint',
  win: 'coWinHint',
  lose: 'coLoseHint',
} as const

type Entry = [Label, ReactNode]
function Facts({ rows }: { rows: Entry[] }) {
  const { t } = useSessionPage()
  return (
    <dl className="confirmation">
      {rows.map(
        ([label, value]) =>
          value !== null && (
            <Fragment key={label}>
              <dt>{t(label)}</dt>
              <dd>{value}</dd>
            </Fragment>
          ),
      )}
    </dl>
  )
}

function price(pack: Pack, euro: Euro): Entry[] {
  return [
    ['coPack', euro(pack.netCents)],
    ['coTax', euro(pack.taxCents)],
    ['coGross', <strong key="gross">{euro(pack.grossCents)}</strong>],
  ]
}

export function Reconciliation({
  totals: r,
  euro,
}: {
  totals: CheckoutBook['reconciliation']
  euro: Euro
}) {
  const { t } = useSessionPage()
  return (
    <>
      {r.debtCents > 0 && <Notice tone="red" title={t('coDebtHint', { amount: euro(r.debtCents) })} />}
      {!r.matched && <Notice tone="amber" title={t('coMismatch')} />}
      <details>
        <summary>
          {t('coReconciliation')}
          {r.matched && <Badge tone="teal">{t('coMatched')}</Badge>}
        </summary>
        <div className="co-detail co-facts">
          <Facts
            rows={[
              ['coPurchased', euro(r.paidCents)],
              ['coOpening', euro(r.openingCents)],
              ['coGift', euro(r.giftCents)],
              ['coBalance', euro(r.balanceCents)],
              ['coLedger', euro(r.ledgerBalanceCents)],
            ]}
          />
          <Facts
            rows={[
              ['fundsHeld', euro(r.reservedCents)],
              ['coLedgerHeld', euro(r.ledgerReservedCents)],
              ['coHeld', euro(r.blockedCents)],
              ['coDebt', euro(r.debtCents)],
              ['fundsAvailable', euro(r.availableCents)],
            ]}
          />
        </div>
      </details>
    </>
  )
}

export function Receipt({
  item,
  owner,
  now,
  euro,
  busy,
  show,
}: {
  item: Checkout
  owner: boolean
  now: number
  euro: Euro
  busy: boolean
  show: (action: Step) => void
}) {
  const { t, locale } = useSessionPage()
  const [label, tone] = status(item, now)
  const steps = choices(item, owner, now)
  const button = (action: Step) => (
    <Button key={action} disabled={busy} onClick={() => show(action)}>
      {t(action === 'pay' ? 'coCheckout' : actions[action])}
    </Button>
  )
  return (
    <details className="co-receipt">
      <summary>
        <span>
          {t('coReceipt')} · {euro(item.pack.grossCents)}
        </span>
        <span className="sub">{displayDate(item.createdAt, locale)}</span>
        <Badge tone={tone}>{t(label)}</Badge>
      </summary>
      <div className="co-detail stack compact">
        <div className="co-facts">
          <Facts
            rows={[
              ['coReference', <code key="id">{item.id}</code>],
              ['fundsPriceVersion', item.pack.priceVersion],
              ['coCode', item.pack.taxVersion],
              ['coCreated', displayDate(item.createdAt, locale)],
              item.paidAt === null
                ? ['coUntil', displayDate(item.expiresAt, locale)]
                : ['coBooked', displayDate(item.paidAt, locale)],
            ]}
          />
          <Facts
            rows={[
              ...price(item.pack, euro),
              ['coCredited', item.paidAt === null ? null : euro(item.pack.netCents)],
              ['coFee', item.feeCents === null ? null : euro(item.feeCents)],
              ['coReturned', item.refundedGrossCents ? euro(item.refundedGrossCents) : null],
              ['coReversed', item.reversedCents ? euro(item.reversedCents) : null],
              [
                'coDisputeValue',
                item.dispute === 'open' || item.dispute === 'lost'
                  ? euro(item.pack.netCents - item.reversedCents)
                  : null,
              ],
              ['coHeld', item.blockedCents ? euro(item.blockedCents) : null],
              ['coRequested', item.pendingCents ? euro(item.pendingCents) : null],
              ['coRefundable', item.paidAt === null ? null : euro(item.refundableCents)],
            ]}
          />
        </div>
        {steps.includes('pay') ? (
          <div>{button('pay')}</div>
        ) : (
          steps.length > 0 && (
            <details className="co-controls">
              <summary>{t('coTests')}</summary>
              <div className="actions">{steps.map(button)}</div>
            </details>
          )
        )}
      </div>
    </details>
  )
}

export function Confirmation({
  action,
  item,
  euro,
  busy,
  close,
  submit,
}: {
  action: Step
  item: Checkout
  euro: Euro
  busy: boolean
  close: () => void
  submit: (command: CheckoutCommand) => void
}) {
  const { t, locale } = useSessionPage()
  const [draft, setDraft] = useState('')
  const amount = refundAmount(draft, item.refundableCents)
  const request = action === 'requestRefund'
  const dispute = action === 'dispute' || action === 'lose' || action === 'win'
  const original: Entry[] =
    action === 'pay'
      ? price(item.pack, euro)
      : [
          ['coOriginal', euro(item.pack.netCents)],
          ['coOriginalGross', euro(item.pack.grossCents)],
        ]
  function confirm() {
    const target = { id: item.id, version: item.version, confirmed: true } as const
    if (action === 'requestRefund') {
      if (amount !== null) submit({ ...target, action, netCents: amount })
    } else submit({ ...target, action })
  }
  return (
    <Dialog
      title={t(action === 'pay' ? 'coCheckout' : actions[action])}
      close={close}
      closeLabel={t('close')}
    >
      <div className="stack">
        <div className="actions">
          <Badge tone="amber">{t('coSimulation')}</Badge>
        </div>
        <p>{t('coNote')}</p>
        <Facts
          rows={[
            ...original,
            ['coUntil', item.paidAt === null ? displayDate(item.expiresAt, locale) : null],
            ['coDisputeValue', dispute ? euro(item.pack.netCents - item.reversedCents) : null],
            ['coRequested', item.pendingCents ? euro(item.pendingCents) : null],
            ['coRefundable', request ? euro(item.refundableCents) : null],
            ['coReference', <code key="id">{item.id}</code>],
          ]}
        />
        {request && (
          <>
            <Field
              label={t('coNet')}
              disabled={busy}
              type="text"
              autoComplete="off"
              maxLength={8}
              value={draft}
              change={setDraft}
            />
            {draft && amount === null && (
              <Notice alert title={t('coInvalid', { max: euro(item.refundableCents) })} />
            )}
          </>
        )}
        {action !== 'pay' && <p className="sub">{t(notes[action])}</p>}
        <div className="actions end">
          <Button disabled={busy} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            variant="primary"
            icon={busy ? 'loading' : 'check'}
            disabled={busy || (request && amount === null)}
            onClick={confirm}
          >
            {t(actions[action])}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
