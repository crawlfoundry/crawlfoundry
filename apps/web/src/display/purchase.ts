import type { BudgetLeft, Purchase, PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { h, moneyTip, run, type Child, type Press } from './dom.ts'
import { button, card, notice, refused, type Tone } from './parts.ts'
import { reviewed } from './review.ts'
import type { Answer, Paint, Refusal, View } from './spec.ts'
import type { Words } from './words.ts'

// One card for a purchase from its price to its receipt. The displays of an area may put it
// below their own rows, see displays/keywords.ts.
export const purchaseWords = {
  pcAtMost: ['Einkauf für höchstens {price}', 'Purchase for at most {price}'],
  pcInvoice: ['Rechnung des Anbieters', 'Provider invoice'],
  pcCharged: ['{price} abgebucht', '{price} charged'],
  pcOrdered: ['Bestellt, höchstens {price}', 'Ordered, at most {price}'],
  pcNothing: ['Nichts zu kaufen', 'Nothing to buy'],
  pcClosed: ['Gerade nicht möglich. Grund in der App.', 'Unavailable now. See the app.'],
  pcNotBought: ['Nicht gekauft', 'Not bought'],
  payer_wallet: ['aus dem Guthaben der Organisation', 'from the organization’s balance'],
  payer_connect: ['aus dem Guthaben bei Crawl Foundry', 'from your Crawl Foundry balance'],
  payer_supplier: [
    'Rechnung in US-Dollar. Eurobetrag geschätzt.',
    'Billed in US dollars. Euro amount estimated.',
  ],
  pcFee: ['dazu {price} je Auftrag', 'plus {price} per order'],
  pcUnder: ['unter {price}', 'less than {price}'],
  pcReused: ['Schon vorhanden', 'Already there'],
  pcReusedCount: [
    '{count, plural, one {# Wert} other {# Werte}}',
    '{count, plural, one {# value} other {# values}}',
  ],
  pcReusedAt: ['vom {date}', 'of {date}'],
  pcReusedSpan: ['vom {from} bis {to}', 'from {from} to {to}'],
  pcFree: ['kostenlos', 'free'],
  pcRunning: [
    'Schon bestellt, keine Doppelzahlung: {count, plural, one {# Auftrag} other {# Aufträge}}',
    'Already ordered, no double charge: {count, plural, one {# order} other {# orders}}',
  ],
  pcBalance: ['Guthaben', 'Balance'],
  pcBudget: ['Budget dieser Verbindung', 'Connection budget'],
  pcBudgetLeft: ['noch {price}', '{price} left'],
  pcBudgetTerms: ['bis {date}, je Kauf höchstens {price}', 'until {date}, at most {price} per purchase'],
  pcValid: ['Preis gültig bis {time} Uhr', 'Price valid until {time}'],
  pcExpired: ['Preis abgelaufen. Hier wurde nichts gekauft.', 'Price expired. Nothing bought here.'],
  pcRenew: ['Preis neu berechnen', 'Recalculate price'],
  pcBuy: ['Für höchstens {price} kaufen', 'Buy for at most {price}'],
  pcAsk: ['Freigabe über höchstens {price} anfragen', 'Ask for approval of at most {price}'],
  pcDecline: ['Nicht kaufen', 'Do not buy'],
  pcDeclinedHere: ['Du hast den Kauf abgelehnt.', 'You declined the purchase.'],
  pcBuying: ['Wird bestellt', 'Ordering'],
  pcApprove: ['Freigabe öffnen', 'Open approval'],
  pcApproveNote: [
    'Jemand mit Kaufrecht muss Anfrage {number} bis {date} freigeben.',
    'Someone with buying rights must approve request {number} by {date}.',
  ],
  pcCheck: ['Stand prüfen', 'Check status'],
  pcTopUp: ['Guthaben aufladen', 'Top up balance'],
  pcOpenLimits: ['Grenzen ansehen', 'View limits'],
  pcMissing: ['Im Guthaben fehlen {price}.', 'The balance is {price} short.'],
  pcMissingUnknown: ['Das Guthaben reicht nicht.', 'The balance is too low.'],
  pcLimit: [
    'Ausgabengrenze erreicht. Freigabe hilft hier nicht.',
    'Spending limit reached. Approval won’t help.',
  ],
  pcNothingText: ['Alles schon da oder bestellt.', 'All data available or on order.'],
  pcWorking: [
    'Daten werden geladen. Ungenutztes wird frei.',
    'Fetching data. Unused funds are released.',
  ],
  pcDone: ['Kauf abgeschlossen.', 'Purchase complete.'],
  pcDoneLess: ['Fertig. {price} sind wieder frei.', 'Done. {price} released.'],
  pcPartly: [
    'Einige Daten fehlen. Grund im Auftrag in der App.',
    'Some data is missing. See the order in the app.',
  ],
  pcWaiting: ['Wartet auf Freigabe', 'Waiting for approval'],
  pcDeclined: ['Freigabe abgelehnt.', 'Approval declined.'],
  pcWithdrawn: ['Anfrage zurückgezogen.', 'Request withdrawn.'],
  pcExpiredAsk: ['Keine rechtzeitige Zusage.', 'No approval in time.'],
  approval_no_budget: ['Kein Budget für diese Verbindung.', 'No budget for this connection.'],
  approval_ended: ['Budget abgelaufen.', 'Budget expired.'],
  approval_paused: ['Budget pausiert.', 'Budget paused.'],
  approval_payer_changed: [
    'Budget für anderen Zahler oder Bezugsweg.',
    'Budget is for another payer or channel.',
  ],
  approval_not_included: ['Budget gilt nicht für diesen Bereich.', 'Budget excludes this area.'],
  approval_per_purchase: ['Grenze je Kauf überschritten.', 'Above the limit per purchase.'],
  approval_per_period: ['Budget für den Zeitraum reicht nicht.', 'Period budget too low.'],
  approval_total: ['Gesamtbudget reicht nicht.', 'Insufficient total budget.'],
  approval_per_day: ['Heute schon zu viele Käufe.', 'Too many purchases today.'],
  approval_fresh: [
    'Werte sind aktuell. Neuer Kauf nur mit Zusage.',
    'Data is current. Buying again needs approval.',
  ],
  approval_schedule: [
    'Zeitplan könnte das Restbudget übersteigen.',
    'Schedule could exceed the budget left.',
  ],
} as const satisfies Words
type Word = keyof typeof purchaseWords
type PurchaseView = View<Word>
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
  named: (item: string) => string
  // Only the standalone display offers single checks and new keywords.
  check?: (offer: PurchasePreview) => string
  added?: (count: number) => string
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
  { named, sold, check, added, extra, receipt, became, renew, done }: Options,
): Paint {
  const { t, f, call, can, tell, open, draw } = view
  let state: PurchasePreview | Purchase | 'declined' = first.data
  const preview = isPreview(first.data) ? first.data : undefined
  let busy = false
  let refusal: Refusal | undefined
  let checks = 0

  const most = ({ maximumCents }: PurchasePreview) => f.cents(maximumCents)
  // A maximum never reads lower than it can become. Without a rate the dollars stay.
  const ceiling = (value: string, rate?: string | null) => {
    const cents = Number(value) * Number(rate ?? 1) * 100
    const money = (count: number) => f.amount(count, rate ? 'EUR' : 'USD')
    return cents > 0 && cents < 1 ? t('pcUnder', { price: money(1) }) : money(Math.ceil(cents - 1e-6))
  }
  const invoice = ({ supplierUsd, eurPerUsd }: PurchasePreview): PriceRow[] =>
    supplierUsd === null
      ? []
      : [
          [
            t('pcInvoice'),
            eurPerUsd
              ? moneyTip(ceiling(supplierUsd, eurPerUsd), ceiling(supplierUsd))
              : ceiling(supplierUsd),
          ],
        ]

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
    const { reused, running, expiresAt, newKeywords } = offer
    const { budget } = paid ?? offer
    const availableCents = paid ? null : offer.availableCents
    const single = ({ item, quantity, unitPrice, fee, cents }: PurchasePreview['items'][number]) => {
      const direct = offer.supplierUsd !== null && !['second_source', 'scheduled_run'].includes(item)
      const unit = (value: string) => ceiling(value, direct ? offer.eurPerUsd : '1')
      const more = fee && Number(fee) ? ', ' + t('pcFee', { price: unit(fee) }) : ''
      const each = `${f.number(quantity)} × ${unit(unitPrice)}${more}`
      return [named(item), f.cents(cents), each] satisfies PriceRow
    }
    const lines: PriceRow[] = extra ? extra.prices() : offer.items.map(single)
    if (reused.count) lines.push(reusedRow(reused))
    if (!nothing(offer)) {
      lines.push(...invoice(offer))
      if (availableCents !== null) lines.push([t('pcBalance'), f.cents(availableCents), extra?.lack])
      if (budget) lines.push(budgetRows(budget))
    }
    return [
      extra?.above(),
      priceRows(lines),
      extra?.below(),
      newKeywords && added && h('p', { class: 'sub' }, added(newKeywords)),
      running.length > 0 && h('p', { class: 'sub' }, t('pcRunning', { count: running.length })),
      !paid &&
        offer.state === 'ready' &&
        expiresAt &&
        !expired(offer) &&
        h('p', { class: 'sub' }, t('pcValid', { time: f.clock(expiresAt) })),
    ]
  }
  const nothing = ({ state }: PurchasePreview) =>
    state === 'nothing_to_buy' || state === 'check_unavailable'
  const expired = ({ expiresAt }: PurchasePreview) =>
    expiresAt !== null && Date.parse(expiresAt) <= Date.now()
  const away = (text: Word, url?: string | null) =>
    open && url ? button(t(text), () => open(url), { kind: 'primary' }) : null
  const quit = () => {
    state = 'declined'
    tell(
      `The person decided against the purchase${preview?.previewId ? ' ' + preview.previewId : ''}. Do not confirm it.`,
    )
    draw()
  }
  type Offer = { note?: [Child, Tone]; buttons: Child[] }
  const warning = (text: string): Offer => ({ note: [text, 'warn'], buttons: [] })
  function offered(offer: PurchasePreview, price: string): Offer {
    const { previewId, reason } = offer
    if (offer.state === 'nothing_to_buy') return { note: [t('pcNothingText'), 'good'], buttons: [] }
    if (offer.unavailable) return warning(t(offer.unavailable === 'limit' ? 'pcLimit' : 'pcClosed'))
    if (offer.state === 'check_unavailable')
      return warning(reason ? t(`approval_${reason}`) : (check?.(offer) ?? t('pcClosed')))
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
    if (expired(offer))
      return {
        note: [t('pcExpired'), 'warn'],
        buttons: [renew && button(t('pcRenew'), renew, { kind: 'primary', key: 'buy' })],
      }
    const offerCard: Offer = reason ? warning(t(`approval_${reason}`)) : { buttons: [] }
    if (!previewId || !can('purchases_confirm')) return offerCard
    const label =
      offer.state === 'needs_approval'
        ? t('pcAsk', { price })
        : (extra?.buy(price) ?? t('pcBuy', { price }))
    offerCard.buttons.push(
      button(busy ? t('pcBuying') : label, () => confirm(previewId), {
        kind: 'primary',
        key: 'buy',
        review: reviewed,
        disabled: busy,
      }),
      button(t('pcDecline'), quit, { disabled: busy }),
    )
    return offerCard
  }
  function bought(purchase: Purchase): Receipt {
    const { chargedCents, maximumCents, approval, previewId } = purchase
    const statusButton = () =>
      can('purchases_confirm') &&
      button(t('pcCheck'), () => confirm(previewId), { disabled: busy, key: 'check' })
    const refusedBy = refusedStates[purchase.state]
    if (refusedBy)
      return {
        title: t('pcNotBought'),
        note: [t(refusedBy), 'plain'],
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
        buttons: [away('pcApprove', approval?.url), statusButton()],
      }
    const special = receipt?.(purchase)
    if (special) return special
    if (chargedCents === null)
      return {
        title: t('pcOrdered', { price: f.cents(maximumCents) }),
        note: [t('pcWorking'), 'plain'],
        buttons: [statusButton()],
      }
    const rest = maximumCents - chargedCents
    const note: Receipt['note'] =
      purchase.state === 'incomplete'
        ? [t('pcPartly'), 'warn']
        : [rest > 0 ? t('pcDoneLess', { price: f.cents(rest) }) : t('pcDone'), 'good']
    return { title: t('pcCharged', { price: f.cents(chargedCents) }), note, buttons: [] }
  }

  return () => {
    const about = first.site?.domain
    const failure = refusal && refused(view, refusal)
    if (state === 'declined')
      return card(view, { title: t('pcNotBought'), about }, notice(t('pcDeclinedHere')))
    if (isPreview(state)) {
      const price = most(state)
      const { note, buttons } = offered(state, price)
      const title = nothing(state) ? t('pcNothing') : (extra?.title(price) ?? t('pcAtMost', { price }))
      return card(
        view,
        { title, about: [about, t(`payer_${state.payer}`)], actions: buttons },
        note && notice(...note),
        priced(state),
        failure,
      )
    }
    const { title, note, buttons } = bought(state)
    return card(
      view,
      { title, about: [about, sold?.(state.kind), t(`payer_${state.payer}`)], actions: buttons },
      notice(...note),
      preview ? priced(preview, state) : state.budget && priceRows([budgetRows(state.budget)]),
      failure,
    )
  }
}
