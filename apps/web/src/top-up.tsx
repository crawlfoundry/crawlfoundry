import { useReviewed } from '@crawlfoundry/ui'
import { amountOf } from './order-money-data.ts'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CheckoutId } from '@crawlfoundry/contracts/checkout'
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
} from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { connectStart } from './connect-return.tsx'
import { CreditBreakdown, TopUpPlan } from './credit-breakdown.tsx'
import { displayDate } from './context.ts'
import { useInvoices } from './customer-invoice-api.ts'
import { blockText, InvoiceDetailsForm } from './customer-invoice-details.tsx'
import type { Label } from './messages.ts'
import type { OrganizationPage } from './organization-context.ts'
import { euro, parseEurCents } from './order-money.tsx'
import { pagerText } from './overview-pager.ts'
import { returnPage } from './return-page.ts'
import { openDocument, sourceNames, usePayments, type TopUpPage } from './top-up-data.ts'
import { TopUpResult } from './top-up-result.tsx'
import './customer-invoice.css'
import './top-up.css'

export function BalanceDetails(page: OrganizationPage) {
  const { query } = usePayments(page)
  return query.data ? <CreditBreakdown {...page} payments={query.data} /> : null
}

export { sourceNames }

// Where the window leads back to: the last page of this tab, or the installation it was opened from.
function startFrom(page: TopUpPage) {
  const returnPath = returnPage(page.path)
  return returnPath ? { returnPath } : connectStart(page)
}

// Without a provider and without a purchase the page stays as it is.
export function TopUpButton({
  variant = 'plain',
  balance,
  total,
  renew,
  inPlace,
  children,
  ...page
}: TopUpPage & {
  variant?: 'primary' | 'plain'
  balance?: number | null
  total?: number | undefined
  renew?: () => unknown
  inPlace?: { open: boolean; back: () => void }
  children?: ReactNode
}) {
  const { t, go, path, search } = page
  const [open, setOpen] = useState<'window' | 'page' | undefined>(inPlace?.open ? 'page' : undefined)
  const [checkout, setCheckout] = useState<string>()
  const [again, setAgain] = useState(false)
  const { query } = usePayments(page)
  const returned = !!search.payment
  const close = () => {
    if (checkout && renew) Promise.resolve().then(renew).catch(page.feed.fail)
    setCheckout(undefined)
    setOpen(undefined)
    setAgain(false)
    inPlace?.back()
    if (returned) go(path, { ...search, payment: undefined, checkout: undefined, left: undefined }, true)
  }
  const view = query.data
  const offered = !!view?.accounts.length
  // Before the first purchase the funds report can omit an unopened wallet.
  const current = balance === null && offered ? view?.availableCents : balance
  if (current == null && !offered && !returned) return children ?? null
  const inside = open === 'page'
  // The simulated page names the purchase beside the word that it was left.
  const named = search.payment === 'cancelled' ? search.checkout : search.payment
  const id = CheckoutId.safeParse(checkout ?? named).data
  const result = !!checkout || returned
  const order = view && (
    <Order
      {...page}
      payments={view}
      totalBalance={total}
      resume={
        inside
          ? (next) => {
              setCheckout(next)
              setAgain(false)
            }
          : undefined
      }
    />
  )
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
        <Button
          className="pay-open"
          variant={variant}
          icon="plus"
          onClick={(event) => setOpen(event.currentTarget.closest('dialog') ? 'page' : 'window')}
        >
          {t('payTopUp')}
        </Button>
      )}
      {(open || result) && (
        <Dialog
          title={t(result ? 'payPurchase' : 'payTopUp')}
          settled={result}
          close={close}
          closeLabel={t('close')}
        >
          {result ? (
            <>
              <TopUpResult
                key={id}
                {...page}
                id={id}
                left={!checkout && (search.payment === 'cancelled' || !!search.left)}
                inside={inside}
                again={offered ? () => setAgain(true) : undefined}
                close={close}
              />
              {/* A page of the same window, the result stays below it. */}
              {again && (
                <Dialog title={t('payTopUp')} close={() => setAgain(false)} closeLabel={t('close')}>
                  {order}
                </Dialog>
              )}
            </>
          ) : (
            order
          )}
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
  const netCents = /^[1-9]\d{0,2}$/.test(amount) ? (amountOf(amount) ?? 0) : 0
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
    selected: valid && account?.mode === 'live' ? netCents : 0,
    askCompany: !privateBuyer && (flexible || !confirmed),
    previouslyConfirmed: !flexible && confirmed,
  }
}

function AmountOptions({
  choice,
  payments,
  busy,
  clear,
  t,
  locale,
}: Pick<TopUpPage, 't' | 'locale'> & {
  choice: ReturnType<typeof useTopUpChoice>
  payments: PaymentView
  busy: boolean
  clear: () => void
}) {
  const { accounts, account, flexible, amount, setAmount, netCents } = choice
  if (!account) return null
  const euros = (cents: number) => euro(cents, locale)
  return (
    <>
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
      <TopUpPlan
        payments={payments}
        t={t}
        locale={locale}
        selected={choice.selected}
        trial={account.mode === 'test'}
      />
      {accounts.length > 1 && (
        <Segments
          label={t('payWith')}
          value={account.id}
          change={(id) => {
            if (busy) return
            choice.select(id)
            clear()
          }}
          options={accounts.map((a) => ({
            value: a.id,
            label: sourceNames[a.provider] + (a.mode === 'test' ? ' · ' + t('payTest') : ''),
          }))}
        />
      )}
    </>
  )
}

function needsInvoiceDetails(own: boolean, editing: boolean, block: PaymentView['quoteBlock']) {
  return own && (editing || block?.blocked === 'profile')
}

function Order({
  payments,
  totalBalance,
  resume,
  ...page
}: TopUpPage & {
  payments: PaymentView
  totalBalance: number | undefined
  resume: ((id: string) => void) | undefined
}) {
  const { t, locale } = page
  const { api, query } = usePayments(page)
  const { quoteBlock, privateBuyer, availableCents, debtCents } = payments
  const choice = useTopUpChoice(payments)
  const { accounts, account, flexible, own, quote, netCents, valid, forCompany } = choice
  const [busy, setBusy] = useState(false)
  const [warning, setWarning] = useState<Label>()
  const [editing, setEditing] = useState(false)
  const [reviewing, review] = useState(false)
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
  const asking = needsInvoiceDetails(own, editing, quoteBlock)
  const seen = useReviewed(reviewing && !asking && choice.ready ? netCents : undefined)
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
  if (!account) return <Outcome title={t('payBlockUnavailable')} />
  const provider = sourceNames[account.provider]
  const euros = (cents: number) => euro(cents, locale)
  async function pay() {
    if (!account || !choice.ready || busy) return
    // Keep the draft in this tab. The same checkout and receipt checks apply.
    const tab = resume && window.open('', '_blank')
    if (resume && !tab) return setWarning('payAllowTab')
    if (tab) tab.opener = null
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
        ...startFrom(page),
      })
      if (started.ok) {
        if (!tab || !resume) return window.location.assign(started.url)
        tab.location.replace(started.url)
        return resume(started.id)
      }
      order.current.key = ''
      setWarning(blocks[started.reason])
      if (started.reason === 'price_changed') await query.refetch()
    } catch (error) {
      setWarning(errorLabel(error))
    }
    tab?.close()
    setBusy(false)
  }
  const merchant = accounts.find((a) => a.seller !== 'operator')
  // Without details there is no price yet, so they are asked for right here.
  const amounts = (
    <AmountOptions
      choice={choice}
      payments={payments}
      busy={busy}
      clear={() => setWarning(undefined)}
      t={t}
      locale={locale}
    />
  )
  if (!reviewing)
    return (
      <div className="stack pay-page">
        {amounts}
        {!valid && <Notice alert title={t('payCustomRange')} />}
        <div className="actions end">
          <Button variant="primary" disabled={!valid} onClick={() => review(true)}>
            {t('payReviewOrder')}
          </Button>
        </div>
      </div>
    )
  return (
    <div className="stack pay-page">
      {!editing && (
        <Button variant="link" disabled={busy} onClick={() => review(false)}>
          {t('payChangeOrder')}
        </Button>
      )}
      {asking ? (
        details(quoteBlock?.blocked === 'profile' ? undefined : () => setEditing(false))
      ) : (
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault()
            if (seen) pay().catch(page.feed.fail)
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
            <Button
              review={netCents}
              type="submit"
              variant="primary"
              icon="external"
              disabled={busy || !choice.ready}
            >
              {t('payContinue', { provider })}
            </Button>
            <p className="sub">
              {choice.previouslyConfirmed && t('payConfirmed') + ' '}
              {t(own ? 'paySellerOwn' : 'paySeller', { provider })}
              {resume && ' ' + t('payNewTab')}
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

function Outcome({ title }: { title: string }) {
  return (
    <div className="pay-outcome" role="status">
      <span className="pay-mark">
        <Icon name="info" />
      </span>
      <strong>{title}</strong>
    </div>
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
