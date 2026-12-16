import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Badge, Button, DataTable, Notice } from '@crawlfoundry/ui'
import type { Report } from '@crawlfoundry/contracts/documents'
import type { ReportPreview } from '@crawlfoundry/contracts/shared-reports'
import { translator, type Locale, type Translate } from './messages.ts'
import { formatDay } from './analytics-labels.ts'
import { periodLabel, type Metric } from './reports-data.ts'

function Reading({ row, t }: { row: Metric; t: Translate }) {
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
  title,
  t,
}: {
  rows: Metric[]
  ledger: boolean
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
            <Reading row={row} t={t} />
          </dd>
        </div>
      ))}
    </dl>
  )
}

export function CustomerCopy({
  report,
  back,
  locale,
  reload,
}: {
  report: ReportPreview
  back: ReactNode
  locale: Locale
  reload: () => Promise<ReportPreview | undefined>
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
      <div className="feature-row split rp-tools">
        {back}
        <Button variant="primary" disabled={status !== 'idle'} onClick={print}>
          {t(status === 'checking' ? 'rpCheckAccess' : 'rpPrintCustomer')}
        </Button>
      </div>
      {status === 'changed' ? (
        <Notice alert tone="amber" title={t('rpPrintChanged')} />
      ) : (
        <ReportPage title={report.title} domain={report.domain} body={report} locale={locale} />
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
  example = false,
}: {
  title: string
  body: Report | ReportPreview
  domain: string
  locale: Locale
  preview?: boolean
  example?: boolean
}) {
  const language = body.language ?? locale
  const t = translator(language)
  const Title = preview ? 'h2' : 'h1'
  const SectionTitle = preview ? 'h3' : 'h2'
  const header = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (!preview) header.current?.focus({ preventScroll: true })
  }, [preview])
  return (
    <article
      className={'rp-document rp-' + (body.layout ?? 'letter')}
      aria-label={preview ? t('rpPreview') : undefined}
      lang={language}
    >
      <header>
        <div className="feature-row split">
          <strong>
            <bdi>{domain}</bdi>
          </strong>
          {example && <Badge icon="eye">{t('msSample')}</Badge>}
          {'draft' in body && body.draft && <Badge>{t('rpDraft')}</Badge>}
          <span>{periodLabel(body.period, language)}</span>
        </div>
        <Title tabIndex={-1} ref={header}>
          {title}
        </Title>
        <p>{body.intro}</p>
      </header>
      {body.sections.map((section, i) => (
        <section key={i}>
          <SectionTitle>
            <span aria-hidden="true">{String(i + 1).padStart(2, '0')}</span>
            {section.heading}
          </SectionTitle>
          {section.metrics && (
            <Figures
              rows={section.metrics}
              ledger={body.layout === 'ledger'}
              title={section.heading}
              t={t}
            />
          )}
          <p>{section.text}</p>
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
      ))}
    </article>
  )
}
