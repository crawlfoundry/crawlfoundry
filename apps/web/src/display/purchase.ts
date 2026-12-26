import type {
  ApprovalReason,
  BudgetLeft,
  Payer,
  Purchase,
  PurchasePreview,
} from '@crawlfoundry/contracts/agent/purchases'
import { h, run, type Child, type Press } from './dom.ts'
import { plainName } from './names.ts'
import { button, card, notice, refused, type Tone } from './parts.ts'
import type { Answer, Paint, Refusal, View } from './spec.ts'
import type { Words } from './words.ts'

// One card for a purchase from its price to its receipt. The displays of an area may put it
// below their own rows, see displays/keywords.ts.
export const purchaseWords = {
  pcAtMost: ['Einkauf für höchstens {price}', 'Purchase for at most {price}'],
  pcAbout: ['rund\u00a0{price}', 'about\u00a0{price}'],
  pcCharged: ['{price} abgebucht', '{price} charged'],
  pcOrdered: ['Bestellt, höchstens {price}', 'Ordered, at most {price}'],
  pcNothing: ['Nichts zu kaufen', 'Nothing to buy'],
  pcNotBought: ['Nicht gekauft', 'Not bought'],
  pcWallet: ['aus dem Guthaben der Organisation', 'from the balance of the organization'],
  pcConnect: ['aus dem Guthaben bei Crawl Foundry', 'from the balance at Crawl Foundry'],
  pcSupplier: [
    'Rechnung des Datenanbieters in US-Dollar, der Eurobetrag ist geschätzt',
    'billed by the data provider in US dollars, the amount in euros is an estimate',
  ],
  pcFee: ['dazu {price} je Auftrag', 'plus {price} per order'],
  pcCent: ['{count, plural, other {# Cent}}', '{count, plural, one {# cent} other {# cents}}'],
  pcUsCent: [
    '{count, plural, other {# US-Cent}}',
    '{count, plural, one {# US cent} other {# US cents}}',
  ],
  pcReused: ['Schon vorhanden', 'Already there'],
  pcReusedCount: [
    '{count, plural, one {# Wert} other {# Werte}}',
    '{count, plural, one {# value} other {# values}}',
  ],
  pcReusedAt: ['vom {date}', 'of {date}'],
  pcReusedSpan: ['vom {from} bis {to}', 'from {from} to {to}'],
  pcFree: ['kostenlos', 'free'],
  pcRunning: [
    '{count, plural, one {Ein Teil ist schon bestellt und wird nicht noch einmal bezahlt.} other {# Aufträge laufen schon und werden nicht noch einmal bezahlt.}}',
    '{count, plural, one {A part is already ordered and is not paid for twice.} other {# orders are already running and are not paid for twice.}}',
  ],
  pcNew: [
    '{count, plural, one {Ein neuer Begriff wird mit dem Kauf als Keyword gespeichert.} other {# neue Begriffe werden mit dem Kauf als Keywords gespeichert.}}',
    '{count, plural, one {One new phrase is saved as a keyword with the purchase.} other {# new phrases are saved as keywords with the purchase.}}',
  ],
  pcBalance: ['Guthaben', 'Balance'],
  pcBudget: ['Budget dieser Verbindung', 'Budget of this connection'],
  pcBudgetLeft: ['noch {price}', '{price} left'],
  pcBudgetTerms: ['bis {date}, je Kauf höchstens {price}', 'until {date}, at most {price} per purchase'],
  pcValid: ['Preis gültig bis {time} Uhr', 'Price valid until {time}'],
  pcExpired: [
    'Dieser Preis gilt nicht mehr. Es wurde hier nichts gekauft.',
    'This price is no longer valid. Nothing was bought here.',
  ],
  pcRenew: ['Preis neu berechnen', 'Calculate the price again'],
  pcBuy: ['Für höchstens {price} kaufen', 'Buy for at most {price}'],
  pcAsk: ['Freigabe über höchstens {price} anfragen', 'Ask for approval of at most {price}'],
  pcDecline: ['Nicht kaufen', 'Do not buy'],
  pcDeclinedHere: [
    'Es wurde nichts gekauft und nichts abgebucht.',
    'Nothing was bought and nothing was charged.',
  ],
  pcBuying: ['Wird bestellt', 'Ordering'],
  pcApprove: ['Freigabe öffnen', 'Open the approval'],
  pcApproveNote: [
    'Eine Person mit Kaufrecht muss zustimmen. Anfrage {number}, offen bis {date}.',
    'A person who may buy has to agree. Request {number}, open until {date}.',
  ],
  pcCheck: ['Stand prüfen', 'Check the state'],
  pcTopUp: ['Guthaben aufladen', 'Top up the balance'],
  pcOpenLimits: ['Grenzen ansehen', 'View the limits'],
  pcMissing: ['Im Guthaben fehlen {price}.', 'The balance is {price} short.'],
  pcMissingUnknown: ['Das Guthaben reicht nicht.', 'The balance is too low.'],
  pcLimit: [
    'Eine Ausgabengrenze ist erreicht. Eine Freigabe hilft hier nicht.',
    'A spending limit is reached. An approval does not help here.',
  ],
  pcNothingText: ['Alles ist schon da oder unterwegs.', 'Everything is already there or on its way.'],
  pcWorking: [
    'Die Daten werden abgerufen. Nicht genutzte Beträge werden wieder frei.',
    'The data is being fetched. Unused amounts are released.',
  ],
  pcDone: ['Der Einkauf ist abgeschlossen.', 'The purchase is complete.'],
  pcDoneLess: [
    'Der Einkauf ist abgeschlossen. {price} waren nicht nötig und sind wieder frei.',
    'The purchase is complete. {price} were not needed and are available again.',
  ],
  pcPartly: [
    'Ein Teil der Daten kam nicht an. Den Grund nennt der Auftrag in der App.',
    'A part of the data did not arrive. The order in the app names the reason.',
  ],
  pcWaiting: ['Wartet auf Freigabe', 'Waiting for approval'],
  pcDeclined: ['Die Freigabe wurde abgelehnt.', 'The approval was declined.'],
  pcWithdrawn: ['Die Anfrage wurde zurückgezogen.', 'The request was withdrawn.'],
  pcExpiredAsk: ['Niemand hat rechtzeitig zugestimmt.', 'Nobody agreed in time.'],
  prNoBudget: ['Diese Verbindung hat kein Budget.', 'This connection has no budget.'],
  prEnded: ['Das Budget dieser Verbindung ist abgelaufen.', 'The budget of this connection has ended.'],
  prPaused: ['Das Budget dieser Verbindung ist pausiert.', 'The budget of this connection is paused.'],
  prPayer: [
    'Inzwischen bezahlt ein anderes Konto als bei der Zusage des Budgets.',
    'A different account pays now than when the budget was agreed.',
  ],
  prArea: ['Dieser Bereich gehört nicht zum Budget.', 'This area is not part of the budget.'],
  prPerPurchase: [
    'Der Betrag liegt über der Grenze für einen Kauf.',
    'The amount is above the limit for one purchase.',
  ],
  prPeriod: ['Das Budget dieses Zeitraums reicht nicht.', 'The budget of this period is too small.'],
  prTotal: ['Das gesamte Budget reicht nicht.', 'The total budget is too small.'],
  prDay: ['Heute wurde schon zu oft gekauft.', 'There were too many purchases today.'],
  prFresh: [
    'Aktuelle Werte sind schon da. Sie noch einmal zu kaufen braucht eine Zusage.',
    'Current values are already there. Buying them again needs a consent.',
  ],
  prSchedule: [
    'Der Zeitplan könnte mehr kosten, als im Budget übrig ist.',
    'The schedule could cost more than the budget has left.',
  ],
} as const satisfies Words
type Word = keyof typeof purchaseWords
type PurchaseView = View<Word>
const payers: Record<Payer, Word> = {
  wallet: 'pcWallet',
  connect: 'pcConnect',
  supplier: 'pcSupplier',
}
const reasons: Record<ApprovalReason, Word> = {
  no_budget: 'prNoBudget',
  ended: 'prEnded',
  paused: 'prPaused',
  payer_changed: 'prPayer',
  not_included: 'prArea',
  per_purchase: 'prPerPurchase',
  per_period: 'prPeriod',
  total: 'prTotal',
  per_day: 'prDay',
  fresh: 'prFresh',
  schedule: 'prSchedule',
}
const refusedStates: Partial<Record<Purchase['state'], Word>> = {
  declined: 'pcDeclined',
  withdrawn: 'pcWithdrawn',
  expired: 'pcExpiredAsk',
}
export const isPreview = (data: object): data is PurchasePreview => 'items' in data && 'reused' in data
export const isPurchase = (data: object): data is Purchase => 'chargedCents' in data && 'runs' in data

export type PriceRow = [Child, Child, Child?]
export const priceRows = (list: PriceRow[]) =>
  h(
    'dl',
    { class: 'lines' },
    list.map(([label, value, more]) =>
      h('div', null, h('dt', null, label, more ? h('small', null, more) : null), h('dd', null, value)),
    ),
  )

export type Receipt = { title: string; note: [Child, Tone]; buttons: Child[] }
// What a schedule shows in place of its single prices, see plan.ts.
export type PurchaseExtra = {
  title: (price: string) => string
  buy: (price: string) => string
  above: () => Child
  prices: () => PriceRow[]
  below: () => Child
  // Beside the balance and the budget.
  lack?: string | false
  terms: (budget: BudgetLeft) => string
}
type Options = {
  // The name of what is sold.
  named?: (item: string) => string
  // The name of all of it together, for a receipt that lists nothing.
  sold?: (kind: string) => string | undefined
  extra?: PurchaseExtra
  // A receipt that reads differently.
  receipt?: (purchase: Purchase) => Receipt | undefined
  // Runs with every state the purchase reaches.
  became?: (state: Purchase['state']) => void
  // Prices again with the same input. Only where the display knows the call behind it.
  renew?: Press
  // Runs once the bought data is there.
  done?: Press
}
// Answers and buttons of one purchase. data is a price or the purchase it became.
export function purchaseCard(
  view: PurchaseView,
  first: Answer<PurchasePreview | Purchase>,
  { named = plainName, sold, extra, receipt, became, renew, done }: Options = {},
): Paint {
  const { t, f, call, can, tell, open, draw } = view
  let state: PurchasePreview | Purchase | 'declined' = first.data
  const preview = isPreview(first.data) ? first.data : undefined
  let busy = false
  let refusal: Refusal | undefined
  let checks = 0

  // The invoice of an own supplier account counts in dollars. A limit is only rounded up.
  const most = ({ maximumCents, supplierUsd }: PurchasePreview) =>
    supplierUsd === null
      ? f.cents(maximumCents)
      : `${f.amount(Math.ceil(Number(supplierUsd) * 100 - 1e-6), 'USD')} (${t('pcAbout', { price: f.cents(maximumCents) })})`

  async function confirm(previewId: string) {
    busy = true
    refusal = undefined
    draw()
    const reply = await call<Purchase>('purchases_confirm', { previewId })
    busy = false
    if (reply.refusal) refusal = reply.refusal
    else {
      const before = state
      state = reply.answer.data
      became?.(state.state)
      if (before !== 'declined' && isPreview(before))
        tell(
          `The person pressed the button for purchase ${previewId} in the display. Its state is ${state.state}` +
            (state.runs.length ? `, its runs are ${state.runs.join(', ')}` : '') +
            '. Do not confirm it again.',
        )
      follow()
    }
    draw()
  }
  // An accepted purchase never buys again, so asking for its state is safe.
  function follow() {
    if (state === 'declined' || isPreview(state)) return
    const { state: now, chargedCents, previewId } = state
    const ended = now === 'delivered' || now === 'incomplete' || chargedCents !== null
    if (ended && !refusedStates[now] && preview && done) run(done)
    if (now !== 'accepted' || chargedCents !== null || checks >= 6 || !can('purchases_confirm')) return
    setTimeout(
      () => {
        if (!document.hidden) run(() => confirm(previewId))
      },
      4000 * 2 ** checks++,
    )
  }
  follow()

  const budgetRows = (budget: BudgetLeft): PriceRow => [
    t('pcBudget'),
    t('pcBudgetLeft', { price: f.cents(budget.periodLeftCents) }),
    extra?.terms(budget) ??
      t('pcBudgetTerms', { date: f.day(budget.periodEndsAt), price: f.cents(budget.perPurchaseCents) }),
  ]
  function reusedRow({ count, oldestAt, newestAt }: PurchasePreview['reused']): PriceRow {
    const from = oldestAt && f.day(oldestAt)
    const to = newestAt && f.day(newestAt)
    const age =
      !from || !to ? '' : from === to ? t('pcReusedAt', { date: to }) : t('pcReusedSpan', { from, to })
    return [t('pcReused'), t('pcFree'), `${t('pcReusedCount', { count })} ${age}`]
  }
  // paid: the purchase it became. The balance of the preview is no longer true then.
  function priced(offer: PurchasePreview, paid?: Purchase): Child {
    const dollars = offer.payer === 'supplier'
    // Prices of single values are parts of a cent.
    const unit = (price: string) => {
      const count = Number(price) * 100
      return count < 100
        ? t(dollars ? 'pcUsCent' : 'pcCent', { count })
        : f.amount(count, dollars ? 'USD' : 'EUR')
    }
    const { reused, running, expiresAt, newKeywords } = offer
    const { budget } = paid ?? offer
    const availableCents = paid ? null : offer.availableCents
    const single = ({ item, quantity, unitPrice, fee, cents }: PurchasePreview['items'][number]) => {
      const more = fee && Number(fee) ? ', ' + t('pcFee', { price: unit(fee) }) : ''
      const each = `${f.number(quantity)} × ${unit(unitPrice)}${more}`
      return [named(item), f.cents(cents), each] satisfies PriceRow
    }
    const lines: PriceRow[] = extra ? extra.prices() : offer.items.map(single)
    if (reused.count) lines.push(reusedRow(reused))
    if (offer.state !== 'nothing_to_buy') {
      if (availableCents !== null) lines.push([t('pcBalance'), f.cents(availableCents), extra?.lack])
      if (budget) lines.push(budgetRows(budget))
    }
    return [
      extra?.above(),
      priceRows(lines),
      extra?.below(),
      newKeywords && h('p', { class: 'sub' }, t('pcNew', { count: newKeywords })),
      running.length > 0 && h('p', { class: 'sub' }, t('pcRunning', { count: running.length })),
      !paid &&
        offer.state === 'ready' &&
        expiresAt &&
        !expired(offer) &&
        h('p', { class: 'sub' }, t('pcValid', { time: f.clock(expiresAt) })),
    ]
  }
  const expired = ({ expiresAt }: PurchasePreview) =>
    expiresAt !== null && Date.parse(expiresAt) <= Date.now()
  const away = (text: Word, url: string | null | undefined, kind: 'primary' | 'plain' = 'primary') =>
    open && url
      ? button(
          t(text),
          () => {
            open(url)
          },
          { kind },
        )
      : null
  const quit = () => {
    state = 'declined'
    tell(
      `The person decided against the purchase${preview?.previewId ? ' ' + preview.previewId : ''}. Do not confirm it.`,
    )
    draw()
  }
  function offered(offer: PurchasePreview): { note?: [Child, Tone]; buttons: Child[] } {
    const { previewId, reason } = offer
    const old = expired(offer)
    if (offer.state === 'nothing_to_buy') return { note: [t('pcNothingText'), 'good'], buttons: [] }
    if (offer.state === 'insufficient_funds')
      return {
        note: [
          offer.missingCents
            ? t('pcMissing', { price: f.cents(offer.missingCents) })
            : t('pcMissingUnknown'),
          'bad',
        ],
        buttons: [away('pcTopUp', offer.link)],
      }
    if (offer.state === 'limit_reached')
      return { note: [t('pcLimit'), 'bad'], buttons: [away('pcOpenLimits', offer.link)] }
    if (old)
      return {
        note: [t('pcExpired'), 'warn'],
        buttons: [renew && button(t('pcRenew'), renew, { kind: 'primary', key: 'buy' })],
      }
    const note: [Child, Tone] | undefined = reason ? [t(reasons[reason]), 'warn'] : undefined
    if (!previewId || !can('purchases_confirm')) return { ...(note && { note }), buttons: [] }
    const price = most(offer)
    const label =
      offer.state === 'needs_approval'
        ? t('pcAsk', { price })
        : (extra?.buy(price) ?? t('pcBuy', { price }))
    return {
      ...(note && { note }),
      buttons: [
        button(busy ? t('pcBuying') : label, () => confirm(previewId), {
          kind: 'primary',
          key: 'buy',
          disabled: busy,
        }),
        button(t('pcDecline'), quit, { disabled: busy }),
      ],
    }
  }
  function bought(purchase: Purchase): Receipt {
    const { chargedCents, maximumCents, approval, previewId } = purchase
    const refusedBy = refusedStates[purchase.state]
    if (refusedBy)
      return {
        title: t('pcNotBought'),
        note: [`${t(refusedBy)} ${t('pcDeclinedHere')}`, 'plain'],
        buttons: [],
      }
    if (purchase.state === 'waiting_approval')
      return {
        title: t('pcWaiting'),
        note: [
          approval
            ? t('pcApproveNote', { number: String(approval.number), date: f.moment(approval.expiresAt) })
            : t('pcWaiting'),
          'warn',
        ],
        buttons: [
          away('pcApprove', approval?.url),
          can('purchases_confirm') &&
            button(t('pcCheck'), () => confirm(previewId), { disabled: busy, key: 'check' }),
        ],
      }
    const special = receipt?.(purchase)
    if (special) return special
    if (chargedCents === null)
      return {
        title: t('pcOrdered', { price: f.cents(maximumCents) }),
        note: [t('pcWorking'), 'plain'],
        buttons: [
          can('purchases_confirm') &&
            button(t('pcCheck'), () => confirm(previewId), { disabled: busy, key: 'check' }),
        ],
      }
    if (purchase.state === 'incomplete')
      return {
        title: t('pcCharged', { price: f.cents(chargedCents) }),
        note: [t('pcPartly'), 'warn'],
        buttons: [],
      }
    const rest = maximumCents - chargedCents
    return {
      title: t('pcCharged', { price: f.cents(chargedCents) }),
      note: [rest > 0 ? t('pcDoneLess', { price: f.cents(rest) }) : t('pcDone'), 'good'],
      buttons: [],
    }
  }

  return () => {
    const about = first.site?.domain
    const failure = refusal && refused(view, refusal)
    if (state === 'declined')
      return card(view, { title: t('pcNotBought'), about }, notice(t('pcDeclinedHere')))
    if (isPreview(state)) {
      const { note, buttons } = offered(state)
      const price = most(state)
      const title =
        state.state === 'nothing_to_buy'
          ? t('pcNothing')
          : (extra?.title(price) ?? t('pcAtMost', { price }))
      return card(
        view,
        { title, about: [about, t(payers[state.payer])], actions: buttons },
        note && notice(...note),
        priced(state),
        failure,
      )
    }
    const { title, note, buttons } = bought(state)
    return card(
      view,
      { title, about: [about, sold?.(state.kind), t(payers[state.payer])], actions: buttons },
      notice(...note),
      preview ? priced(preview, state) : state.budget && priceRows([budgetRows(state.budget)]),
      failure,
    )
  }
}
