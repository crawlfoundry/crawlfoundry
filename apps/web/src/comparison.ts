import type { Compare } from '@crawlfoundry/ui'
import { calendarDay, monthsBefore, shiftDay, yearLimit } from '@crawlfoundry/contracts/monitoring'
import type { SourceFeature } from '@crawlfoundry/contracts/sources'
import type { Page, Search } from './context.ts'
import type { Label, Locale, Translate } from './messages.ts'
import { selectedSpan } from './period.ts'

// What the figures of a page compare with. The address names it only where it differs from what
// the page shows by itself.
export type Against = NonNullable<Search['compare']>
export const againstOf = (search: Pick<Search, 'compare'>, usual: Against = 'previous'): Against =>
  search.compare ?? usual
export const compareAddress = (value: Against, usual: Against = 'previous') =>
  value === usual ? undefined : value

// The name of the earlier figures, in a tooltip or beside a chart.
export const earlierName = (t: Translate, against: Against) =>
  t(against === 'year' ? 'prYear' : 'msPrevious')

// Every day of the period needs its own day twelve months earlier.
export function yearFrom(
  t: Translate,
  locale: Locale,
  first: string | null | undefined,
  days: number,
  now = Date.now(),
) {
  const from = first && shiftDay(monthsBefore(first, -12), days)
  // A gap inside the known days has no date to wait for.
  if (!from || from <= calendarDay(now)) return t('prYearMissing')
  const month = new Date(from).toLocaleDateString(locale, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
  return t('prYearFrom', { month })
}

const names = { previous: 'prBefore', year: 'prYear', none: 'prNone' } as const
const hints = { previous: 'prBeforeHint', year: 'prYearHint', none: 'prNoneHint' } as const

export function compareChoice(
  t: Translate,
  choice: {
    value: Against
    change: (value: Against) => void
    // Why an entry cannot be chosen now.
    blocked?: Partial<Record<Against, string | undefined>> | undefined
    opened?: (() => void) | undefined
  },
): Compare<Against> {
  const { value, change, blocked, opened } = choice
  const name = t(names[value])
  const reason = blocked?.[value]
  return {
    label: t('prAgainst'),
    value,
    on: value !== 'none' && !reason,
    state: value === 'none' ? name : t('prAgainstState', { name }) + (reason ? ' · ' + reason : ''),
    options: (['previous', 'year', 'none'] as const).map((option) => ({
      value: option,
      label: t(names[option]),
      hint: blocked?.[option] ?? t(hints[option]),
      blocked: blocked?.[option] !== undefined,
    })),
    change,
    ...(opened && { opened }),
  }
}

type Place = Pick<Page, 'search' | 'site'>
const usable = ({ site }: Place, feature: SourceFeature) => {
  const { search, traffic } = site.indicators ?? {}
  const history = feature === 'googleSearch' ? search?.history : traffic?.history
  return history && !history.previousAccount ? { feature, history } : undefined
}
// The sources whose figures stand on the open tab.
export function sourcesOf(place: Place) {
  const { tab } = place.search
  return [
    tab !== 'google' && usable(place, 'monitoring'),
    tab !== 'besucher' && usable(place, 'googleSearch'),
  ].filter((source) => !!source)
}
export const spanOf = ({ search }: Pick<Place, 'search'>) => selectedSpan(search.zeit) ?? 30

// Why the open tab has no previous year at all, whatever is stored.
export function noYear(place: Place): Label | undefined {
  const { tab } = place.search
  if (tab === 'ziele' || tab === 'ki') return 'prYearNotHere'
  const google = sourcesOf(place).some(({ feature }) => feature === 'googleSearch')
  return google && spanOf(place) > yearLimit ? 'prYearLong' : undefined
}
// One comparison for the whole page. Where the previous year cannot exist, the period before
// stands in and the choice stays in the address.
export function overviewAgainst(place: Place): Against {
  const value = againstOf(place.search)
  return value === 'year' && noYear(place) ? 'previous' : value
}
