import type { Trend, TrendPage } from '@crawlfoundry/contracts/evaluations'
import type { YearBar } from '@crawlfoundry/ui'
import type { Locale, Translate } from './messages.ts'

// Names of months in the language of the page. A month is written like 2026-12.
const start = (name: string) => Date.parse(name + '-01T00:00:00Z')
export const monthName = (name: string, locale: Locale, style: 'long' | 'short' | 'narrow' = 'long') =>
  new Intl.DateTimeFormat(locale, { month: style, timeZone: 'UTC' }).format(start(name))
export const monthYear = (name: string, locale: Locale) =>
  new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    start(name),
  )
// Four letters with a full stop are wider than the others.
const brief = (name: string, locale: Locale) => monthName(name, locale, 'short').replace('Sept.', 'Sep.')
const calendar = Array.from({ length: 12 }, (_, i) => '2026-' + String(i + 1).padStart(2, '0'))
const indexOf = (name: string) => Number(name.slice(0, 4)) * 12 + Number(name.slice(5, 7)) - 1

// January to December for the table, the twelve months from now on for the schedule.
export function headMonths(month: string, schedule: boolean, locale: Locale) {
  const now = Number(month.slice(5, 7)) - 1
  const order = schedule ? calendar.map((_, i) => calendar[(now + i) % 12]!) : calendar
  return order.map((name) => ({
    key: name,
    label: brief(name, locale),
    now: name === calendar[now],
  }))
}

export function heatOf({ index }: Pick<Trend, 'index'>, t: Translate, locale: Locale) {
  const top = Math.max(1, ...index)
  const months = calendar.map((name, i) => {
    const value = index[i]
    return {
      key: name,
      name: brief(name, locale),
      value: value === undefined ? 0 : Math.round((100 * value) / top),
      title:
        value === undefined
          ? ''
          : t('trMonthValue', { month: monthName(name, locale), value: value.toLocaleString(locale) }),
    }
  })
  const peak = calendar[index.indexOf(top)]
  const label = peak ? t('trHeat', { month: monthName(peak, locale) }) : t('trHeatNone')
  return { months, label }
}

export type Advice = { title: string; note: string; tone: 'soon' | 'live' | 'calm' }
export function adviceOf(row: Trend, t: Translate, locale: Locale): Advice {
  if (row.average === null) return { title: t('trNoVolume'), note: t('trNoVolumeHint'), tone: 'calm' }
  if (row.advice === null) {
    const hint = row.seasonGap ? 'trGap' : (row.monthCount ?? 0) >= 24 ? 'trZeroYear' : 'trUnknownHint'
    return { title: t('trUnknown'), note: t(hint), tone: 'calm' }
  }
  if (row.advice === 'any_time') return { title: t('trAnyTime'), note: t('trNoSeason'), tone: 'calm' }
  const name = (month: string | null) => (month ? monthName(month, locale) : '')
  if (row.advice === 'in_season')
    return { title: t('trRuns'), note: t('trPeak', { month: name(row.peaksIn) }), tone: 'live' }
  return {
    title: row.advice === 'prepare' ? t('trNow') : t('trFrom', { month: name(row.prepareFrom) }),
    note: t('trOnlineBy', { month: name(row.onlineBy) }),
    tone: row.soon ? 'soon' : 'calm',
  }
}

export function barsOf(row: Trend, month: string, t: Translate, locale: Locale): YearBar[] {
  if (row.advice === 'any_time') {
    const text = t('trSteady')
    return [{ key: 'steady', start: 1, length: 12, tone: 'steady', text, title: text }]
  }
  return row.plan.map(({ kind, from, to }) => {
    const first = indexOf(from) - indexOf(month) + 1
    const length = indexOf(to) - indexOf(from) + 1
    const runs = kind === 'season' && first === 1 && row.advice === 'in_season'
    const name = t(kind === 'prepare' ? 'trPreparing' : runs ? 'trRuns' : 'trSeason')
    const time =
      from === to
        ? monthName(from, locale)
        : t('trSpan', { from: monthName(from, locale), to: monthName(to, locale) })
    return {
      ...{ key: kind + from, start: first, length, tone: kind },
      // One month is too narrow for the longer words.
      text: length > 1 ? name : kind === 'season' ? t('trSeason') : '',
      title: name + ': ' + time,
    }
  })
}
// The share of the first month of the schedule that has passed.
export function passed(month: string, now: Date) {
  if (now.toISOString().slice(0, 7) !== month) return 0
  const days = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate()
  return (now.getUTCDate() - 0.5) / days
}

export function placeText(
  { market, language }: { market: string; language: string },
  t: Translate,
  locale: Locale,
) {
  return t('trPlace', {
    country: new Intl.DisplayNames(locale, { type: 'region' }).of(market) ?? market,
    language: new Intl.DisplayNames(locale, { type: 'language' }).of(language) ?? language,
  })
}
// The one line below the table that says how old the figures are.
export function asOfText(
  {
    through,
    oldestThrough,
    measuredAt,
    oldestAt,
    places,
  }: Pick<TrendPage, 'through' | 'oldestThrough' | 'measuredAt' | 'oldestAt' | 'places'>,
  t: Translate,
  locale: Locale,
) {
  if (measuredAt === null) return ''
  const format = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' })
  const date = format.formatRange(oldestAt ?? measuredAt, measuredAt)
  const month =
    through &&
    (oldestThrough && oldestThrough !== through
      ? monthYear(oldestThrough, locale) + ' – ' + monthYear(through, locale)
      : monthYear(through, locale))
  const [place] = places
  return [
    month ? t('trAsOf', { month, date }) : date,
    places.length === 1 && place && placeText(place, t, locale),
  ]
    .filter(Boolean)
    .join(' · ')
}

export function trendAverage({ average, averageMonths }: Trend, t: Translate, locale: Locale) {
  if (average === null) return '–'
  const value = average.toLocaleString(locale)
  return averageMonths && averageMonths < 12
    ? t('trShortAverage', { value, count: averageMonths })
    : value
}
