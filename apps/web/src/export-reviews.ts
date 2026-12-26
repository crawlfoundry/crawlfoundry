import type { BusinessReviewRow } from '@crawlfoundry/contracts/evaluations'
import { ratingText } from './business-profiles-data.ts'
import type { ExportArea, PageColumn, PageRow, Statement } from './export-data.ts'
import { cut, isoTime, listing, numberColumn, source } from './export-values.ts'
import type { Locale, Translate } from './messages.ts'

// The loaded reviews of one business, the ones without an answer first.
export function reviewArea({
  t,
  locale,
  name,
}: {
  t: Translate
  locale: Locale
  name: string
}): ExportArea<BusinessReviewRow> {
  const n = (value: number) => value.toLocaleString(locale)
  const day = (at: number) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(at)
  const page = (row: BusinessReviewRow): PageRow => ({
    id: row.id,
    cells: { date: day(row.at), rating: row.rating, text: row.text ?? t('lpNoText') },
  })
  const table: PageColumn[] = [
    { key: 'date', label: t('lpDate'), kind: 'text', width: 100 },
    numberColumn('rating', t('lpRating'), 90),
    { key: 'text', label: t('lpText'), kind: 'text', width: 492 },
  ]
  return {
    title: t('lpReviews'),
    file: 'reviews',
    columns: [
      { key: 'date', label: t('lpDate'), width: 14, kind: 'date', value: (r) => isoTime(r.at) },
      { key: 'rating', label: t('lpRating'), width: 10, kind: 'number', value: (r) => r.rating },
      { key: 'text', label: t('lpText'), width: 80, kind: 'text', value: (r) => r.text },
      { key: 'answer', label: t('lpAnswerColumn'), width: 60, kind: 'text', value: (r) => r.answer },
      {
        ...{ key: 'answered_at', label: t('lpAnsweredAt'), width: 14, kind: 'date' },
        value: (r) => (r.answeredAt === null ? null : isoTime(r.answeredAt)),
      },
    ],
    // The server has checked the purchases behind the rows before it handed them out.
    checks: () => [],
    refused: t('evRefused'),
    sources: reviewSource,
    content(given, limit) {
      const open = ({ answer }: BusinessReviewRow) => answer === null
      const rows = [...given].sort((a, b) => Number(open(b)) - Number(open(a)) || b.at - a.at)
      const waiting = rows.filter(open)
      const rated = rows.flatMap(({ rating }) => rating ?? [])
      const low = waiting.filter(({ rating }) => rating !== null && rating <= 2)
      return {
        title: t('lpReviews'),
        scope: name,
        figures: [
          { label: t('lpReviews'), value: n(rows.length), note: '' },
          { label: t('lpExportOpen'), value: n(waiting.length), note: '' },
          ...(rated.length
            ? [
                {
                  label: t('lpRating'),
                  value: ratingText(rated.reduce((sum, value) => sum + value, 0) / rated.length, locale),
                  note: '',
                },
              ]
            : []),
        ],
        statements: low.slice(0, 3).map((row): Statement => ({
          title: day(row.at) + ', ' + t('lpStars', { value: ratingText(row.rating ?? 0, locale) }),
          text: cut(row.text ?? t('lpNoText')),
        })),
        charts: rated.length
          ? [
              {
                title: t('lpSpread'),
                unit: t('lpReviews'),
                kind: 'bars',
                items: [5, 4, 3, 2, 1].map((star) => ({
                  label: String(star),
                  value: rated.filter((value) => Math.round(value) === star).length,
                })),
              },
            ]
          : [],
        lead: null,
        ...listing({
          ...{ rows, limit, page, locale, t },
          state: (row) => (open(row) ? 'open' : 'done'),
          states: [
            ['open', t('lpExportOpen')],
            ['done', t('lpExportDone')],
          ],
          note: (some) => n(some.length),
          title: t('lpReviews'),
          columns: table,
          groupColumns: table,
          more: (part) => t('ztxMore', part),
        }),
        explain: [{ title: t('lpReviews'), text: t('lpExportExplain') }],
        sources: reviewSource(rows),
      }
    },
  }
  function reviewSource(rows: BusinessReviewRow[]) {
    const newest = rows.reduce((at, row) => Math.max(at, row.at), 0)
    return source(t('lpReviews'), t('lpExportSource'), newest ? day(newest) : null)
  }
}
