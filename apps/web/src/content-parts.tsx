import { useLayoutEffect, useRef, type ReactNode } from 'react'
import {
  scoreWeights,
  type Opportunity,
  type OpportunityReason,
  type PageScore,
  type ScorePart,
  type StepAction,
  type Unscored,
} from '@crawlfoundry/contracts/agent/content'
import type { MissingReason } from '@crawlfoundry/contracts/agent/common'
import {
  Button,
  GhostLine,
  Icon,
  type ScoreBand,
  ScorePrint,
  ScoreRing,
  SourcedValue,
  type SymbolName,
  urlPath,
  type ValueTip,
} from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import type { Label, Translate } from './messages.ts'

// What every view of the content area draws the same way: the colour of a score, its parts as a
// fingerprint, the reasons a page is worth work, and why a value is missing.
export const scoreParts = Object.keys(scoreWeights) as ScorePart[]
export type Band = ScoreBand
export const bandOf = (value: number | null | undefined): Band =>
  value == null ? 'none' : value >= 75 ? 'good' : value >= 50 ? 'warn' : 'bad'
export const bandWord = {
  good: 'coGood',
  warn: 'coFair',
  bad: 'coWeak',
  none: 'coUnrated',
} as const satisfies Record<Band, Label>

export const reasons = {
  gone: { icon: 'link', color: 'var(--viz-bad)' },
  lost: { icon: 'trend', color: 'var(--viz-bad)' },
  near: { icon: 'target', color: 'var(--viz-info)' },
  stale: { icon: 'clock', color: 'var(--viz-warn)' },
  overlap: { icon: 'layers', color: 'var(--viz-source-search-clicks)' },
  thin: { icon: 'rows', color: 'var(--viz-neutral)' },
  missing: { icon: 'plus', color: 'var(--viz-source-ai)' },
} as const satisfies Record<OpportunityReason, { icon: SymbolName; color: string }>
export const reasonOrder = Object.keys(reasons) as OpportunityReason[]

export const actionIcon = {
  cover_terms: 'list',
  match_intent: 'target',
  fix_headings: 'rows',
  add_subheadings: 'rows',
  simplify: 'edit',
  update: 'clock',
  link_page: 'link',
  cite: 'book',
} as const satisfies Record<StepAction, SymbolName>

export function useFigures() {
  const { locale } = usePage()
  const number = (value: number, digits = 0) =>
    value.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })
  const signed = (value: number, digits = 0) =>
    value.toLocaleString(locale, { signDisplay: 'exceptZero', maximumFractionDigits: digits })
  const day = (at: string | number) => {
    // A day without a time belongs to no time zone.
    const plain = typeof at === 'string' && at.length === 10
    const date = new Date(plain ? at + 'T00:00:00Z' : at)
    const year = date.getUTCFullYear() !== new Date().getUTCFullYear()
    return new Intl.DateTimeFormat(locale, {
      day: 'numeric',
      month: 'long',
      ...(year && { year: 'numeric' }),
      ...(plain && { timeZone: 'UTC' }),
    }).format(date)
  }
  return { number, signed, day }
}
const months = (days: number) => Math.floor(days / 30.44)
// "vor 9 Monaten", for a text nobody saw change "seit mindestens 9 Monaten".
export const ageText = (t: Translate, days: number, atLeast = false) => {
  const count = months(days)
  return count < 1
    ? t(atLeast ? 'coSinceDays' : 'coAgoDays', { count: Math.max(1, days) })
    : t(atLeast ? 'coSinceMonths' : 'coAgoMonths', { count })
}
export const daysSince = (at: string) =>
  Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 86_400_000))

// One sentence for a value that is not there.
const missingWords = {
  not_measured: 'coNoMeasured',
  not_connected: 'coNoConnected',
  not_shared: 'coNoShared',
  no_right: 'coNoRight',
  not_configured: 'coNoConfigured',
  not_delivered: 'coNoDelivered',
  expired: 'coNoExpired',
  no_comparison: 'coNoComparison',
  nothing_found: 'coNoFound',
  left_out: 'coNoLeft',
} as const satisfies Record<MissingReason, Label>
export const missingText = (t: Translate, reason: MissingReason | null | undefined) =>
  t(missingWords[reason ?? 'not_measured'])
const unscoredWords = {
  not_indexable: 'coWhyHidden',
  legal: 'coWhyLegal',
  service: 'coWhyService',
  short: 'coWhyShort',
} as const satisfies Record<Unscored, Label>
export const unscoredText = (
  t: Translate,
  { unscored, reason }: { unscored: Unscored | null; reason: MissingReason | null },
) =>
  unscored
    ? t(unscoredWords[unscored])
    : reason === 'not_measured'
      ? t('coWhyUnread')
      : missingText(t, reason)
export const Missing = ({ why }: { why: string }) => (
  <span className="cx-missing">
    <SourcedValue quiet tip={{ title: why, rows: [] }}>
      –
    </SourcedValue>
  </span>
)

type Values = Record<ScorePart, number | null>
export const valuesOf = (parts: PageScore['parts']) =>
  Object.fromEntries(parts.map(({ part, value }) => [part, value])) as Values
export type Scored = Pick<Opportunity, 'score' | 'provisional' | 'values'>

export function usePartsTip() {
  const { t } = usePage()
  return ({ score, provisional, values }: Scored): ValueTip => ({
    title: score === null ? t('coUnrated') : t(provisional ? 'coScoreEarly' : 'coScoreIs', { score }),
    rows: scoreParts.map((part) => ({
      name: t(`coPart_${part}`),
      value: values[part] === null ? '–' : String(values[part]),
      date: values[part] === null ? t('coNotMeasured') : undefined,
      look: 'cx-look ' + bandOf(values[part]),
    })),
    note: t(scoreParts.some((part) => values[part] === null) ? 'coPartsMissing' : 'coPartsWide'),
  })
}
// What a finished list looks like, dimmed behind an empty state.
export const GhostFacts = () => (
  <ul className="cx-facts">
    {[62, 48, 70, 55, 66, 44, 58, 50].map((width) => (
      <li key={width}>
        <span className="cx-dot" />
        <GhostLine width={width} />
        <span className="v">–</span>
      </li>
    ))}
  </ul>
)
// The list behind an empty overview and planning: pages, scores and courses, never a figure.
const shape = [48, 80, 66, 90, 34, 72, 56]
export const GhostPages = () => (
  <ul className="cx-ghost">
    {[62, 48, 70, 55, 66, 44, 58, 50, 64].map((width, row) => (
      <li key={width}>
        <span className="cx-dot" />
        <GhostLine width={width} />
        <ScorePrint
          parts={scoreParts.map((part, i) => {
            const value = shape[(i + row) % shape.length] ?? 0
            return { id: part, name: '', weight: scoreWeights[part], value, band: bandOf(value) }
          })}
        />
        <svg viewBox="0 0 100 30" preserveAspectRatio="none">
          <path
            d={'M' + shape.map((v, i) => `${i * 16} ${28 - (v * ((row % 3) + 1)) / 12}`).join('L')}
          />
        </svg>
        <GhostLine width={100} />
      </li>
    ))}
  </ul>
)
// The parts of a score for the drawings of the UI library.
export function usePartShares() {
  const { t } = usePage()
  return (values: Values) =>
    scoreParts.map((part) => ({
      ...{ id: part, name: t(`coPart_${part}`), weight: scoreWeights[part] },
      ...{ value: values[part], band: bandOf(values[part]) },
    }))
}
export function ScoreCell({ row }: { row: Opportunity }) {
  const { t } = usePage()
  const tip = usePartsTip()
  const shares = usePartShares()
  if (row.score === null) return <Missing why={row.url ? unscoredText(t, row) : t('coNoPageYet')} />
  return (
    <SourcedValue tip={tip(row)} className="cx-score">
      <b className={'c-' + bandOf(row.score)}>{row.score}</b>
      <ScorePrint parts={shares(row.values)} />
    </SourcedValue>
  )
}
export function Ring({
  value,
  ...look
}: {
  value: number | null
  to?: number | undefined
  size: number
  width: number
  word?: string | undefined
}) {
  const { t } = usePage()
  return (
    <ScoreRing
      {...{ value, ...look }}
      band={bandOf(value)}
      label={value === null ? t('coUnrated') : t('coScoreOf', { score: value })}
    />
  )
}

// The change of clicks in percent. A page without earlier clicks has none.
export const clicksChange = (now: number | null, before: number | null | undefined) =>
  now === null || !before ? null : Math.round((100 * (now - before)) / before)
// More is better here. The arrow says the direction without the colour.
export function Change({ value, text }: { value: number; text: string }) {
  return (
    <span className={'monitor-delta ' + (value > 0 ? 'up' : 'down')}>
      <Icon name={value > 0 ? 'up' : 'down'} />
      {text}
    </span>
  )
}
export function ClicksDelta({ now, before }: { now: number | null; before: number | null | undefined }) {
  const { t } = usePage()
  const { number } = useFigures()
  const change = clicksChange(now, before)
  if (!change) return null
  return (
    <span title={t('coClicksBefore', { count: number(before ?? 0) })}>
      <Change value={change} text={number(Math.abs(change)) + ' %'} />
    </span>
  )
}
// A smaller position is the better one.
export function PositionDelta({ now, before }: { now: number | null; before: number | null }) {
  const { t } = usePage()
  const { number } = useFigures()
  if (now === null || before === null) return null
  const change = Math.round((before - now) * 10) / 10
  if (!change) return null
  return (
    <span title={t('coPositionBefore', { position: number(before, 1) })}>
      <Change value={change} text={number(Math.abs(change), 1)} />
    </span>
  )
}

export function ReasonIcon({ reason }: { reason: OpportunityReason }) {
  const { t } = usePage()
  return (
    <span
      className={'cx-reason cx-tone-' + reason}
      title={t(`coReason_${reason}`) + '. ' + t(`coReasonText_${reason}`)}
    >
      <Icon name={reasons[reason].icon} />
    </span>
  )
}
// Google also names pages the audit never read, and keywords nobody wrote a page for.
export const unseen = (row: Opportunity) => row.pageId === null && row.url !== null
export const rowName = (t: Translate, row: Opportunity) =>
  row.url ? (row.title ?? urlPath(row.url)) : t('coQuoted', { phrase: row.keyword ?? '' })
// The next thing to do with a row of the list, in one or two words. No step of one page ends an
// overlap of two.
export const nextText = (t: Translate, row: Opportunity) =>
  row.careAction
    ? t(row.careAction === 'redirect' ? 'ctRedirect' : 'ctRemove')
    : row.left
      ? t('coLeftAlone')
      : !row.pageId
        ? t(row.url ? 'coNextCheck' : 'coNextNew')
        : row.next && row.primary !== 'overlap'
          ? t(`coAction_${row.next}`)
          : row.primary
            ? t(`coNext_${row.primary}`)
            : row.score !== null
              ? t('coNextFine')
              : t(row.unscored ? 'coNextNone' : 'coNextCheck')

export type Fact = {
  id: string
  icon: SymbolName
  tone: Band
  title: ReactNode
  note?: ReactNode
  value?: ReactNode
}
// Findings one below the other, each with its proof.
export function Facts({ items }: { items: Fact[] }) {
  return (
    <ul className={'cx-facts' + (items.length > 5 ? ' even' : '')}>
      {items.map(({ id, icon, tone, title, note, value }) => (
        <li key={id}>
          <span className={'c-' + tone}>
            <Icon name={icon} />
          </span>
          <div>
            <b>{title}</b>
            {note && <small>{note}</small>}
          </div>
          <span className="v">{value}</span>
        </li>
      ))}
    </ul>
  )
}

// On a narrow screen the details replace the list, so they start at their top.
export function useReveal<T extends HTMLElement>(shown: string | undefined) {
  const ref = useRef<T>(null)
  useLayoutEffect(() => {
    const frame = ref.current
    if (!shown || !frame?.querySelector<HTMLElement>('.cx-phone')?.getClientRects().length) return
    const { top } = frame.getBoundingClientRect()
    if (top < 0 || top > innerHeight / 2) frame.scrollIntoView()
  }, [shown])
  return ref
}
export function BackToList({ back }: { back: () => void }) {
  const { t } = usePage()
  return (
    <Button
      variant="ghost"
      className="icon-only cx-phone"
      icon="left"
      title={t('coBackToList')}
      aria-label={t('coBackToList')}
      onClick={back}
    />
  )
}
