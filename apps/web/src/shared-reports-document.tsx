import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Badge,
  BrandFrame,
  Button,
  DataTable,
  Notice,
  PageHeader,
  type ChartSource,
  type Crumb,
} from '@crawlfoundry/ui'
import type { Report, ReportChapter } from '@crawlfoundry/contracts/documents'
import {
  periodLabel,
  type ReportMetric as Metric,
  type ReportPreview,
} from '@crawlfoundry/contracts/shared-reports'
import { translator, type Locale, type Translate } from './messages.ts'
import { BrandMark, brandStyle } from './report-brand.tsx'
import { formatDay } from './analytics-labels.ts'
import { comparesRows, ReportChartView, ReportTableView } from './report-chart.tsx'

// What a chapter measures. Its charts take that colour, as everywhere in the product.
const chapterSource: Partial<Record<ReportChapter, ChartSource>> = {
  rankShare: 'rankings',
  movers: 'rankings',
  newLost: 'rankings',
  nearFirst: 'rankings',
  cannibal: 'rankings',
  serpFeatures: 'rankings',
  local: 'rankings',
  search: 'search',
  searchPages: 'search',
  visitors: 'visitors',
  vitals: 'visitors',
  health: 'audit',
  links: 'backlinks',
  ai: 'ai',
}

// Cards show the number and its change only, so tiles of one row stay equally tall.
function Reading({ row, t, short = false }: { row: Metric; t: Translate; short?: boolean }) {
  if (short)
    return (
      <>
        <strong>{row.value}</strong>
        <small>
          {row.change ?? (row.previous != null ? t('msPrevious') + ' ' + row.previous : '\u00a0')}
        </small>
      </>
    )
  return (
    <>
      <strong>{row.value}</strong>
      {row.previous != null && (
        <small>
          {t('msPrevious')} {row.previous}
          {row.change && ' · ' + row.change}
        </small>
      )}
    </>
  )
}

function Figures({
  rows,
  ledger,
  cards = false,
  title,
  t,
}: {
  rows: Metric[]
  ledger: boolean
  cards?: boolean
  title: string
  t: Translate
}) {
  if (!rows.length) return null
  const comparing = rows.some((r) => r.previous != null)
  const movement = rows.some((r) => r.change != null)
  if (ledger)
    return (
      <div className="rp-ledger-table">
        <DataTable
          caption={title}
          rows={rows}
          identify={(r) => String(rows.indexOf(r))}
          empty={null}
          columns={[
            { id: 'name', title: t('rpMetric'), mobile: true, display: (r) => r.label },
            ...(comparing
              ? [
                  {
                    id: 'prior',
                    title: t('msPrevious'),
                    numeric: true,
                    display: (r: Metric) => r.previous ?? '–',
                  },
                ]
              : []),
            {
              id: 'value',
              title: t('msCurrent'),
              mobile: true,
              numeric: true,
              display: (r) => <Reading row={r} t={t} />,
            },
            ...(movement
              ? [
                  {
                    id: 'difference',
                    title: t('msDelta'),
                    numeric: true,
                    display: (r: Metric) => r.change ?? '–',
                  },
                ]
              : []),
          ]}
        />
      </div>
    )
  return (
    <dl className="rp-figures">
      {rows.map((row, index) => (
        <div key={index}>
          <dt>{row.label}</dt>
          <dd>
            <Reading row={row} t={t} short={cards} />
          </dd>
        </div>
      ))}
    </dl>
  )
}

export function CustomerCopy({
  report,
  title,
  trail,
  locale,
  reload,
  replies,
}: {
  report: ReportPreview
  title: string
  trail: Crumb[]
  locale: Locale
  reload: () => Promise<ReportPreview | undefined>
  replies?: ReactNode
}) {
  const t = translator(locale)
  const view = useRef<HTMLDivElement>(null)
  const [status, set] = useState<'idle' | 'checking' | 'changed'>('idle')
  function print() {
    if (status !== 'idle') return
    set('checking')
    // A withdrawn or replaced version must never open the print dialog.
    reload()
      .then((current) => {
        if (!view.current?.isConnected) return
        if (!current || JSON.stringify(current) !== JSON.stringify(report)) {
          set('changed')
          return
        }
        set('idle')
        window.print()
      })
      .catch(() => set('changed'))
  }
  return (
    <div className="stack rp-reader" ref={view}>
      <PageHeader
        title={<span dir="auto">{title}</span>}
        trail={trail}
        filters={
          <span className="sub">
            <bdi>{report.domain}</bdi> · {periodLabel(report.period, locale)}
          </span>
        }
        main={
          <>
            {replies}
            <Button
              variant="primary"
              icon="print"
              aria-label={t(status === 'checking' ? 'rpCheckAccess' : 'rpPrintCustomer')}
              disabled={status !== 'idle'}
              onClick={print}
            >
              {t(status === 'checking' ? 'rpCheckAccess' : 'rpPrintCustomer')}
            </Button>
          </>
        }
      />
      {status === 'changed' ? (
        <Notice alert tone="amber" title={t('rpPrintChanged')} />
      ) : (
        <ReportPage inside title={report.title} domain={report.domain} body={report} locale={locale} />
      )}
    </div>
  )
}

export function ReportPage({
  title,
  body,
  domain,
  locale,
  preview = false,
  inside = false,
}: {
  title: string
  body: Report | ReportPreview
  domain: string
  locale: Locale
  preview?: boolean
  // The page around it is named after the report already.
  inside?: boolean
}) {
  const language = body.language ?? locale
  const t = translator(language)
  const below = preview || inside
  const Title = below ? 'h2' : 'h1'
  const SectionTitle = below ? 'h3' : 'h2'
  const header = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (!below) header.current?.focus({ preventScroll: true })
  }, [below])
  const brand = 'brand' in body ? body.brand : undefined
  const layout = body.layout ?? 'letter'
  return (
    <BrandFrame
      element="article"
      className={'rp-document rp-' + layout + (brand ? ' rp-branded rp-font-' + brand.font : '')}
      vars={brandStyle(brand)}
      label={preview ? t('rpPreview') : undefined}
      lang={language}
    >
      <header className="rp-cover">
        <div className="rp-cover-top">
          {brand ? (
            <span className="rp-agency">
              <BrandMark brand={brand} dark />
              <strong>{brand.agency}</strong>
            </span>
          ) : (
            <strong>
              <bdi>{domain}</bdi>
            </strong>
          )}
          {'draft' in body && body.draft && <Badge>{t('rpDraft')}</Badge>}
        </div>
        <span className="rp-kicker">
          {t(body.theme === 'work' ? 'rsThemeWork' : 'rsThemeSeo')} ·{' '}
          {periodLabel(body.period, language)}
        </span>
        <Title tabIndex={-1} ref={header}>
          {title}
        </Title>
        <p>{body.intro}</p>
        <dl className="rp-cover-facts">
          <div>
            <dt>{t('rsFor')}</dt>
            <dd>
              <bdi>{domain}</bdi>
            </dd>
          </div>
          <div>
            <dt>{t('rsDepth')}</dt>
            <dd>{t(body.depth === 'changes' ? 'rsDepthChanges' : 'rsDepthFull')}</dd>
          </div>
          {brand?.contact && (
            <div>
              <dt>{t('rsContact')}</dt>
              <dd>{brand.contact}</dd>
            </div>
          )}
        </dl>
      </header>
      {body.sections.map((section, i) => {
        const { chart, table } = section
        const paired = layout !== 'letter' && !!chart && !!table && comparesRows(chart, table)
        const figures = layout === 'letter' ? section.metrics?.slice(0, 2) : section.metrics
        return (
          <section
            key={i}
            className={'rp-chapter' + (section.chapter ? ' rp-ch-' + section.chapter : '')}
          >
            <SectionTitle>
              <span aria-hidden="true">{String(i + 1).padStart(2, '0')}</span>
              {section.heading}
            </SectionTitle>
            {layout === 'ledger' && (
              <time className="rp-chapter-date" dateTime={section.date}>
                {t('rpAsOf', { date: formatDay(section.date, language) })}
              </time>
            )}
            <div className="rp-chapter-body">
              {figures && figures.length > 0 && (
                <Figures
                  rows={figures}
                  ledger={layout === 'ledger'}
                  cards={layout === 'cards'}
                  title={section.heading}
                  t={t}
                />
              )}
              <p>{section.text}</p>
              {chart && !paired && layout !== 'letter' && (
                <ReportChartView
                  chart={chart}
                  locale={language}
                  title={section.heading}
                  source={section.chapter && chapterSource[section.chapter]}
                />
              )}
              {table && (
                <ReportTableView
                  {...{ language, table }}
                  chart={paired ? chart : undefined}
                  caption={section.heading}
                />
              )}
              {section.next && <p className="rp-next">{section.next}</p>}
            </div>
            <footer>
              {'source' in section && (
                <>
                  {t('source')} · {section.source} ·{' '}
                </>
              )}
              <time dateTime={section.date}>
                {t('rpAsOf', { date: formatDay(section.date, language) })}
              </time>
            </footer>
          </section>
        )
      })}
      {brand?.footer && <footer className="rp-brand-footer">{brand.footer}</footer>}
    </BrandFrame>
  )
}
