import type { Market } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import type { Locale } from './messages.ts'

// Shared by market series and area schedules, which keep their own bounded series.
export const intervals = { daily: 'rcDaily', weekly: 'rcWeekly', monthly: 'rcMonthly' } as const
export function utc(time: number, locale: Locale) {
  return (
    new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'medium',
      timeZone: 'UTC',
    }).format(time) + ' UTC'
  )
}

export function CampaignMarket({ market }: { market: Market }) {
  const { t, locale } = usePage()
  return (
    <>
      {new Intl.DisplayNames(locale, { type: 'region' }).of(market.market)} ·{' '}
      {new Intl.DisplayNames(locale, { type: 'language' }).of(market.language)} ·{' '}
      {t(market.device === 'desktop' ? 'kwDesktop' : 'kwMobile')}
      {market.location && ' · ' + market.location}
    </>
  )
}
