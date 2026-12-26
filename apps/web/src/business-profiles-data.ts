import type { ListingStep } from '@crawlfoundry/contracts/agent/local-profiles'
import type { ComparedProfile, ProfileBoard } from '@crawlfoundry/contracts/evaluations'
import type { LocalBusiness } from '@crawlfoundry/contracts/documents'
import type { SymbolName } from '@crawlfoundry/ui'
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
export type Cell = { text: string; tone?: Tone; title?: string }

const week = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const satisfies ComparedProfile['openDays']
// 5 January 2026 was a Monday.
const dayName = (day: (typeof week)[number], locale: Locale) =>
  new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(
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

type Row = { id: string; label: Label; read: (profile: ComparedProfile) => Cell }
// One line per property of a listing. Red is what is missing or clearly behind.
export function comparison(t: Translate, locale: Locale): Row[] {
  const n = (value: number) => value.toLocaleString(locale)
  const missing = (label: Label): Cell => ({ text: t(label), tone: 'bad' })
  return [
    {
      ...{ id: 'rating', label: 'lpRating' },
      read: ({ rating }) =>
        rating === null
          ? missing('lpNone')
          : {
              text: ratingText(rating, locale),
              tone: rating >= goodRating ? 'good' : rating < badRating ? 'bad' : undefined,
            },
    },
    {
      ...{ id: 'votes', label: 'lpVotes' },
      read: ({ votes }) => (votes ? { text: n(votes) } : missing('lpNone')),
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
      read: ({ openDays }) => {
        const text = daysText(openDays, t, locale)
        return text ? { text } : missing('lpMissingMany')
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
      : t(why, { count, average: average?.toLocaleString(locale) ?? '' }),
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
