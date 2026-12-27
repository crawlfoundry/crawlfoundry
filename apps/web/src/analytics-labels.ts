import { isRate } from '@crawlfoundry/contracts/measures'
import type { SearchExport, Window } from '@crawlfoundry/contracts/analytics'
import type { Rankings } from '@crawlfoundry/contracts/monitoring'
import type { Dimension, Measure } from './analytics-data.ts'
import type { Label, Locale, Translate } from './messages.ts'

export { isRate }
export const dimensions = {
  date: 'msDate',
  query: 'msQuery',
  queryPage: 'msQueryPage',
  page: 'msPage',
  country: 'msCountry',
  device: 'msDevice',
  appearance: 'msAppearance',
  channel: 'msChannel',
  browser: 'msBrowser',
  os: 'msOs',
  language: 'msLanguage',
  referrer: 'msReferrer',
  entry: 'msEntry',
  exit: 'msExit',
} as const satisfies Record<Dimension, Label>
export const metrics = {
  clicks: 'msClicks',
  impressions: 'msImpressions',
  ctr: 'msCtr',
  position: 'msPosition',
  visitors: 'msVisitors',
  visits: 'msVisits',
  views: 'msViews',
  bounce: 'msBounce',
  duration: 'msDuration',
} as const satisfies Record<Measure, Label>
// The channels of the own counter and the default ones of Google Analytics.
const channelNames = new Map<string, Label>([
  ['searchengines', 'vsSearchEngines'],
  ['directentry', 'vsDirect'],
  ['websites', 'vsReferral'],
  ['socialnetworks', 'vsNetworks'],
  ['campaigns', 'vsCampaigns'],
  ['organicsearch', 'vsOrganic'],
  ['referral', 'vsReferral'],
  ['paidads', 'vsAds'],
  ['organicsocial', 'vsSocial'],
  ['paidsocial', 'vsPaidSocial'],
  ['direct', 'vsDirect'],
  ['paidsearch', 'vsPaidSearch'],
  ['email', 'vsEmail'],
  ['display', 'vsDisplay'],
  ['crossnetwork', 'vsCrossNetwork'],
  ['affiliates', 'vsAffiliates'],
  ['organicshopping', 'vsShopping'],
  ['paidshopping', 'vsPaidShopping'],
  ['organicvideo', 'vsVideo'],
  ['paidvideo', 'vsPaidVideo'],
  ['paidother', 'vsPaidOther'],
  ['mobilepushnotifications', 'vsPush'],
  ['unassigned', 'vsUnassigned'],
])

export function groupName(group: keyof Rankings, raw: string, locale: Locale, t: Translate) {
  if (group === 'country' && /^[a-z]{2}$/i.test(raw))
    return (
      new Intl.DisplayNames(locale, { type: 'region', fallback: 'none' }).of(raw.toUpperCase()) ?? raw
    )
  if (group === 'language' && /^[a-z]{2,3}(-[a-z]{2})?$/i.test(raw))
    return new Intl.DisplayNames(locale, { type: 'language', fallback: 'none' }).of(raw) ?? raw
  if (group === 'device') {
    switch (raw.toLowerCase()) {
      case 'desktop':
        return 'Desktop'
      case 'laptop':
        return 'Laptop'
      case 'mobile':
        return t('vsMobile')
      case 'tablet':
        return 'Tablet'
    }
  }
  if (group === 'channel' || group === 'referrer') {
    const label = channelNames.get(raw.toLowerCase().replaceAll(/[\s-]/g, ''))
    if (label) return t(label)
  }
  return raw
}

export const searchTypes = {
  web: 'msWeb',
  image: 'msImage',
  video: 'msVideo',
  news: 'msNews',
  discover: 'msDiscover',
  googleNews: 'msGoogleNews',
} as const satisfies Record<SearchExport['searchType'], Label>

export function formatDay(date: string, locale: Locale, year = true) {
  return new Intl.DateTimeFormat(locale, {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    ...(year ? { year: 'numeric' } : {}),
  }).format(Date.parse(date))
}
// The day of a moment where the organization is, as formatDay takes it.
export const dayIn = (at: number, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at)
// One measurement of a course (pointKey). The time only stands where a day holds several, in the
// organization's time zone like the day.
export function pointLabel(key: string, locale: Locale, timeZone: string, year = true) {
  const [day = '', at] = key.split('#')
  if (!at) return formatDay(day, locale, year)
  const time = new Date(Number(at)).toLocaleTimeString(locale, {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
  })
  return formatDay(day, locale, year) + ', ' + time
}
export function range(t: Translate, locale: Locale, period: Window) {
  return t('msPeriod', { from: formatDay(period.from, locale), to: formatDay(period.to, locale) })
}
export const lowerFirst = (key: Measure) => key === 'position' || key === 'bounce'
export function metricValue(
  key: Measure,
  value: number | null | undefined,
  locale: Locale,
  t: Translate,
) {
  if (value == null) return '–'
  if (isRate(key))
    return (value / 100).toLocaleString(locale, { style: 'percent', maximumFractionDigits: 2 })
  if (key === 'duration')
    return t('msSeconds', { value: value.toLocaleString(locale, { maximumFractionDigits: 1 }) })
  return value.toLocaleString(locale, { maximumFractionDigits: key === 'position' ? 2 : 0 })
}
