import type { Opportunities, Opportunity } from '@crawlfoundry/contracts/agent/content'
import { bandOf, bandWord, nextText, reasonOrder, scoreParts, unscoredText } from './content-parts.tsx'
import type {
  ExportArea,
  ExportColumn,
  Figure,
  PageColumn,
  PageRow,
  RowGroup,
  Statement,
} from './export-data.ts'
import { bandItems, cut, filledColumns, numberColumn, pagePath, source, sumOf } from './export-values.ts'
import type { Locale, Translate } from './messages.ts'

const plain = (row: Opportunity) => row.score ?? null

function columnsOf(t: Translate, domain: string): ExportColumn<Opportunity>[] {
  const column = (
    key: string,
    label: string,
    kind: ExportColumn<Opportunity>['kind'],
    width: number,
    value: ExportColumn<Opportunity>['value'],
    shown?: ExportColumn<Opportunity>['value'],
  ) => ({ key, label, kind, width, value, ...(shown && { shown }) })
  return [
    column(
      'page',
      t('coPage'),
      'text',
      44,
      (row) => row.url,
      (row) => pagePath(row.url, domain),
    ),
    column('title', t('auTitle'), 'text', 40, (row) => row.title),
    column('keyword', t('coKeyword'), 'text', 30, (row) => row.keyword),
    column('score', t('coScore'), 'number', 12, plain),
    // Why there is no score, never a zero.
    column('score_reason', t('coNoScoreWhy'), 'text', 34, (row) =>
      row.score !== null || !row.url ? null : unscoredText(t, row),
    ),
    ...scoreParts.map((part) =>
      column(`score_${part}`, t(`coPart_${part}`), 'number', 12, (row) => row.values[part]),
    ),
    column('clicks', t('coClicks'), 'number', 12, (row) => row.clicks),
    column(
      'previous_clicks',
      t('coClicksPrevious'),
      'number',
      14,
      (row) => row.clickHistory?.[0]?.clicks ?? null,
    ),
    column('impressions', t('coImpressions'), 'number', 14, (row) => row.impressions),
    column('position', t('coPosition'), 'number', 12, (row) => row.position),
    column('potential', t('coPossibleMonthly'), 'number', 16, (row) => row.potential),
    column(
      'reason',
      t('coReason'),
      'text',
      20,
      (row) => row.primary,
      (row) => row.primary && t(`coReason_${row.primary}`),
    ),
    column(
      'next',
      t('coNext'),
      'text',
      24,
      (row) => row.careAction ?? row.next,
      (row) => nextText(t, row),
    ),
  ]
}

const pageRow = (t: Translate, domain: string, row: Opportunity): PageRow => ({
  id: row.pageId ?? row.url ?? 'keyword ' + row.keyword,
  cells: {
    page: row.url ? cut(pagePath(row.url, domain) ?? row.url) : cut(row.keyword ?? ''),
    title: row.title && cut(row.title),
    score: row.score,
    clicks: row.clicks,
    position: row.position === null ? null : Math.round(row.position * 10) / 10,
    potential: row.potential,
    next: nextText(t, row),
  },
})

export function contentExport({
  t,
  locale,
  domain,
  data,
}: {
  t: Translate
  locale: Locale
  domain: string
  data: Opportunities
}): ExportArea<Opportunity> {
  const n = (value: number) => value.toLocaleString(locale)
  const sources = () => [
    ...source(t('coPagesSource'), t('coAuditSource'), data.auditAt?.slice(0, 10) ?? null),
    ...source(t('coClicks'), 'Google Search Console', data.period?.to ?? null),
  ]
  const pageColumns: PageColumn[] = [
    { key: 'page', label: t('coPage'), kind: 'path', width: 190 },
    { key: 'title', label: t('auTitle'), kind: 'text', width: 170 },
    numberColumn('score', t('coScore'), 62),
    numberColumn('clicks', t('coClicks'), 58),
    { key: 'position', label: t('coPosition'), kind: 'position', width: 58 },
    numberColumn('potential', t('coPossible'), 62),
    { key: 'next', label: t('coNext'), kind: 'text', width: 110 },
  ]
  return {
    title: t('ctTitle'),
    file: 'content',
    columns: columnsOf(t, domain),
    // Scores, own figures of Google and stored searches. Nothing here was bought for one file.
    checks: () => [],
    sources,
    content(rows, limit) {
      const scored = rows.filter((row) => row.score !== null)
      const listed = rows.slice(0, limit)
      const shown = listed.map((row) => pageRow(t, domain, row))
      const options = {
        order: ['page', 'score', 'clicks', 'position', 'potential', 'next', 'title'],
        most: 7,
        width: 682,
      }
      const columns = filledColumns(pageColumns, shown, options)
      const mean = scored.length ? Math.round(sumOf(scored, plain) / scored.length) : null
      const known = (read: (row: Opportunity) => number | null) =>
        rows.some((row) => read(row) !== null) ? n(sumOf(rows, read)) : '–'
      const figures: Figure[] = [
        { label: t('coRows'), value: n(rows.length), note: t('coRowsNote', { count: scored.length }) },
        {
          label: t('coKpiScore'),
          value: mean === null ? '–' : String(mean),
          note: t(bandWord[bandOf(mean)]),
        },
        { label: t('coKpiClicks'), value: known((row) => row.clicks), note: t('coThreeMonths') },
        { label: t('coKpiPossible'), value: known((row) => row.potential), note: t('coMonthly') },
      ]
      const items = reasonOrder.flatMap((id): RowGroup[] => {
        const some = listed.filter((row) => row.primary === id)
        const all = rows.filter((row) => row.primary === id)
        return some.length
          ? [
              {
                name: t(`coReason_${id}`),
                note:
                  some.length < all.length
                    ? t('exdPartOf', { shown: n(some.length), count: n(all.length) })
                    : n(all.length),
                rows: some.map((row) => pageRow(t, domain, row)),
              },
            ]
          : []
      })
      const best = [...rows]
        .filter((row) => (row.potential ?? 0) > 0)
        .sort((a, b) => (b.potential ?? 0) - (a.potential ?? 0))
        .slice(0, 5)
      const explain: Statement[] = [
        { title: t('coScore'), text: t('coExplainScore') },
        { title: t('coKpiPossible'), text: t('coPossibleText') },
      ]
      return {
        title: t('coReportTitle'),
        scope: t('coReportScope', { count: n(rows.length) }),
        figures,
        statements: best.slice(0, 3).map((row) => ({
          title: row.url ? (row.title ?? pagePath(row.url, domain) ?? row.url) : (row.keyword ?? ''),
          text: `${nextText(t, row)}. ${t('coGain', { count: '+' + n(row.potential ?? 0) })}.`,
        })),
        charts: scored.length
          ? [
              {
                title: t('coKpiScore'),
                unit: t('coPagesUnit'),
                kind: 'steps',
                items: bandItems(
                  [
                    [t('coGood'), 75, 100, 1],
                    [t('coFair'), 50, 74, 3],
                    [t('coWeak'), 0, 49, 5],
                  ],
                  rows,
                  plain,
                ),
              },
            ]
          : [],
        lead: best.length
          ? { title: t('coKpiPossible'), rows: best.map((row) => pageRow(t, domain, row)) }
          : null,
        list: {
          title: t('coChances'),
          note:
            listed.length < rows.length
              ? t('exkListNote', { shown: n(listed.length), count: n(rows.length) })
              : n(rows.length),
          columns,
          rows: shown,
        },
        groups: { columns, items },
        more:
          listed.length < rows.length
            ? t('coReportMore', { shown: n(listed.length), count: n(rows.length) })
            : null,
        explain,
        sources: sources(),
      }
    },
  }
}
