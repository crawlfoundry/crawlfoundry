import { checkNumber, checkTag, nameTag } from '@crawlfoundry/contracts/agent/bulk-checks'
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
  authority !== null &&
  authority >= strong.authority &&
  traffic !== null &&
  traffic >= strong.traffic &&
  spamScore !== null &&
  spamScore < badSpam

export function savedName(key: string) {
  if (key.startsWith(nameTag)) return key.slice(nameTag.length)
  return checkNumber.test(key) || key.startsWith(checkTag) ? '' : key
}
export function listName(key: string, t: Translate) {
  const number = key.startsWith(checkTag) ? key.slice(checkTag.length) : key
  return savedName(key) || t('dcUnnamed', { number: number.slice(1) })
}
export function selectedList(lists: CheckList[], chosen: string | undefined) {
  if (!chosen) return
  const exact = lists.find(({ name }) => name === chosen)
  if (exact) return exact
  const alias = chosen.startsWith(checkTag) ? chosen.slice(checkTag.length) : nameTag + chosen
  return lists.find(({ name }) => name === alias)
}
export type CheckList = CheckPage['lists'][number]
const quickLists = 4
// The newest lists as chips. The chosen one is always among them.
export function shownLists(lists: CheckList[], chosen: string | undefined) {
  const first = lists.slice(0, quickLists)
  const other = selectedList(lists, chosen)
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
export function commonMarket(rows: CheckTarget[]) {
  const measured = rows.filter((row) => row.traffic !== null)
  const first = measured[0]
  return first && measured.every((r) => r.market === first.market && r.language === first.language)
    ? first
    : undefined
}
// The plot has no market information.
export function asOfText(
  data: Pick<CheckPage, 'measuredAt'>,
  place: CheckTarget | undefined,
  t: Translate,
  locale: Locale,
) {
  return [
    data.measuredAt !== null &&
      t('dcAsOf', {
        date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(data.measuredAt),
      }),
    place && placeText(place, t, locale),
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
