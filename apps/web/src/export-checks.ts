import type { CheckTarget } from '@crawlfoundry/contracts/evaluations'
import { listName, worthIt } from './bulk-checks-data.ts'
import type { ExportArea, ExportColumn, PageColumn, PageRow, Statement } from './export-data.ts'
import { cut, isoTime, listing, numberColumn, source } from './export-values.ts'
import type { Locale, Translate } from './messages.ts'

// Domains and pages with their newest figures, the ones worth it for link building first.
export function checkArea({ t, locale }: { t: Translate; locale: Locale }): ExportArea<CheckTarget> {
  const n = (value: number) => Math.round(value).toLocaleString(locale)
  const listsOf = (row: CheckTarget) => row.lists.map((name) => listName(name, t)).join(', ')
  const figure = (
    key: string,
    label: string,
    value: (row: CheckTarget) => number | null,
  ): ExportColumn<CheckTarget> => ({ key, label, width: 14, kind: 'number', value })
  const columns: ExportColumn<CheckTarget>[] = [
    { key: 'target', label: t('dcTarget'), width: 40, kind: 'text', value: (r) => r.target },
    figure('visitors', t('dcVisitors'), (r) => r.traffic),
    figure('keywords', t('dcKeywords'), (r) => r.keywords),
    figure('authority', t('dcAuthority'), (r) => r.authority),
    figure('referring_domains', t('dcDomains'), (r) => r.referringDomains),
    figure('backlinks', t('dcBacklinks'), (r) => r.backlinks),
    figure('spam_score', t('dcSpam'), (r) => r.spamScore),
    { key: 'lists', label: t('dcList'), width: 30, kind: 'text', value: listsOf },
    { key: 'market', label: t('trCountry'), width: 10, kind: 'text', value: (r) => r.market },
    { key: 'language', label: t('trLanguage'), width: 10, kind: 'text', value: (r) => r.language },
    {
      ...{ key: 'checked_at', label: t('dcChecked'), kind: 'date', width: 14 },
      value: (r) => (r.at === null ? null : isoTime(r.at)),
    },
  ]
  const page = (row: CheckTarget): PageRow => ({
    id: row.target,
    cells: {
      target: row.target,
      visitors: row.traffic,
      authority: row.authority,
      domains: row.referringDomains,
      spam: row.spamScore,
    },
  })
  const table: PageColumn[] = [
    { key: 'target', label: t('dcTarget'), kind: 'text', width: 252 },
    { ...numberColumn('visitors', t('dcVisitors'), 110), kind: 'bar' },
    numberColumn('authority', t('dcAuthority'), 90),
    numberColumn('domains', t('dcDomains'), 130),
    numberColumn('spam', t('dcSpam'), 90),
  ]
  const sources = (rows: CheckTarget[]) => {
    const newest = rows.reduce((at, row) => Math.max(at, row.at ?? 0), 0)
    const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(newest)
    return source(t('dcTitle'), t('dcExportSource'), newest ? date : null)
  }
  return {
    title: t('dcTitle'),
    file: 'checked-domains',
    columns,
    // The server has checked the purchases behind the rows before it handed them out.
    checks: () => [],
    refused: t('evRefused'),
    sources,
    content(given, limit) {
      const rows = [...given].sort(
        (a, b) => Number(worthIt(b)) - Number(worthIt(a)) || (b.traffic ?? -1) - (a.traffic ?? -1),
      )
      const good = rows.filter(worthIt)
      const most = rows
        .flatMap(({ target, traffic }) => (traffic === null ? [] : [{ target, value: traffic }]))
        .sort((a, b) => b.value - a.value)
      return {
        title: t('dcTitle'),
        scope: [...new Set(rows.flatMap(({ lists }) => lists))]
          .slice(0, 4)
          .map((name) => listName(name, t))
          .join(' · '),
        figures: [
          { label: t('dcTitle'), value: n(rows.length), note: '' },
          { label: t('dcExportStrong'), value: n(good.length), note: '' },
        ],
        statements: good.slice(0, 3).map((row): Statement => ({
          title: t('dcExportLead', { target: cut(row.target) }),
          text: t('dcExportLeadText', {
            ...{ authority: n(row.authority ?? 0), traffic: n(row.traffic ?? 0) },
          }),
        })),
        charts: most.length
          ? [
              {
                title: t('dcExportMost'),
                unit: t('dcVisitors'),
                kind: 'bars',
                items: most.slice(0, 8).map(({ target, value }) => ({ label: cut(target), value })),
              },
            ]
          : [],
        lead: good.length ? { title: t('dcExportStrong'), rows: good.slice(0, 10).map(page) } : null,
        ...listing({
          ...{ rows, limit, page, locale, t },
          state: (row) => (worthIt(row) ? 'good' : 'other'),
          states: [
            ['good', t('dcExportStrong')],
            ['other', t('dcExportOther')],
          ],
          note: (some) => n(some.length),
          title: t('dcTitle'),
          columns: table,
          groupColumns: table,
          more: (part) => t('ztxMore', part),
        }),
        explain: [{ title: t('dcAuthority'), text: t('dcExportExplain') }],
        sources: sources(rows),
      }
    },
  }
}
