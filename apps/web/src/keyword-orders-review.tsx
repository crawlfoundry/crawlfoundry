import type { eligibleKeywords, KeywordRow } from '@crawlfoundry/contracts/keywords'
import {
  RankDepth,
  rankDepths,
  type KeywordQuote,
  type Measurement,
  type QuoteRequest,
} from '@crawlfoundry/contracts/keyword-orders'
import { useState } from 'react'
import { Check, Notice, Select } from '@crawlfoundry/ui'
import { displayDate, usePage } from './context.ts'
import { readingLabel } from './keyword-library-data.ts'
import { kinds } from './keyword-orders-history.tsx'
import type { Label } from './messages.ts'
import { ObservedResults } from './ranking-evidence.tsx'
import { listRows, ListTurn } from './rankings-suggestions.tsx'

// Bind the confirmation screen to the saved rows and exact options that
// were reviewed. Do not construct a payable request from local estimates.
export function matches(quote: KeywordQuote, request: QuoteRequest) {
  const noNewUnits = quote.items.every((item) => item.unit === null)
  return (
    quote.kind === request.kind &&
    quote.depth === request.depth &&
    quote.fresh === request.fresh &&
    (!noNewUnits || (quote.maximumCents === 0 && !/[1-9]/.test(quote.externalUsd ?? ''))) &&
    (quote.channel === 'selfhost'
      ? quote.maximumCents === 0 && quote.externalUsd !== null
      : quote.externalUsd === null) &&
    quote.expiresAt > quote.createdAt &&
    quote.items.length === request.targets.length &&
    request.targets.every(({ id, version }) =>
      quote.items.some((item) => item.id === id && item.version === version),
    ) &&
    quote.items.every((item) => {
      if (item.pending) return item.unit === null
      return item.unit === null
        ? !request.fresh && item.measuredAt !== null
        : quote.items.some((unit) => unit.id === item.unit && unit.unit === unit.id)
    })
  )
}

export function quoteCounts({ items }: KeywordQuote) {
  const pending = items.filter((item) => item.pending).length
  const cached = items.filter((item) => item.unit === null && !item.pending).length
  const units = items.filter((item) => item.id === item.unit).length
  return { pending, cached, units }
}

// Where the keywords are searched, such as "Germany · German · Desktop". What all of them share
// stands once above the list, each row names only what sets it apart.
export function useSearchPlaces(rows: KeywordRow[]) {
  const { t, locale } = usePage()
  const countries = new Intl.DisplayNames(locale, { type: 'region' })
  const languages = new Intl.DisplayNames(locale, { type: 'language' })
  const parts = (row: KeywordRow) => [
    countries.of(row.market),
    languages.of(row.language),
    t(row.device === 'mobile' ? 'kwMobile' : 'kwDesktop'),
    row.location,
  ]
  const values = [0, 1, 2, 3].map((at) => [...new Set(rows.map((row) => parts(row)[at]))])
  const join = (names: (string | null | undefined)[]) => names.filter(Boolean).join(' · ')
  return {
    shared: join(values.map((names) => (names.length === 1 ? names[0] : ''))),
    // Two devices or languages still fit in a line, a list of countries does not.
    all: join(values.map((names) => (names.length < 3 ? names.filter(Boolean).join(', ') : ''))),
    apart: (row: KeywordRow) => join(parts(row).filter((_, at) => (values[at]?.length ?? 0) > 1)),
  }
}

// The chosen keywords with what is saved for each and, once there is a price, what it covers.
export function KeywordSkips({ skipped }: Pick<ReturnType<typeof eligibleKeywords>, 'skipped'>) {
  const { t } = usePage()
  const notes = [
    skipped.length && t('koSkipLength', { count: skipped.length }),
    skipped.words && t('koSkipWords', { count: skipped.words }),
    skipped.operator && t('koSkipOperator', { count: skipped.operator }),
  ].filter(Boolean)
  return notes.length ? <span role="status">{notes.join(' ')}</span> : null
}

export function Selection({
  rows,
  kind,
  quote,
}: {
  rows: KeywordRow[]
  kind: Measurement
  quote?: KeywordQuote | undefined
}) {
  const { t } = usePage()
  const [page, turn] = useState(1)
  const places = useSearchPlaces(rows)
  return (
    <div className="ko-selection" data-paged={rows.length > listRows}>
      <p className="rk-add-summary sub" title={places.shared}>
        {[t('koCount', { count: rows.length }), places.shared].filter(Boolean).join(' · ')}
      </p>
      <ul>
        {rows.slice((page - 1) * listRows, page * listRows).map((row) => (
          <li key={row.id}>
            <div>
              <strong title={row.phrase}>{row.phrase}</strong>
              {places.apart(row) && (
                <span className="sub" title={places.apart(row)}>
                  {places.apart(row)}
                </span>
              )}
            </div>
            <Stand row={row} kind={kind} quote={quote} />
          </li>
        ))}
      </ul>
      <ListTurn page={page} total={rows.length} go={turn} />
    </div>
  )
}

function Stand({
  row,
  kind,
  quote,
}: {
  row: KeywordRow
  kind: Measurement
  quote: KeywordQuote | undefined
}) {
  const { t, locale } = usePage()
  const item = quote?.items.find(({ id }) => id === row.id)
  const saved = kind === 'metrics' ? row.metrics : row.position
  const other =
    saved && (saved.source !== 'provider' || saved.observedAt !== item?.measuredAt) ? saved : undefined
  const reading = (source: Parameters<typeof readingLabel>[0], at: number) =>
    t(readingLabel(source)) + ' · ' + displayDate(at, locale)
  const known = [
    item?.measuredAt && reading('provider', item.measuredAt),
    other &&
      reading(other.source, other.observedAt) +
        ('depth' in other ? ' · ' + t('koDepth', { count: other.depth }) : ''),
  ].filter((text) => !!text)
  // The saved value stays, the measurement asked for is still needed.
  const only = other && item?.unit && !item.measuredAt && !quote?.fresh
  const observed =
    quote?.kind === 'serp' &&
    !quote.fresh &&
    item?.unit === null &&
    !item.pending &&
    item.version === row.version &&
    item.measuredAt !== null &&
    quote.depth
      ? { source: 'provider' as const, observedAt: item.measuredAt, depth: quote.depth }
      : undefined
  return (
    <div className="ko-stand">
      {item && <Coverage item={item} />}
      <span className="sub" title={[...known, only && t('koSavedOnly')].filter(Boolean).join('\n')}>
        {known[0] ?? (!item?.pending && t('koMissing'))}
        {observed && (
          <>
            {' · '}
            <ObservedResults row={row} point={observed} />
          </>
        )}
      </span>
    </div>
  )
}
function Coverage({ item }: { item: KeywordQuote['items'][number] }) {
  const { t } = usePage()
  if (item.pending) return <span>{t('koPending')}</span>
  if (item.unit === null) return <span className="good">{t('koCached')}</span>
  return <span>{t(item.unit === item.id ? 'koFetch' : 'koMatched')}</span>
}

export type Choices = {
  kind: Measurement
  depth: RankDepth
  fresh: boolean
}
export function Options({
  value,
  choose,
  tracked,
  invalid,
}: {
  value: Choices
  choose: (value: Choices) => void
  tracked: boolean
  // Why the chosen keywords cannot be fetched this way.
  invalid: Label | null
}) {
  const { t } = usePage()
  const hints = { metrics: 'koMetricsHint', serp: 'koSerpHint', tracking: 'koTrackingHint' } as const
  const types: Measurement[] = tracked ? ['metrics', 'serp', 'tracking'] : ['metrics', 'serp']
  return (
    <>
      <div className="ko-choices">
        <Select<Measurement>
          label={t('koRequest')}
          value={value.kind}
          change={(kind) => choose({ ...value, kind, fresh: kind === 'tracking' })}
          options={types.map((kind) => ({ value: kind, label: t(kinds[kind]) }))}
        />
        {value.kind !== 'metrics' && (
          <Select
            label={t('kwDepth')}
            value={String(value.depth)}
            change={(size) => choose({ ...value, depth: RankDepth.parse(Number(size)) })}
            options={rankDepths.map((n) => ({
              value: String(n),
              label: t('koDepth', { count: n }),
            }))}
          />
        )}
      </div>
      {invalid ? (
        <Notice tone="amber" title={t(invalid)} />
      ) : (
        <p className="sub">{t(hints[value.kind])}</p>
      )}
      <Check
        label={t('koNew')}
        note={t(value.fresh ? 'koNewHint' : 'koReuse')}
        checked={value.fresh}
        // A ranking check is always new.
        disabled={value.kind === 'tracking'}
        change={(fresh) => choose({ ...value, fresh })}
      />
    </>
  )
}
