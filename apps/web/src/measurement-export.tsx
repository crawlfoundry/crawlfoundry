import { useState } from 'react'
import { Button } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { ExportDialog } from './export-dialog.tsx'
import { ExportDenied } from './market-export.tsx'
import type { ExportArea, PageColumn } from './export-data.ts'
import { range } from './analytics-labels.ts'

type Row = { name: string; values: (number | null)[] }
type Metric = [key: string, label: string]

export function MeasurementExport({
  file,
  title,
  period,
  partial,
  metrics,
  rows,
  verify,
}: {
  file: string
  title: string
  period: { from: string; to: string } | undefined
  partial: boolean
  metrics: Metric[]
  rows: Row[]
  verify: (signal: AbortSignal) => Promise<boolean>
}) {
  const { t, locale, site } = usePage()
  const [open, show] = useState(false)
  if (!rows.length || !site.modules?.includes('monitoring')) return null
  const scope = period ? range(t, locale, period) : t('scPeriod')
  const sources = () => [{ what: title, source: site.domain, date: scope }]
  const columns: PageColumn[] = [
    { key: 'name', label: title, kind: 'text', width: 682 - 85 * metrics.length },
    ...metrics.map(([key, label]) => ({ key, label, kind: 'number' as const, width: 85 })),
  ]
  const area: ExportArea<Row> = {
    title,
    file,
    checks: () => [],
    sources,
    refused: t('gpChanged'),
    columns: [
      { key: 'name', label: title, kind: 'text', width: 44, value: (r) => r.name },
      ...metrics.map(([key, label], i) => ({
        key,
        label,
        kind: 'number' as const,
        width: 16,
        value: (r: Row) => r.values[i] ?? null,
      })),
      { key: 'from', label: t('gpFrom'), kind: 'text', width: 16, value: () => period?.from ?? null },
      { key: 'to', label: t('gpTo'), kind: 'text', width: 16, value: () => period?.to ?? null },
      {
        key: 'scope',
        label: t('gpScope'),
        kind: 'text',
        width: 18,
        value: () => t(partial ? 'gpSelection' : 'gpReport'),
      },
    ],
    content(items, limit) {
      const shown = items.slice(0, limit).map(({ name, values }) => ({
        id: name,
        cells: { name, ...Object.fromEntries(metrics.map(([key], i) => [key, values[i] ?? null])) },
      }))
      const note = t('msRowCount', { shown: shown.length, total: items.length })
      return {
        title,
        scope,
        sources: sources(),
        figures: [{ label: title, value: items.length.toLocaleString(locale), note: scope }],
        statements: [],
        charts: [],
        explain: [],
        lead: { title, rows: shown.slice(0, 7) },
        list: { title, note, columns, rows: shown },
        groups: { columns, items: [{ name: title, note, rows: shown }] },
        more: shown.length < items.length ? note : null,
      }
    },
  }
  async function load(signal: AbortSignal) {
    if (!(await verify(signal))) throw new ExportDenied()
    return rows
  }
  return (
    <>
      <Button variant="ghost" icon="download" onClick={() => show(true)}>
        {t('msExport')}
      </Button>
      {open && (
        <ExportDialog
          area={area}
          filtered={partial}
          initial="all"
          scopes={{ all: { count: rows.length, load } }}
          close={() => show(false)}
        />
      )}
    </>
  )
}
