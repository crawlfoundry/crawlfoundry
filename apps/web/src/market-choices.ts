import { Market } from '@crawlfoundry/contracts/keywords'

type Choice = Pick<Market, 'market' | 'language'>
export const marketKey = ({ market, language }: Choice) => market + '-' + language

// Every country with every language, as one list.
export function marketChoices(locale: string) {
  const countries = new Intl.DisplayNames(locale, { type: 'region' })
  const languages = new Intl.DisplayNames(locale, { type: 'language' })
  return Market.shape.market.options.flatMap((market) =>
    Market.shape.language.options.map((language) => ({
      market,
      language,
      value: marketKey({ market, language }),
      label: [countries.of(market), languages.of(language)].join(' · '),
    })),
  )
}
// Another country has other places.
export function withMarket(value: Market, key: string): Market {
  const next = marketChoices('en').find((choice) => choice.value === key)
  if (!next) return value
  const { market, language } = next
  return { ...value, market, language, location: market === value.market ? value.location : null }
}
