import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  packages,
  TopUpCents,
  type PaymentBlock,
  type PaymentView,
  type PurchaseItem,
} from '@crawlfoundry/contracts/payments'
import {
  Button,
  Check,
  DataTable,
  Dialog,
  Field,
  Icon,
  Loading,
  Notice,
  Pager,
  Panel,
  Radio,
  Segments,
  type Column,
  type SymbolName,
} from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { displayDate } from './context.ts'
import { useInvoices } from './customer-invoice-api.ts'
import { blockText, InvoiceDetailsForm } from './customer-invoice-details.tsx'
import type { Label } from './messages.ts'
import type { OrganizationPage } from './organization-context.ts'
import { euro, parseEurCents } from './order-money.tsx'
import { pagerText } from './overview-pager.ts'
import { paymentApi } from './payments-api.ts'
import './customer-invoice.css'
import './top-up.css'

// Also inside a purchase of a website, which knows the organization but not its whole view.
type TopUpPage = Omit<OrganizationPage, 'view' | 'change'> & {
  view: Pick<OrganizationPage['view'], 'organization'>
}

export const sourceNames = { polar: 'Polar', stripe: 'Stripe' } as const

function usePayments({ data, generation, view }: TopUpPage, page = 1) {
  const { organization: o } = view
  const scope = [generation, o.organizationId, o.accessRevision]
  const api = paymentApi(data.identity.session, o)
  const cache = useQueryClient()
  const query = useQuery({
    queryKey: ['payments', ...scope, page],
    queryFn: ({ signal }) => api.page(page, signal),
    enabled: o.level !== 'customer' && o.billing,
    retry: false,
    gcTime: 0,
    refetchInterval: 15000,
  })
  // Every figure that a purchase or refund can move.
  const refresh = () =>
    Promise.all(
      ['payments', 'balance', 'spending', 'available', 'connect-welcome'].map((key) =>
        cache.invalidateQueries({ queryKey: [key, ...scope] }),
      ),
    )
  return { api, query, refresh, scope }
}

// Without a provider and without a purchase the page stays as it is.
export function TopUpButton({
  variant = 'plain',
  balance,
  total,
  ...page
}: TopUpPage & { variant?: 'primary' | 'plain'; balance?: number | null; total?: number | undefined }) {
  const { t, go, path, search } = page
  const [open, setOpen] = useState(false)
  const { query } = usePayments(page)
  const returned = search.payment
  const close = () => {
    setOpen(false)
    if (returned) go(path, { ...search, payment: undefined }, true)
  }
  const view = query.data
  const offered = !!view?.accounts.length
  // Before the first purchase the funds report can omit an unopened wallet.
  const current = balance === null && offered ? view?.availableCents : balance
  if (current == null && !offered && !returned) return null
  return (
    <>
      {total !== undefined && current != null && total !== current && (
        <span className="pay-available">
          {t('payTotalBalance')} <strong>{euro(total, page.locale)}</strong>
        </span>
      )}
      {current != null && (
        <span className="pay-available">
          {t('fundsReady')} <strong>{euro(current, page.locale)}</strong>
        </span>
      )}
      {offered && (
        <Button variant={variant} icon="plus" onClick={() => setOpen(true)}>
          {t('payTopUp')}
        </Button>
      )}
      {(open || returned) && (
        <Dialog
          title={t(returned && !open ? 'payPurchase' : 'payTopUp')}
          close={close}
          closeLabel={t('close')}
        >
          {open && view ? (
            <Order {...page} payments={view} totalBalance={total} />
          ) : returned === 'cancelled' ? (
            <Outcome icon="info" title={t('payLeft')} text={t('payLeftText')}>
              {offered && (
                <Button variant="primary" onClick={() => setOpen(true)}>
                  {t('payAgain')}
                </Button>
              )}
              <Button onClick={close}>{t('close')}</Button>
            </Outcome>
          ) : returned ? (
            <Returned key={returned} {...page} id={returned} close={close} />
          ) : null}
        </Dialog>
      )}
    </>
  )
}

const blocks: Record<PaymentBlock, Label> = {
  unavailable: 'payBlockUnavailable',
  business_only: 'payBlockBusiness',
  details_missing: 'payBlockDetails',
  blocked: 'payBlockTax',
  price_changed: 'payBlockPrice',
  conflict: 'payBlockConflict',
  limit_reached: 'payBlockLimit',
}

function hostedPolar(a: PaymentView['accounts'][number]) {
  return a.provider === 'polar' && a.seller === 'polar'
}

function useTopUpChoice(payments: PaymentView) {
  const { privateBuyer, confirmed } = payments
  const accounts = privateBuyer ? payments.accounts.filter(hostedPolar) : payments.accounts
  const [amount, setAmount] = useState('20')
  const [accountId, setAccount] = useState(accounts[0]?.id)
  const [business, setBusiness] = useState(false)
  const account = accounts.find((a) => a.id === accountId) ?? accounts[0]
  const flexible = !!account && hostedPolar(account)
  const netCents = /^[1-9]\d{0,2}$/.test(amount) ? Number(amount) * 100 : 0
  const preset = packages.some((c) => c === netCents)
  const valid = flexible ? TopUpCents.safeParse(netCents).success : preset
  const forCompany = flexible ? !privateBuyer && business : confirmed || business
  const own = account?.seller === 'operator'
  const quote = own ? payments.quotes.find((q) => q.netCents === netCents) : undefined
  const ready = valid && (!own || !!quote) && (flexible || forCompany)
  function select(id: string) {
    setAccount(id)
    setBusiness(false)
    if (!preset) setAmount('20')
  }
  return {
    accounts,
    account,
    select,
    flexible,
    own,
    quote,
    amount,
    setAmount,
    netCents,
    valid,
    ready,
    business,
    setBusiness,
    forCompany,
    askCompany: !privateBuyer && (flexible || !confirmed),
    previouslyConfirmed: !flexible && confirmed,
  }
}

function Order({
  payments,
  totalBalance,
  ...page
}: TopUpPage & { payments: PaymentView; totalBalance: number | undefined }) {
  const { t, locale } = page
  const { api, query } = usePayments(page)
  const { quoteBlock, privateBuyer, availableCents, debtCents } = payments
  const choice = useTopUpChoice(payments)
  const { accounts, account, flexible, own, quote, amount, setAmount, netCents, valid, forCompany } =
    choice
  const [busy, setBusy] = useState(false)
  const [warning, setWarning] = useState<Label>()
  const [editing, setEditing] = useState(false)
  // Repeating the same order after a lost answer must not open a second purchase.
  const order = useRef({ key: '', requestId: '' })
  // The browser may bring this page back as it was left.
  useEffect(() => {
    const shown = (event: PageTransitionEvent) => event.persisted && setBusy(false)
    window.addEventListener('pageshow', shown)
    return () => window.removeEventListener('pageshow', shown)
  }, [])
  const sold = accounts.some((a) => a.seller === 'operator')
  const invoices = useInvoices(page, 1, (privateBuyer && !accounts.length) || sold).query
  const profile = invoices.data?.profile
  const details = (close?: () => void) =>
    profile === undefined ? (
      <LoadedDetails page={page} query={invoices} />
    ) : (
      <InvoiceDetailsForm
        {...page}
        profile={profile}
        submit="ciSaveContinue"
        {...(close && { close })}
        saved={() => {
          setEditing(false)
          return Promise.resolve(undefined)
        }}
      />
    )
  if (privateBuyer && !accounts.length)
    return (
      <div className="stack">
        <Notice icon="info" title={t('payPrivate')} description={t('payPrivateText')} />
        {details()}
      </div>
    )
  if (!account) return <Outcome icon="info" title={t('payBlockUnavailable')} />
  const provider = sourceNames[account.provider]
  const euros = (cents: number) => euro(cents, locale)
  async function pay() {
    if (!account || !choice.ready || busy) return
    setBusy(true)
    setWarning(undefined)
    const key = [account.id, netCents, quote?.grossCents, forCompany].join('/')
    if (order.current.key !== key) order.current = { key, requestId: crypto.randomUUID() }
    try {
      const started = await api.start({
        requestId: order.current.requestId,
        accountId: account.id,
        netCents,
        grossCents: quote?.grossCents ?? null,
        business: forCompany,
        locale,
      })
      if (started.ok) return window.location.assign(started.url)
      order.current.key = ''
      setWarning(blocks[started.reason])
      if (started.reason === 'price_changed') await query.refetch()
    } catch (error) {
      setWarning(errorLabel(error))
    }
    setBusy(false)
  }
  const merchant = accounts.find((a) => a.seller !== 'operator')
  // Without details there is no price yet, so they are asked for right here.
  const asking = own && (editing || quoteBlock?.blocked === 'profile')
  return (
    <div className="stack">
      <fieldset className={flexible ? 'pay-packages pay-flexible' : 'pay-packages'} disabled={busy}>
        <legend>{t('payHowMuch')}</legend>
        {(flexible ? [500, ...packages] : packages).map((cents) => (
          <Radio
            key={cents}
            label={euros(cents)}
            name="package"
            checked={netCents === cents}
            change={() => setAmount(String(cents / 100))}
          />
        ))}
      </fieldset>
      {flexible && (
        <Field
          type="text"
          label={t('payCustom')}
          inputMode="numeric"
          value={amount}
          change={setAmount}
          disabled={busy}
        />
      )}
      {accounts.length > 1 && (
        <Segments
          label={t('payWith')}
          value={account.id}
          change={(id) => {
            if (busy) return
            choice.select(id)
            setWarning(undefined)
          }}
          options={accounts.map((a) => ({
            value: a.id,
            label: sourceNames[a.provider] + (a.mode === 'test' ? ' · ' + t('payTest') : ''),
          }))}
        />
      )}
      {asking ? (
        details(quoteBlock?.blocked === 'profile' ? undefined : () => setEditing(false))
      ) : (
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault()
            pay().catch(page.feed.fail)
          }}
        >
          <dl className="pay-sum">
            <dt>{t('fundsReady')}</dt>
            <dd>{euros(availableCents)}</dd>
            <dt>{t('payAmountAdded')}</dt>
            <dd>{valid ? euros(netCents) : '–'}</dd>
            {quote && (
              <>
                <dt>{t('payTax')}</dt>
                <dd>{euros(quote.taxCents)}</dd>
                <dt className="pay-total">{t('payTotal')}</dt>
                <dd className="pay-total">{euros(quote.grossCents)}</dd>
              </>
            )}
            {debtCents > 0 && (
              <>
                <dt>{t('payDebt')}</dt>
                <dd>−{euros(debtCents)}</dd>
              </>
            )}
            {valid &&
              account.mode === 'live' &&
              (totalBalance === undefined || totalBalance === availableCents) && (
                <>
                  <dt>{t('payAfter')}</dt>
                  <dd>{euros(availableCents + Math.max(0, netCents - debtCents))}</dd>
                </>
              )}
          </dl>
          {!valid && <Notice alert title={t('payCustomRange')} />}
          {!own && <p className="sub">{t('payTaxThere', { provider })}</p>}
          {account.mode === 'test' && <p className="sub">{t('payTestNote')}</p>}
          {own && profile && (
            <p className="ci-billed sub">
              <span>{t('ciBilledTo', { name: profile.name, city: profile.city })}</span>
              <Button variant="link" disabled={busy} onClick={() => setEditing(true)}>
                {t('ciChange')}
              </Button>
            </p>
          )}
          {own && !quote && (
            <Notice
              icon="info"
              title={
                quoteBlock
                  ? blockText(quoteBlock, t, locale, merchant && sourceNames[merchant.provider])
                  : t('payBlockUnavailable')
              }
            />
          )}
          {choice.askCompany && (
            <div className="pay-confirm">
              <Check
                label={t(flexible ? 'payCompanyOptional' : 'payBusiness')}
                note={t(flexible ? 'payCompanyOptionalNote' : 'payBlockBusiness')}
                checked={choice.business}
                change={choice.setBusiness}
              />
            </div>
          )}
          {warning && <Notice alert title={t(warning)} />}
          <div className="pay-go">
            <Button type="submit" variant="primary" icon="external" disabled={busy || !choice.ready}>
              {t('payContinue', { provider })}
            </Button>
            <p className="sub">
              {choice.previouslyConfirmed && t('payConfirmed') + ' '}
              {t(own ? 'paySellerOwn' : 'paySeller', { provider })}
            </p>
          </div>
        </form>
      )}
    </div>
  )
}

function LoadedDetails({
  page: { t },
  query,
}: {
  page: TopUpPage
  query: ReturnType<typeof useInvoices>['query']
}) {
  if (!query.isError) return <Loading label={t('loading')} />
  return (
    <Notice
      alert
      title={t(errorLabel(query.error))}
      action={
        <Button
          icon="refresh"
          onClick={() => {
            query.refetch().catch(() => undefined)
          }}
        >
          {t('retry')}
        </Button>
      }
    />
  )
}

function Outcome({
  icon,
  tone = 'neutral',
  title,
  text,
  children,
}: {
  icon: SymbolName
  tone?: 'neutral' | 'info' | 'good' | 'warn'
  title: string
  text?: string
  children?: ReactNode
}) {
  return (
    <div className="pay-outcome" role="status">
      <span className={'pay-mark ' + tone}>
        <Icon name={icon} />
      </span>
      <strong>{title}</strong>
      {text && <p className="sub">{text}</p>}
      {children && <div className="actions">{children}</div>}
    </div>
  )
}

// The address only names the purchase. Whether it is paid comes from the server,
// which asks the provider.
function Returned({ id, close, ...page }: TopUpPage & { id: string; close: () => void }) {
  const { t, locale } = page
  const { api, query, refresh, scope } = usePayments(page)
  const [since] = useState(() => Date.now())
  const status = useQuery({
    queryKey: ['payment', ...scope, id],
    queryFn: ({ signal }) => api.check(id, signal),
    retry: false,
    gcTime: 0,
    refetchInterval: ({ state }) =>
      state.data && state.data.state !== 'checking' ? false : Date.now() - since < 60000 ? 3000 : 15000,
  })
  const state = status.data?.state
  const { fail } = page.feed
  const renew = useRef(refresh)
  useEffect(() => {
    renew.current = refresh
  })
  useEffect(() => {
    if (state === 'paid') renew.current().catch(fail)
  }, [state, fail])
  const done = (variant: 'primary' | 'plain', label: Label) => (
    <Button variant={variant} onClick={close}>
      {t(label)}
    </Button>
  )
  if (status.isError && !status.data)
    return (
      <Outcome icon="clock" title={t('payUnread')} text={t('payUnreadText')}>
        {done('plain', 'close')}
      </Outcome>
    )
  const { data } = status
  const provider = data && data.provider !== 'bank' ? sourceNames[data.provider] : t('payProvider')
  if (data?.state === 'paid') {
    const amount = euro(data.netCents, locale)
    const available = query.data && !query.isFetching ? query.data.availableCents : undefined
    return data.usable ? (
      <Outcome
        icon="done"
        tone="good"
        title={t('payDone', { amount })}
        {...(available !== undefined && {
          text: t('payDoneText', { amount: euro(available, locale) }),
        })}
      >
        {done('primary', 'payFinish')}
      </Outcome>
    ) : (
      <Outcome icon="done" tone="good" title={t('payTestDone', { amount })} text={t('payTestDoneText')}>
        {done('primary', 'payFinish')}
      </Outcome>
    )
  }
  if (data?.state === 'review')
    return (
      <Outcome icon="clock" tone="warn" title={t('payReview')} text={t('payReviewText')}>
        {done('plain', 'close')}
      </Outcome>
    )
  return status.dataUpdatedAt - since > 45000 ? (
    <Outcome icon="clock" tone="info" title={t('payLong')} text={t('payLongText', { provider })}>
      {done('plain', 'close')}
    </Outcome>
  ) : (
    <Outcome
      icon="loading"
      tone="info"
      title={t('payChecking')}
      text={t('payCheckingText', { provider })}
    >
      {done('plain', 'close')}
    </Outcome>
  )
}

type State = { label: Label; tone: 'teal' | 'amber' | 'red' | 'neutral'; amount?: number }
function stateOf(item: PurchaseItem): State {
  if (item.review) return { label: 'payStateReview', tone: 'amber' }
  if (item.dispute === 'open') return { label: 'payStateDispute', tone: 'amber' }
  if (item.dispute === 'lost') return { label: 'payStateLost', tone: 'red' }
  if (item.pendingCents) return { label: 'payStateAsked', tone: 'neutral', amount: item.pendingCents }
  if (item.refundedNetCents)
    return item.refundedNetCents >= item.netCents
      ? { label: 'payStateRefunded', tone: 'neutral' }
      : { label: 'payStatePart', tone: 'neutral', amount: item.refundedNetCents }
  // Outside a sample installation a test purchase never adds anything to spend.
  if (item.mode === 'test' && !item.refundableCents)
    return { label: 'payUnusable', tone: 'neutral', amount: item.netCents }
  return { label: 'payStatePaid', tone: 'teal' }
}

const disputed = (item: PurchaseItem) => item.dispute === 'open'
// An open dispute stops all spending, no matter how old the purchase is. Without
// one on the shown page the others are read, but only while nothing is available.
function useDisputed(page: OrganizationPage, view?: PaymentView) {
  const { api, scope } = usePayments(page)
  const shown = view?.items.find(disputed)
  const search = !!view && !shown && view.total > view.items.length && view.availableCents === 0
  const other = useQuery({
    queryKey: ['payments', ...scope, 'disputed'],
    queryFn: async ({ signal }) => {
      for (let number = 1; ; number++) {
        const { items, total } = await api.page(number, signal)
        const found = items.find(disputed)
        if (found || number * 25 >= total) return found ?? null
      }
    },
    enabled: search,
    retry: false,
    gcTime: 0,
    refetchInterval: 60000,
  })
  return shown ?? (search ? other.data : undefined)
}

// The provider that sold the balance keeps the invoice. The tab opens with the
// click, otherwise the browser would block it. A returned label says why not.
export async function openDocument(
  api: ReturnType<typeof paymentApi>,
  id: PurchaseItem['id'],
): Promise<Label | undefined> {
  const tab = window.open('', '_blank')
  if (tab) tab.opener = null
  let warning: Label
  try {
    const found = await api.document(id)
    if (found.state === 'ready') {
      if (tab) tab.location.replace(found.url)
      else window.location.assign(found.url)
      return undefined
    }
    warning = found.state === 'pending' ? 'payInvoicePending' : 'payInvoiceNone'
  } catch (error) {
    warning = errorLabel(error)
  }
  tab?.close()
  return warning
}

export function Purchases(page: OrganizationPage) {
  const { t, locale } = page
  const [number, setNumber] = useState(1)
  const [chosen, setChosen] = useState<PurchaseItem>()
  const [warning, setWarning] = useState<Label>()
  const { api, query } = usePayments(page, number)
  const view = query.data
  const held = useDisputed(page, view)
  const team = { org: page.view.organization.organizationId }
  if (!view?.items.length) return null
  const euros = (cents: number) => euro(cents, locale)
  const actions = (item: PurchaseItem) => (
    <>
      {item.refundableCents > 0 && !item.pendingCents && (
        <Button variant="link" onClick={() => setChosen(item)}>
          {t('payRefund')}
        </Button>
      )}
      {item.paidAt &&
        (item.seller === 'operator' ? (
          <Button
            variant="link"
            href={page.href('/org/rechnungen', team)}
            onClick={() => page.go('/org/rechnungen', team)}
          >
            {t('payInvoice')}
          </Button>
        ) : (
          <Button
            variant="link"
            icon="download"
            onClick={() => {
              setWarning(undefined)
              openDocument(api, item.id).then(setWarning).catch(page.feed.fail)
            }}
          >
            {t('payInvoice')}
          </Button>
        ))}
    </>
  )
  const columns: Column<PurchaseItem>[] = [
    {
      id: 'date',
      title: t('payDate'),
      mobile: true,
      display: (item) => (
        <span className="cell-label">
          <span>{displayDate(item.paidAt ?? item.createdAt, locale)}</span>
          <span className="sub">
            {item.provider === 'bank' ? t('payBank') : sourceNames[item.provider]}
            {item.mode === 'test' && ' · ' + t('payTest')}
          </span>
        </span>
      ),
    },
    {
      id: 'net',
      title: t('payBalance'),
      numeric: true,
      mobile: true,
      display: (item) => euros(item.netCents),
    },
    {
      id: 'gross',
      title: t('payPaid'),
      numeric: true,
      display: (item) => (item.grossCents === null ? '–' : euros(item.grossCents)),
    },
    {
      id: 'state',
      title: t('payState'),
      mobile: true,
      display: (item) => {
        const { label, tone, amount } = stateOf(item)
        return (
          <span className="cell-label">
            <span className={'state-text ' + tone}>
              {t(label, amount === undefined ? {} : { amount: euros(amount) })}
            </span>
            {/* A phone has no room for the column with these two. */}
            <span className="pay-more pay-narrow">{actions(item)}</span>
          </span>
        )
      },
    },
    {
      id: 'more',
      title: '',
      display: (item) => <span className="pay-more">{actions(item)}</span>,
    },
  ]
  return (
    <Panel title={t('payPurchases')} className="pay-list pay-purchases">
      {held && (
        <Notice
          icon="shield"
          tone="amber"
          title={t('payHeld')}
          description={t('payHeldText', {
            date: displayDate(held.paidAt ?? held.createdAt, locale),
          })}
        />
      )}
      {view.debtCents > 0 && (
        <Notice
          icon="info"
          tone="amber"
          title={t('payOwed', { amount: euros(view.debtCents) })}
          description={t('payOwedText')}
        />
      )}
      {warning && <Notice alert title={t(warning)} />}
      <DataTable
        caption={t('payPurchases')}
        columns={columns}
        rows={view.items}
        identify={(item) => item.id}
        empty={null}
      />
      {view.total > 25 && (
        <Pager
          page={number}
          pageSize={25}
          sizes={[25]}
          total={view.total}
          change={({ page: next }) => setNumber(next)}
          text={pagerText(t, locale)}
        />
      )}
      {chosen && <Refund {...page} item={chosen} close={() => setChosen(undefined)} />}
    </Panel>
  )
}

function Refund({ item, close, ...page }: OrganizationPage & { item: PurchaseItem; close: () => void }) {
  const { t, locale, feed } = page
  const { api, refresh } = usePayments(page)
  const [text, setText] = useState(() =>
    (item.refundableCents / 100).toLocaleString(locale, {
      minimumFractionDigits: 2,
      useGrouping: false,
    }),
  )
  const [busy, setBusy] = useState(false)
  const [warning, setWarning] = useState<Label>()
  const cents = parseEurCents(text, item.refundableCents)
  const back =
    cents && item.grossCents !== null ? Math.round((cents * item.grossCents) / item.netCents) : undefined
  async function send(netCents: number) {
    setBusy(true)
    setWarning(undefined)
    try {
      const { result } = await api.refund(item.id, { version: item.version, netCents })
      await refresh()
      if (result === 'ok') return close()
      setWarning(result === 'conflict' ? 'payRefundChanged' : 'payRefundUnavailable')
    } catch (error) {
      setWarning(errorLabel(error))
    }
    setBusy(false)
  }
  return (
    <Dialog title={t('payRefundTitle')} close={close} closeLabel={t('close')}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          if (cents) send(cents).catch(feed.fail)
        }}
      >
        <p className="sub">
          {t(item.provider === 'bank' ? 'payRefundBankText' : 'payRefundText', {
            date: displayDate(item.paidAt ?? item.createdAt, locale),
            amount: euro(item.refundableCents, locale),
          })}
        </p>
        <Field type="text" label={t('payRefundAmount')} value={text} change={setText} maxLength={7} />
        <dl className="pay-sum">
          <dt>{t('payRefundBack')}</dt>
          <dd className="pay-total">{back === undefined ? '–' : euro(back, locale)}</dd>
        </dl>
        {warning && <Notice alert title={t(warning)} />}
        <div className="actions end">
          <Button disabled={busy} onClick={close}>
            {t('cancel')}
          </Button>
          <Button variant="primary" type="submit" disabled={busy || !cents}>
            {t('payRefundSend')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
