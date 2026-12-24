import { z } from 'zod'
import {
  BulkFilter,
  count,
  KeywordId,
  LocalVolumeState,
  normalize,
  percent,
  Phrase,
} from './keyword-filters.ts'
import { reasonEnum } from './errors.ts'
import { CandidateQuery, RunNumber } from './keyword-discovery.ts'
import { Place, PlaceCode } from './market-places.ts'
import { DecimalAmount } from './order-money.ts'
import { Preferences } from './settings.ts'

export { LocalVolumeState }

// One order asks once for one place and one language. Its price does not depend on
// the number of keywords.
export const localVolumeLimit = 1000
// Values and missing values are reused for this long.
export const localVolumeFresh = 30 * 86400000

// Why an order ended without a purchase (jobs.local_volume_order.failure).
export const localVolumeFailureFamily = {
  tariff: 'operator',
  balance: 'operator',
  rates: 'operator',
  account: 'operator',
  busy: 'transient',
  expired: 'transient',
  revoked: 'user',
  rejected: 'user',
} as const
export const LocalVolumeFailure = reasonEnum(localVolumeFailureFamily)
export type LocalVolumeFailure = z.infer<typeof LocalVolumeFailure>

const month = z.strictObject({ month: z.iso.date(), volume: count })
export const LocalVolumeRow = z.strictObject({
  // The key of the order, the same as data.keyword.normalized.
  key: z.string().min(1).max(512),
  volume: count.nullable(),
  competition: percent.nullable(),
  // US cents.
  cpc: z.int().min(0).max(100000000).nullable(),
  trend: z.array(month).max(24),
  // The spelling Google used instead.
  spelled: Phrase.nullable(),
  // This row could not be used. It counts as undelivered, not as "no value".
  unread: z.literal(true).optional(),
})
export type LocalVolumeRow = z.infer<typeof LocalVolumeRow>

// One keyword the supplier refuses can fail the whole order. These stay out of it
// and are named before the purchase. Counted as sent, where % and + take three characters.
export const localVolumeSigns =
  /[,!@%^()={};~`<>?\\|*―\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Extended_Pictographic}]|[\u{10000}-\u{10ffff}]/u
export const localVolumeLength = 80
export const localVolumeWords = 10
const accepted = (text: string) =>
  text.length > 0 &&
  !localVolumeSigns.test(text) &&
  text.replaceAll('+', '%2B').length <= localVolumeLength &&
  text.split(/\s+/).length <= localVolumeWords
// The phrase is sent as written. Normalizing hides a sign such as ™, so both forms count.
export const localVolumePhrase = (phrase: string) =>
  accepted(phrase.trim()) && accepted(normalize(phrase))

const target = {
  market: Preferences.shape.market,
  language: Preferences.shape.language,
}
export const LocalVolumeSource = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('ids'), ids: z.array(KeywordId).min(1).max(localVolumeLimit) }),
  z.strictObject({ kind: z.literal('filter'), filter: BulkFilter }),
  // Matches of a keyword search without a stored answer, the most searched first.
  // More than one order holds stay open for the next.
  z.strictObject({ kind: z.literal('run'), run: RunNumber, filter: CandidateQuery }),
  // Words of a keyword search that are not saved.
  z.strictObject({ kind: z.literal('phrases'), phrases: z.array(Phrase).min(1).max(localVolumeLimit) }),
])
export type LocalVolumeSource = z.infer<typeof LocalVolumeSource>
export const QuoteLocalVolume = z.strictObject({
  ...target,
  place: PlaceCode,
  // Buys values again that are not 30 days old yet.
  refresh: z.boolean(),
  source: LocalVolumeSource,
})
export type QuoteLocalVolume = z.infer<typeof QuoteLocalVolume>
export type AskLocalVolume = z.input<typeof QuoteLocalVolume>

const cents = z.int().nonnegative()
const time = z.int().positive()
const named = z.array(Phrase).max(20)
// Why nothing can be bought here at all. account: no data access is set up, or it does not
// include this product. sale: the operator does not sell it.
export const LocalVolumeClosed = z.enum(['account', 'sale'])
export type LocalVolumeClosed = z.infer<typeof LocalVolumeClosed>
const LocalVolumeOffer = z.strictObject({
  id: z.uuid(),
  // operator: the supplier bills the own account. wallet: the balance pays.
  payer: z.enum(['operator', 'wallet']),
  simulated: z.boolean(),
  priceVersion: z.int().positive(),
  maximumCents: cents,
  availableCents: cents,
  // What is too low for this price: the balance, or a limit of the account or the person.
  short: z.enum(['balance', 'limit']).nullable(),
  // Another order for the same place is on its way. Only one runs at a time.
  busy: z.boolean(),
  expiresAt: time,
  // Only for the own account. The balance never sees our purchase.
  pricing: z.strictObject({ externalUsd: DecimalAmount, eurPerUsd: DecimalAmount }).nullable(),
})
export const LocalVolumeQuote = z
  .strictObject({
    ...target,
    place: Place,
    // What the order asks for. Zero: nothing is left to buy and there is no offer.
    ordered: count.max(localVolumeLimit),
    // Known values that cost nothing again, and the date of the oldest.
    stored: count,
    storedSince: time.nullable(),
    // Part of another open order. The names are the first 20.
    waiting: count,
    waitingPhrases: named,
    // Words the supplier does not accept.
    refused: count,
    refusedPhrases: named,
    // Chosen keywords of another country or language.
    other: count,
    // Open keywords beyond what one order holds. They stay for the next.
    rest: count,
    closed: LocalVolumeClosed.nullable(),
    offer: LocalVolumeOffer.nullable(),
  })
  .refine((quote) => (quote.ordered === 0) === (quote.offer === null))
export type LocalVolumeQuote = z.infer<typeof LocalVolumeQuote>

export const ConfirmLocalVolume = z.strictObject({
  id: z.uuid(),
  confirmed: z.literal(true),
  priceVersion: z.int().positive(),
  maximumCents: cents,
  externalUsd: DecimalAmount.optional(),
})
export type ConfirmLocalVolume = z.infer<typeof ConfirmLocalVolume>

export const LocalVolumeOrder = z.strictObject({
  id: z.uuid(),
  // lost: paid at the supplier, but the answer never arrived or could not be read.
  state: z.enum(['queued', 'sending', 'unresolved', 'complete', 'lost', 'failed', 'cancelled']),
  ...target,
  place: Place,
  ordered: count,
  delivered: count,
  undelivered: count,
  // Part of delivered: Google names no volume, or answers only with a similar spelling.
  withoutValue: count,
  onlySimilar: count,
  failure: LocalVolumeFailure.nullable(),
  acceptedAt: time,
  sentAt: time.nullable(),
  settledAt: time.nullable(),
  // The receipt is still looked for.
  searching: z.boolean(),
  // The unreadable answer is kept and read again for free.
  kept: z.boolean(),
  simulated: z.boolean(),
  priceVersion: z.int().positive(),
  mine: z.boolean(),
  cancellable: z.boolean(),
  maximumCents: cents,
  chargedCents: cents.nullable(),
  externalUsd: DecimalAmount.nullable(),
  actualUsd: DecimalAmount.nullable(),
})
export type LocalVolumeOrder = z.infer<typeof LocalVolumeOrder>
export const LocalVolumeOrders = z.strictObject({
  orders: z.array(LocalVolumeOrder).max(20),
  closed: LocalVolumeClosed.nullable(),
})
export type LocalVolumeOrders = z.infer<typeof LocalVolumeOrders>
