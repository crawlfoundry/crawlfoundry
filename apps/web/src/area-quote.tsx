import { useState } from 'react'
import { Badge, Notice, type SymbolName } from '@crawlfoundry/ui'
import type { AreaQuote } from '@crawlfoundry/contracts/documents'
import { usePage } from './context.ts'
import { useExpired } from './evidence.tsx'
import { areaAmounts } from './area-quote-data.ts'
import { decimal, euro } from './order-money.tsx'
import { PurchasePreview } from './purchase-preview.tsx'
import { OwnLimit } from './team-spending-request.tsx'
import type { Locale } from './messages.ts'

export function useAreaConsent(quote: AreaQuote | undefined) {
  const [accepted, accept] = useState<string>()
  const expired = useExpired(quote?.validUntil ?? Infinity)
  return {
    expired: Boolean(quote?.validUntil) && expired,
    confirmed: Boolean(accepted && accepted === quote?.offerId && !expired),
    setConfirmed: (checked: boolean) => accept(checked && !expired ? quote?.offerId : undefined),
  }
}

export function AreaQuoteView({
  quote,
  title,
  detail,
  icon,
}: {
  quote: AreaQuote
  title: string
  detail: string
  icon: SymbolName
}) {
  const { t, locale, linked, site } = usePage()
  if (!quote.priced || quote.validUntil === null)
    return <Notice tone="amber" title={t('arReasonRates')} description={t('arRatesMissing')} />
  const { own, run, total } = areaAmounts(quote, linked, locale)
  // Bought at Crawl Foundry without a price in euros. Nothing can be confirmed.
  if (run === null || total === null) return <Notice tone="amber" title={t('ppUnpriced')} />
  const budget = quote.availability?.budget
  return (
    <div className="stack compact">
      {quote.simulated && <Badge tone="blue">{t('koSimulated')}</Badge>}
      <PurchasePreview
        icon={icon}
        title={title}
        detail={detail}
        total={run}
        totalLabel={t(quote.maximumRuns > 1 ? 'amMostPerRun' : 'ppAtMost')}
        currency={own ? 'USD' : 'EUR'}
        lines={[
          {
            label: t('amLookups'),
            quantity: quote.unitCount,
            unit: linked ? undefined : quote.breakdown?.lookup,
            amount: run,
          },
        ]}
        payer={
          linked
            ? t('cnBalanceAt')
            : own
              ? t('ppOwnAccess')
              : quote.channel === 'connect'
                ? t('koConnectedPayer')
                : t('ppBalanceOf', { name: site.organization })
        }
        available={linked || own ? undefined : quote.availability?.availableCents}
        expiresAt={quote.validUntil}
        blocked={quote.reason !== null}
        note={t('amNoReuse')}
      >
        {quote.maximumRuns > 1 && (
          <dl className="rk-add-facts">
            <div>
              <dt>
                {t('amMostTotal')} · {t('rcChecks', { count: quote.maximumRuns })}
              </dt>
              <dd className="rk-num">
                <strong>{total}</strong>
              </dd>
            </div>
          </dl>
        )}
        {own && <Reservation quote={quote} />}
      </PurchasePreview>
      {quote.reason && (
        <OwnLimit
          needed={
            quote.reason === 'rates'
              ? undefined
              : (budget?.maximumCents ?? quote.maximumCents ?? undefined)
          }
          available={quote.availability?.availableCents}
        >
          <Notice
            alert
            tone="amber"
            title={t(
              quote.reason === 'budget'
                ? 'arReasonBudget'
                : quote.reason === 'balance'
                  ? 'arReasonBalance'
                  : 'arReasonRates',
            )}
          />
        </OwnLimit>
      )}
      <RunHints quote={quote} locale={locale} />
      {quote.simulated && <span className="sub">{t('koSimulation')}</span>}
    </div>
  )
}

// What the own account holds in euros, next to the exact price in dollars.
function Reservation({ quote: { availability } }: { quote: AreaQuote }) {
  const { t, locale } = usePage()
  const budget = availability?.budget
  const left = availability?.availableCents ?? null
  if (!budget && left === null) return null
  return (
    <dl className="rk-add-facts">
      {budget && (
        <>
          <div>
            <dt>{t('mlRate')}</dt>
            <dd className="rk-num">1 USD = {decimal(budget.eurPerUsd, locale)} EUR</dd>
          </div>
          <div>
            <dt>{t('mlReserve')}</dt>
            <dd className="rk-num">{euro(budget.maximumCents, locale)}</dd>
          </div>
        </>
      )}
      {left !== null && (
        <div>
          <dt>{t('koDailyRemaining')}</dt>
          <dd className="rk-num">{euro(left, locale)}</dd>
        </div>
      )}
    </dl>
  )
}

function RunHints({ quote, locale }: { quote: AreaQuote; locale: Locale }) {
  const { t } = usePage()
  if (!quote.start || quote.reason) return null
  const { startsAt, tight, batches } = quote.start
  const cloud = quote.channel === 'cloud'
  const hints = [
    startsAt !== null &&
      t('arStartsLater', {
        time: new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(startsAt),
      }),
    tight && t(cloud ? 'arTightCloud' : quote.channel === 'connect' ? 'arTight' : 'arTightOwn'),
    batches > 1 && t(cloud ? 'arPauseCloud' : 'arPauseSent'),
  ].filter((hint) => hint !== false)
  return hints.map((hint) => (
    <div key={hint} className="sub">
      {hint}
    </div>
  ))
}
