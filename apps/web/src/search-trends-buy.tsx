import { useState } from 'react'
import { Loading, Select } from '@crawlfoundry/ui'
import { TrendsPreview } from '@crawlfoundry/contracts/agent/search-trends'
import { Market } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { EvaluationDialog } from './evaluation-purchase.tsx'
import { marketNames } from './keyword-dialogs.tsx'
import { LoadProblem } from './evidence.tsx'
import { useSiteOptions } from './site-options.ts'

export type Asked = { phrases: string[]; market?: string; language?: string }

// The country and language come from the website and can be changed before buying.
export function TrendPurchase({
  asked,
  close,
  bought,
}: {
  asked: Asked
  close: () => void
  bought: (orderId: string) => void
}) {
  const { t, locale } = usePage()
  const settings = useSiteOptions()
  const options = settings.data
  const [market, setMarket] = useState(asked.market)
  const [language, setLanguage] = useState(asked.language)
  const languages = new Intl.DisplayNames(locale, { type: 'language' })
  const { phrases } = asked
  const wish = TrendsPreview.safeParse({
    phrases,
    market: market ?? options?.market,
    language: language ?? options?.language,
  })
  const place = Market.pick({ market: true, language: true }).safeParse({
    market: market ?? options?.market,
    language: language ?? options?.language,
  }).data
  const names = phrases.slice(0, 6).join(', ') + (phrases.length > 6 ? ' …' : '')
  return (
    <EvaluationDialog
      title={t('trBuyTitle')}
      icon="chart"
      ask={wish.success ? { kind: 'research.trends', ...wish.data } : null}
      missing={place ? t('trInvalid') : undefined}
      subject={t('trBuySubject', { count: phrases.length })}
      detail={t('trBuyDetail')}
      close={close}
      bought={bought}
    >
      <p className="tr-chosen" title={names}>
        <bdi>{t('trChosen', { count: phrases.length, names })}</bdi>
      </p>
      {place ? (
        <div className="ev-fields">
          <Select
            label={t('trCountry')}
            value={place.market}
            options={marketNames(locale)}
            change={setMarket}
          />
          <Select
            label={t('trLanguage')}
            value={place.language}
            options={Market.shape.language.options.map((value) => ({
              value,
              label: languages.of(value) ?? value,
            }))}
            change={setLanguage}
          />
        </div>
      ) : settings.isError ? (
        <LoadProblem query={settings} />
      ) : (
        <Loading label={t('loading')} />
      )}
    </EvaluationDialog>
  )
}
