import { useEffect, useState, type ReactNode } from 'react'
import {
  Field,
  TableFilters,
  type FilterField,
  type FilterValue,
  type FilterValues,
  type PanePreview,
} from '@crawlfoundry/ui'
import {
  rangeFields,
  rangeSteps,
  type Intent,
  type Library,
  type Priority,
  type RangeField,
} from '@crawlfoundry/contracts/keywords'
import { usePage, type Search } from './context.ts'
import { listOf } from './keyword-discovery-view.ts'
import { intentKey } from './keyword-library-data.ts'
import { useLibrary, useSpread } from './keyword-library-query.ts'
import {
  cleared,
  intentValues,
  priorityValues,
  rangeKeys,
  readRange,
  readState,
  selection,
  writeRange,
} from './keyword-library-state.ts'
import type { Locale, Translate } from './messages.ts'
import { manyAddress, readMany } from './rankings-data.ts'

export const intentTone = {
  informational: 'blue',
  navigational: 'slate',
  commercial: 'purple',
  transactional: 'teal',
} as const satisfies Record<Intent, string>
const priorityKey = {
  high: 'klPriorityHigh',
  medium: 'klPriorityMedium',
  low: 'klPriorityLow',
  none: 'klPriorityNone',
} as const satisfies Record<Priority | 'none', string>

// Prices are stored in cents and read in whole units.
const scale = (field: RangeField) => (field === 'cpc' ? 100 : 1)
const stepsOf = (field: RangeField) => rangeSteps[field].map((n) => n / scale(field))
const rangeOf = (id: string | undefined) => rangeFields.find((field) => field === id)

function valuesOf(search: Search): FilterValues {
  const values: FilterValues = {}
  const intents = listOf(search.kbIntent, intentValues)
  const priorities = listOf(search.kbPriority, priorityValues)
  const topics = readMany(search.kbTopic).map((topic) => topic ?? '~')
  if (intents.length) values.intent = { kind: 'choice', values: intents }
  if (priorities.length) values.priority = { kind: 'choice', values: priorities }
  if (topics.length) values.topic = { kind: 'choice', values: topics }
  for (const field of rangeFields) {
    const { min, max } = readRange(search[rangeKeys[field]])
    if (min === undefined && max === undefined) continue
    const shown = (n: number | undefined) => (n === undefined ? null : n / scale(field))
    values[field] = { kind: 'range', from: shown(min), to: shown(max) }
  }
  if (search.kbPosition === 'none')
    values.position = { kind: 'range', from: null, to: null, missing: true }
  return values
}
function searchOf(values: FilterValues): Search {
  const chosen = (value: FilterValue | undefined) => (value?.kind === 'choice' ? value.values : [])
  const search: Search = {
    kbIntent: chosen(values.intent).join(',') || undefined,
    kbPriority: chosen(values.priority).join(',') || undefined,
    kbTopic: manyAddress(chosen(values.topic)),
    page: undefined,
  }
  for (const field of rangeFields) {
    const value = values[field]
    const stored = (n: number | null) => (n === null ? null : n * scale(field))
    search[rangeKeys[field]] =
      value?.kind !== 'range'
        ? undefined
        : value.missing
          ? 'none'
          : writeRange(stored(value.from), stored(value.to))
  }
  return search
}

function fieldsOf(
  base: Library,
  data: Library | undefined,
  t: Translate,
  locale: Locale,
): FilterField[] {
  const n = (value: number) => value.toLocaleString(locale)
  const from = (value: number) => ({ label: t('klAtLeast', { value: n(value) }), from: value, to: null })
  const code = data?.items.find((row) => row.metrics?.value.cpc)?.metrics?.value.cpc?.currency ?? 'EUR'
  const money = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: code,
    maximumFractionDigits: 0,
  })
  const topics = base.topics ?? []
  // Of all keywords: counted within the active filter, the other intents would read 0.
  const counts = base.intents
  return [
    {
      id: 'position',
      label: t('kwPosition'),
      kind: 'range',
      steps: stepsOf('position'),
      min: 1,
      max: 100,
      presets: [
        { label: t('klTopRange', { depth: 3 }), from: 1, to: 3 },
        { label: t('klTopRange', { depth: 10 }), from: 1, to: 10 },
        { label: '11–20', from: 11, to: 20 },
        { label: '21–100', from: 21, to: 100 },
      ],
      missing: t('klPosUnranked'),
    },
    {
      id: 'volume',
      label: t('klVolume'),
      kind: 'range',
      steps: stepsOf('volume'),
      min: 0,
      presets: [from(100), from(1000), from(10000)],
    },
    {
      id: 'potential',
      label: t('klPotential'),
      kind: 'range',
      steps: stepsOf('potential'),
      min: 0,
      presets: [from(100), from(1000), from(10000)],
    },
    {
      id: 'difficulty',
      label: t('kwDifficulty'),
      kind: 'range',
      steps: stepsOf('difficulty'),
      min: 0,
      max: 100,
      // The same steps as the colours of the column.
      presets: [
        { label: t('klDifficultyEasy'), from: 0, to: 24 },
        { label: t('klDifficultyMedium'), from: 25, to: 49 },
        { label: t('klDifficultyHard'), from: 50, to: 100 },
      ],
    },
    {
      id: 'cpc',
      label: t('klCpc'),
      kind: 'range',
      steps: stepsOf('cpc'),
      // Prices have no gaps: up to 1 € and from 1 € meet.
      gap: 0,
      min: 0,
      step: 0.01,
      unit: money.formatToParts(0).find((part) => part.type === 'currency')?.value ?? code,
      presets: [
        { label: t('klAtMost', { value: money.format(1) }), from: null, to: 1 },
        { label: t('klAtLeast', { value: money.format(1) }), from: 1, to: null },
        { label: t('klAtLeast', { value: money.format(5) }), from: 5, to: null },
      ],
    },
    {
      id: 'competition',
      label: t('klCompetition'),
      kind: 'range',
      steps: stepsOf('competition'),
      min: 0,
      max: 100,
      presets: [
        { label: t('klCompetitionLow'), from: 0, to: 33 },
        { label: t('klCompetitionMedium'), from: 34, to: 66 },
        { label: t('klCompetitionHigh'), from: 67, to: 100 },
      ],
    },
    {
      id: 'momentum',
      label: t('klMoM'),
      kind: 'range',
      steps: stepsOf('momentum'),
      min: -100,
      unit: '%',
      presets: [
        { label: t('klRising'), from: 1, to: null },
        { label: t('klSteady'), from: 0, to: 0 },
        { label: t('klFalling'), from: null, to: -1 },
      ],
    },
    {
      id: 'intent',
      label: t('klIntent'),
      kind: 'choice',
      options: intentValues.map((value) => ({
        value,
        label: t(value === 'unknown' ? 'klIntentUnknown' : intentKey[value]),
        ...(value !== 'unknown' && { look: 'look-' + intentTone[value] }),
        ...(counts && { count: counts[value] }),
      })),
    },
    {
      id: 'priority',
      label: t('klPriority'),
      kind: 'choice',
      options: priorityValues.map((value) => ({ value, label: t(priorityKey[value]) })),
    },
    {
      id: 'topic',
      label: t('klTopic'),
      kind: 'choice',
      ...(topics.length > 8 && { find: t('klTopicFind') }),
      options: [
        { value: '~', label: t('klNoTopic') },
        ...topics.map((topic) => ({ value: topic, label: topic })),
      ],
    },
  ]
}

type Choice = Parameters<PanePreview['watch']>[0]
// The tool row of the table: search, quick filters and one dialog with every
// figure and label of a keyword. All of it lives in the address and runs on the
// server. The dialog counts the matches of a choice before it is applied.
export function LibraryFilters({
  base,
  data,
  total,
  missing,
  navigate,
  end,
}: {
  base: Library
  data: Library | undefined
  // Matches of the active filters, undefined without any.
  total: number | undefined
  // Keywords without figures.
  missing: number
  navigate: (changes: Search) => void
  end: ReactNode
}) {
  const { t, locale, search, filterText, setFilterText } = usePage()
  const n = (value: number) => value.toLocaleString(locale)
  const [draft, setDraft] = useState<Choice>()
  const [settled, settle] = useState<Choice>()
  useEffect(() => {
    const timer = window.setTimeout(() => settle(draft), draft ? 200 : 0)
    return () => window.clearTimeout(timer)
  }, [draft])
  const planned = { ...search, ...(settled && searchOf(settled.values)), kbSize: undefined }
  const counted = useLibrary(readState(planned, filterText, 5).filter, settled !== undefined)
  // The bars of a figure show what the other conditions leave, not its own range.
  const field = rangeOf(draft?.id)
  const spread = useSpread(
    selection(
      readState({ ...planned, ...(field && cleared([rangeKeys[field]])) }, filterText, 5).filter,
    ),
    field,
  )
  return (
    <TableFilters
      compact
      lead={
        <span className="kl-search">
          <Field
            type="search"
            label={t('klSearch')}
            placeholder={t('klSearchPlaceholder')}
            value={filterText}
            change={(text) => {
              setFilterText(text)
              if ((search.page ?? 1) > 1) navigate({ page: undefined })
            }}
          />
        </span>
      }
      quick={[
        { id: 'all', label: t('klQuickAll') },
        { id: 'missing', label: t('klQuickMissing'), count: search.kbData ? undefined : missing },
      ]}
      quickValue={search.kbData ? 'missing' : 'all'}
      quickChange={(id) =>
        navigate({ kbData: id === 'missing' ? 'missing' : undefined, page: undefined })
      }
      fields={fieldsOf(base, data, t, locale)}
      values={valuesOf(search)}
      change={(next) => navigate(searchOf(next))}
      // The last count stays until the next one arrives, so the button keeps still.
      panes={{
        total: (settled ? counted.data : data)?.total,
        spread: spread.data && { ...spread.data, id: spread.data.field },
        watch: setDraft,
      }}
      total={total}
      end={end}
      text={{
        label: t('klToolbar'),
        quick: t('klQuick'),
        filter: t('klFilterButton'),
        apply: t('klApply'),
        show: (count) => t('klShowMatches', { count }),
        reset: t('kwReset'),
        removeAll: t('klRemoveAll'),
        remove: (tag) => t('klRemoveTag', { tag }),
        matches: (count) => t('klMatches', { count }),
        contains: t('klContains'),
        excludes: t('klExcludes'),
        from: t('klFrom'),
        to: t('klTo'),
        clear: t('klClearFilter'),
        missing: (count) => t('klWithoutFigure', { count }),
        bar: (range, count) => t('klSpreadBar', { range, count }),
        views: t('klViews'),
        viewName: t('klViewName'),
        saveView: t('klSaveView'),
        deleteView: (name) => t('klDeleteView', { name }),
        noViews: t('klNoViews'),
        close: t('close'),
        cancel: t('cancel'),
        format: n,
      }}
    />
  )
}
