import { Badge, Notice, type SymbolName } from '@crawlfoundry/ui'
import type { AreaQuote } from '@crawlfoundry/contracts/documents'
import { payerText } from './balance-wording.ts'
import { usePage } from './context.ts'
import { areaAmounts } from './area-quote-data.ts'
import { Price } from './order-money.tsx'
import { PurchasePreview } from './purchase-preview.tsx'
import { OwnLimit } from './team-spending-request.tsx'
import type { Locale } from './messages.ts'

export function AreaQuoteView({
  quote,
  runs = quote.maximumRuns,
  title,
  detail,
  icon,
}: {
  quote: AreaQuote
  runs?: number
  title: string
  detail: string
  icon: SymbolName
}) {
  const { t, locale, site } = usePage()
  const linked = quote.channel === 'connect'
  if (!quote.priced || quote.validUntil === null)
    return <Notice tone="amber" title={t('arReasonRates')} description={t('arRatesMissing')} />
  const { own, run, total, totalUsd } = areaAmounts(quote, linked, locale, runs, site.eurPerUsd)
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
            ...(own && { usd: quote.externalUsd ?? undefined }),
          },
        ]}
        payer={payerText(t, quote.channel ?? 'cloud', site.organization, !!quote.simulated)}
        available={linked ? undefined : quote.availability?.availableCents}
        supplier={
          own && quote.externalUsd !== null ? { maximumUsd: quote.externalUsd, budget } : undefined
        }
        expiresAt={quote.validUntil}
        blocked={quote.reason !== null}
        note={
          quote.simulated
            ? undefined
            : t(linked ? 'lrConnectCharge' : own ? 'amOwnNoReuse' : 'amNoReuse')
        }
      >
        {quote.maximumRuns > 1 && (
          <dl className="rk-add-facts">
            <div>
              <dt>
                {t('amMostTotal')} · {t('rcChecks', { count: runs })}
              </dt>
              <dd className="rk-num">
                <strong>
                  <Price
                    invoice={
                      own ? { usd: totalUsd, rate: budget?.eurPerUsd ?? site.eurPerUsd } : undefined
                    }
                  >
                    {total}
                  </Price>
                </strong>
              </dd>
            </div>
          </dl>
        )}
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
