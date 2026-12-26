import { keywordChecks } from './market-export-data.ts'
import {
  intentKey,
  nationalAtPlace,
  originLabel,
  readingLabel,
  undecided,
  type Entry,
} from './keyword-library-data.ts'
import {
  type Chart,
  type ExportArea,
  type ExportColumn,
  type Figure,
  type PageRow,
  type RowGroup,
  type Source,
  type Statement,
} from './export-data.ts'
import {
  bandItems,
  cut,
  dayRange,
  groupBy,
  isoTime,
  marketScope,
  numberColumn,
  pagePath,
  positionChart,
  share,
  source,
  sumOf,
  within,
} from './export-values.ts'
import type { Locale, Translate } from './messages.ts'
import { supplierNames } from '@crawlfoundry/contracts/data-suppliers'
import { otherScale, supplierOf, type Suppliers } from './supplier-reading.ts'

const scopeKey = { national: 'exkScopeCountry', place: 'exkScopePlace' } as const
const metricsScope = (row: NonNullable<Entry['saved']>) =>
  !row.location || nationalAtPlace(row, row.metrics?.source) ? 'national' : 'place'
const priorityKey = { high: 'klPriorityHigh', medium: 'klPriorityMedium', low: 'klPriorityLow' } as const

const stateKey = {
  value: 'lvKnown',
  none: 'lvNone',
  omitted: 'lvOmitted',
  open: 'lvOpen',
  refused: 'lvUnfit',
} as const

// town: the chosen place, whose values follow the national ones.
// compare: both suppliers measured keywords here, so every row names its own and the other value.
function columnsOf(t: Translate, town?: string, compare = false): ExportColumn<Entry>[] {
  const column = (
    key: string,
    label: string,
    kind: ExportColumn<Entry>['kind'],
    width: number,
    value: ExportColumn<Entry>['value'],
    shown?: ExportColumn<Entry>['value'],
  ) => ({ key, label, kind, width, value, ...(shown && { shown }) })
  const saved =
    <T extends string | number | null | undefined>(read: (row: NonNullable<Entry['saved']>) => T) =>
    (row: Entry) =>
      (row.saved ? read(row.saved) : null) ?? null
  return [
    column('keyword', t('exkKeyword'), 'text', 34, (row) => row.phrase),
    column(
      'source',
      t('krOrigin'),
      'text',
      18,
      saved((s) => t(originLabel(s.source))),
    ),
    column(
      'source_at',
      t('exkcAdopted'),
      'date',
      16,
      saved((s) => isoTime(s.adoptedAt)),
    ),
    column(
      'topic',
      t('klTopic'),
      'text',
      20,
      saved((s) => s.topic),
    ),
    column(
      'target_page',
      t('klTargetPage'),
      'text',
      34,
      saved((s) => s.targetPage),
    ),
    column(
      'priority',
      t('klPriority'),
      'text',
      12,
      saved((s) => s.priority),
      saved((s) => s.priority && t(priorityKey[s.priority])),
    ),
    column('lists', t('klLists'), 'text', 24, (row) => row.lists.join(' | ')),
    column(
      'market',
      t('klMarket'),
      'text',
      10,
      saved((s) => s.market),
    ),
    column(
      'language',
      t('exkcLanguage'),
      'text',
      10,
      saved((s) => s.language),
    ),
    column(
      'device',
      t('kwDevice'),
      'text',
      12,
      saved((s) => s.device),
      saved((s) => t(s.device === 'mobile' ? 'kwMobile' : 'kwDesktop')),
    ),
    column(
      'location',
      t('exkcLocation'),
      'text',
      18,
      saved((s) => s.location),
    ),
    column('volume', t('exkcVolume'), 'number', 24, (row) => row.metrics?.volume ?? null),
    column('difficulty', t('kwDifficulty'), 'number', 15, (row) => row.metrics?.difficulty ?? null),
    column('competition', t('kwCompetition'), 'number', 21, (row) => row.metrics?.competition ?? null),
    column(
      'intent',
      t('kwIntent'),
      'text',
      15,
      (row) => row.metrics?.intent ?? null,
      (row) => (row.metrics?.intent ? t(intentKey[row.metrics.intent]) : null),
    ),
    column('cpc', t('kwCpc'), 'number', 17, (row) =>
      row.metrics?.cpc ? row.metrics.cpc.minor / 100 : null,
    ),
    column('currency', t('exkcCurrency'), 'text', 11, (row) => row.metrics?.cpc?.currency ?? null),
    column(
      'metrics_source',
      t('exkcMetricsSource'),
      'text',
      24,
      saved((s) => s.metrics && t(readingLabel(s.metrics.source))),
    ),
    column(
      'metrics_scope',
      t('exkcMetricsScope'),
      'text',
      22,
      saved((s) => s.metrics && metricsScope(s)),
      saved((s) => s.metrics && t(scopeKey[metricsScope(s)])),
    ),
    column(
      'metrics_at',
      t('exkcMetricsAt'),
      'date',
      18,
      saved((s) => isoTime(s.metrics?.observedAt)),
    ),
    ...(compare
      ? [
          column(
            'metrics_supplier',
            t('dvsSupplier'),
            'text',
            16,
            saved((s) => named(s.metrics)),
          ),
          column(
            'compare_supplier',
            t('exkcOther'),
            'text',
            22,
            saved((s) => named(s.suppliers?.other)),
          ),
          column(
            'compare_volume',
            t('exkcOtherOf', { label: t('exkcVolume') }),
            'number',
            28,
            saved((s) => s.suppliers?.other?.value.volume),
          ),
          column(
            'compare_difficulty',
            t('exkcOtherOf', { label: t('kwDifficulty') }),
            'number',
            26,
            saved((s) => s.suppliers?.other?.value.difficulty),
          ),
          column(
            'compare_at',
            t('exkcOtherOf', { label: t('exkcMetricsAt') }),
            'date',
            26,
            saved((s) => isoTime(s.suppliers?.other?.observedAt)),
          ),
        ]
      : []),
    ...(town
      ? [
          column('local_place', t('plField'), 'text', 20, () => town),
          column(
            'local_volume',
            t('lvVolume', { place: town }),
            'number',
            24,
            saved((s) => s.local?.volume),
          ),
          column(
            'local_state',
            t('lvState'),
            'text',
            22,
            saved((s) => s.local?.state),
            saved((s) => s.local && t(stateKey[s.local.state])),
          ),
          column(
            'local_cpc_usd',
            t('lvCpc') + ' (USD)',
            'number',
            20,
            saved((s) => (s.local?.cpc ? s.local.cpc.minor / 100 : null)),
          ),
          column(
            'local_at',
            t('lvAt'),
            'date',
            18,
            saved((s) => isoTime(s.local?.observedAt)),
          ),
        ]
      : []),
    column('position', t('kwPosition'), 'number', 11, (row) => row.position),
    column(
      'change',
      t('exkcChange'),
      'number',
      14,
      (row) => row.delta,
      (row) => (row.delta === 'new' ? t('klNew') : row.delta),
    ),
    column('url', t('exkcUrl'), 'text', 34, (row) => row.url),
    column(
      'depth',
      t('exkcDepth'),
      'number',
      17,
      saved((s) => s.position?.depth),
    ),
    column(
      'position_source',
      t('exkcPositionSource'),
      'text',
      20,
      saved((s) => s.position && t(readingLabel(s.position.source))),
    ),
    column(
      'position_at',
      t('exkcPositionAt'),
      'date',
      14,
      saved((s) => isoTime(s.position?.observedAt)),
    ),
    column(
      'unconfirmed_loss_at',
      t('rkLossOpen'),
      'date',
      18,
      saved((s) => (undecided(s.doubt) ? isoTime(s.doubt?.observedAt) : null)),
    ),
  ]
}

const named = (reading: Parameters<typeof supplierOf>[0] | null | undefined) => {
  const supplier = reading && supplierOf(reading)
  return supplier ? supplierNames[supplier] : null
}
const volumeOf = (row: Entry) => row.metrics?.volume ?? null
const difficultyOf = (row: Entry) => row.metrics?.difficulty ?? null
const topicOf = (row: Entry) => row.saved?.topic ?? null
const total = (rows: Entry[]) => sumOf(rows, volumeOf)
const grouped = <K>(rows: Entry[], key: (row: Entry) => K | null | undefined) =>
  [...groupBy(rows, key)].sort((a, b) => total(b[1]) - total(a[1]))

const difficultyBands: Parameters<typeof bandItems>[0] = [
  ['0–19', 0, 19, 1],
  ['20–39', 20, 39, 2],
  ['40–59', 40, 59, 3],
  ['60–79', 60, 79, 4],
  ['80–100', 80, 100, 5],
]

export function keywordArea({
  t,
  locale,
  domain,
  town,
  suppliers,
}: {
  t: Translate
  locale: Locale
  domain: string
  town?: string | undefined
  // Set while both suppliers measured keywords of the website.
  suppliers?: Suppliers | undefined
}): ExportArea<Entry> {
  const n = (value: number) => value.toLocaleString(locale)
  const count = (value: number) => ({ count: value })
  const measured = (rows: Entry[]) => rows.filter((row) => row.saved?.position)

  function figures(rows: Entry[], topics: number): Figure[] {
    const ranked = measured(rows)
    const topTen = ranked.filter((row) => within(row.position, 1, 10)).length
    // Difficulties of another scale do not belong in one average.
    const rated = rows
      .filter((row) => !otherScale(row.saved?.metrics, suppliers))
      .map(difficultyOf)
      .filter((value) => value !== null)
    return [
      {
        label: t('exkCount', count(rows.length)),
        value: n(rows.length),
        note: t('exkTopics', count(topics)),
      },
      ...(rows.some((row) => volumeOf(row) !== null)
        ? [{ label: t('exkSearches'), value: n(total(rows)), note: t('exkSearchesNote') }]
        : []),
      ...(ranked.length
        ? [
            {
              label: t('exkTopTen'),
              value: n(topTen),
              note: t('exkTopTenNote', { share: share(topTen, ranked.length, locale) }),
            },
          ]
        : []),
      ...(rated.length
        ? [
            {
              label: t('exkAverage'),
              value: n(Math.round(rated.reduce((sum, value) => sum + value, 0) / rated.length)),
              note: t('exkAverageNote'),
            },
          ]
        : []),
    ]
  }

  // At most three sentences, each only when the stored values support it.
  function statements(rows: Entry[], near: Entry[], topics: [string, Entry[]][]): Statement[] {
    const result: Statement[] = []
    const all = total(rows)
    if (near.length)
      result.push({
        title: t('exkNear', count(near.length)),
        text: total(near) ? t('exkNearVolume', { volume: n(total(near)) }) : t('exkNearText'),
      })
    const strongest = topics[0]
    if (strongest && topics.length > 1 && total(strongest[1]))
      result.push({
        title: t('exkStrongest', { topic: cut(strongest[0]) }),
        text: t('exkStrongestText', {
          share: share(total(strongest[1]), all, locale),
          count: strongest[1].length,
        }),
      })
    // Not found and never measured are different. Only the first is a gap.
    const open = measured(rows).filter(
      (row) => row.position === null && within(difficultyOf(row), 0, 39),
    )
    if (open[0])
      result.push({
        title: t('exkOpen', count(open.length)),
        text: t('exkOpenText', { phrase: cut(open[0].phrase) }),
      })
    const top = rows[0]
    if (top && volumeOf(top))
      result.push({
        title: t('exkTopPhrase', { phrase: cut(top.phrase) }),
        text: t('exkTopPhraseText', { volume: n(volumeOf(top) ?? 0) }),
      })
    const easy = rows.filter((row) => within(difficultyOf(row), 0, 29))
    if (easy.length) result.push({ title: t('exkEasy', count(easy.length)), text: t('exkEasyText') })
    return result.slice(0, 3)
  }

  function charts(rows: Entry[], topics: [string, Entry[]][]): Chart[] {
    const positions = positionChart(measured(rows), (row) => row.position, t)
    const intents = grouped(rows, (row) => row.metrics?.intent)
    const result: Chart[] = positions ? [positions] : []
    if (topics.length > 1 && total(rows))
      result.push({
        title: t('exkByTopic'),
        unit: t('exkSearches'),
        kind: 'bars',
        items: topics.map(([label, list]) => ({ label, value: total(list) })),
      })
    if (rows.some((row) => difficultyOf(row) !== null))
      result.push({
        title: t('kwDifficulty'),
        unit: t('exkCountUnit'),
        kind: 'steps',
        items: bandItems(difficultyBands, rows, difficultyOf),
      })
    if (intents.length && total(rows))
      result.push({
        title: t('kwIntent'),
        unit: t('exkSearches'),
        kind: 'bars',
        items: intents.map(([intent, list]) => ({ label: t(intentKey[intent]), value: total(list) })),
      })
    return result
  }

  // rows: the listed ones. all: every chosen keyword, so a heading can say how
  // much of its topic a shortened list shows.
  function groups(rows: Entry[], all: Entry[]): RowGroup[] {
    const group = (name: string, list: Entry[], of: Entry[]) => ({
      name,
      note:
        list.length < of.length
          ? t('exkGroupPart', { shown: n(list.length), count: n(of.length) })
          : [n(list.length), t('exkCount', count(list.length))].join(' ') +
            (total(list) ? ', ' + t('exkGroupNote', { volume: n(total(list)) }) : ''),
      rows: list.map(pageRow),
    })
    const topics = grouped(rows, topicOf)
    if (!topics.length) return [group(t('exkList'), rows, all)]
    // A heading for one or two rows costs more room than it explains.
    const large = topics.filter(([, list]) => list.length > 2)
    const kept = new Set(large.map(([name]) => name))
    const other = (row: Entry) => {
      const topic = topicOf(row)
      return topic !== null && !kept.has(topic)
    }
    const none = (row: Entry) => topicOf(row) === null
    return [
      ...large.map(([name, list]) =>
        group(
          name,
          list,
          all.filter((row) => topicOf(row) === name),
        ),
      ),
      ...(rows.some(other)
        ? [group(t(large.length ? 'exkOtherTopics' : 'exkList'), rows.filter(other), all.filter(other))]
        : []),
      ...(rows.some(none) ? [group(t('exkNoTopic'), rows.filter(none), all.filter(none))] : []),
    ]
  }
  const pageRow = (row: Entry): PageRow => ({
    id: row.id,
    cells: {
      phrase: row.phrase,
      topic: topicOf(row),
      volume: volumeOf(row),
      difficulty: difficultyOf(row),
      position: row.position,
      page: pagePath(row.saved?.targetPage ?? row.url, domain),
    },
  })

  function sources(rows: Entry[]): Source[] {
    const reading = (
      what: string,
      provider: string,
      read: (row: Entry) => { source: string; observedAt: number } | null | undefined,
    ): Source[] => {
      const list = rows.map(read).filter((item) => item != null)
      if (!list.length) return []
      const names = [
        ...new Set(list.map((item) => (item.source === 'provider' ? provider : t('exdOwnData')))),
      ]
      const date = dayRange(
        list.map((item) => item.observedAt),
        locale,
      )
      return source(what, names.join(', '), date)
    }
    return [
      ...reading(t('exkMetrics'), t('exdMarketData'), (row) => row.saved?.metrics),
      ...reading(t('kwPosition'), t('exdRankCheck'), (row) => row.saved?.position),
    ]
  }

  return {
    title: t('keywordLibrary'),
    file: 'keywords',
    columns: columnsOf(t, town, !!suppliers),
    checks: (rows) => keywordChecks(rows.map((row) => row.id)),
    sources,
    content(rows, limit) {
      const sorted = [...rows].sort((a, b) => (volumeOf(b) ?? -1) - (volumeOf(a) ?? -1))
      const listed = sorted.slice(0, limit)
      const topics = grouped(sorted, topicOf)
      const near = sorted.filter((row) => within(row.position, 4, 10))
      const cutOff = listed.length < sorted.length
      const shown = { shown: n(listed.length), count: n(sorted.length) }
      const leads = near.length ? near : sorted.filter((row) => volumeOf(row))
      return {
        title: t('exkTitle'),
        scope: marketScope(
          sorted.map((row) => row.saved ?? null),
          locale,
          t,
        ),
        figures: figures(sorted, topics.length),
        statements: statements(sorted, near, topics),
        charts: charts(sorted, topics),
        lead: leads.length
          ? { title: t(near.length ? 'exkFirst' : 'exkMost'), rows: leads.slice(0, 12).map(pageRow) }
          : null,
        list: {
          title: t('exkList'),
          note: cutOff ? t('exkListNote', shown) : n(sorted.length),
          rows: listed.map(pageRow),
          columns: [
            { key: 'phrase', label: t('exkKeyword'), kind: 'text', width: 168 },
            { key: 'topic', label: t('klTopic'), kind: 'text', width: 80 },
            numberColumn('volume', t('exkVolume'), 86, t('exkPerMonth')),
            numberColumn('difficulty', t('kwDifficulty'), 78, t('exkScale')),
            { key: 'position', label: t('kwPosition'), kind: 'position', width: 58 },
            { key: 'page', label: t('exkPage'), kind: 'path', width: 128 },
          ],
        },
        groups: {
          items: groups(listed, sorted),
          columns: [
            { key: 'phrase', label: t('exkKeyword'), kind: 'text', width: 270 },
            { ...numberColumn('volume', t('exkVolume'), 160, t('exkPerMonth')), kind: 'bar' },
            { key: 'position', label: t('kwPosition'), kind: 'position', width: 90 },
            { key: 'page', label: t('exkPage'), kind: 'path', width: 162 },
          ],
        },
        more: cutOff ? t('exkMore', shown) : null,
        explain: [
          { title: t('exkVolume'), text: t('exkVolumeText') },
          { title: t('kwDifficulty'), text: t('exkDifficultyText') },
          { title: t('kwPosition'), text: t('exkPositionText') },
        ],
        sources: sources(sorted),
      }
    },
  }
}
