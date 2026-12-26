import type { RuleLocale } from './audit-export.ts'

// Why a measured value deserves attention and what to do next, German and English. The one
// source for the app and for programs.
export const searchAdviceMessages = {
  msNearDetail: [
    'Prüfe, ob die Seite die Suchabsicht präzise erfüllt. Sie liegt im Durchschnitt auf Position 8 bis 20.',
    'Check whether the page closely matches search intent. Its average position is between 8 and 20.',
  ],
  msCtrDetail: [
    'Die Klickrate liegt bei mindestens 20 Impressionen und einer Position bis 10 unter 1 %. Prüfe Seitentitel und Beschreibung.',
    'CTR is below 1% at 20 or more impressions and a position of 10 or better. Check the page title and description.',
  ],
  gpOverlapHint: [
    'Für dieselbe Suchanfrage wurden mehrere Seiten eingeblendet. Vergleiche die Seiten und prüfe, ob sie unterschiedliche Fragen beantworten.',
    'Multiple pages appeared for the same query. Compare them to see whether they answer different questions.',
  ],
} as const satisfies Record<string, readonly [de: string, en: string]>
export const behaviorAdviceMessages = {
  bhDeadAction: [
    'Prüfe, ob die häufig angeklickten Bereiche wie Links oder Schaltflächen aussehen.',
    'Check whether frequently clicked areas look like links or buttons.',
  ],
  bhRageAction: [
    'Prüfe, ob die Seite nach dem ersten Klick im markierten Bereich eine Rückmeldung gibt.',
    'Check whether the page responds to the first click in the highlighted area.',
  ],
  bhScrollAction: [
    'Prüfe, ob die wichtigste Information schon weiter oben auf der Seite erreichbar ist.',
    'Check whether readers can find the most important information higher up the page.',
  ],
  bhPartialAction: [
    'Einige Ereignisse passen nicht zur erfassten Gesamtzahl. Für diese Seite gibt es deshalb keine Empfehlung.',
    'Some event counts do not match the recorded totals. No suggestion is available for this page.',
  ],
} as const satisfies Record<string, readonly [de: string, en: string]>

// Only programs name movements this way, the app shows them as filters.
const movementMessages = {
  msDeclineDetail: [
    'Die Klicks sind gegenüber dem Vorzeitraum gesunken. Prüfe Position, Suchergebnis und Änderungen an der Seite.',
    'Clicks fell compared with the previous period. Check the position, the search result and changes to the page.',
  ],
  msGrowthDetail: [
    'Die Klicks sind gegenüber dem Vorzeitraum gestiegen. Baue die Seite mit verwandten Fragen aus und verlinke sie intern.',
    'Clicks rose compared with the previous period. Extend the page with related questions and link to it internally.',
  ],
} as const satisfies Record<string, readonly [de: string, en: string]>

const read = ([de, en]: readonly [string, string], locale: RuleLocale) => (locale === 'de' ? de : en)
const searchKeys = {
  near: 'msNearDetail',
  lowCtr: 'msCtrDetail',
  overlap: 'gpOverlapHint',
  decline: 'msDeclineDetail',
  growth: 'msGrowthDetail',
} as const
export type SearchCase = keyof typeof searchKeys
export const searchAdvice = (kind: SearchCase, locale: RuleLocale) =>
  read({ ...searchAdviceMessages, ...movementMessages }[searchKeys[kind]], locale)
const behaviorKeys = {
  dead: 'bhDeadAction',
  rage: 'bhRageAction',
  scroll: 'bhScrollAction',
  partial: 'bhPartialAction',
} as const
export const behaviorAdvice = (hint: string, locale: RuleLocale) =>
  hint in behaviorKeys
    ? read(behaviorAdviceMessages[behaviorKeys[hint as keyof typeof behaviorKeys]], locale)
    : null
