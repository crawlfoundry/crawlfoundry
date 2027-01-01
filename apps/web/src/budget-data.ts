import { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import type { PurchaseLimit } from '@crawlfoundry/contracts/order-money'
import type { ClientBudgets, OrganizationChange } from '@crawlfoundry/contracts/organization'
import type { Label, Locale } from './messages.ts'
import { amountOf as parseAmount, euro } from './order-money-data.ts'

export type BudgetItem = ClientBudgets['items'][number]
export const budgetOf = (budgets: ClientBudgets | undefined, kind: BudgetItem['kind'], target: string) =>
  budgets?.items.find((item) => item.kind === kind && item.target === target)

// usedCents contains what running jobs have reserved.
export const spentOf = (item: BudgetItem) =>
  item.usedCents === null || item.reservedCents === null
    ? null
    : Math.max(0, item.usedCents - item.reservedCents)
export const freeOf = (item: BudgetItem) =>
  item.maximumCents === null || item.usedCents === null
    ? null
    : Math.max(0, item.maximumCents - item.usedCents)
export function levelOf({ maximumCents, usedCents }: BudgetItem) {
  if (maximumCents === null || usedCents === null) return undefined
  if (usedCents >= maximumCents) return 'full'
  return usedCents / maximumCents >= 0.8 ? 'near' : undefined
}

// Budgets count calendar months in the time zone of the organization.
export function monthOf(zone: string | null, locale: Locale, now = Date.now()) {
  const part = (type: 'year' | 'month') =>
    Number(
      new Intl.DateTimeFormat('en', { [type]: 'numeric', ...(zone && { timeZone: zone }) }).format(now),
    )
  const next = Date.UTC(part('year'), part('month'), 1)
  const write = (at: number, format: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { timeZone: 'UTC', ...format }).format(at)
  const date = write(next, { day: 'numeric', month: 'long' })
  return {
    name: write(next - 86_400_000, { month: 'long' }),
    // "bis zum 1. Januar", "until January 1"
    next: locale === 'de' ? 'zum ' + date : date,
  }
}

// An amount as it stands in a field: 25 or 25,50.
export function typed(cents: number | null, locale: Locale) {
  if (cents === null) return ''
  const text = (cents / 100).toFixed(cents % 100 ? 2 : 0)
  return locale === 'de' ? text.replace('.', ',') : text
}
export const amountOf = (text: string) => parseAmount(text)

export type Verdict = {
  cents: number | null | undefined
  bad: boolean
  say: readonly [Label, Record<string, string>?]
}
// What applies while someone types. The server checks all of it again.
export function verdictOf(
  item: BudgetItem,
  text: string,
  {
    client,
    alone = false,
    ceiling,
    admin,
    month,
    locale,
  }: {
    // Budget of the whole client, for a website.
    client?: number | null | undefined
    // The website belongs to no client.
    alone?: boolean
    // The one that applies after saving. An admin may be changing it, too.
    ceiling: number | null | undefined
    admin: boolean
    month: ReturnType<typeof monthOf>
    locale: Locale
  },
): Verdict {
  const cents = amountOf(text)
  const money = (value: number) => euro(value, locale)
  const no = (...say: Verdict['say']): Verdict => ({ cents, bad: true, say })
  if (cents === undefined || ceiling === undefined) return no('buInvalid')
  if (cents !== null && item.reservedCents !== null && cents < item.reservedCents)
    return no('buBelowHeld', { held: money(item.reservedCents) })
  if (ceiling !== null && (cents === null || cents > ceiling))
    return no(admin ? 'buAboveOwnCeiling' : 'buAboveCeiling', { amount: money(ceiling) })
  if (cents !== null && client != null && cents > client)
    return no('buAboveClient', { amount: money(client) })
  if (cents === null)
    return {
      cents,
      bad: false,
      say: [item.kind === 'customer' || alone ? 'buLiftClient' : 'buAsClientTip'],
    }
  if (item.usedCents === null) return { cents, bad: false, say: ['buUnknown'] }
  const rest = cents - item.usedCents
  return {
    cents,
    bad: false,
    say:
      rest > 0
        ? ['buPlanned', { month: month.name, used: money(item.usedCents), rest: money(rest) }]
        : ['buAtOnce', { date: month.next }],
  }
}

export const budgetChange = (
  { kind, target }: Pick<BudgetItem, 'kind' | 'target'>,
  maximumCents: number | null,
): OrganizationChange =>
  kind === 'customer'
    ? { action: 'customerBudget', customerId: target, maximumCents }
    : { action: 'siteBudget', workspaceId: WorkspaceId.parse(target), maximumCents }

// A ceiling below the budget lowers the budget with it, and no budget exceeds its ceiling. So a
// higher ceiling goes first and a lower one last.
export function changesFor(item: BudgetItem, cents: number | null, ceiling: number | null) {
  const { kind, target } = item
  const budget = cents === item.maximumCents ? [] : [budgetChange(item, cents)]
  if (ceiling === item.ceilingCents) return budget
  const top = { action: 'budgetCeiling', kind, target, ceilingCents: ceiling } as const
  const raised = ceiling === null || (item.ceilingCents !== null && ceiling > item.ceilingCents)
  return raised ? [top, ...budget] : [...budget, top]
}

// unjudged: the server did not say what raising it takes, because it judged each of several offers
// alone or because programs read the same price. The figures of the budget then say it.
export type ShownLimit = PurchaseLimit & { unjudged?: boolean }
type Offered = {
  maximumCents: number
  limit?: PurchaseLimit | null | undefined
  blocked?: string | null | undefined
  // The smallest rest of every limit and the balance, where the price names it.
  availableCents?: number | null | undefined
}
// An own provider account is charged in dollars. Limits then count the reserved euros.
export const offered = ({ availability, limit, maximumCents }: KeywordQuote): Offered => ({
  maximumCents: availability?.budget?.maximumCents ?? maximumCents,
  ...{ limit, blocked: availability?.reason },
})
// The limit that stands in the way of buying all of these at once, with what that needs.
export function limitOf(offers: Offered[]): ShownLimit | undefined {
  const paid = offers.filter((offer) => offer.maximumCents > 0)
  const total = paid.reduce((sum, { maximumCents }) => sum + maximumCents, 0)
  const rest = ({ limit }: Offered) => limit?.remainingCents ?? -1
  const [tight] = paid.filter((offer) => offer.limit).toSorted((a, b) => rest(a) - rest(b))
  if (!tight?.limit) return undefined
  const { raise, remainingCents } = tight.limit
  // The balance is even smaller, so raising this would not help.
  if ((tight.availableCents ?? Infinity) < (remainingCents ?? 0)) return undefined
  if (!paid.some(({ blocked }) => blocked === 'limit') && (remainingCents ?? total) >= total)
    return undefined
  const more = total - tight.maximumCents
  return {
    ...tight.limit,
    raise: raise && { ...raise, neededCents: raise.neededCents + more },
    unjudged: more > 0,
  }
}

// How many of the chosen entries what is left still covers. The new price comes from the server.
// fixed: the share of the price that stays the same for fewer entries.
export function fitting(
  limit: Pick<PurchaseLimit, 'remainingCents'> | null | undefined,
  count: number,
  maximumCents: number,
  fixed = 0,
) {
  const rest = limit?.remainingCents
  if (rest == null || maximumCents <= rest || fixed >= 1) return 0
  return Math.max(0, Math.floor((count * (rest - fixed * maximumCents)) / ((1 - fixed) * maximumCents)))
}
// The same for keyword orders. Every order has a fee of its own and is rounded up on its own.
type Priced = Pick<KeywordQuote, 'breakdown'> & { items: { unit: unknown }[] }
export function fewerOf(limit: PurchaseLimit | null | undefined, quotes: Priced[], cents: number) {
  const breakdown = quotes[0]?.breakdown
  if (!breakdown || limit?.remainingCents == null) return 0
  const units = quotes.flatMap(({ items }) => items.filter((item) => item.unit !== null)).length
  const fees = quotes.length * Number(breakdown.request)
  const rest = { remainingCents: Math.max(0, limit.remainingCents - quotes.length + 1) }
  return fitting(rest, units, cents, fees / (fees + units * Number(breakdown.lookup)))
}
