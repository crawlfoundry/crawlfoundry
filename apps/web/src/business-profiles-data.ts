import { dailyHours, Weekday, type ListingStep } from '@crawlfoundry/contracts/agent/local-profiles'
import type { ComparedProfile, ProfileBoard } from '@crawlfoundry/contracts/evaluations'
import type { LocalBusiness } from '@crawlfoundry/contracts/documents'
import type { SymbolName, ValueTip } from '@crawlfoundry/ui'
import { attributeName } from './business-attributes.ts'
import type { Label, Locale, Translate } from './messages.ts'

export type Chosen = NonNullable<ProfileBoard['chosen']>
export type Saved = ProfileBoard['businesses'][number]

// The name of a listing in the address, the same one the server gives it.
export const keyOf = ({ cid, placeId }: Pick<LocalBusiness, 'cid' | 'placeId'>) =>
  cid ? 'c' + cid : placeId ? 'p' + placeId : null

// The public page of the listing. Its owner edits it there and answers reviews.
export function atGoogle({ key, name }: { key: string | null; name: string }) {
  if (!key) return null
  if (key.startsWith('c'))
    return 'https://www.google.com/maps?' + new URLSearchParams({ cid: key.slice(1) }).toString()
  const place = { api: '1', query: name, query_place_id: key.slice(1) }
  return 'https://www.google.com/maps/search/?' + new URLSearchParams(place).toString()
}

export const ratingText = (value: number, locale: Locale) =>
  value.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
export const starsText = (value: number, t: Translate, locale: Locale) =>
  t('lpStars', { value: ratingText(value, locale) })

export const goodRating = 4.5
export const badRating = 4
export const fewPhotos = 50
export const enoughPhotos = 10
export type Tone = 'good' | 'warn' | 'bad' | undefined
export type Cell = { text: string; tone?: Tone; title?: string; tip?: ValueTip }

export const week = Weekday.options
// 5 January 2026 was a Monday.
export const dayName = (
  day: (typeof week)[number],
  locale: Locale,
  weekday: 'short' | 'long' = 'short',
) =>
  new Intl.DateTimeFormat(locale, { weekday, timeZone: 'UTC' }).format(
    Date.UTC(2026, 0, 5 + week.indexOf(day)),
  )
// "Mo bis Sa", "täglich" or the single days.
export function daysText(open: ComparedProfile['openDays'], t: Translate, locale: Locale) {
  const days = week.filter((day) => open.includes(day))
  const [first] = days
  const last = days.at(-1)
  if (!first || !last) return null
  if (days.length === week.length) return t('lpDaily')
  const inRow = week.indexOf(last) - week.indexOf(first) === days.length - 1
  return inRow && days.length > 2
    ? t('lpDays', { from: dayName(first, locale), to: dayName(last, locale) })
    : days.map((day) => dayName(day, locale)).join(', ')
}

// "9 bis 12:30 Uhr, 14 bis 18 Uhr" of one day, null on a closed one.
export function openingText(
  hours: NonNullable<ComparedProfile['hours']>,
  day: (typeof week)[number],
  t: Translate,
  locale: Locale,
) {
  const clock = (value: string) =>
    locale === 'de'
      ? value.replace(/^0/u, '').replace(':00', '')
      : new Intl.DateTimeFormat(locale, { timeStyle: 'short', timeZone: 'UTC' }).format(
          Date.parse('2026-01-05T' + (value === '24:00' ? '00:00' : value) + 'Z'),
        )
  const spans = dailyHours(hours)
    .filter((entry) => entry.day === day)
    .toSorted((a, b) => a.open.localeCompare(b.open))
    .map(({ open, close }) => t('lpOpenFrom', { from: clock(open), to: clock(close) }))
  return spans.length ? spans.join(', ') : null
}

type Row = { id: string; label: Label; read: (profile: ComparedProfile) => Cell }
const shownMissing = 8
// One line per property of a listing. Red is what is missing or clearly behind.
export function comparison(t: Translate, locale: Locale, all: readonly string[] = []): Row[] {
  const n = (value: number) => value.toLocaleString(locale)
  const missing = (label: Label): Cell => ({ text: t(label), tone: 'bad' })
  return [
    {
      ...{ id: 'rating', label: 'lpRating' },
      read: ({ rating }) =>
        rating === null
          ? { text: '–' }
          : {
              text: ratingText(rating, locale),
              tone: rating >= goodRating ? 'good' : rating < badRating ? 'bad' : undefined,
            },
    },
    {
      ...{ id: 'votes', label: 'lpVotes' },
      read: ({ votes }) => ({ text: votes === null ? '–' : n(votes) }),
    },
    {
      ...{ id: 'photos', label: 'lpPhotos' },
      read: ({ photos }) =>
        photos === null
          ? { text: '–' }
          : photos === 0
            ? missing('lpNone')
            : {
                text: n(photos),
                tone: photos < enoughPhotos ? 'bad' : photos < fewPhotos ? 'warn' : undefined,
              },
    },
    {
      ...{ id: 'category', label: 'lpCategory' },
      read: ({ category }) => (category ? { text: category, title: category } : missing('lpMissing')),
    },
    {
      ...{ id: 'others', label: 'lpOthers' },
      read: ({ otherCategories }) =>
        otherCategories.length
          ? { text: n(otherCategories.length), title: otherCategories.join(', ') }
          : missing('lpNone'),
    },
    {
      ...{ id: 'hours', label: 'lpHours' },
      read: ({ name, openDays, hours, weeklyHours }) => {
        const text = daysText(openDays, t, locale)
        if (!text) return missing('lpMissingMany')
        if (!hours || weeklyHours == null) return { text }
        return {
          text: t('lpWeekly', {
            hours: weeklyHours.toLocaleString(locale, { maximumFractionDigits: 1 }),
          }),
          tip: {
            title: name,
            rows: week.map((day) => ({
              name: dayName(day, locale, 'long'),
              value: openingText(hours, day, t, locale) ?? t('lpShut'),
            })),
          },
        }
      },
    },
    {
      ...{ id: 'attributes', label: 'lpAttributes' },
      read: ({ attributes }) => {
        if (!attributes || !all.length) return { text: '–', title: t('lpAttributesUnknown') }
        const open = all.filter((code) => !attributes.includes(code))
        const more = open.length - shownMissing
        return {
          text: t('lpAttributesOf', { count: n(all.length - open.length), total: n(all.length) }),
          ...(open.length * 2 > all.length && { tone: 'warn' }),
          tip: {
            title: t(open.length ? 'lpAttributesMissing' : 'lpAttributesAll'),
            rows: open
              .slice(0, shownMissing)
              .map((code) => ({ name: attributeName(code, locale), value: '' })),
            ...(more > 0 && { note: t('lpAttributesMore', { count: more }) }),
          },
        }
      },
    },
    {
      ...{ id: 'description', label: 'lpDescription' },
      read: ({ described }) => (described ? { text: t('lpThere') } : missing('lpMissing')),
    },
    {
      ...{ id: 'website', label: 'lpWebsite' },
      read: ({ website }) => (website ? { text: t('lpLinked'), title: website } : missing('lpMissing')),
    },
  ]
}

const steps = {
  marked_closed: ['warning', 'lpStepClosed', 'lpWhyClosed', 'bad'],
  critical_reviews: ['report', 'lpStepCritical', 'lpWhyCritical', 'bad'],
  not_claimed: ['shield', 'lpStepClaim', 'lpWhyClaim', 'bad'],
  no_hours: ['clock', 'lpStepHours', 'lpWhyMany', 'bad'],
  no_description: ['document', 'lpStepDescription', 'lpWhyOne', 'bad'],
  no_website: ['link', 'lpStepWebsite', 'lpWhyOne', 'bad'],
  no_phone: ['phone', 'lpStepPhone', 'lpWhyOne', 'bad'],
  saturday: ['clock', 'lpStepSaturday', 'lpWhySaturday', 'warn'],
  attributes: ['list', 'lpStepAttributes', 'lpWhyAttributes', 'warn'],
  categories: ['tag', 'lpStepCategories', 'lpWhyCategories', 'warn'],
  photos: ['eye', 'lpStepPhotos', 'lpWhyPhotos', 'warn'],
  open_reviews: ['report', 'lpStepOpen', 'lpWhyOpen', 'warn'],
  more_reviews: ['trend', 'lpStepMore', 'lpWhyMore', 'warn'],
} as const satisfies Record<ListingStep['step'], readonly [SymbolName, Label, Label, NonNullable<Tone>]>
// A step in words with the figures it follows from.
export function stepText(
  { step, own, having, compared, average, examples }: ListingStep,
  category: string | null,
  t: Translate,
  locale: Locale,
) {
  const [icon, title, why, tone] = steps[step]
  const count = own ?? 0
  const names = new Intl.ListFormat(locale, { type: 'conjunction' }).format(
    examples.map((name) => t('lpQuoted', { name })),
  )
  const reasons = [
    step === 'categories'
      ? category
        ? t('lpWhyCategories', { name: category })
        : t('lpWhyMany')
      : t(why, {
          ...{ count, average: average?.toLocaleString(locale) ?? '', having, compared },
          name: examples[0] ? attributeName(examples[0], locale) : '',
        }),
    step.startsWith('no_') && having > 0 && t('lpWhyHaving', { having, compared }),
    step === 'categories' && examples.length > 0 && t('lpWhyExamples', { names }),
  ]
  // Without anybody to compare with only the own figure is left.
  if (step === 'photos' && average === null) reasons[0] = t('lpWhyPhotosAlone', { count })
  return {
    ...{ icon, tone, title: t(title, { count }), why: reasons.filter(Boolean).join(' ') },
    // The reviews that this step is about.
    show:
      step === 'critical_reviews'
        ? ('low' as const)
        : step === 'open_reviews'
          ? ('open' as const)
          : null,
  }
}

// A long text in pieces that end with a word, so a window shows it page by page. Nothing of
// it gets lost: put together again the pieces are the text.
export function textPages(text: string, most: number) {
  const pages: string[] = []
  let rest = text
  while (rest.length > most) {
    const end = rest.slice(0, most).search(/\s\S*$/)
    const cut = end > most / 2 ? end + 1 : most
    pages.push(rest.slice(0, cut))
    rest = rest.slice(cut)
  }
  return [...pages, rest]
}
