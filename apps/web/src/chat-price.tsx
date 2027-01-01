import { useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { z } from 'zod'
import type { GoogleInvoice } from '@crawlfoundry/contracts/ai-payer'
import type { Chat } from '@crawlfoundry/contracts/chat'
import { Button, Icon, Notice } from '@crawlfoundry/ui'
import { googleMost } from './ai-payer-api.ts'
import { payerText } from './balance-wording.ts'
import type { PaidOffer, Offer } from './chat-talk.ts'
import { usePage } from './context.ts'
import { useExpired } from './evidence.tsx'
import { euro, euroOf, GooglePrice } from './order-money.tsx'
import { orgApi } from './organization-api.ts'
import { PurchaseFacts, type PurchaseLine } from './purchase-preview.tsx'
import { TopUpButton } from './top-up.tsx'

// What a conversation may cost, as a part of it. Every figure comes from the server, and only
// the button in place of the field pays.

type Rates = PaidOffer['price']
type Rate = 'inputUsdPer1M' | 'outputUsdPer1M' | 'cacheReadUsdPer1M' | 'cacheWriteUsdPer1M'

// What the balance of the organization holds, for the people who may see it.
function useFunds(enabled: boolean) {
  const { data, site, generation } = usePage()
  const org = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  const visible = enabled && !!org?.billing && org.level !== 'customer' && data.balanceHidden !== true
  const query = useQuery({
    enabled: visible,
    queryKey: ['available', generation, site.organizationId, org?.accessRevision, 'chat'],
    queryFn: ({ signal }) => orgApi(data.identity.session, org!).balance(signal),
    gcTime: 0,
    retry: false,
  })
  const balance = visible && !query.isError ? query.data?.balance : undefined
  return {
    ...{ org, reload: query.refetch },
    cents: balance?.source === 'wallet' ? balance.availableCents : undefined,
  }
}

export function PriceCard({ terms, chat }: { terms: PaidOffer; chat: Chat }) {
  const { t, locale, site } = usePage()
  const { price } = terms
  const wallet = terms.payer === 'wallet'
  const funds = useFunds(wallet)
  const title = useRef<HTMLHeadingElement>(null)
  // The keyboard leaves the field. A second Enter must read the price and never pay it.
  useEffect(() => title.current?.focus({ preventScroll: true }), [])
  const most = euro(terms.maximumCents, locale)
  const rated = (from: Pick<Rates, Rate>, rate: Rate) => euroOf(from[rate], terms.eurPerUsd, locale)
  // A longer request may cost more from some size on.
  const later = (rate: Rate) =>
    price.steps.flatMap((step, i) =>
      step[rate] === (price.steps[i - 1] ?? price)[rate]
        ? []
        : t('chatFrom', {
            tokens: step.fromTokens.toLocaleString(locale),
            price: rated(step, rate),
          }),
    )
  const cache = t('chatCache', {
    read: rated(price, 'cacheReadUsdPer1M'),
    write: rated(price, 'cacheWriteUsdPer1M'),
  })
  const lines: PurchaseLine[] = [
    {
      label: t('chatInput'),
      amount: rated(price, 'inputUsdPer1M'),
      usd: price.inputUsdPer1M,
      note: [...later('inputUsdPer1M'), cache].join(', '),
    },
    {
      label: t('chatOutput'),
      amount: rated(price, 'outputUsdPer1M'),
      usd: price.outputUsdPer1M,
      ...(price.steps.length > 0 && { note: later('outputUsdPer1M').join(', ') }),
    },
  ]
  return (
    <section className="chat-card chat-price" aria-labelledby={'chat-price-' + chat.id}>
      <header>
        <span className="tile teal">
          <Icon name="wallet" />
        </span>
        <div>
          <h3 id={'chat-price-' + chat.id} ref={title} tabIndex={-1}>
            {t(wallet ? 'chatPrice' : 'chatPriceOnce')}
          </h3>
          <span className="sub">{price.model}</span>
        </div>
        <span className="chat-most">
          <b>{most}</b>
          <small className="sub">{t('chatAtMost')}</small>
        </span>
      </header>
      <PurchaseFacts
        currency={terms.currency}
        rate={terms.eurPerUsd}
        lines={[
          ...lines,
          wallet
            ? { label: t('chatMarkup'), amount: t('chatPercent', { value: terms.markupPercent }) }
            : { label: t('chatFee'), amount: euro(terms.feeCents, locale) },
          { label: t('chatReuse'), amount: euro(terms.reuseCents, locale) },
          { label: t('chatMost', { count: terms.maximumRounds }), amount: most },
        ]}
        payer={payerText(t, wallet ? 'wallet' : 'selfhost', site.organization)}
        available={wallet ? (funds.cents ?? terms.availableCents) : terms.availableCents}
        expiresAt={terms.expiresAt}
      />
      <ul className="chat-notes sub">
        <li>{t('chatStored', { days: chat.retentionDays })}</li>
        <li>{t(price.route?.storage === 'none' ? 'chatRouteNone' : 'chatRouteKept')}</li>
        <li>{t('chatStopCost')}</li>
      </ul>
    </section>
  )
}

// With an own key Google sends the bill. What one question may cost there, before it starts.
export function GoogleCard({ google }: { google: z.infer<typeof GoogleInvoice> }) {
  const { t, locale, site } = usePage()
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => title.current?.focus({ preventScroll: true }), [])
  const most = (amount: string) => googleMost(amount, locale, site.eurPerUsd)
  return (
    <section className="chat-card chat-price" aria-labelledby="chat-google">
      <header>
        <span className="tile teal">
          <Icon name="wallet" />
        </span>
        <div>
          <h3 id="chat-google" ref={title} tabIndex={-1}>
            {t('chatPriceOnce')}
          </h3>
          <span className="sub">
            {t('myGoogleRequests', { count: google.quantity, model: google.model })}
          </span>
        </div>
        <span className="chat-most">
          <b>
            <GooglePrice invoice={google}>{most(google.maximum)}</GooglePrice>
          </b>
          <small className="sub">{t('chatAtMost')}</small>
        </span>
      </header>
      <dl className="ai-facts">
        <div>
          <dt>{t('myGooglePayer')}</dt>
          <dd>{t('myGooglePayerText')}</dd>
        </div>
        <div>
          <dt>{t('myGoogleEach')}</dt>
          <dd>{most(google.unitMaximum)}</dd>
        </div>
        <div>
          <dt>{t('myGoogleFee')}</dt>
          <dd>{t('myGoogleFeeText')}</dd>
        </div>
      </dl>
    </section>
  )
}

// Stands where the next question is written, so the decision stays in view beside a long price.
export function PriceDecision({
  terms,
  busy,
  pay,
  renew,
  leave,
  view,
}: {
  terms: Offer
  busy: boolean
  // The field it stands in for also has the line with the view.
  view: boolean
  pay: () => void
  // Asks for a new price once this one is no longer valid.
  renew: () => void
  leave: () => void
}) {
  const { t, locale, site } = usePage()
  const expired = useExpired(terms.expiresAt)
  const google = terms.payer === null ? terms.google : undefined
  return (
    <div className={'chat-ask chat-decision' + (view ? ' with-view' : '')}>
      <p className="sub">
        {t(
          terms.payer === 'wallet' ? 'chatConsent' : terms.payer ? 'chatConsentOwn' : 'myGoogleConsent',
        )}
      </p>
      <div>
        <Button disabled={busy} onClick={leave}>
          {t('back')}
        </Button>
        <Button
          review={[terms.maximumCents, google?.maximum, terms.expiresAt].join(':')}
          variant="primary"
          icon={busy ? 'loading' : expired ? 'refresh' : undefined}
          disabled={busy}
          aria-busy={busy}
          onClick={() => (expired || Date.now() >= terms.expiresAt ? renew() : pay())}
        >
          {t(expired ? 'ppRenew' : 'chatPay', {
            price: google
              ? googleMost(google.maximum, locale, site.eurPerUsd)
              : euro(terms.maximumCents, locale),
          })}
        </Button>
      </div>
    </div>
  )
}

// The first question found no room. Is it the balance, it can be filled right here.
export function NoRoom({ again }: { again: () => void }) {
  const page = usePage()
  const { t, locale } = page
  const { org, cents } = useFunds(true)
  const empty = cents !== undefined && cents < 1
  return (
    <Notice
      alert
      tone="amber"
      icon={empty ? 'wallet' : 'warning'}
      title={t(empty ? 'chatEmpty' : 'chatLimit')}
      description={empty ? t('chatEmptyNext', { rest: euro(cents, locale) }) : t('chatLimitNext')}
      action={
        empty && org ? (
          <TopUpButton {...page} view={{ organization: org }} variant="primary" renew={again} />
        ) : (
          <Button icon="refresh" onClick={again}>
            {t('chatAgain')}
          </Button>
        )
      }
    />
  )
}
