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
  ClickCurrency,
  SerpType,
  rangeFields,
  rangeSteps,
  type Intent,
  type Library,
  type Priority,
  type RangeField,
} from '@crawlfoundry/contracts/keywords'
import { DataSupplier, supplierNames } from '@crawlfoundry/contracts/data-suppliers'
import { serpNames } from '@crawlfoundry/contracts/shared-reports'
import { searchSchema, usePage, type Search } from './context.ts'
import { listOf } from './keyword-discovery-view.ts'
import { intentKey } from './keyword-library-data.ts'
import { useLibrary, useSpread } from './keyword-library-query.ts'
import {
  cleared,
  countryFilter,
  intentValues,
  priorityValues,
  rangeKeys,
  readRange,
  readState,
  selection,
  writeRange,
} from './keyword-library-state.ts'
import type { ShownTown } from './local-volume-cells.tsx'
import type { Label, Locale, Translate } from './messages.ts'
import { joinMany, manyValue, readMany } from './rankings-data.ts'
import { filterPages } from './paged.tsx'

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

function valuesOf(search: Search, inTown: boolean): FilterValues {
  const values: FilterValues = {}
  const intents = listOf(search.kbIntent, intentValues)
  const priorities = listOf(search.kbPriority, priorityValues)
  const topics = readMany(search.kbTopic).map(manyValue)
  if (intents.length) values.intent = { kind: 'choice', values: intents }
  if (priorities.length) values.priority = { kind: 'choice', values: priorities }
  if (topics.length) values.topic = { kind: 'choice', values: topics }
  if (countryFilter(search)) values.region = { kind: 'choice', values: ['only'] }
  if (search.kbCurrency) values.currency = { kind: 'choice', values: [search.kbCurrency] }
  if (search.kbQuestion) values.question = { kind: 'choice', values: [search.kbQuestion] }
  if (search.kbSerp) values.serp = { kind: 'choice', values: [search.kbSerp] }
  if (search.kbSupplier) values.supplier = { kind: 'choice', values: [search.kbSupplier] }
  if (inTown && search.kbData) values.national = { kind: 'choice', values: ['missing'] }
  for (const field of rangeFields) {
    if (field === 'local' && !inTown) continue
    const { min, max } = readRange(search[rangeKeys[field]])
    if (min === undefined && max === undefined) continue
    const shown = (n: number | undefined) => (n === undefined ? null : n / scale(field))
    values[field] = { kind: 'range', from: shown(min), to: shown(max) }
  }
  if (search.kbPosition === 'none')
    values.position = { kind: 'range', from: null, to: null, missing: true }
  return values
}
function searchOf(values: FilterValues, inTown: boolean): Search {
  const chosen = (value: FilterValue | undefined) => (value?.kind === 'choice' ? value.values : [])
  const question = chosen(values.question)[0]
  const search: Search = {
    kbQuestion: question === 'yes' || question === 'no' ? question : undefined,
    kbSerp: searchSchema.shape.kbSerp.parse(chosen(values.serp)[0]),
    kbIntent: chosen(values.intent).join(',') || undefined,
    kbPriority: chosen(values.priority).join(',') || undefined,
    kbTopic: joinMany(chosen(values.topic)),
    kbCurrency: ClickCurrency.safeParse(chosen(values.currency)[0]).data,
    kbSupplier: DataSupplier.safeParse(chosen(values.supplier)[0]).data,
    // Without a town the quick filter above the table sets it.
    ...(inTown && { kbData: chosen(values.national).length ? ('missing' as const) : undefined }),
    ...(!inTown && !chosen(values.region).length && cleared(['kwMarket', 'kwLanguage'])),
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

// Offered only while it applies. The dialog for the place sets it.
function regionField(search: Search, t: Translate, locale: Locale): FilterField[] {
  if (!countryFilter(search)) return []
  const { kwMarket, kwLanguage } = search
  const name = (type: 'region' | 'language', code: string | undefined) =>
    code ? [new Intl.DisplayNames(locale, { type }).of(code) ?? code] : []
  const label = [...name('region', kwMarket), ...name('language', kwLanguage)].join(', ')
  return [{ id: 'region', label: t('lvRegion'), kind: 'choice', options: [{ value: 'only', label }] }]
}

// Offered only while both suppliers measured keywords of the website.
function supplierField(
  counts: Record<'auto' | DataSupplier, number | undefined>,
  t: Translate,
): FilterField {
  const having = (count: number | undefined) =>
    count === undefined ? '…' : t('dvsWithValues', { count })
  return {
    id: 'supplier',
    label: t('dvsSupplier'),
    kind: 'choice',
    single: true,
    hint: t('dvsAll'),
    options: [
      { value: '', label: t('dvsAuto'), note: t('dvsAutoHint') + ' · ' + having(counts.auto) },
      ...DataSupplier.options.map((supplier) => ({
        value: supplier,
        label: t('dvsOnly', { supplier: supplierNames[supplier] }),
        note: having(counts[supplier]),
      })),
    ],
  }
}

function fieldsOf(
  base: Library,
  code: string | undefined,
  t: Translate,
  locale: Locale,
  town: ShownTown | undefined,
  search: Search,
  more: { otherScale: number; suppliers: FilterField[] },
): FilterField[] {
  const n = (value: number) => value.toLocaleString(locale)
  const from = (value: number) => ({ label: t('klAtLeast', { value: n(value) }), from: value, to: null })
  const money = new Intl.NumberFormat(locale, {
    style: code ? 'currency' : 'decimal',
    ...(code && { currency: code }),
    maximumFractionDigits: 0,
  })
  const topics = base.topics ?? []
  // Of all keywords: counted within the active filter, the other intents would read 0.
  const counts = base.intents
  // Beside a town the national figures name their country.
  const national = (label: string) => (town ? label + ' (' + town.country + ')' : label)
  const local: FilterField[] = town
    ? [
        {
          id: 'local',
          label: t('lvVolume', { place: town.name }),
          kind: 'range',
          steps: stepsOf('local'),
          max: 10_000_000_000,
          min: 0,
          presets: [from(10), from(100), from(1000)],
        },
      ]
    : []
  const missing: FilterField[] = town
    ? [
        {
          id: 'national',
          label: t('lvNational'),
          kind: 'choice',
          options: [{ value: 'missing', label: t('klQuickMissing') }],
        },
      ]
    : []
  return [
    ...local,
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
      id: 'serp',
      label: t('klSerp'),
      kind: 'choice',
      multiple: false,
      find: t('klSerpFind'),
      options: SerpType.options.flatMap((type) => {
        const name = t(serpNames[type] ?? (`klSerp_${type}` as Label))
        return [
          { value: 'with-' + type, label: t('klSerpWith', { name }) },
          { value: 'without-' + type, label: t('klSerpWithout', { name }) },
        ]
      }),
    },
    {
      id: 'volume',
      label: town ? t('lvVolume', { place: town.country }) : t('klVolume'),
      kind: 'range',
      steps: stepsOf('volume'),
      max: 10_000_000_000,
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
      id: 'aiRequests',
      label: t('kfAiRequests'),
      kind: 'range',
      steps: stepsOf('aiRequests'),
      min: 0,
      presets: [from(10), from(100), from(1000)],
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
      ...(more.otherScale > 0 && { note: t('dvsScaleLeft', { count: more.otherScale }) }),
    },
    {
      id: 'currency',
      label: t('kwCurrency'),
      kind: 'choice',
      single: true,
      options: [
        { value: '', label: t('klCurrencyDefault') },
        ...ClickCurrency.options.map((value) => ({ value, label: value })),
      ],
    },
    {
      id: 'cpc',
      label: national(t('klCpc')),
      kind: 'range',
      steps: stepsOf('cpc'),
      // Prices have no gaps: up to 1 € and from 1 € meet.
      gap: 0,
      min: 0,
      step: 0.01,
      unit: money.formatToParts(1).find((part) => part.type === 'currency')?.value ?? '',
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
      label: national(t('klMoM')),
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
      id: 'question',
      label: t('klQuestions'),
      kind: 'choice',
      single: true,
      options: [
        { value: '', label: t('klQuickAll') },
        { value: 'yes', label: t('klQuestionsOnly') },
        { value: 'no', label: t('klQuestionsOut') },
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
        { value: manyValue(null), label: t('klNoTopic') },
        ...topics.map((topic) => ({ value: manyValue(topic), label: topic })),
      ],
    },
    ...missing,
    ...regionField(search, t, locale),
    ...more.suppliers,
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
  town,
  navigate,
  end,
}: {
  base: Library
  data: Library | undefined
  // Matches of the active filters, undefined without any.
  total: number | undefined
  // Keywords without figures.
  missing: number
  // The town of the table, undefined without one.
  town: ShownTown | undefined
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
  const inTown = town !== undefined
  const planned = { ...search, ...(settled && searchOf(settled.values, inTown)), kbSize: undefined }
  const counted = useLibrary(readState(planned, filterText, 5).filter, settled !== undefined)
  // How many keywords each choice of the supplier leaves with values. Counted while it is open.
  const comparing = !!base.suppliers && draft?.id === 'supplier'
  const figures = (supplier: DataSupplier | undefined) =>
    readState({ ...planned, kbSupplier: supplier }, filterText, 5).filter
  const auto = useLibrary(figures(undefined), comparing)
  const first = useLibrary(figures('dataforseo'), comparing)
  const second = useLibrary(figures('seranking'), comparing)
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
      pages={filterPages}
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
        // The chosen town comes first, what is missing nationally is a filter of the dialog then.
        inTown
          ? {
              id: 'open',
              label: t('lvOpen'),
              count: search.kbLocalState ? undefined : data?.local?.states.open,
            }
          : { id: 'missing', label: t('klQuickMissing'), count: search.kbData ? undefined : missing },
      ]}
      quickValue={
        inTown ? (search.kbLocalState === 'open' ? 'open' : 'all') : search.kbData ? 'missing' : 'all'
      }
      quickChange={(id) =>
        navigate({
          ...(inTown
            ? { kbLocalState: id === 'open' ? 'open' : undefined }
            : { kbData: id === 'missing' ? 'missing' : undefined }),
          page: undefined,
        })
      }
      fields={fieldsOf(
        base,
        (draft ? searchOf(draft.values, inTown) : search).kbCurrency ?? base.summary?.cpcCurrency,
        t,
        locale,
        town,
        search,
        {
          otherScale: (spread.data?.field === 'difficulty' && spread.data.otherScale) || 0,
          suppliers: base.suppliers
            ? [
                supplierField(
                  {
                    auto: auto.data?.withMetrics,
                    dataforseo: first.data?.withMetrics,
                    seranking: second.data?.withMetrics,
                  },
                  t,
                ),
              ]
            : [],
        },
      )}
      values={valuesOf(search, inTown)}
      change={(next) => navigate(searchOf(next, inTown))}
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
