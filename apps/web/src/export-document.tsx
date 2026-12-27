import type { ReactNode } from 'react'
import { BrandFrame, Share, Table, Trend } from '@crawlfoundry/ui'
import type { ReportBrand } from '@crawlfoundry/contracts/documents'
import type { PdfStyle } from '@crawlfoundry/contracts/organization'
import './export-document.css'
import './export-report.css'
import { BrandMark, brandStyle } from './report-brand.tsx'
import {
  fitting,
  lineCount,
  paginate,
  rowHeight,
  type Cell,
  type Chart,
  type DocumentContent,
  type PageColumn,
  type PagePart,
  type PageRow,
  type RowHeight,
} from './export-data.ts'
import type { Locale, Translate } from './messages.ts'

export type DocumentKind = 'customer' | 'summary'
// 1 is a work list with room for notes, 2 a presentation with a cover, 3 a
// report with serif headings and its section names in the margin.
export type ExportDocumentProps = {
  content: DocumentContent
  kind: DocumentKind
  look: PdfStyle
  brand: ReportBrand
  domain: string
  locale: Locale
  t: Translate
}

const families: Record<ReportBrand['font'], string> = {
  modern: 'Geist, sans-serif',
  classic: "Georgia, 'Times New Roman', serif",
  technical: "'IBM Plex Mono', monospace",
}
export const documentFont = (font: ReportBrand['font'], size = 11) => `${size}px ${families[font]}`
// The headings of style 3, as in export-report.css.
export const serifFont = "400 46px 'Source Serif 4', Georgia, 'Times New Roman', serif"
function textMeasure(font: string) {
  const context = document.createElement('canvas').getContext('2d')
  if (!context) return (text: string) => text.length * 7
  context.font = font
  return (text: string) => context.measureText(text).width
}

// Headings keep one line where the length allows it.
function headingSize(text: string, large: number, medium: number) {
  return text.length <= large ? 'ex-large' : text.length <= medium ? 'ex-medium' : 'ex-small'
}

export function ExportDocument(props: ExportDocumentProps) {
  const { brand, look, kind, locale, t } = props
  const n = (value: number) => value.toLocaleString(locale)
  const pages = { 1: workList, 2: presentation, 3: report }[look](props, n)
  return (
    <BrandFrame
      element="article"
      className={`ex-doc ex-style-${look} rp-font-${brand.font}`}
      vars={brandStyle(brand)}
      label={props.content.title}
      lang={locale}
    >
      {pages.map((page, index) => (
        <section
          key={index}
          className={
            'ex-page' +
            (look === 2 && kind === 'customer' && index === 0 ? ' ex-cover' : '') +
            (look === 2 && kind === 'summary' ? ' ex-one' : '')
          }
        >
          {page}
          <footer className="ex-foot">
            <span>{[brand.agency, brand.contact].filter(Boolean).join(' · ')}</span>
            <span>{brand.footer}</span>
            <span>{t('exdPageOf', { page: n(index + 1), pages: n(pages.length) })}</span>
          </footer>
        </section>
      ))}
    </BrandFrame>
  )
}
type Format = (value: number) => string

const positionTone = (value: number) =>
  value <= 3 ? 1 : value <= 10 ? 2 : value <= 20 ? 3 : value <= 50 ? 4 : 5
function CellText({
  column,
  value,
  n,
  top,
}: {
  column: PageColumn
  value: Cell
  n: Format
  top: number
}) {
  if (value === null) return '–'
  if (typeof value === 'string') return value
  if (column.kind === 'position')
    return (
      <>
        <i className={`ex-mark ex-t${positionTone(value)}`} />
        <span className="ex-digits">{n(value)}</span>
      </>
    )
  if (column.kind === 'change')
    return value ? (
      <b className={value > 0 ? 'ex-up' : 'ex-down'}>{(value > 0 ? '+' : '−') + n(Math.abs(value))}</b>
    ) : (
      n(value)
    )
  if (column.kind === 'bar' && top)
    return (
      <span className="ex-inbar">
        <span>
          <Share value={(value / top) * 100} />
        </span>
        <b>{n(value)}</b>
      </span>
    )
  return n(value)
}
const isText = (column: PageColumn) => column.kind === 'text' || column.kind === 'path'
const courseWidth = 56
function Rows({
  caption,
  columns,
  rows,
  n,
  top = 0,
  notes,
}: {
  caption: string
  columns: PageColumn[]
  rows: PageRow[]
  n: Format
  // The largest value behind the bars. Without it numbers stand alone.
  top?: number
  notes?: { done: string; note: string }
}) {
  const side = (column: PageColumn) =>
    isText(column) ? (column.kind === 'path' ? 'ex-path' : undefined) : 'ex-num'
  return (
    <div className="ex-table">
      <Table caption={caption}>
        <colgroup>
          {notes && <col width={22} />}
          {columns.map((column) => (
            <col key={column.key} width={column.width} />
          ))}
          {notes && <col />}
        </colgroup>
        <thead>
          <tr>
            {notes && (
              <th scope="col">
                <span className="sr">{notes.done}</span>
              </th>
            )}
            {columns.map((column) => (
              <th key={column.key} scope="col" className={side(column)}>
                {column.label}
                {column.unit && <small>{column.unit}</small>}
              </th>
            ))}
            {notes && <th scope="col">{notes.note}</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              {notes && (
                <td>
                  <i className="ex-tick" />
                </td>
              )}
              {columns.map((column) => (
                <td key={column.key} className={side(column)}>
                  {column.kind === 'course' && row.course ? (
                    <Trend label={column.label} values={row.course} />
                  ) : (
                    <CellText column={column} value={row.cells[column.key] ?? null} n={n} top={top} />
                  )}
                </td>
              ))}
              {notes && <td className="ex-note" />}
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  )
}

function ChartFigure({ chart, limit, n }: { chart: Chart; limit: number; n: Format }) {
  const items = chart.kind === 'bars' ? chart.items.slice(0, limit) : chart.items
  const top = Math.max(1, ...items.map((item) => item.value))
  return (
    <figure className="ex-chart">
      <figcaption>
        <strong>{chart.title}</strong>
        <span>{chart.unit}</span>
      </figcaption>
      <div className={chart.kind === 'bars' ? 'ex-bars' : 'ex-steps'}>
        {items.map((item) =>
          chart.kind === 'bars' ? (
            <div key={item.label}>
              <span>{item.label}</span>
              <i>
                <Share value={(item.value / top) * 100} />
              </i>
              <strong>{n(item.value)}</strong>
            </div>
          ) : (
            <div key={item.label}>
              <strong>{n(item.value)}</strong>
              <i>
                <Share
                  size="height"
                  value={item.value ? Math.max(4, (item.value / top) * 100) : 1.2}
                  className={`ex-t${item.tone ?? 0}`}
                />
              </i>
              <span>{item.label}</span>
            </div>
          ),
        )}
      </div>
    </figure>
  )
}
function Figures({ items }: { items: DocumentContent['figures'] }) {
  const longest = Math.max(...items.map((item) => item.value.length))
  return (
    <div className="ex-figures" data-long={longest > 15 ? 2 : longest > 9 ? 1 : undefined}>
      {items.map((item) => (
        <div key={item.label}>
          <span>{item.label}</span>
          <strong>{item.value}</strong>
          <small>{item.note}</small>
        </div>
      ))}
    </div>
  )
}
function Statements({ items }: { items: DocumentContent['statements'] }) {
  return items.length ? (
    <ol className="ex-says">
      {items.map((item) => (
        <li key={item.title}>
          <h3>{item.title}</h3>
          <p>{item.text}</p>
        </li>
      ))}
    </ol>
  ) : null
}
// Shares of one whole as a single bar, single values as points on a line. A
// series such as years keeps its columns: its order matters, not its share.
function ReportChart({ chart, limit, n }: { chart: Chart; limit: number; n: Format }) {
  const items = chart.kind === 'bars' ? chart.items.slice(0, limit) : chart.items
  if (chart.kind === 'steps' && new Set(items.map((item) => item.tone)).size === 1)
    return <ChartFigure chart={chart} limit={limit} n={n} />
  const top = Math.max(1, ...items.map((item) => item.value))
  if (chart.kind === 'bars')
    return (
      <div className="ex-bars ex3-dots">
        {items.map((item) => (
          <div key={item.label}>
            <span>{item.label}</span>
            <i>
              <Share value={(item.value / top) * 100} />
            </i>
            <strong>{n(item.value)}</strong>
          </div>
        ))}
      </div>
    )
  const all = items.reduce((sum, item) => sum + item.value, 0)
  return (
    <div className="ex3-share">
      <div>
        {items
          .filter((item) => item.value)
          .map((item) => (
            <Share
              key={item.label}
              value={(item.value / all) * 100}
              className={`ex-t${item.tone ?? 0}`}
            />
          ))}
      </div>
      <ul>
        {items.map((item) => (
          <li key={item.label}>
            <i className={`ex-mark ex-t${item.tone ?? 0}`} />
            <strong>{n(item.value)}</strong>
            <span>{item.label}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
function Sources({ items, t }: { items: DocumentContent['sources']; t: Translate }) {
  return items.length ? (
    <div className="ex-sources">
      <strong>{t('exdSources')}</strong>
      {items.map((item) => (
        <p key={item.what}>
          <b>{item.what}</b>
          <span>{item.source}</span>
          <span>{item.date}</span>
        </p>
      ))}
    </div>
  ) : null
}

const today = (locale: Locale) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format()

function workList({ content, kind, brand, domain, locale, t }: ExportDocumentProps, n: Format) {
  const { list, lead } = content
  const height = rowHeight(list.columns, textMeasure(documentFont(brand.font)), 25, 13)
  const heading = t('exdFor', { title: content.title, domain })
  // Long names and sentences take their room from the leading rows.
  const lines = (text: string, width: number, size: number) =>
    lineCount(text, width, textMeasure('640 ' + documentFont(brand.font, size)))
  const column = 682 / Math.max(1, content.statements.length) - 20
  const says = content.statements.map(
    (item) => lines(item.title, column, 12.5) * 17 + lines(item.text, column, 11) * 16,
  )
  const longer =
    (lines(heading, 682, 25) - 1) * 30 +
    Math.max(0, Math.max(0, ...says) - 80) +
    Math.max(0, content.sources.length - 2) * 17
  const leading = (rows: number) =>
    lead && (
      <section>
        <h2>{lead.title}</h2>
        <Rows
          caption={lead.title}
          columns={list.columns}
          rows={fitting(lead.rows, height, rows * 25 - longer)}
          n={n}
        />
      </section>
    )
  const summary = kind === 'summary'
  const pages: ReactNode[] = [
    <>
      <header className="ex1-head">
        <div className="ex1-brand">
          <BrandMark brand={brand} />
          <strong>{brand.agency}</strong>
        </div>
        <h1>{heading}</h1>
        <p>
          {t(summary ? 'exdSummaryOf' : 'exdWorkList', { date: today(locale), scope: content.scope })}
        </p>
      </header>
      <Figures items={content.figures} />
      <Statements items={content.statements} />
      <div className="ex1-charts">
        {content.charts.slice(0, summary ? 4 : 2).map((chart) => (
          <ChartFigure key={chart.title} chart={chart} limit={summary ? 5 : 7} n={n} />
        ))}
      </div>
      {leading(summary ? 7 : 10)}
      {!summary && (
        <dl className="ex1-explain">
          {content.explain.map((item) => (
            <div key={item.title}>
              <dt>{item.title}</dt>
              <dd>{item.text}</dd>
            </div>
          ))}
        </dl>
      )}
      <Sources items={content.sources} t={t} />
    </>,
  ]
  if (summary) return pages
  const parts = paginate([{ name: list.title, note: list.note, rows: list.rows }], height, 896, 0)
  parts.forEach(([part], index) =>
    pages.push(
      <>
        <header className="ex1-run">
          <strong>{heading}</strong>
          <span>{brand.agency}</span>
        </header>
        {index === 0 && (
          <div className="ex1-list">
            <h2>{list.title}</h2>
            <span>{list.note}</span>
          </div>
        )}
        <Rows
          caption={list.title}
          columns={list.columns}
          rows={part?.rows ?? []}
          n={n}
          notes={{ done: t('exdDone'), note: t('exdNote') }}
        />
        {content.more && index === parts.length - 1 && <p className="ex-more">{content.more}</p>}
      </>,
    ),
  )
  return pages
}

function presentation({ content, kind, brand, domain, locale, t }: ExportDocumentProps, n: Format) {
  const [main, ...others] = content.figures
  if (kind === 'summary')
    return [
      <div key="one" className="ex2-one">
        <aside>
          <BrandMark brand={brand} dark />
          <div>
            <span>{content.title}</span>
            <h1 className={headingSize(domain, 11, 17)}>{domain}</h1>
            <p>
              {today(locale)}
              <br />
              {content.scope}
            </p>
          </div>
          {main && (
            <div className="ex2-big">
              <strong>{main.value}</strong>
              <span>{main.label}</span>
              <small>{main.note}</small>
            </div>
          )}
          <dl>
            {others.map((item) => (
              <div key={item.label}>
                <dt>{item.label}</dt>
                <dd>
                  {item.value}
                  <small>{item.note}</small>
                </dd>
              </div>
            ))}
          </dl>
          <p className="ex2-by">{brand.agency}</p>
        </aside>
        <div className="ex2-main">
          <Statements items={content.statements} />
          {content.charts.slice(0, 4).map((chart) => (
            <ChartFigure key={chart.title} chart={chart} limit={5} n={n} />
          ))}
          <Sources items={content.sources} t={t} />
        </div>
      </div>,
    ]

  const { groups, lead } = content
  const height: RowHeight = rowHeight(
    groups.columns,
    // The first column is set in a stronger weight and needs a little more room.
    textMeasure('560 ' + documentFont(brand.font, 12)),
    29,
    15,
  )
  const top = Math.max(
    0,
    ...groups.columns
      .filter((column) => column.kind === 'bar')
      .flatMap((column) => groups.items.map(({ rows }) => largest(rows, column.key))),
  )
  const run = (
    <header className="ex2-run">
      <BrandMark brand={brand} />
      <strong>{brand.agency}</strong>
      <span>{t('exdFor', { title: content.title, domain })}</span>
    </header>
  )
  const pages: ReactNode[] = [
    <div key="cover" className="ex2-cover">
      <div className="ex2-top">
        <BrandMark brand={brand} dark />
        <strong>{brand.agency}</strong>
      </div>
      <div className="ex2-title">
        <span>{content.title}</span>
        <h1 className={headingSize(domain, 16, 25)}>{domain}</h1>
        <p>
          {today(locale)}, {content.scope}
        </p>
      </div>
      {main && (
        <div className="ex2-hero">
          <strong>{main.value}</strong>
          <p>
            {main.label}
            <br />
            <span>{main.note}</span>
          </p>
        </div>
      )}
    </div>,
  ]
  // Rows without any value have nothing to show at a glance.
  if (content.statements.length || others.length || content.charts.length)
    pages.push(
      <>
        {run}
        <h2 className="ex2-heading">{t('exdGlance')}</h2>
        <Statements items={content.statements} />
        {others.length > 0 && <Figures items={others} />}
        {content.charts.slice(0, 2).map((chart) => (
          <ChartFigure key={chart.title} chart={chart} limit={6} n={n} />
        ))}
        {lead && (
          <section>
            <h2>{lead.title}</h2>
            <Rows
              caption={lead.title}
              columns={groups.columns}
              rows={fitting(lead.rows, height, 4 * 29)}
              n={n}
            />
          </section>
        )}
        <Sources items={content.sources} t={t} />
      </>,
    )
  const parts = paginate(groups.items, height, 930, 110)
  parts.forEach((page, index) =>
    pages.push(
      <>
        {run}
        {page.map((part) => (
          <section key={part.name} className="ex2-group">
            <header>
              <h2>
                <span>{part.name}</span>
                {part.again && <small>{t('exdAgain')}</small>}
              </h2>
              <p>{part.note}</p>
            </header>
            <Rows caption={part.name} columns={groups.columns} rows={part.rows} n={n} top={top} />
          </section>
        ))}
        {content.more && index === parts.length - 1 && <p className="ex-more">{content.more}</p>}
      </>,
    ),
  )
  return pages
}

// The table of a report is narrower. Numbers take the room they need, the texts
// share the rest.
const reportWidth = 520
function fitColumns(columns: PageColumn[], rows: PageRow[], font: ReportBrand['font'], n: Format) {
  const measure = textMeasure(documentFont(font))
  const label = textMeasure('520 ' + documentFont(font, 10))
  const widths = columns.map((column) =>
    isText(column)
      ? 0
      : rows.reduce(
          (most, { cells }) => {
            const value = cells[column.key] ?? '–'
            const mark = column.kind === 'position' ? 14 : column.kind === 'change' ? 8 : 0
            const shown = typeof value === 'number' ? n(value) : value
            // Tables set every digit as wide as a zero.
            return Math.max(most, measure(shown.replaceAll(/\d/g, '0')) + mark)
          },
          Math.max(
            column.kind === 'course' ? courseWidth : 24,
            label(column.label),
            label(column.unit ?? ''),
          ),
        ) + 16,
  )
  const rest = reportWidth - widths.reduce((sum, width) => sum + width, 0)
  const texts = columns.filter(isText).reduce((sum, column) => sum + column.width, 0)
  return columns.map((column, index): PageColumn => {
    const width = Math.floor(isText(column) ? (column.width / texts) * rest : (widths[index] ?? 0))
    return { ...column, width, kind: column.kind === 'bar' ? 'number' : column.kind }
  })
}
function Section({ name, note, children }: { name: string; note?: string; children: ReactNode }) {
  return (
    <section className="ex3-row">
      <header>
        <h2>{name}</h2>
        {note && <p>{note}</p>}
      </header>
      {children}
    </section>
  )
}
function report({ content, kind, brand, domain, locale, t }: ExportDocumentProps, n: Format) {
  const { groups, lead, figures, statements, sources } = content
  const summary = kind === 'summary'
  const charts = content.charts.slice(0, summary ? 4 : 2)
  const limit = summary ? 5 : 6
  const columns = fitColumns(
    groups.columns,
    groups.items.flatMap((group) => group.rows),
    brand.font,
    n,
  )
  const height = rowHeight(columns, textMeasure(documentFont(brand.font)), 25, 13)
  const top = (text: string) => (
    <header className="ex3-top">
      <BrandMark brand={brand} />
      <strong>{brand.agency}</strong>
      <span>{text}</span>
    </header>
  )
  // What the first page leaves for the leading rows.
  const room = charts.reduce(
    (left, chart) =>
      left - (chart.kind === 'steps' ? 92 : Math.max(76, Math.min(limit, chart.items.length) * 19 + 20)),
    780 - statements.length * 62 - sources.length * 16 - (figures.length ? 92 : 0),
  )
  const parts = paginate(groups.items, height, 900, 22, 96)
  const listed = (page: PagePart[]) => (
    <div className="ex3-list">
      {page.map((part) => (
        <Section key={part.name} name={part.name} note={part.again ? t('exdAgain') : part.note}>
          <Rows caption={part.name} columns={columns} rows={part.rows} n={n} />
        </Section>
      ))}
    </div>
  )
  // A few rows without anything to conclude from them need no page of their own.
  const short =
    !summary &&
    !lead &&
    !charts.length &&
    !statements.length &&
    paginate(groups.items, height, 560, 22, 96).length === 1
  const leading = lead ? fitting(lead.rows, height, Math.min(room, 12 * 25)) : []
  const pages: ReactNode[] = [
    <>
      {top(t(summary ? 'exdSummaryFor' : 'exdReportFor', { domain }))}
      <div className="ex3-title">
        <h1 className={headingSize(content.title, 24, 40)}>{content.title}</h1>
        <p>
          {domain}, {today(locale)}. {content.scope}
        </p>
      </div>
      {statements.length > 0 && (
        <Section name={t('exdKeyPoints')}>
          <Statements items={statements} />
        </Section>
      )}
      {figures.length > 0 && (
        <Section name={t('exdFigures')}>
          <Figures items={figures} />
        </Section>
      )}
      {charts.map((chart) => (
        <Section key={chart.title} name={chart.title} note={chart.unit}>
          <ReportChart chart={chart} limit={limit} n={n} />
        </Section>
      ))}
      {lead && leading.length > 0 && (
        <Section name={lead.title}>
          <Rows caption={lead.title} columns={columns} rows={leading} n={n} />
        </Section>
      )}
      {short && listed(parts[0] ?? [])}
      <Sources items={sources} t={t} />
    </>,
  ]
  if (summary || short) return pages
  parts.forEach((page, index) =>
    pages.push(
      <>
        {top(t('exdFor', { title: content.title, domain }))}
        {listed(page)}
        {content.more && index === parts.length - 1 && <p className="ex-more">{content.more}</p>}
      </>,
    ),
  )
  return pages
}
function largest(rows: PageRow[], key: string) {
  return rows.reduce((most, { cells }) => Math.max(most, Number(cells[key] ?? 0)), 0)
}
