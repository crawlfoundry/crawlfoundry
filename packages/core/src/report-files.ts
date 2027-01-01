import { z } from 'zod'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { ExportFormat } from '@crawlfoundry/contracts/exports'
import {
  ReportDirectoryQuery,
  reportText,
  type ReportEntry,
  type ReportPreview,
} from '@crawlfoundry/contracts/shared-reports'
import { reportLibrary, type Database, type Principal } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { renderingEnabled } from './audit.ts'
import {
  cursorPages,
  exportSource,
  organizationOf,
  siteOf,
  type ExportColumn,
  type ExportSource,
} from './exports.ts'
import { moduleQuery } from './modules.ts'
import { reportPage } from './report-page.ts'

// A finished report as a file: the page itself (html, pdf) or its content (json, csv, xlsx). All
// of them hold what the client gets with a link, never the internal names of the sources.
const Filter = z.strictObject({ id: DocumentId })
// Printing needs the renderer. Without it every other format still works.
const reportFormats = (): ExportFormat[] =>
  renderingEnabled() ? ['pdf', 'html', 'csv', 'xlsx', 'json'] : ['html', 'csv', 'xlsx', 'json']
export const reportFileFormats = (db: Database, actor: Principal, id: WorkspaceId) =>
  moduleQuery('reports', db, actor, id, z.array(ExportFormat), () => Promise.resolve(reportFormats()))

type Request = Parameters<ExportSource['open']>[0]
async function finished(db: Database, { actor, owner }: Request, { id }: z.infer<typeof Filter>) {
  const file = await moduleQuery(
    'reports',
    db,
    actor,
    siteOf(owner),
    reportLibrary.ReportFile,
    (tx, s) => reportLibrary.file(tx, s, id),
  )
  if (file.draft) throw new Fault('conflict')
  // For a connection nothing is left once every section stays in the application.
  if (!file.allowed) throw new Fault(actor.kind === 'session' ? 'forbidden' : 'not_shared')
  if (!file.report) throw new Fault('invalid_request')
  return file.report
}
const nameOf = ({ domain, period }: ReportPreview) =>
  `${domain.slice(0, 60)}-${period.from}-${period.to}`.toLowerCase().replace(/[^a-z0-9.-]/g, '-')

// Everything a report says, one value per row.
type Row = {
  section: number
  chapter: string | null
  heading: string
  date: string
  part: 'text' | 'metric' | 'table' | 'chart' | 'next'
  row: number | null
  label: string | null
  column: string | null
  value: string | number | null
  previous: string | null
  change: string | null
}
export function reportRows({
  sections,
  language = 'de',
}: Pick<ReportPreview, 'sections'> & Partial<Pick<ReportPreview, 'language'>>): Row[] {
  return sections.flatMap((section, at) => {
    const base = {
      section: at + 1,
      chapter: section.chapter ?? null,
      heading: section.heading,
      date: section.date,
    }
    const none = { row: null, label: null, column: null, previous: null, change: null }
    return [
      ...(section.text ? [{ ...base, ...none, part: 'text' as const, value: section.text }] : []),
      ...(section.metrics ?? []).map((metric) => ({
        ...base,
        ...none,
        part: 'metric' as const,
        label: metric.label,
        value: metric.value,
        previous: metric.previous ?? null,
        change: metric.change ?? null,
      })),
      ...(section.table?.rows ?? []).flatMap((cells, i) =>
        cells.map((value, n) => ({
          ...base,
          ...none,
          part: 'table' as const,
          row: i + 1,
          label: cells[0] ?? null,
          column: section.table?.columns[n] ?? null,
          value,
        })),
      ),
      ...(section.table?.total && section.table.total > section.table.rows.length
        ? [
            {
              ...base,
              ...none,
              part: 'table' as const,
              value: reportText(language)('rsTableCount', {
                shown: section.table.rows.length,
                total: section.table.total,
              }),
            },
          ]
        : []),
      ...(section.chart?.series ?? []).flatMap((series) =>
        series.values.map((value, i) => ({
          ...base,
          ...none,
          part: 'chart' as const,
          row: i + 1,
          label: section.chart?.labels[i] ?? null,
          column: series.name,
          value,
        })),
      ),
      ...(section.next ? [{ ...base, ...none, part: 'next' as const, value: section.next }] : []),
    ]
  })
}
const column = <R>(
  key: string & keyof R,
  de: string,
  en: string,
  kind: ExportColumn<R>['kind'] = 'text',
  width = 18,
): ExportColumn<R> => ({
  ...{ key, label: { de, en }, kind, width },
  value: (row) => row[key] as string | number | null,
})

const text = (value: string) => ReadableStream.from([new TextEncoder().encode(value)])

function report(db: Database): ExportSource {
  const table = exportSource({
    kind: 'reports.report',
    filter: Filter,
    open: async (request) => {
      const value = await finished(db, request, request.filter)
      return {
        file: nameOf(value),
        columns: [
          column<Row>('section', 'Abschnitt', 'Section', 'number', 10),
          column<Row>('chapter', 'Kapitel', 'Chapter'),
          column<Row>('heading', 'Überschrift', 'Heading', 'text', 32),
          column<Row>('date', 'Stand', 'As of', 'date', 12),
          column<Row>('part', 'Art', 'Kind', 'text', 10),
          column<Row>('row', 'Zeile', 'Row', 'number', 8),
          column<Row>('label', 'Bezeichnung', 'Label', 'text', 32),
          column<Row>('column', 'Spalte', 'Column'),
          column<Row>('value', 'Wert', 'Value', 'text', 40),
          column<Row>('previous', 'Zuvor', 'Before'),
          column<Row>('change', 'Veränderung', 'Change'),
        ],
        pages: [reportRows(value)],
      }
    },
  })
  return {
    ...table,
    async open(request, format) {
      if (format === 'csv' || format === 'xlsx') return table.open(request, format)
      const filter = Filter.safeParse(request.filter)
      if (!filter.success) throw new Fault('invalid_request')
      const formats = reportFormats()
      if (!formats.includes(format))
        throw new Fault('not_configured', {
          fields: [{ path: 'format', issue: 'not_set_up', allowed: formats }],
        })
      const value = await finished(db, request, filter.data)
      return {
        file: nameOf(value),
        body: text(format === 'json' ? JSON.stringify(value, null, 1) + '\n' : await reportPage(value)),
        rows: () => (format === 'json' ? value.sections.length : 1),
        print: format === 'pdf',
      }
    },
  }
}

// The list of all reports of an organization with their schedules.
const ListFilter = ReportDirectoryQuery.omit({ limit: true, cursor: true })
const list = (db: Database): ExportSource =>
  exportSource<ReportEntry, typeof ListFilter>({
    kind: 'reports.list',
    level: 'organization',
    filter: ListFilter,
    open: ({ actor, owner, filter }) => ({
      columns: [
        column<ReportEntry>('domain', 'Website', 'Website', 'text', 28),
        column<ReportEntry>('title', 'Titel', 'Title', 'text', 40),
        {
          ...{ key: 'from', label: { de: 'Von', en: 'From' }, kind: 'date', width: 12 },
          value: (row) => row.period.from,
        },
        {
          ...{ key: 'to', label: { de: 'Bis', en: 'To' }, kind: 'date', width: 12 },
          value: (row) => row.period.to,
        },
        {
          ...{ key: 'state', label: { de: 'Stand', en: 'Status' }, kind: 'text', width: 12 },
          value: (row) => (row.draft ? 'draft' : 'ready'),
        },
        {
          ...{ key: 'schedule', label: { de: 'Zeitplan', en: 'Schedule' }, kind: 'text', width: 14 },
          value: (row) => row.schedule?.cadence ?? null,
        },
        {
          ...{ key: 'next', label: { de: 'Nächste Ausgabe', en: 'Next edition' }, kind: 'date' },
          value: (row) => (row.schedule?.nextAt ? new Date(row.schedule.nextAt).toISOString() : null),
        },
        {
          ...{ key: 'updated', label: { de: 'Geändert', en: 'Changed' }, kind: 'date' },
          value: (row) => new Date(row.updatedAt).toISOString(),
        },
        {
          key: 'answers',
          label: { de: 'Antworten', en: 'Responses' },
          kind: 'text',
          width: 50,
          value: (row) => (row.answers?.length ? JSON.stringify(row.answers) : null),
        },
      ],
      pages: cursorPages((cursor) =>
        db.read(actor, (tx) =>
          reportLibrary.directory(
            tx,
            organizationOf(owner),
            ReportDirectoryQuery.parse({ ...filter, limit: 200, cursor }),
            true,
          ),
        ),
      ),
    }),
  })

export const reportSources = (db: Database): ExportSource[] => [report(db), list(db)]
