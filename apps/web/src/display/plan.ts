import type { PreviewedSchedule } from '@crawlfoundry/contracts/agent/automation'
import type { Purchase } from '@crawlfoundry/contracts/agent/purchases'
import { h, type Child } from './dom.ts'
import { card, notice, type Tone } from './parts.ts'
import { priceRows, type PriceRow, type PurchaseExtra, type Receipt } from './purchase.ts'
import type { Answer, View } from './spec.ts'
import type { Locale, Words } from './words.ts'

// A schedule that costs money: what it measures, when, and the most it may cost. With a price
// to agree to it is part of the card of a purchase, without one it stands alone.
export const planWords = {
  plAtMost: ['Zeitplan für höchstens {price}', 'Schedule for at most {price}'],
  plSame: ['Der Zeitplan wird nicht teurer', 'The schedule gets no dearer'],
  plStuck: ['So geht der Zeitplan nicht', 'The schedule does not work like this'],
  plRuns: ['Der Zeitplan läuft', 'The schedule is running'],
  plRunsText: [
    'Er misst ab jetzt von selbst. Bezahlt wird erst mit jedem Lauf, zusammen höchstens {price}.',
    'It measures by itself from now on. Each run is paid when it happens, together at most {price}.',
  ],
  plRunsPaid: [
    'Er misst von selbst. Bisher sind {charged} von höchstens {price} abgebucht.',
    'It measures by itself. {charged} of at most {price} are charged so far.',
  ],
  plSameText: [
    'Diese Änderung kostet nicht mehr als vereinbart. Es gibt nichts zu kaufen, sie muss nur noch gespeichert werden. Sag im Gespräch, ob sie so passt.',
    'This change costs no more than agreed. There is nothing to buy, it only has to be saved. Say in the chat whether it is right.',
  ],
  plName: ['Name', 'Name'],
  plWhat: ['Misst', 'Measures'],
  plRhythm: ['Rhythmus', 'Rhythm'],
  plNext: ['Nächste Termine', 'Next dates'],
  plKeywords: [
    '{count, plural, one {Position von # Keyword} other {Positionen von # Keywords}}',
    '{count, plural, one {Position of # keyword} other {Positions of # keywords}}',
  ],
  plFigures: [
    '{count, plural, one {Kennzahlen von # Keyword} other {Kennzahlen von # Keywords}}',
    '{count, plural, one {Figures of # keyword} other {Figures of # keywords}}',
  ],
  plAnswers: [
    '{count, plural, one {# Antwort} other {# Antworten}} von KI-Assistenten',
    '{count, plural, one {# answer} other {# answers}} of AI assistants',
  ],
  plLinks: [
    'Bis zu {count, plural, one {# verweisende Domain} other {# verweisende Domains}}',
    'Up to {count, plural, one {# linking domain} other {# linking domains}}',
  ],
  plOnce: ['Einmal um {time} Uhr', 'Once at {time}'],
  plDaily: ['Jeden Tag um {time} Uhr', 'Every day at {time}'],
  plWeekly: ['Jede Woche am {days} um {time} Uhr', 'Every week on {days} at {time}'],
  plMonthly: ['Jeden Monat am {day}. um {time} Uhr', 'Every month on day {day} at {time}'],
  plZone: ['Zeitzone {zone}', 'Time zone {zone}'],
  plPerRun: ['Je Lauf höchstens', 'At most per run'],
  plPerMonth: ['Je Monat höchstens', 'At most per month'],
  plTotal: ['Bis {date} höchstens', 'At most until {date}'],
  plTotalOpen: ['Insgesamt höchstens', 'At most in total'],
  plExpected: ['voraussichtlich {price}', 'expected {price}'],
  plExpectedMonth: ['diesen Monat voraussichtlich {price}', 'expected this month {price}'],
  plCount: [
    '{count, plural, one {# Lauf} other {# Läufe}}',
    '{count, plural, one {# run} other {# runs}}',
  ],
  plChosen: [
    'Automatisch gewählt: {names}. Sag im Gespräch, was anders sein soll.',
    'Chosen automatically: {names}. Say in the chat what should be different.',
  ],
  plcName: ['Name', 'name'],
  plcScope: ['Umfang', 'scope'],
  plcRhythm: ['Rhythmus', 'rhythm'],
  plcEnd: ['Ende', 'end'],
  plcPerRun: ['Grenze je Lauf', 'limit per run'],
  plcPerMonth: ['Grenze je Monat', 'limit per month'],
  plcTotal: ['Grenze insgesamt', 'limit in total'],
  plcAlerts: ['Benachrichtigungen', 'notifications'],
  pltNone: [
    'Beim heutigen Preis reichen alle Grenzen bis zum Ende.',
    'At the price of today every limit lasts until the end.',
  ],
  pltRun: [
    'Zuerst greift die Grenze je Lauf. Ein Lauf, der mehr kostet, startet nicht.',
    'The limit per run applies first. A run that costs more does not start.',
  ],
  pltMonth: [
    'Zuerst greift die Grenze je Monat. Weitere Läufe fallen dann bis zum nächsten Monat aus.',
    'The limit per month applies first. Further runs are then skipped until the next month.',
  ],
  pltMonthRuns: [
    'Die Grenze je Monat reicht für {covered} von bis zu {planned} Läufen im Monat. Weitere fallen bis zum nächsten Monat aus.',
    'The limit per month covers {covered} of up to {planned} runs a month. Further ones are skipped until the next month.',
  ],
  plTerms: [
    'bis {date}, jeder Lauf zählt wie ein Kauf bis {price}',
    'until {date}, every run counts like a purchase of up to {price}',
  ],
  plLack: [
    'Für alle Läufe fehlen {price}. Ohne Guthaben fällt ein Lauf aus',
    '{price} short of all runs. A run without balance is skipped',
  ],
  pltTotal: [
    'Zuerst greift die Grenze insgesamt. Danach läuft er nur mit einer neuen Zusage weiter.',
    'The limit in total applies first. After that it only goes on with a new consent.',
  ],
  pltBalance: [
    'Zuerst reicht das Guthaben nicht mehr. Läufe starten erst wieder, wenn es aufgeladen ist.',
    'The balance runs out first. Runs start again once it is topped up.',
  ],
  plpPrice: [
    'Für diese Messung gibt es gerade keinen gültigen Preis. Versuch es später noch einmal.',
    'There is no valid price for this measurement at the moment. Try again later.',
  ],
  plpNoKeywords: [
    'Zu dieser Auswahl gibt es noch keine Keywords. Füge welche hinzu oder wähle andere.',
    'This selection has no keywords yet. Add some or choose others.',
  ],
  plpNoFigures: [
    'Für keins der Keywords wurden bisher Kennzahlen gekauft. Kauf sie zuerst, danach hält der Zeitplan sie aktuell.',
    'No figures have been bought for the keywords yet. Buy them first, then the schedule keeps them current.',
  ],
  plpNothing: [
    'Es gibt noch nichts, was dieser Zeitplan messen könnte.',
    'There is nothing yet that this schedule could measure.',
  ],
  plpShort: [
    'Ein Lauf kostet voraussichtlich {price}, die Grenze je Lauf liegt darunter. So würde keiner starten. Nenne im Gespräch eine höhere Grenze.',
    'A run is expected to cost {price}, the limit per run is below that. None would start. Name a higher limit in the chat.',
  ],
  plpOrder: [
    'Die Grenzen je Monat und insgesamt müssen mindestens so hoch sein wie die je Lauf. Nenne im Gespräch höhere Grenzen.',
    'The limits per month and in total must be at least as high as the one per run. Name higher limits in the chat.',
  ],
  plpBalance: [
    'Das Guthaben reicht nicht für den nächsten Lauf.',
    'The balance does not cover the next run.',
  ],
  plpQuota: [
    'Das Kontingent für kostenlose Prüfungen ist in diesem Monat aufgebraucht.',
    'The quota of free crawls is used up this month.',
  ],
  plpOther: [
    'So lässt sich der Zeitplan nicht bestellen. Sag im Gespräch, was anders sein soll.',
    'The schedule cannot be ordered like this. Say in the chat what should be different.',
  ],
  plBuy: ['Zeitplan für höchstens {price} einrichten', 'Set up the schedule for at most {price}'],
  plBuyChange: ['Änderung für höchstens {price} übernehmen', 'Apply the change for at most {price}'],
} as const satisfies Words
type Plan = PreviewedSchedule['plan']
type PlanView = View<keyof typeof planWords>
type Word = keyof typeof planWords

const measured: Partial<Record<Plan['kind'], Word>> = {
  rankings: 'plKeywords',
  keywords: 'plFigures',
  ai_visibility: 'plAnswers',
  backlinks: 'plLinks',
}
const chosenNames: Record<Plan['chosen'][number], Word> = {
  name: 'plcName',
  scope: 'plcScope',
  rhythm: 'plcRhythm',
  end: 'plcEnd',
  perRun: 'plcPerRun',
  perMonth: 'plcPerMonth',
  total: 'plcTotal',
  alerts: 'plcAlerts',
}
const firstLimit: Record<NonNullable<Plan['tightest']>, Word> = {
  run: 'pltRun',
  month: 'pltMonth',
  total: 'pltTotal',
  balance: 'pltBalance',
}
export const isPlan = (data: object): data is PreviewedSchedule =>
  'step' in data && 'plan' in data && 'purchase' in data

const joined = (locale: Locale, names: string[]) =>
  new Intl.ListFormat(locale, { type: 'conjunction' }).format(names)
// The dates of a schedule are days in its own time zone, wherever the reader is.
function days(locale: Locale, dates: string[], timeZone: string | undefined) {
  const format = (zone: object) =>
    new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', ...zone })
  let formatter = format({})
  try {
    formatter = format(timeZone ? { timeZone } : {})
  } catch {
    // A zone this browser does not know. The zone of the reader is the best guess.
  }
  return dates.map((date) => formatter.format(new Date(date)))
}
const ownZone = () => new Intl.DateTimeFormat().resolvedOptions().timeZone

function rhythmText({ t, f, locale }: PlanView, rhythm: NonNullable<Plan['rhythm']>) {
  const { frequency, timeOfDay = '06:00', weekdays, monthDay, startDate, timezone } = rhythm
  if (!frequency) return null
  // The first of January 2024 was a Monday.
  const weekday = (day: number) =>
    new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(Date.UTC(2024, 0, day))
  const first = startDate ? new Date(startDate) : undefined
  const chosen = weekdays?.length ? weekdays : [first?.getUTCDay() || 7]
  const time = timeOfDay
  const text = {
    once: () => t('plOnce', { time }),
    daily: () => t('plDaily', { time }),
    weekly: () =>
      t('plWeekly', { time, days: joined(locale, [...chosen].sort((a, b) => a - b).map(weekday)) }),
    monthly: () => t('plMonthly', { time, day: f.number(monthDay ?? first?.getUTCDate() ?? 1) }),
  }[frequency]()
  return [
    text,
    timezone &&
      timezone !== ownZone() &&
      h('small', { class: 'sub' }, ' ', t('plZone', { zone: timezone })),
  ]
}
function facts(view: PlanView, { name, kind, items, rhythm, next }: Plan) {
  const { t, locale } = view
  const what = measured[kind]
  const list: [string, Child][] = [
    [t('plName'), name],
    [t('plWhat'), items > 0 && what ? t(what, { count: items }) : null],
    [t('plRhythm'), rhythm && rhythmText(view, rhythm)],
    [t('plNext'), days(locale, next, rhythm?.timezone).join(' · ')],
  ]
  return h(
    'dl',
    { class: 'facts' },
    list.map(([label, value]) => value && h('div', null, h('dt', null, label), h('dd', null, value))),
  )
}
function prices({ t, f }: PlanView, plan: Plan): PriceRow[] {
  const { limits, expectedRunCents, expectedThisMonthCents, runs, rhythm } = plan
  // Without a price there is nothing to compare a limit with.
  if (!expectedRunCents) return []
  const { perRunCents, perMonthCents, totalCents } = limits
  const end = rhythm?.endDate
  const all: [string, number | null, string | false][] = [
    [t('plPerRun'), perRunCents, t('plExpected', { price: f.cents(expectedRunCents) })],
    [
      t('plPerMonth'),
      perMonthCents,
      expectedThisMonthCents > 0 && t('plExpectedMonth', { price: f.cents(expectedThisMonthCents) }),
    ],
    [
      end ? t('plTotal', { date: f.date(end) }) : t('plTotalOpen'),
      totalCents,
      runs !== null && t('plCount', { count: runs }),
    ],
  ]
  return all.flatMap(([label, cents, more]): PriceRow[] =>
    cents === null ? [] : [[label, f.cents(cents), more]],
  )
}
function notes({ t, f, locale }: PlanView, { chosen, tightest, runsPerMonth }: Plan) {
  const { planned, covered } = runsPerMonth
  const names = chosen.map((name) => t(chosenNames[name]))
  const first =
    tightest === 'month' && covered < planned
      ? t('pltMonthRuns', { covered: f.number(covered), planned: f.number(planned) })
      : t(tightest ? firstLimit[tightest] : 'pltNone')
  return [
    h('p', { class: 'sub' }, first),
    names.length > 0 && h('p', { class: 'sub' }, t('plChosen', { names: joined(locale, names) })),
  ]
}
// Why it cannot be ordered like this, and what helps.
function problemText({ t, f }: PlanView, plan: Plan, problem: Plan['problems'][number]) {
  const { kind, limits, expectedRunCents } = plan
  if (problem === 'no_price') return t('plpPrice')
  if (problem === 'balance') return t('plpBalance')
  if (problem === 'quota') return t('plpQuota')
  if (problem === 'nothing_to_measure')
    return t(kind === 'keywords' ? 'plpNoFigures' : kind === 'rankings' ? 'plpNoKeywords' : 'plpNothing')
  const { perRunCents, perMonthCents, totalCents } = limits
  const below = [perMonthCents, totalCents].some((cents) => cents !== null && cents < (perRunCents ?? 0))
  return below ? t('plpOrder') : t('plpShort', { price: f.cents(expectedRunCents) })
}

// What the card of a purchase shows in place of single prices. The card itself says what the
// state of the purchase means, such as the missing amount.
export function planExtra(view: PlanView, { step, plan, purchase }: PreviewedSchedule): PurchaseExtra {
  const { t, f } = view
  const said = purchase?.state === 'insufficient_funds' ? 'balance' : undefined
  const lacks = !said && purchase?.missingCents
  const problems = plan.problems.filter((problem) => problem !== said)
  return {
    title: (price) => view.t('plAtMost', { price }),
    buy: (price) => view.t(plan.scheduleId ? 'plBuyChange' : 'plBuy', { price }),
    above: () => [
      problems.map((problem) => notice(problemText(view, plan, problem), 'bad')),
      facts(view, plan),
    ],
    prices: () => prices(view, plan),
    below: () => step === 'purchases_confirm' && notes(view, plan),
    lack: !!lacks && t('plLack', { price: f.cents(lacks) }),
    terms: ({ periodEndsAt, perPurchaseCents }) =>
      t('plTerms', { date: f.day(periodEndsAt), price: f.cents(perPurchaseCents) }),
  }
}
// Without a purchase: it costs nothing more, or something is in the way.
export function planCard(view: PlanView, answer: Answer<PreviewedSchedule>) {
  const { t } = view
  const { step, plan } = answer.data
  const same = step === 'schedules_save'
  const texts = plan.problems.map((problem) => problemText(view, plan, problem))
  const said: [Child, Tone][] = same
    ? [[t('plSameText'), 'good']]
    : (texts.length ? texts : [t('plpOther')]).map((text) => [text, 'bad'])
  const rows = prices(view, plan)
  return card(
    view,
    { title: t(same ? 'plSame' : 'plStuck'), about: answer.site?.domain, answer },
    said.map((note) => notice(...note)),
    facts(view, plan),
    rows.length > 0 && priceRows(rows),
  )
}
// Paid with every run, so nothing is charged at first and nothing is left over.
export function planReceipt({ t, f }: PlanView, purchase: Purchase): Receipt | undefined {
  const { kind, state, chargedCents, maximumCents } = purchase
  if (kind !== 'automation.schedule' || state !== 'accepted') return undefined
  const price = f.cents(maximumCents)
  return {
    title: t('plRuns'),
    note: [
      chargedCents
        ? t('plRunsPaid', { charged: f.cents(chargedCents), price })
        : t('plRunsText', { price }),
      'good',
    ],
    buttons: [],
  }
}
