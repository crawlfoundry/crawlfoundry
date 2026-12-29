import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { OrganizationId } from '@crawlfoundry/contracts/access'
import type { InvoiceBlock } from '@crawlfoundry/contracts/customer-invoice'
import {
  packages,
  type BankTransfer,
  type PackageCents,
  type PaymentAccount,
  type PaymentBoard,
  type PaymentMode,
  type PaymentProviderKind,
  type PaymentSetup,
  type TransferPrice,
} from '@crawlfoundry/contracts/payments'
import {
  Button,
  Check,
  DataTable,
  Dialog,
  Field,
  Icon,
  Loading,
  Panel,
  Select,
  State,
  type Column,
} from '@crawlfoundry/ui'
import { Form } from './form-dialog.tsx'
import { Row, Two } from './admin-parts.tsx'
import { useOrganizations, useSearch } from './admin-people.ts'
import { errorLabel } from './api.ts'
import { displayDate, useSessionPage } from './context.ts'
import type { Label, Translate } from './messages.ts'
import { euro } from './order-money.tsx'
import { refused, transfers, usePaymentBoard, type Payments } from './payment-board.ts'
import type { PaymentGuideProps } from './payment-guide.tsx'
import { PolarGuide } from './payment-guide-polar.tsx'
import { StripeGuide } from './payment-guide-stripe.tsx'
import { accountOf, messagesReady } from './payment-setup.tsx'
import { paymentLinks } from './provider-links.ts'
import { SellerGuide } from './seller-setup.tsx'
import { setupWords, type PaymentSetupWord } from './setup-words.ts'
import { sourceNames } from './top-up.tsx'

type Line = { setup: PaymentSetup; account?: PaymentAccount | undefined }
type Refund = PaymentBoard['refunds'][number]
type Review = PaymentBoard['reviews'][number]
type Payment = PaymentBoard['recent'][number]
type Open =
  | { kind: 'forget'; account: PaymentAccount }
  | { kind: 'refund'; refund: Refund }
  | { kind: 'review'; review: Review }
  | { kind: 'approval' }
  | { kind: 'transfer' }
type Source = Payment['provider']

const accessReasons = {
  invalid_key: 'payInvalidKey',
  missing_refunds_read: 'payRefundRead',
  missing_refunds_write: 'payRefundRight',
} as const
function accessReason({ testReason }: PaymentAccount) {
  if (
    testReason === 'invalid_key' ||
    testReason === 'missing_refunds_read' ||
    testReason === 'missing_refunds_write'
  )
    return accessReasons[testReason]
  return undefined
}
// The exact reason why this organization cannot be billed.
const reasons: Partial<Record<InvoiceBlock['blocked'], Label>> = {
  profile: 'csTransferProfile',
  outside: 'csTransferOutside',
  abroad: 'csTransferAbroad',
  vat: 'csTransferVat',
}
// How far an access is, in the words of the button that goes on with it.
function standOf(t: Translate, { setup, account }: Line): [text: string, tone: string, act: Label] {
  if (!account) return [t('payNotSetUp'), 'neutral', 'prvSetUp']
  if (account.retiredAt) return [t('payRetired'), 'neutral', 'payForget']
  if (!account.current) return [t('payAfterCopy'), 'amber', 'gdFix']
  const { steps } = setup
  if (steps.some((step) => step.state === 'failed')) {
    const reason = accessReason(account)
    return [t('payFailed') + (reason ? ' · ' + t(reason) : ''), 'red', 'gdFix']
  }
  const open = steps.find(
    (step) => step.state === 'open' && !(step.id === 'webhook' && messagesReady(setup)),
  )
  if (!open) return [t('payOn'), 'teal', 'gdView']
  const step = open.reason === 'approval_missing' ? 'payTax' : stepWords[open.id]
  return [t('gdGoesOn', { step: t(step) }), 'neutral', 'next']
}
const stepWords = {
  seller: 'csSeller',
  key: 'payKey',
  product: 'gdCreate',
  webhook: 'gdCreate',
  enable: 'gdSwitchOn',
} as const satisfies Record<PaymentSetup['steps'][number]['id'], Label>

export function AdminPayments() {
  const { t, locale, search, go } = useSessionPage()
  const board = usePaymentBoard()
  const [open, setOpen] = useState<Open>()
  const { board: data, setups = [] } = board.query.data ?? {}
  const close = () => setOpen(undefined)
  if (!data)
    return (
      <Panel title={t('payAdmin')}>
        {board.query.isError ? (
          <State
            kind="error"
            title={t(errorLabel(board.query.error))}
            action={
              <Button
                icon="refresh"
                onClick={() => {
                  board.query.refetch().catch(() => undefined)
                }}
              >
                {t('retry')}
              </Button>
            }
          />
        ) : (
          <Loading label={t('loading')} />
        )}
      </Panel>
    )
  const euros = (cents: number) => euro(cents, locale)
  const providerName = (kind: Source) => (kind === 'bank' ? t('payBank') : sourceNames[kind])
  const source = (kind: Source, mode: PaymentMode) =>
    providerName(kind) + (mode === 'test' ? ' · ' + t('payTest') : '')
  // The address names the open window, so a reload and the way back from the provider end here again.
  const word = setupWords.payments.find((item) => item === search.setup)
  const show = (setup?: PaymentSetupWord, sheet?: number, replace = true) =>
    go('/betreiber', { s: 'payments', ...(setup && { setup }), ...(sheet && { sheet }) }, replace)
  // A replaced account stays until its key is removed.
  const rows = setups.flatMap((setup): Line[] => [
    { setup, account: accountOf(data, setup) },
    ...data.accounts
      .filter((a) => a.provider === setup.provider && a.mode === setup.mode && a.retiredAt && a.hint)
      .map((account) => ({ setup, account })),
  ])
  const live = data.accounts.find((a) => a.mode === 'live' && !a.retiredAt)
  const columns: Column<Line>[] = [
    {
      id: 'name',
      title: t('payAdminProvider'),
      mobile: true,
      display: ({ setup }) => (
        <Two top={sourceNames[setup.provider]} sub={t(setup.mode === 'live' ? 'payLive' : 'payTest')} />
      ),
    },
    {
      id: 'state',
      title: t('payState'),
      mobile: true,
      display: (line) => {
        const [text, tone] = standOf(t, line)
        return <span className={'state-text ' + tone}>{text}</span>
      },
    },
    {
      id: 'key',
      title: t('payKey'),
      display: ({ account }) => (account?.hint ? '•••• ' + account.hint : '–'),
    },
    {
      id: 'at',
      title: t('payTested'),
      display: ({ account }) => (account?.testedAt ? displayDate(account.testedAt, locale) : '–'),
    },
    {
      id: 'act',
      title: '',
      mobile: true,
      display: (line) => {
        const { provider, mode } = line.setup
        const { account } = line
        const label = t(standOf(t, line)[2])
        return (
          <Button
            aria-label={`${label}: ${sourceNames[provider]}, ${t(mode === 'live' ? 'payLive' : 'payTest')}`}
            onClick={() =>
              account?.retiredAt
                ? setOpen({ kind: 'forget', account })
                : show(`${provider}-${mode}`, undefined, false)
            }
          >
            {label}
          </Button>
        )
      },
    },
  ]
  const recent: Column<Payment>[] = [
    {
      id: 'org',
      title: t('adOrganization'),
      mobile: true,
      display: (item) => (
        <Two
          top={item.organization}
          sub={displayDate(item.paidAt, locale) + ' · ' + source(item.provider, item.mode)}
        />
      ),
    },
    {
      id: 'net',
      title: t('payBalance'),
      numeric: true,
      mobile: true,
      display: (item) =>
        item.usable ? (
          euros(item.netCents)
        ) : (
          <span className="sub">{t('payUnusable', { amount: euros(item.netCents) })}</span>
        ),
    },
    {
      id: 'gross',
      title: t('payPaid'),
      numeric: true,
      display: (item) => euros(item.grossCents),
    },
  ]
  const missing = !!live && !data.saleApproval
  const { seller } = data
  // Only an own sale needs the details. Polar sells itself.
  const unnamed =
    !seller?.active && data.accounts.some((a) => a.provider === 'stripe' && !a.retiredAt && a.current)
  return (
    <>
      {(missing || unnamed || data.refunds.length > 0 || data.reviews.length > 0) && (
        <Panel title={t('adTodo')} className="ad-list">
          <ul className="ad-rows ad-problems">
            {missing && (
              <li>
                <Icon name="warning" />
                <Two top={t('payApprovalMissing')} sub={t('payApprovalMissingText')} />
                <span className="ad-end">
                  <Button onClick={() => live && show(`${live.provider}-live`, undefined, false)}>
                    {t('payEnter')}
                  </Button>
                </span>
              </li>
            )}
            {unnamed && (
              <li>
                <Icon name="warning" />
                <Two top={t('csMissing')} sub={t('csMissingText')} />
                <span className="ad-end">
                  <Button onClick={() => show('seller', undefined, false)}>{t('payEnter')}</Button>
                </span>
              </li>
            )}
            {data.refunds.map((refund) => (
              <li key={refund.id}>
                <Icon name={refund.failed || refund.proof !== 'none' ? 'warning' : 'wallet'} />
                <Two {...refundText(refund)} />
                <span className="ad-end">
                  <Button onClick={() => setOpen({ kind: 'refund', refund })}>
                    {t(refund.proof === 'waiting' ? 'adOpen' : 'payDecide')}
                  </Button>
                </span>
              </li>
            ))}
            {data.reviews.map((review) => (
              <li key={review.id}>
                <Icon name="warning" />
                <Two {...reviewText(review)} />
                <span className="ad-end">
                  <Button onClick={() => setOpen({ kind: 'review', review })}>{t('adOpen')}</Button>
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      <Panel
        title={t('payAdminProviders')}
        className="ad-list pay-accounts"
        tools={
          data.saleApproval &&
          seller?.active && (
            <Button icon="plus" onClick={() => setOpen({ kind: 'transfer' })}>
              {t('payBankBook')}
            </Button>
          )
        }
      >
        <DataTable
          caption={t('payAdminProviders')}
          columns={columns}
          rows={rows}
          identify={(line) => line.account?.id ?? line.setup.provider + line.setup.mode}
          empty={null}
        />
      </Panel>
      {!unnamed && (
        <Panel title={t('csSeller')} className="ad-list">
          <ul className="ad-rows">
            <Row
              top={seller?.name ?? t('csMissing')}
              sub={t(seller ? (seller.active ? 'csOn' : 'csOff') : 'csMissingText')}
            >
              <Button onClick={() => show('seller', undefined, false)}>
                {t(seller ? 'prvEdit' : 'payEnter')}
              </Button>
            </Row>
          </ul>
        </Panel>
      )}
      {data.recent.length > 0 && (
        <Panel title={t('payRecent')} className="pay-list">
          <DataTable
            caption={t('payRecent')}
            columns={recent}
            rows={data.recent}
            identify={(item) => item.id}
            empty={null}
          />
        </Panel>
      )}
      <ApprovalPanel note={data.saleApproval} change={() => setOpen({ kind: 'approval' })} />
      {word && (
        <Window
          key={word}
          word={word}
          payments={board}
          board={data}
          setups={setups}
          sheet={search.sheet}
          turn={(sheet) => show(word, sheet)}
          change={(next) => show(next)}
          close={() => show()}
        />
      )}
      {open?.kind === 'forget' && <Forget board={board} account={open.account} close={close} />}
      {open?.kind === 'approval' && <Approval board={board} stored={data.saleApproval} close={close} />}
      {open?.kind === 'transfer' && <Transfer board={board} close={close} />}
      {open?.kind === 'refund' && open.refund.proof === 'waiting' && (
        <Dialog title={t('payDecideTitle')} close={close} closeLabel={t('close')}>
          <div className="stack">
            <Two {...refundText(open.refund)} />
            <p>{waitText(open.refund)}</p>
            <p className="sub">{t('payWaitingDo')}</p>
            <div className="actions end">
              <Button onClick={close}>{t('close')}</Button>
              <RefundDashboard refund={open.refund} />
            </div>
          </div>
        </Dialog>
      )}
      {open?.kind === 'refund' && open.refund.proof !== 'waiting' && (
        <Decision board={board} refund={open.refund} text={refundText(open.refund)} close={close} />
      )}
      {open?.kind === 'review' && (
        <Dialog title={t('payReviewTitle')} close={close} closeLabel={t('close')}>
          <div className="stack">
            <Two {...reviewText(open.review)} />
            <p className="sub">{t('payReviewDo')}</p>
            <div className="actions end">
              <Button onClick={close}>{t('close')}</Button>
              {open.review.provider !== 'bank' && (
                <Dashboard provider={open.review.provider} mode={open.review.mode} />
              )}
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
  function refundText(refund: Refund) {
    const text = {
      waiting: refund.decideAt === null ? 'payWantsEarlier' : 'payWantsWaiting',
      confirm: 'payWantsUnclear',
      none: refund.failed ? 'payWantsFailed' : 'payWantsText',
    } as const
    return {
      top:
        t('payWants', { name: refund.organization, amount: euros(refund.netCents) }) +
        (refund.reason ? ' · ' + t(accessReasons[refund.reason]) : ''),
      sub: t(text[refund.proof], {
        amount: euros(refund.grossCents),
        date: displayDate(refund.paidAt, locale),
        provider: providerName(refund.provider),
        source: source(refund.provider, refund.mode),
        until: displayDate(refund.decideAt ?? undefined, locale),
      }),
    }
  }
  function waitText({ decideAt, provider }: Refund) {
    const name = providerName(provider)
    return decideAt === null
      ? t('payWaitingEarlier', { provider: name })
      : t('payWaiting', { provider: name, until: displayDate(decideAt, locale) })
  }
  function reviewText(review: Review) {
    return {
      top: t('payMismatch', {
        amount: review.grossCents === null ? '–' : euros(review.grossCents),
      }),
      sub: [
        review.organization,
        source(review.provider, review.mode),
        displayDate(review.at, locale),
        t(review.credited ? 'payCredited' : 'payNotCredited'),
      ]
        .filter(Boolean)
        .join(' · '),
    }
  }
}

function ApprovalPanel({ note, change }: { note: string | null; change: () => void }) {
  const { t } = useSessionPage()
  return (
    note && (
      <Panel title={t('payApproval')} className="ad-list">
        <ul className="ad-rows">
          <Row top={note} sub={t('payApprovalText')}>
            <Button onClick={change}>{t('prvEdit')}</Button>
          </Row>
        </ul>
      </Panel>
    )
  )
}

function RefundDashboard({ refund, plain }: { refund: Refund; plain?: boolean }) {
  const { t } = useSessionPage()
  const { mode, paymentId, provider } = refund
  if (provider === 'bank') return null
  return (
    <>
      {provider === 'polar' && <span>{t('payPolarOrder', { id: paymentId })}</span>}
      <Dashboard
        provider={provider}
        mode={mode}
        path={provider === 'stripe' ? '/payments/' + encodeURIComponent(paymentId) : ''}
        variant={plain ? 'plain' : 'primary'}
      />
    </>
  )
}

function Dashboard({
  provider,
  mode,
  path = '',
  variant = 'primary',
}: {
  provider: PaymentProviderKind
  mode: PaymentMode
  path?: string
  variant?: 'primary' | 'plain'
}) {
  const { t } = useSessionPage()
  return (
    <Button
      variant={variant}
      icon="external"
      onClick={() => window.open(paymentLinks[provider][mode].account + path, '_blank', 'noopener')}
    >
      {t('payOpenAt', { provider: sourceNames[provider] })}
    </Button>
  )
}

function Window({
  word,
  setups,
  ...rest
}: Omit<PaymentGuideProps, 'setup'> & { word: PaymentSetupWord; setups: readonly PaymentSetup[] }) {
  if (word === 'seller') return <SellerGuide {...rest} />
  const setup = setups.find(({ provider, mode }) => `${provider}-${mode}` === word)
  if (!setup) return null
  return setup.provider === 'polar' ? (
    <PolarGuide {...rest} setup={setup} />
  ) : (
    <StripeGuide {...rest} setup={setup} />
  )
}

// The key of a replaced account goes once nobody needs it for a refund.
function Forget({
  board: { api, run },
  account: { id, version, provider },
  close,
}: {
  board: Payments
  account: PaymentAccount
  close: () => void
}) {
  const { t } = useSessionPage()
  return (
    <Form
      title={t('payForget')}
      label={t('payForget')}
      ready
      close={close}
      run={() => run(api.command({ action: 'forget', id, version }))}
      failure={refused}
    >
      <p className="sub">{t('payForgetText', { provider: sourceNames[provider] })}</p>
    </Form>
  )
}

function Approval({
  board: { api, run },
  stored,
  close,
}: {
  board: Payments
  stored: string | null
  close: () => void
}) {
  const { t } = useSessionPage()
  const [note, setNote] = useState(stored ?? '')
  const text = note.trim()
  // Emptying the note takes the approval back.
  const withdraw = !!stored && !text
  return (
    <Form
      title={t('payApproval')}
      label={t(withdraw ? 'payApprovalWithdraw' : 'paySave')}
      ready={withdraw || !!text}
      close={close}
      run={() => run(api.command({ action: 'approveSales', note: text || null }))}
      failure={refused}
    >
      <p className="sub">{t('payApprovalAsk')}</p>
      <Field
        type="text"
        autoComplete="off"
        label={t('payApprovalWho')}
        value={note}
        change={setNote}
        maxLength={500}
        optional
      />
      {withdraw && <p className="sub">{t('payApprovalStops')}</p>}
    </Form>
  )
}

const choices = {
  approve: 'payApproveRefund',
  transfer: 'payTransferRefund',
  reject: 'payRejectRefund',
} as const
type Choice = keyof typeof choices
function Decision({
  board: { api, run },
  refund,
  text,
  close,
}: {
  board: Payments
  refund: Refund
  text: { top: string; sub: string }
  close: () => void
}) {
  const { t } = useSessionPage()
  const [note, setNote] = useState('')
  const [choice, setChoice] = useState<Choice>('approve')
  const [reference, setReference] = useState('')
  const { id, version } = refund
  const own = choice === 'transfer'
  // Declining pays nothing out, so nobody needs to check with the provider.
  const look = refund.proof === 'confirm' && choice !== 'reject'
  const [checked, setChecked] = useState(false)
  return (
    <Form
      title={t('payDecideTitle')}
      label={t(choices[choice])}
      ready={!!note.trim() && (!own || reference.trim().length >= 3) && (!look || checked)}
      close={close}
      run={() =>
        run(
          api.command(
            own
              ? {
                  action: 'refundByTransfer',
                  id,
                  version,
                  reference: reference.trim(),
                  note: note.trim(),
                  checked: look && checked,
                }
              : {
                  action: 'decideRefund',
                  id,
                  version,
                  approve: choice === 'approve',
                  note: note.trim(),
                  checked: look && checked,
                },
          ),
        )
      }
      failure={refused}
    >
      <Two {...text} />
      <div className="field">
        <span>{t('payDecision')}</span>
        <Select
          label={t('payDecision')}
          value={choice}
          change={setChoice}
          // Polar returns its own sales. A bank transfer already is one.
          options={(refund.seller === 'operator' && refund.provider !== 'bank'
            ? (['approve', 'transfer', 'reject'] as const)
            : (['approve', 'reject'] as const)
          ).map((value) => ({ value, label: t(choices[value]) }))}
        />
      </div>
      {look && (
        <>
          <p>{t('payLook')}</p>
          <RefundDashboard refund={refund} plain />
          <Check label={t('payLooked')} checked={checked} change={setChecked} />
        </>
      )}
      {own && (
        <Field
          type="text"
          autoComplete="off"
          label={t('payBankReference')}
          value={reference}
          change={setReference}
          maxLength={200}
        />
      )}
      <Field
        type="text"
        autoComplete="off"
        label={t('payReason')}
        value={note}
        change={setNote}
        maxLength={500}
      />
      <p className="sub">
        {t(
          choice === 'reject'
            ? 'payRejectText'
            : own
              ? 'payTransferText'
              : refund.provider === 'bank'
                ? 'payApproveBankText'
                : 'payApproveText',
        )}
      </p>
    </Form>
  )
}

const today = () => {
  const now = new Date()
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
}
function Transfer({ board: { api, transfer }, close }: { board: Payments; close: () => void }) {
  const { t, locale } = useSessionPage()
  const search = useSearch(['name'])
  const found = useOrganizations(search.input)
  const teams = found.data?.organizations ?? []
  // The same request after a lost answer books nothing twice.
  const [requestId] = useState(() => crypto.randomUUID())
  const [picked, pick] = useState('')
  const [netCents, setNet] = useState<PackageCents>(5000)
  const [day, setDay] = useState(today)
  const [reference, setReference] = useState('')
  const [note, setNote] = useState('')
  const team = teams.find((item) => item.id === picked) ?? teams[0]
  const quote = useQuery({
    queryKey: ['payment-transfer', team?.id, netCents],
    queryFn: () => api.transferQuote({ organizationId: OrganizationId.parse(team?.id), netCents }),
    enabled: !!team,
    retry: false,
    gcTime: 0,
  })
  const price: TransferPrice | undefined = quote.data
  const gross = price && 'grossCents' in price ? price.grossCents : undefined
  const paidAt = day ? Math.min(Date.parse(day + 'T12:00:00'), Date.now()) : Number.NaN
  const input: BankTransfer | undefined =
    team && gross !== undefined && Number.isFinite(paidAt) && reference.trim().length > 2 && note.trim()
      ? {
          organizationId: OrganizationId.parse(team.id),
          requestId,
          netCents,
          grossCents: gross,
          reference: reference.trim(),
          paidAt,
          note: note.trim(),
        }
      : undefined
  return (
    <Form
      title={t('payBankBook')}
      label={t('payBankGive', { amount: euro(netCents, locale) })}
      ready={!!input}
      close={close}
      run={() => (input ? transfer(api.transfer(input)) : Promise.resolve())}
      failure={refused}
    >
      <Field label={t('adSearchOrgs')} value={search.text} change={search.setText} maxLength={120} />
      <div className="field">
        <span>{t('adOrganization')}</span>
        <Select
          label={t('adOrganization')}
          value={team?.id ?? ''}
          change={pick}
          options={teams.map((item) => ({ value: item.id, label: item.name }))}
        />
      </div>
      <div className="field">
        <span>{t('payPackage')}</span>
        <Select
          label={t('payPackage')}
          value={String(netCents)}
          change={(value) => {
            const next = packages.find((cents) => String(cents) === value)
            if (next) setNet(next)
          }}
          options={packages.map((cents) => ({ value: String(cents), label: euro(cents, locale) }))}
        />
      </div>
      <Field type="date" label={t('payBankDay')} value={day} change={setDay} />
      <Field
        type="text"
        autoComplete="off"
        label={t('payBankReference')}
        value={reference}
        change={setReference}
        maxLength={200}
      />
      <Field
        type="text"
        autoComplete="off"
        label={t('payBankNote')}
        value={note}
        change={setNote}
        maxLength={500}
      />
      <p className="sub">
        {gross !== undefined && team
          ? t('payBankText', { name: team.name, amount: euro(gross, locale) })
          : price && 'error' in price
            ? t((price.reason && reasons[price.reason]) ?? transfers[price.error])
            : quote.isError
              ? t('payBankUnavailable')
              : null}
      </p>
    </Form>
  )
}
