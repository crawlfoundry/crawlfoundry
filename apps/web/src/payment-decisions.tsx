import { useState } from 'react'
import type { PaymentBoard, PaymentMode, PaymentProviderKind } from '@crawlfoundry/contracts/payments'
import { Button, Check, Field, Segments } from '@crawlfoundry/ui'
import { Facts, Failure, Pane, Reason, useDecision, type Fact } from './admin-board-parts.tsx'
import { displayDate, useSessionPage } from './context.ts'
import type { Translate } from './messages.ts'
import { euro } from './order-money.tsx'
import type { Payments } from './payment-board.ts'
import { paymentLinks } from './provider-links.ts'
import { sourceNames } from './top-up.tsx'

export type Refund = PaymentBoard['refunds'][number]
export type Review = PaymentBoard['reviews'][number]
type Source = Pick<Refund, 'provider' | 'mode'>

export const accessReasons = {
  invalid_key: 'payInvalidKey',
  missing_refunds_read: 'payRefundRead',
  missing_refunds_write: 'payRefundRight',
} as const
const providerName = (t: Translate, kind: Source['provider']) =>
  kind === 'bank' ? t('payBank') : sourceNames[kind]
export const paymentSource = (t: Translate, { provider, mode }: Source) =>
  providerName(t, provider) + (mode === 'test' ? ' · ' + t('payTest') : '')

type Beside = { board: Payments; close: () => void; done: () => void }
export function RefundPane({ refund, board, close, done }: Beside & { refund: Refund }) {
  const { t, locale } = useSessionPage()
  const { busy, failure, decide } = useDecision(done)
  const [note, setNote] = useState('')
  const [transfer, setTransfer] = useState(false)
  const [reference, setReference] = useState('')
  const [checked, setChecked] = useState(false)
  const { id, version, proof, decideAt, provider } = refund
  const amount = euro(refund.grossCents, locale)
  const name = providerName(t, provider)
  const until = displayDate(decideAt ?? undefined, locale)
  const facts: Fact[] = [
    { name: t('payPaid'), value: displayDate(refund.paidAt, locale) },
    { name: t('rgAsked'), value: displayDate(refund.requestedAt, locale) },
    { name: t('obPaidBy'), value: paymentSource(t, refund) },
    { name: t('payBalance'), value: euro(refund.netCents, locale) },
    { name: t('obBackGross'), value: <strong>{amount}</strong> },
  ]
  const pane = {
    title: t('obRefundFor', { name: refund.organization }),
    sub: t('obRefundSub'),
    close,
  }
  if (proof === 'waiting')
    return (
      <Pane {...pane} foot={provider !== 'bank' && <Dashboard refund={refund} />}>
        <Facts facts={facts} />
        <p>
          {decideAt === null
            ? t('payWaitingEarlier', { provider: name })
            : t('payWaiting', { provider: name, until })}
        </p>
        <p className="sub">{t('payWaitingDo')}</p>
      </Pane>
    )
  // Declining pays nothing out, so nobody needs to check with the provider.
  const look = proof === 'confirm'
  const reason = note.trim()
  const settled = !!reason && (!transfer || reference.trim().length >= 3) && (!look || checked)
  const send = (approve: boolean) =>
    decide(() =>
      board.run(
        board.api.command(
          approve && transfer
            ? {
                action: 'refundByTransfer',
                id,
                version,
                reference: reference.trim(),
                note: reason,
                checked: look && checked,
              }
            : {
                action: 'decideRefund',
                id,
                version,
                approve,
                note: reason,
                checked: approve && look && checked,
              },
        ),
      ),
    )
  return (
    <Pane
      {...pane}
      foot={
        <>
          <Button variant="primary" disabled={busy || !settled} onClick={() => send(true)}>
            {t(transfer ? 'obBook' : 'obRefund', { amount })}
          </Button>
          <Button disabled={busy || !reason} title={t('payRejectText')} onClick={() => send(false)}>
            {t('payRejectRefund')}
          </Button>
        </>
      }
    >
      {(refund.reason || refund.failed) && (
        <p className="state-text amber">
          {refund.reason ? t(accessReasons[refund.reason]) : t('obRefundFailed')}
        </p>
      )}
      <Facts facts={facts} />
      {/* Polar returns its own sales. A bank transfer already is one. */}
      {refund.seller === 'operator' && provider !== 'bank' && (
        <Segments
          label={t('obBackWay')}
          value={transfer ? 'transfer' : 'provider'}
          options={[
            { value: 'provider', label: t('obBackBy', { name }) },
            { value: 'transfer', label: t('payTransferRefund') },
          ]}
          change={(way) => setTransfer(way === 'transfer')}
        />
      )}
      <p className="sub">
        {t(transfer ? 'payTransferText' : provider === 'bank' ? 'payApproveBankText' : 'payApproveText')}
      </p>
      {look && (
        <>
          <p>{t('payLook')}</p>
          {provider !== 'bank' && <Dashboard refund={refund} />}
          <Check label={t('payLooked')} checked={checked} change={setChecked} />
        </>
      )}
      {transfer && (
        <Field
          type="text"
          autoComplete="off"
          label={t('payBankReference')}
          value={reference}
          change={setReference}
          maxLength={200}
        />
      )}
      <Reason
        value={note}
        change={setNote}
        placeholder={t('obTheySee')}
        picks={[t('obWished'), t('obTwice')]}
      />
      <Failure label={failure} />
    </Pane>
  )
}

// A payment that fits no order. Only the provider can return it.
export function ReviewPane({ review, close }: { review: Review; close: () => void }) {
  const { t, locale } = useSessionPage()
  const { provider, mode, grossCents, organization } = review
  return (
    <Pane
      title={t('payReviewTitle')}
      sub={displayDate(review.at, locale)}
      close={close}
      foot={provider !== 'bank' && <OpenAt provider={provider} mode={mode} primary />}
    >
      <Facts
        facts={[
          {
            name: t('payPaid'),
            value: grossCents === null ? '–' : euro(grossCents, locale),
            hint: grossCents === null ? t('obNoAmount') : undefined,
          },
          { name: t('adOrganization'), value: organization ?? '–' },
          { name: t('obPaidBy'), value: paymentSource(t, review) },
          {
            name: t('payBalance'),
            value: t(review.credited ? 'payCredited' : 'payNotCredited'),
          },
        ]}
      />
      <p>{t('payReviewDo')}</p>
    </Pane>
  )
}

function Dashboard({ refund: { provider, mode, paymentId } }: { refund: Refund }) {
  const { t } = useSessionPage()
  if (provider === 'bank') return null
  return (
    <div className="ob-at">
      <OpenAt
        provider={provider}
        mode={mode}
        path={provider === 'stripe' ? '/payments/' + encodeURIComponent(paymentId) : ''}
      />
      {provider === 'polar' && <span>{t('payPolarOrder', { id: paymentId })}</span>}
    </div>
  )
}
function OpenAt({
  provider,
  mode,
  path = '',
  primary = false,
}: {
  provider: PaymentProviderKind
  mode: PaymentMode
  path?: string
  primary?: boolean
}) {
  const { t } = useSessionPage()
  return (
    <Button
      variant={primary ? 'primary' : 'plain'}
      icon="external"
      onClick={() => window.open(paymentLinks[provider][mode].account + path, '_blank', 'noopener')}
    >
      {t('payOpenAt', { provider: sourceNames[provider] })}
    </Button>
  )
}
