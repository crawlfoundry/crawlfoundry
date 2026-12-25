import './agent-computer.css'
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { OrganizationId } from '@crawlfoundry/contracts/access'
import type { InvoiceBlock } from '@crawlfoundry/contracts/customer-invoice'
import {
  packages,
  type BankTransfer,
  type PackageCents,
  type PaymentAccount,
  type PaymentAccountResult,
  type PaymentBoard,
  type PaymentMode,
  type PaymentProviderKind,
  type SavePaymentAccount,
  type TransferPrice,
  type TransferResult,
} from '@crawlfoundry/contracts/payments'
import {
  Button,
  Check,
  DataTable,
  Dialog,
  Field,
  Icon,
  Loading,
  PageHeader,
  Panel,
  Select,
  State,
  type Column,
} from '@crawlfoundry/ui'
import { Form } from './admin-dialogs.tsx'
import { Seller } from './admin-seller.tsx'
import { Row, Two } from './admin-parts.tsx'
import { useOrganizations, useSearch } from './admin-people.ts'
import { errorLabel } from './api.ts'
import { displayDate, useSessionPage } from './context.ts'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'
import { operatorPayments } from './payments-api.ts'
import { sourceNames } from './top-up.tsx'

type Line = { provider: PaymentProviderKind; mode: PaymentMode; account?: PaymentAccount }
type Refund = PaymentBoard['refunds'][number]
type Review = PaymentBoard['reviews'][number]
type Payment = PaymentBoard['recent'][number]
type Open =
  | { kind: 'account'; line: Line }
  | { kind: 'refund'; refund: Refund }
  | { kind: 'review'; review: Review }
  | { kind: 'approval' }
  | { kind: 'transfer' }
  | { kind: 'seller' }
type Source = Payment['provider']

class Refusal extends Error {
  readonly label: Label
  constructor(label: Label) {
    super(label)
    this.label = label
  }
}
const refused = (error: unknown) => (error instanceof Refusal ? error.label : undefined)
const answers: Record<Exclude<PaymentAccountResult['result'], 'ok'>, Label> = {
  conflict: 'payChanged',
  secret_required: 'payKeyMissing',
  not_ready: 'payNotReady',
  seller_missing: 'csNeeded',
  in_use: 'payInUse',
  bank_used: 'payBankTwice',
  unresolved: 'payRefundOpen',
  unconfirmed: 'payRefundUnchecked',
  refund_found: 'payRefundFound',
  not_found: 'payGone',
  auth: 'payAuth',
  unavailable: 'payDown',
  invalid: 'payInvalid',
}
const transfers: Record<Exclude<TransferResult['result'], 'ok'>, Label> = {
  conflict: 'payBankTwice',
  not_found: 'payGone',
  amount: 'payBankAmount',
  unavailable: 'payBankUnavailable',
  seller_missing: 'csMissing',
  business_only: 'payBankPrivate',
  details_missing: 'payBankDetails',
  blocked: 'payBankTax',
}
// The exact reason why this organization cannot be billed.
const reasons: Partial<Record<InvoiceBlock['blocked'], Label>> = {
  profile: 'csTransferProfile',
  outside: 'csTransferOutside',
  abroad: 'csTransferAbroad',
  vat: 'csTransferVat',
}
const dashboards: Record<PaymentProviderKind, Record<PaymentMode, string>> = {
  polar: { live: 'https://polar.sh/dashboard', test: 'https://sandbox.polar.sh/dashboard' },
  stripe: { live: 'https://dashboard.stripe.com', test: 'https://dashboard.stripe.com/test' },
}
const lines: Line[] = (['polar', 'stripe'] as const).flatMap((provider) =>
  (['live', 'test'] as const).map((mode) => ({ provider, mode })),
)

function usePaymentBoard() {
  const { data, generation } = useSessionPage()
  const session = data.identity.session
  const queryKey = ['operator-payments', session, generation]
  const api = operatorPayments(session)
  const cache = useQueryClient()
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => api.board(signal),
    refetchInterval: 15000,
    retry: false,
    gcTime: 0,
  })
  // Every answer brings the current board, also when the change was refused.
  async function run(request: Promise<PaymentAccountResult>) {
    const { result, board } = await request
    cache.setQueryData(queryKey, board)
    if (result !== 'ok') throw new Refusal(answers[result])
  }
  async function transfer(request: Promise<TransferResult>) {
    const { result, board } = await request
    cache.setQueryData(queryKey, board)
    if (result !== 'ok') throw new Refusal(transfers[result])
  }
  return { api, query, run, transfer }
}
type Board = ReturnType<typeof usePaymentBoard>

function stateOf({ account }: Line): [Label, string] {
  if (!account) return ['payNotSetUp', 'neutral']
  if (account.retiredAt) return ['payRetired', 'neutral']
  if (!account.current) return ['payAfterCopy', 'amber']
  if (account.enabled) return ['payOn', 'teal']
  if (account.testOutcome && account.testOutcome !== 'ok') return ['payFailed', 'red']
  return ['payOff', 'neutral']
}

export function AdminPayments() {
  const { t, locale } = useSessionPage()
  const board = usePaymentBoard()
  const [open, setOpen] = useState<Open>()
  const { data } = board.query
  const close = () => setOpen(undefined)
  if (!data)
    return (
      <>
        <PageHeader title={t('payAdmin')} />
        {board.query.isError ? (
          <Panel>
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
          </Panel>
        ) : (
          <Loading label={t('loading')} />
        )}
      </>
    )
  const euros = (cents: number) => euro(cents, locale)
  const source = (kind: Source, mode: PaymentMode) =>
    (kind === 'bank' ? t('payBank') : sourceNames[kind]) + (mode === 'test' ? ' · ' + t('payTest') : '')
  // A replaced account stays until its key is removed.
  const rows = lines.flatMap((line): Line[] => {
    const mine = data.accounts.filter((a) => a.provider === line.provider && a.mode === line.mode)
    const current = mine.find((a) => !a.retiredAt)
    return [
      current ? { ...line, account: current } : line,
      ...mine.filter((a) => a.retiredAt && a.hint).map((account) => ({ ...line, account })),
    ]
  })
  const live = data.accounts.some((a) => a.mode === 'live' && !a.retiredAt)
  const columns: Column<Line>[] = [
    {
      id: 'name',
      title: t('payAdminProvider'),
      mobile: true,
      display: (line) => (
        <Two top={sourceNames[line.provider]} sub={t(line.mode === 'live' ? 'payLive' : 'payTest')} />
      ),
    },
    {
      id: 'state',
      title: t('payState'),
      mobile: true,
      display: (line) => {
        const [label, tone] = stateOf(line)
        return <span className={'state-text ' + tone}>{t(label)}</span>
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
      // The word leaves on a small screen, the name stays for assistive technology.
      display: (line) => {
        const label = t(line.account ? 'prvEdit' : 'prvSetUp')
        const mode = t(line.mode === 'live' ? 'payLive' : 'payTest')
        return (
          <Button
            icon={line.account ? 'settings' : 'plus'}
            aria-label={`${label}: ${sourceNames[line.provider]}, ${mode}`}
            onClick={() => setOpen({ kind: 'account', line })}
          >
            <span className="desktop">{label}</span>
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
  const missing = live && !data.saleApproval
  const { seller } = data
  // Only an own sale needs the details. Polar sells itself.
  const unnamed =
    !seller?.active && data.accounts.some((a) => a.provider === 'stripe' && !a.retiredAt && a.current)
  return (
    <>
      <PageHeader
        title={t('payAdmin')}
        actions={
          data.saleApproval &&
          seller?.active && (
            <Button icon="plus" onClick={() => setOpen({ kind: 'transfer' })}>
              {t('payBankBook')}
            </Button>
          )
        }
      />
      {(missing || unnamed || data.refunds.length > 0 || data.reviews.length > 0) && (
        <Panel title={t('adTodo')} className="ad-list">
          <ul className="ad-rows ad-problems">
            {missing && (
              <li>
                <Icon name="warning" />
                <Two top={t('payApprovalMissing')} sub={t('payApprovalMissingText')} />
                <span className="ad-end">
                  <Button onClick={() => setOpen({ kind: 'approval' })}>{t('payEnter')}</Button>
                </span>
              </li>
            )}
            {unnamed && (
              <li>
                <Icon name="warning" />
                <Two top={t('csMissing')} sub={t('csMissingText')} />
                <span className="ad-end">
                  <Button onClick={() => setOpen({ kind: 'seller' })}>{t('payEnter')}</Button>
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
      <Panel title={t('payAdminProviders')} className="ad-list pay-accounts">
        <DataTable
          caption={t('payAdminProviders')}
          columns={columns}
          rows={rows}
          identify={(line) => line.account?.id ?? line.provider + line.mode}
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
              <Button onClick={() => setOpen({ kind: 'seller' })}>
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
      {data.saleApproval && (
        <Panel title={t('payApproval')} className="ad-list">
          <ul className="ad-rows">
            <Row top={data.saleApproval} sub={t('payApprovalText')}>
              <Button onClick={() => setOpen({ kind: 'approval' })}>{t('prvEdit')}</Button>
            </Row>
          </ul>
        </Panel>
      )}
      {open?.kind === 'account' && <Account board={board} data={data} line={open.line} close={close} />}
      {open?.kind === 'approval' && <Approval board={board} stored={data.saleApproval} close={close} />}
      {open?.kind === 'seller' && (
        <Seller
          settings={data}
          close={close}
          failure={refused}
          save={(input) => board.run(board.api.command({ action: 'saveSeller', ...input }))}
        />
      )}
      {open?.kind === 'transfer' && <Transfer board={board} close={close} />}
      {open?.kind === 'refund' && open.refund.proof === 'waiting' && (
        <Dialog title={t('payDecideTitle')} close={close} closeLabel={t('close')}>
          <div className="stack">
            <Two {...refundText(open.refund)} />
            <p>{waitText(open.refund)}</p>
            <p className="sub">{t('payWaitingDo')}</p>
            <div className="actions end">
              <Button onClick={close}>{t('close')}</Button>
              <Dashboard {...atStripe(open.refund)} />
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
      top: t('payWants', { name: refund.organization, amount: euros(refund.netCents) }),
      sub: t(text[refund.proof], {
        amount: euros(refund.grossCents),
        date: displayDate(refund.paidAt, locale),
        source: source(refund.provider, refund.mode),
        until: displayDate(refund.decideAt ?? undefined, locale),
      }),
    }
  }
  function waitText({ decideAt }: Refund) {
    return decideAt === null
      ? t('payWaitingEarlier')
      : t('payWaiting', { until: displayDate(decideAt, locale) })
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

// Only an order at Stripe can stay without an answer.
const atStripe = ({ mode, paymentId }: Refund) => ({
  provider: 'stripe' as const,
  mode,
  path: '/payments/' + encodeURIComponent(paymentId),
})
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
      onClick={() => window.open(dashboards[provider][mode] + path, '_blank', 'noopener')}
    >
      {t('payOpenAt', { provider: sourceNames[provider] })}
    </Button>
  )
}

const stops = {
  disable: ['payDisableText', 'payDisable'],
  retire: ['payRetireText', 'payRetire'],
  forget: ['payForgetText', 'payForget'],
} as const
// Why the last check failed.
function Outcome({ account: { testedAt, testOutcome } }: { account: PaymentAccount }) {
  const { t, locale } = useSessionPage()
  if (!testedAt || !testOutcome || testOutcome === 'ok') return null
  return (
    <p className="sub">
      {displayDate(testedAt, locale)}: {t(answers[testOutcome])}
    </p>
  )
}
// The address for messages exists once the account is stored, and only where the
// installation can be reached from outside.
function Messages({
  name,
  prefix,
  account,
  secret,
  change,
}: {
  name: string
  prefix: string | null
  account?: PaymentAccount
  secret: string
  change: (value: string) => void
}) {
  const { t } = useSessionPage()
  const [copied, setCopied] = useState(false)
  if (!prefix) return <p className="sub">{t('payNoHook', { provider: name })}</p>
  if (!account) return <p className="sub">{t('payHookLater')}</p>
  const hook = prefix + account.hook
  return (
    <>
      <div className="pc-command">
        <header>
          <span>{t('payHook', { provider: name })}</span>
          <Button
            variant="ghost"
            icon={copied ? 'check' : 'copy'}
            onClick={() => {
              navigator.clipboard.writeText(hook).then(
                () => setCopied(true),
                () => undefined,
              )
            }}
          >
            {t(copied ? 'copied' : 'pcCopy')}
          </Button>
        </header>
        <code tabIndex={0}>{hook}</code>
      </div>
      <Field
        type="password"
        name="payment-hook"
        autoComplete="off"
        label={t('payHookSecret')}
        value={secret}
        change={change}
        maxLength={1024}
        optional
        {...(account.hookSet && { placeholder: t('payStoredPlain') })}
      />
    </>
  )
}

// Our own sale needs a seller on the invoice, also for a test.
function openPoints(
  { seller, saleApproval }: PaymentBoard,
  provider: PaymentProviderKind,
  mode: PaymentMode,
) {
  const unnamed = provider === 'stripe' && !seller?.active
  return { unnamed, blocked: unnamed || (mode === 'live' && !saleApproval) }
}
// What this access does for customers, now or once it is switched on.
function effect(mode: PaymentMode, blocked: boolean, unnamed: boolean, account?: PaymentAccount): Label {
  if (unnamed) return 'csNeeded'
  if (mode === 'test') return 'payTestOperator'
  if (blocked) return 'payNotReady'
  return account?.enabled ? 'payLiveOn' : 'payLiveNote'
}

function Account({
  board: { api, run },
  data,
  line: { provider, mode, account },
  close,
}: {
  board: Board
  data: PaymentBoard
  line: Line
  close: () => void
}) {
  const { t } = useSessionPage()
  const [id] = useState(() => account?.id ?? crypto.randomUUID())
  const [key, setKey] = useState('')
  const [product, setProduct] = useState('')
  const [hookSecret, setHookSecret] = useState('')
  const [approval, setApproval] = useState('')
  const [tried, setTried] = useState(false)
  const name = sourceNames[provider]
  const title = name + ' · ' + t(mode === 'live' ? 'payLive' : 'payTest')
  const version = account?.version ?? 0
  const [stopping, setStopping] = useState<keyof typeof stops>()
  const action = stopping ?? (account?.retiredAt ? 'forget' : undefined)
  if (account && action)
    return (
      <Form
        title={title}
        label={t(stops[action][1])}
        ready
        close={close}
        run={() => run(api.command({ action, id: account.id, version }))}
        failure={refused}
      >
        <p className="sub">{t(stops[action][0], { provider: name })}</p>
      </Form>
    )
  const { unnamed, blocked } = openPoints(data, provider, mode)
  const productId = product.trim().toLowerCase()
  const validProduct = !productId || /^[0-9a-f-]{36}$/.test(productId)
  const input: SavePaymentAccount = {
    id,
    provider,
    mode,
    version,
    enable: !blocked,
    ...(key.trim() && { key: key.trim() }),
    ...(productId && { product: productId }),
    ...(hookSecret.trim() && { hookSecret: hookSecret.trim() }),
    ...(approval.trim() && { approval: approval.trim() }),
  }
  const ready =
    validProduct &&
    (!!account?.hint || !!input.key) &&
    (provider !== 'polar' || !!account?.product || !!productId)
  const saved = account?.hint ? t('payStored', { hint: account.hint }) : undefined
  return (
    <Form
      title={title}
      label={t(blocked || account?.enabled ? 'paySave' : 'paySwitchOn')}
      ready={ready}
      close={close}
      run={() => {
        setTried(true)
        return run(api.save(input))
      }}
      failure={refused}
    >
      <Field
        type="password"
        name="payment-key"
        autoComplete="off"
        label={t('payKeyFrom', { provider: name })}
        value={key}
        change={setKey}
        maxLength={1024}
        optional
        {...(saved && { placeholder: saved })}
      />
      {provider === 'polar' && (
        <Field
          type="text"
          autoComplete="off"
          label={t('payProduct')}
          value={product}
          change={setProduct}
          maxLength={36}
          optional
          {...(account?.product && { placeholder: account.product })}
        />
      )}
      <Messages
        name={name}
        prefix={data.hookPrefix}
        {...(account && { account })}
        secret={hookSecret}
        change={setHookSecret}
      />
      {mode === 'live' && (
        <Field
          type="text"
          autoComplete="off"
          label={t('payAgreed', { provider: name })}
          value={approval}
          change={setApproval}
          maxLength={500}
          optional
          {...(account?.approval && { placeholder: account.approval })}
        />
      )}
      <p className="sub">{t(effect(mode, blocked, unnamed, account), { provider: name })}</p>
      {/* A refusal of this attempt already stands above the buttons. */}
      {account && !tried && <Outcome account={account} />}
      {account && (
        <div className="actions">
          {account.enabled && <Button onClick={() => setStopping('disable')}>{t('payDisable')}</Button>}
          <Button variant="link" onClick={() => setStopping('retire')}>
            {t('payRetire')}
          </Button>
        </div>
      )}
    </Form>
  )
}

function Approval({
  board: { api, run },
  stored,
  close,
}: {
  board: Board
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
  board: Board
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
  // Declining pays nothing out, so nobody has to look at Stripe for it.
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
          <Dashboard {...atStripe(refund)} variant="plain" />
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
function Transfer({ board: { api, transfer }, close }: { board: Board; close: () => void }) {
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
