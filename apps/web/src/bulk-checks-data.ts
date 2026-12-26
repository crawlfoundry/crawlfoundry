import type { CheckPage, CheckPoints, CheckTarget } from '@crawlfoundry/contracts/evaluations'
import type { Tone } from './backlinks-state.ts'
import type { Locale, Translate } from './messages.ts'

// From here on a domain is worth it for link building, and from here on it looks like spam.
export const strong = { authority: 40, traffic: 5000 }
const weakAuthority = 15
export const badSpam = 40
export const spamTone = (value: number): Tone =>
  value >= badSpam ? 'bad' : value >= 15 ? 'warn' : 'good'
export const authorityTone = (value: number): Tone | undefined =>
  value >= strong.authority ? 'good' : value < weakAuthority ? 'bad' : undefined
type Placed = Pick<CheckTarget, 'authority' | 'traffic' | 'spamScore'>
export const worthIt = ({ authority, traffic, spamScore }: Placed) =>
  (authority ?? 0) >= strong.authority && (traffic ?? 0) >= strong.traffic && (spamScore ?? 0) < badSpam

// A check without a name is stored as # and its number.
export const listName = (name: string, t: Translate) =>
  /^#\d+$/.test(name) ? t('dcUnnamed', { number: name.slice(1) }) : name
export type CheckList = CheckPage['lists'][number]
const quickLists = 4
// The newest lists as chips. The chosen one is always among them.
export function shownLists(lists: CheckList[], chosen: string | undefined) {
  const first = lists.slice(0, quickLists)
  const other = lists.find(({ name }) => name === chosen)
  return other && !first.includes(other) ? [...first.slice(0, -1), other] : first
}

// The day a figure was measured, short enough for its column.
export function dayOf(at: number, t: Translate, locale: Locale) {
  const [day, now] = [new Date(at), new Date()]
  if (day.toDateString() === now.toDateString()) return t('dcToday')
  return new Intl.DateTimeFormat(locale, {
    ...{ day: '2-digit', month: '2-digit' },
    ...(day.getFullYear() !== now.getFullYear() && { year: '2-digit' }),
  }).format(at)
}

export function placeText(
  { market, language }: { market: string; language: string },
  t: Translate,
  locale: Locale,
) {
  return t('dcPlace', {
    country: new Intl.DisplayNames(locale, { type: 'region' }).of(market) ?? market,
    language: new Intl.DisplayNames(locale, { type: 'language' }).of(language) ?? language,
  })
}
// The one line below the table: when, and for which country the visitors count.
export function asOfText(data: Pick<CheckPage, 'measuredAt' | 'lists'>, t: Translate, locale: Locale) {
  const places = new Map(data.lists.map((list) => [list.market + list.language, list]))
  const [place] = places.values()
  return [
    data.measuredAt !== null &&
      t('dcAsOf', {
        date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(data.measuredAt),
      }),
    places.size === 1 && place && placeText(place, t, locale),
  ]
    .filter(Boolean)
    .join(' · ')
}

type Point = CheckPoints['points'][number]
export function factsOf(
  { authority, traffic, spamScore }: Point,
  t: Translate,
  locale: Locale,
  target?: string,
) {
  const values = {
    authority: Math.round(authority).toLocaleString(locale),
    traffic: Math.round(traffic).toLocaleString(locale),
  }
  if (target === undefined)
    return spamScore === null
      ? t('dcFacts', values)
      : t('dcFactsSpam', { ...values, spam: spamScore.toLocaleString(locale) })
  return spamScore === null
    ? t('dcPoint', { ...values, target })
    : t('dcPointSpam', { ...values, target, spam: spamScore.toLocaleString(locale) })
}
// Marks belong to domains. A page stands for its host.
export const domainsOf = (targets: readonly string[]) => [
  ...new Set(
    targets.map((target) =>
      target.includes('://') ? new URL(target).hostname.replace(/^www\./, '') : target,
    ),
  ),
]
