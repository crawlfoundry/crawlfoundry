import type { Trend } from '@crawlfoundry/contracts/evaluations'
import type { ExportArea, ExportColumn, PageColumn, PageRow, Statement } from './export-data.ts'
import { cut, isoTime, listing, numberColumn, source } from './export-values.ts'
import type { Locale, Translate } from './messages.ts'
import { adviceOf, monthName, placeText } from './search-trends-data.ts'

// Phrases with their usual year and the month to start preparing.
export function trendArea({ t, locale }: { t: Translate; locale: Locale }): ExportArea<Trend> {
  const n = (value: number) => value.toLocaleString(locale)
  const when = (row: Trend) => {
    const { title, note } = adviceOf(row, t, locale)
    return title + ', ' + note
  }
  const month = (name: string | null) => (name ? monthName(name, locale) : '')
  const column = (key: keyof Trend, label: string, width: number) => ({ key, label, width })
  const columns: ExportColumn<Trend>[] = [
    { ...column('phrase', t('trPhrase'), 36), kind: 'text', value: (r) => r.phrase },
    { ...column('market', t('trCountry'), 10), kind: 'text', value: (r) => r.market },
    { ...column('language', t('trLanguage'), 10), kind: 'text', value: (r) => r.language },
    {
      ...{ key: 'searches', label: t('trFactSearches'), width: 14, kind: 'number' },
      value: (r) => r.average,
    },
    {
      ...{ key: 'year_change_percent', label: t('trFactYear') + ' %', width: 14, kind: 'number' },
      value: (r) => r.yearChange,
    },
    {
      ...{ key: 'advice', label: t('trWhen'), width: 40, kind: 'text' },
      value: (r) => r.advice,
      shown: when,
    },
    ...(
      [
        ['prepare_from', 'trPrepareKey', 'prepareFrom'],
        ['online_by', 'trOnline', 'onlineBy'],
        ['season_starts', 'trSeason', 'startsIn'],
        ['strongest_in', 'trFactPeak', 'peaksIn'],
      ] as const
    ).map(([key, label, field]): ExportColumn<Trend> => ({
      ...{ key, label: t(label), width: 14, kind: 'text' },
      value: (r) => r[field],
    })),
    ...Array.from({ length: 12 }, (_, i): ExportColumn<Trend> => {
      const name = '2026-' + String(i + 1).padStart(2, '0')
      return {
        ...{ key: 'index_' + name.slice(5), label: monthName(name, locale), width: 9, kind: 'number' },
        value: (r) => r.index[i] ?? null,
      }
    }),
    { key: 'measured_at', label: t('trMeasured'), kind: 'date', width: 14, value: (r) => isoTime(r.at) },
  ]
  const page = (row: Trend): PageRow => ({
    id: row.id,
    cells: {
      phrase: row.phrase,
      searches: row.average,
      year: row.yearChange === null ? null : Math.round(row.yearChange),
      when: when(row),
    },
  })
  const table: PageColumn[] = [
    { key: 'phrase', label: t('trPhrase'), kind: 'text', width: 252 },
    { ...numberColumn('searches', t('trSearches'), 90), kind: 'bar' },
    numberColumn('year', t('trYear'), 70, '%'),
    { key: 'when', label: t('trWhen'), kind: 'text', width: 270 },
  ]
  const sources = (rows: Trend[]) => {
    const newest = rows.reduce((at, row) => Math.max(at, row.at), 0)
    const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(newest)
    return source(t('trSearches'), t('trExportSource'), newest ? date : null)
  }
  return {
    title: t('trTitle'),
    file: 'search-trends',
    columns,
    // The server has checked the purchases behind the rows before it handed them out.
    checks: () => [],
    refused: t('evRefused'),
    sources,
    content(given, limit) {
      // The next step first, then by searches.
      const rows = [...given].sort(
        (a, b) => Number(b.soon) - Number(a.soon) || (b.average ?? -1) - (a.average ?? -1),
      )
      const soon = rows.filter((row) => row.soon)
      const most = rows
        .flatMap(({ phrase, average }) =>
          average === null ? [] : [{ label: cut(phrase), value: average }],
        )
        .sort((a, b) => b.value - a.value)
      const statements = soon.slice(0, 3).map((row): Statement => ({
        title: t('trExportLead', { phrase: cut(row.phrase) }),
        text: t('trExportLeadText', { start: month(row.startsIn), online: month(row.onlineBy) }),
      }))
      const places = new Map(rows.map((row) => [row.market + row.language, row]))
      return {
        title: t('trTitle'),
        scope: [...places.values()].map((row) => placeText(row, t, locale)).join(' · '),
        figures: [
          { label: t('trTitle'), value: n(rows.length), note: '' },
          { label: t('trSoon'), value: n(soon.length), note: '' },
          {
            label: t('trExportSeason'),
            value: n(rows.filter((row) => row.plan.length).length),
            note: '',
          },
        ],
        statements,
        charts: most.length
          ? [
              {
                title: t('trExportMost'),
                unit: t('trFactSearches'),
                kind: 'bars',
                items: most.slice(0, 8),
              },
            ]
          : [],
        lead: soon.length ? { title: t('trSoon'), rows: soon.slice(0, 10).map(page) } : null,
        ...listing({
          ...{ rows, limit, page, locale, t },
          state: (row) => (row.soon ? 'soon' : 'other'),
          states: [
            ['soon', t('trSoon')],
            ['other', t('trLater')],
          ],
          note: (some) => n(some.length),
          title: t('trTitle'),
          columns: table,
          groupColumns: table,
          more: (part) => t('ztxMore', part),
        }),
        explain: [{ title: t('trSeason'), text: t('trExportExplain') }],
        sources: sources(rows),
      }
    },
  }
}
