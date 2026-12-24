import { Fragment } from 'react'
import type { DiscoveryPreview } from '@crawlfoundry/contracts/keyword-discovery'
import { runLimits } from '@crawlfoundry/contracts/keyword-discovery'
import { usePage } from './context.ts'
import type { Label } from './messages.ts'
import { decimal } from './order-money.tsx'

const products: Record<string, Label> = {
  relatedKeywords: 'kdPriceRelated',
  keywordSuggestions: 'kdPriceSuggestions',
  keywordIdeas: 'kdPriceIdeas',
  metrics: 'kdPurchaseMetrics',
  domainSnapshot: 'kdItemCompetitor',
  gap: 'kdItemCompetitor',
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
  const { t, locale } = usePage()
  const { subjects, lines, omitted, kind } = preview
  const left = (omitted?.count ?? 0) + unsent
  const named = omitted?.phrases ?? []
  if (!subjects.length && !lines.length) return null
  const items = Map.groupBy(lines, ({ id }) => id.split(':')[0] ?? id)
  return (
    <div className="kd-scope">
      {subjects.length > 0 && (
        <details>
          <summary>
            <span>{t('kdScopeUsed', { count: subjects.length })}</span>
          </summary>
          <p>{subjects.join(', ')}</p>
        </details>
      )}
      {left > 0 && (
        <details className="left-out">
          <summary>
            <span>
              <strong>{t('kdScopeLeft', { count: left })}</strong>
              <span className="sub">
                {omitted?.reason === 'run'
                  ? t('kdScopeLeftRun', { limit: runLimits.candidates })
                  : t(kind === 'fanout' ? 'kdScopeLeftFanout' : 'kdScopeLeftOrder', {
                      limit: subjects.length,
                    })}
              </span>
            </span>
          </summary>
          <p>
            {named.join(', ')}
            {left > named.length && ' ' + t('kdScopeMore', { count: left - named.length })}
          </p>
        </details>
      )}
      {lines.length > 0 && (
        <details>
          <summary>
            <span>{t('kdPriceItems')}</span>
          </summary>
          <dl>
            {[...items].map(([product, parts]) => {
              const label = products[product]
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
                        × {decimal(line.unitPrice, locale)} {line.currency}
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
