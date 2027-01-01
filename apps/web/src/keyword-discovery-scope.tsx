import { Fragment, useId } from 'react'
import type { DiscoveryPreview, QuoteDiscovery } from '@crawlfoundry/contracts/keyword-discovery'
import { runLimits } from '@crawlfoundry/contracts/keyword-discovery'
import { usePage } from './context.ts'
import type { Label } from './messages.ts'
import { euro, inEuro, lineAmounts, Price } from './order-money.tsx'
import { Paged } from './paged.tsx'

export function orderLine(
  quote: DiscoveryPreview,
  request: QuoteDiscovery,
  t: ReturnType<typeof usePage>['t'],
) {
  switch (request.kind) {
    case 'metrics':
      return quote.metrics?.outdated
        ? t('kdMetricSplit', quote.metrics)
        : t('kdLineMetrics', { count: quote.purchased })
    case 'related':
      if (request.modes.includes('questions')) return t('kdGoogleLine', { count: quote.purchased })
      return t(quote.supplier === 'seranking' ? 'dsoIdeas' : 'kdLineRelated', {
        count: quote.purchased,
        seeds: quote.subjects.length,
      })
    case 'competitor':
      return t('kdLineCompetitor', {
        domain: request.domain,
        count: quote.purchased || quote.reused,
      })
    case 'fanout':
      return t('kdLineFanout', {
        prompts: Math.round(quote.purchased / request.models.length),
        models: request.models.length,
      })
  }
}

export const discoveryProducts: Record<string, Label> = {
  relatedKeywords: 'kdPriceRelated',
  keywordSuggestions: 'kdPriceSuggestions',
  keywordIdeas: 'kdPriceIdeas',
  metrics: 'kdPurchaseMetrics',
  domainSnapshot: 'kdItemCompetitor',
  gap: 'kdItemCompetitor',
}

function Phrases({ of, before, after }: { of: readonly string[]; before?: string; after?: string }) {
  return (
    <div className="kd-scope-names">
      {before}
      <Paged items={of} most={24}>
        {(shown) => shown.join(', ')}
      </Paged>
      {after}
    </div>
  )
}

// What exactly a purchase covers: which search terms it uses, which it leaves
// out and why, and the items of the price.
export function PurchaseScope({
  preview,
  unsent = 0,
}: {
  preview: DiscoveryPreview
  // Selected keywords the request could not even name.
  unsent?: number | undefined
}) {
  const { t, locale, site } = usePage()
  // One part is open at a time, so the price stays in sight.
  const group = useId()
  const { subjects, lines, omitted, kind } = preview
  const left = (omitted?.count ?? 0) + unsent
  const named = omitted?.phrases ?? []
  if (!subjects.length && !lines.length && !left && preview.emptyCents === undefined) return null
  // The lines in euros. Dollars stay only where the rate is unknown.
  const rate = preview.eurPerUsd ?? site.eurPerUsd
  const dollars = lines.some((line) => line.currency === 'USD')
  const parts = lines.map(({ quantity, unitPrice, currency }) => {
    const sum = inEuro(String(quantity), unitPrice)
    return currency === 'USD' ? { usd: sum } : { eur: sum }
  })
  const total = dollars && rate ? preview.maximumCents : undefined
  const shares = lineAmounts(parts, total, locale, rate)
  const amounts = new Map(lines.map(({ id }, index) => [id, shares[index]]))
  const items = Map.groupBy(lines, ({ id }) => id.split(':')[0] ?? id)
  return (
    <div className="kd-scope">
      {preview.emptyCents !== undefined && (
        <p>
          {preview.emptyCents
            ? t('kdEmptyCost', { price: euro(preview.emptyCents, locale) })
            : t('kdEmptyFree')}
        </p>
      )}
      {subjects.length > 0 && (
        <details name={group}>
          <summary>
            <span>{t('kdScopeUsed', { count: subjects.length })}</span>
          </summary>
          <Phrases of={subjects} />
        </details>
      )}
      {left > 0 && (
        <details name={group} className="left-out">
          <summary>
            <span>
              <strong>{t('kdScopeLeft', { count: left })}</strong>
              <span className="sub">
                {omitted?.reason === 'length'
                  ? t('kdLong', { count: omitted.lengthCount ?? omitted.count })
                  : omitted?.reason === 'run'
                    ? t('kdScopeLeftRun', { limit: runLimits.candidates })
                    : t(kind === 'fanout' ? 'kdScopeLeftFanout' : 'kdScopeLeftOrder', {
                        limit: subjects.length,
                      })}
              </span>
            </span>
          </summary>
          <Phrases
            of={named}
            before={
              omitted?.lengthCount && left > omitted.lengthCount
                ? t('kdOver', { count: left - omitted.lengthCount }) + ' '
                : ''
            }
            after={left > named.length ? ' ' + t('kdScopeMore', { count: left - named.length }) : ''}
          />
        </details>
      )}
      {lines.length > 0 && (
        <details name={group}>
          <summary>
            <span>{t('kdPriceItems')}</span>
          </summary>
          <dl>
            {[...items].map(([product, parts]) => {
              const label = discoveryProducts[product]
              return (
                <Fragment key={product}>
                  <dt>{label ? t(label) : (parts[0]?.id.split(':')[1] ?? t('kdItemAi'))}</dt>
                  <dd>
                    {parts.map((line) => (
                      <span key={line.id}>
                        {t(
                          !label
                            ? 'kdPriceQuestions'
                            : line.id.endsWith(':row')
                              ? 'kdPriceRows'
                              : 'kdPriceRequests',
                          { count: line.quantity },
                        )}{' '}
                        ·{' '}
                        <Price
                          invoice={
                            line.currency === 'USD'
                              ? { unit: line.unitPrice, quantity: line.quantity, rate }
                              : undefined
                          }
                        >
                          {amounts.get(line.id)}
                        </Price>
                      </span>
                    ))}
                  </dd>
                </Fragment>
              )
            })}
          </dl>
        </details>
      )}
    </div>
  )
}
