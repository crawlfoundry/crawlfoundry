import { useState, type ReactNode } from 'react'
import { Button, ChoiceCard, Dialog, Icon, Segments, Share } from '@crawlfoundry/ui'
import type { ReportBrand } from '@crawlfoundry/contracts/documents'
import { effectiveBrand } from '@crawlfoundry/contracts/shared-reports'
import './export-dialog.css'
import { usePage } from './context.ts'
import { deliveryApi } from './reports-api.ts'
import { downloadBlob, exportRows } from './delimited.ts'
import { useMarketExport } from './market-export.tsx'
import type { ExportPlan } from './market-export-data.ts'
import {
  clipboardTable,
  csvTable,
  dataRows,
  type ExportArea,
  type DocumentContent,
} from './export-data.ts'
import { xlsx } from './export-xlsx.ts'
import type { DocumentKind } from './export-document.tsx'
import { PrintDocument } from './export-print.tsx'
import type { Translate } from './messages.ts'

type ScopeKey = 'picked' | 'page' | 'all'
export type ExportScope<R> = {
  count: number
  // The search also covers rows the page has not read, so the count is only the most.
  most?: boolean
  // Reports the rows read so far, so a long list shows its progress.
  load: (signal: AbortSignal, progress: (done: number) => void) => R[] | Promise<R[]>
}
// A page without a table offers all rows only.
export type ExportScopes<R> = { all: ExportScope<R> } & Partial<Record<ScopeKey, ExportScope<R>>>
type Output = DocumentKind | 'data'
type Format = 'xlsx' | 'csv' | 'json' | 'copy'
type Limit = '100' | '500' | 'all'

// From here on the PDF lists the first rows unless someone asks for all.
const longList = 500
const outputs = [
  { value: 'customer', title: 'exCustomer', note: 'exCustomerNote' },
  { value: 'summary', title: 'exSummary', note: 'exSummaryNote' },
  { value: 'data', title: 'exData', note: 'exDataNote' },
] as const
const formatNote = {
  xlsx: 'exExcelNote',
  csv: 'exCsvNote',
  json: 'exJsonNote',
  copy: 'exCopyNote',
} as const
const formatAction = {
  xlsx: 'exLoadExcel',
  csv: 'exLoadCsv',
  json: 'exLoadJson',
  copy: 'exCopy',
} as const

// The one export dialog. Every output passes the same server check before a
// single byte leaves the page: files, clipboard and print alike.
export function ExportDialog<R>({
  area,
  scopes,
  initial,
  filtered = false,
  options,
  close,
}: {
  area: ExportArea<R>
  scopes: ExportScopes<R>
  initial: ScopeKey
  // The results are narrowed. A document must not pass them off as everything.
  filtered?: boolean
  // A further choice of this area that narrows the rows, below the scope.
  options?: ReactNode
  close: () => void
}) {
  const { t, locale, site, data } = usePage()
  const n = (value: number) => value.toLocaleString(locale)
  // Chosen by the administrators under Settings, Organization, Exports.
  const style = data.directory?.organizations.find(
    (o) => o.organizationId === site.organizationId,
  )?.pdfStyle
  const [scope, setScope] = useState(initial)
  const [output, setOutput] = useState<Output>('customer')
  const [format, setFormat] = useState<Format>('xlsx')
  const [limit, setLimit] = useState<Limit>('100')
  const [progress, setProgress] = useState(0)
  const [printing, print] = useState<{
    content: DocumentContent
    brand: ReportBrand
    kind: DocumentKind
  }>()
  const [copy, setCopy] = useState<{ text: string; count: number; state: 'again' | 'done' | 'failed' }>()
  const job = useMarketExport(undefined, area.refused)
  const chosen = scopes[scope] ?? scopes.all
  const domain = area.domain ?? site.domain
  const long = chosen.count > longList
  const busy = job.pending || !!printing

  // Website and UTC day, e.g. garten.example-keywords-2026-12-19.
  const name = (kind?: string) =>
    [domain, area.file, kind, new Date().toISOString().slice(0, 10)].filter(Boolean).join('-')

  // The agency's own report branding. Without one the document stays neutral.
  async function brandFor(signal: AbortSignal): Promise<ReportBrand> {
    const stored = site.modules?.includes('reports')
      ? effectiveBrand(await deliveryApi(data.identity.session, site).brand(signal))
      : null
    return stored?.brand ?? neutralBrand(site.organization)
  }
  function write(text: string, count: number) {
    const failed = () =>
      // The first try may come too long after the click. A second click is fresh.
      setCopy((before) => ({ text, count, state: before ? 'failed' : 'again' }))
    if (!navigator.clipboard) return setCopy({ text, count, state: 'failed' })
    navigator.clipboard.writeText(text).then(() => setCopy({ text: '', count, state: 'done' }), failed)
  }
  async function prepare(signal: AbortSignal): Promise<ExportPlan> {
    const rows = await chosen.load(signal, setProgress)
    signal.throwIfAborted()
    const checks = area.checks(rows)
    if (output !== 'data') {
      const brand = await brandFor(signal)
      const shown = output === 'customer' && long && limit !== 'all' ? Number(limit) : rows.length
      const content = area.content(rows, shown)
      if (filtered || scope !== 'all') content.scope += ', ' + t('exdPart')
      return { checks, write: () => print({ content, brand, kind: output }) }
    }
    if (format === 'csv') {
      const table = csvTable(area.columns, rows)
      return {
        checks,
        write: () => {
          exportRows(name(), table)
          close()
        },
      }
    }
    if (format === 'json' && area.json) {
      const file = new Blob([JSON.stringify(area.json(rows), null, 2)], { type: 'application/json' })
      return {
        checks,
        write: () => {
          downloadBlob(name() + '.json', file)
          close()
        },
      }
    }
    if (format === 'copy') {
      const text = clipboardTable(area.columns, rows, locale)
      return { checks, write: () => write(text, rows.length) }
    }
    const file = await xlsx([
      { name: area.title, columns: area.columns, rows: dataRows(area.columns, rows) },
      {
        name: t('exSources'),
        columns: (['exValues', 'exSource', 'exAsOf'] as const).map((key) => ({
          label: t(key),
          kind: 'text',
          width: 42,
        })),
        rows: area.sources(rows).map((item) => [item.what, item.source, item.date]),
      },
    ])
    return {
      checks,
      write: () => {
        downloadBlob(name() + '.xlsx', file)
        close()
      },
    }
  }
  function start() {
    if (copy?.state === 'again') return write(copy.text, copy.count)
    setProgress(0)
    setCopy(undefined)
    job.run(prepare)
  }
  function choose(change: () => void) {
    setCopy(undefined)
    job.cancel()
    change()
  }
  const action = output === 'data' ? formatAction[format] : 'exCreatePdf'
  const finished = copy?.state === 'done'
  return (
    <Dialog title={t('exTitle', { area: area.title })} closeLabel={t('close')} close={close}>
      <div className="ex-dialog">
        <div className="ex-choices" inert={busy}>
          <fieldset className="ex-cards">
            <legend className="sr">{t('exOutput')}</legend>
            {outputs.map(({ value, title, note }) => (
              <div key={value} className="ex-card">
                <Sketch output={value} />
                <ChoiceCard
                  name="export-output"
                  title={t(title)}
                  description={t(note)}
                  checked={output === value}
                  change={() => choose(() => setOutput(value))}
                />
              </div>
            ))}
          </fieldset>
          {(scopes.picked || scopes.page) && (
            <Group title={t('exScope')}>
              <ScopeChoice
                scopes={scopes}
                value={scope}
                change={(value) => choose(() => setScope(value))}
                t={t}
                n={n}
              />
            </Group>
          )}
          {options}
          {output === 'data' ? (
            <Group title={t('exFormat')} note={t(formatNote[format])}>
              <Segments<Format>
                label={t('exFormat')}
                value={format}
                change={(value) => choose(() => setFormat(value))}
                options={[
                  { value: 'xlsx', label: 'Excel' },
                  { value: 'csv', label: 'CSV' },
                  ...(area.json ? [{ value: 'json' as const, label: 'JSON' }] : []),
                  { value: 'copy', label: t('exCopy') },
                ]}
              />
            </Group>
          ) : (
            <>
              {output === 'customer' && long && (
                <Group
                  title={t('exLimit')}
                  note={
                    limit === 'all' ? t('exEveryNote') : t('exLimitNote', { count: n(chosen.count) })
                  }
                >
                  <Segments<Limit>
                    label={t('exLimit')}
                    value={limit}
                    change={(value) => choose(() => setLimit(value))}
                    options={[
                      { value: '100', label: t('exFirst', { count: n(100) }) },
                      { value: '500', label: t('exFirst', { count: n(500) }) },
                      { value: 'all', label: t('exEvery') },
                    ]}
                  />
                </Group>
              )}
              <p className="sub">{t('exPrintNote')}</p>
            </>
          )}
        </div>
        {job.problem}
        <div className="ex-foot-row">
          <div className="ex-status" role="status">
            {busy ? (
              chosen.count > 0 &&
              progress > 0 && (
                <>
                  {t('exProgress', { done: n(progress), total: n(chosen.count) })}
                  <i>
                    <Share value={(progress / chosen.count) * 100} />
                  </i>
                </>
              )
            ) : copy?.state === 'done' ? (
              <strong>
                <Icon name="done" /> {t('exCopied', { count: copy.count })}
              </strong>
            ) : copy ? (
              t(copy.state === 'again' ? 'exCopyAgain' : 'exCopyFailed')
            ) : null}
          </div>
          <div className="actions end">
            <Button onClick={job.pending ? job.cancel : close}>
              {t(finished ? 'close' : 'cancel')}
            </Button>
            <Button
              variant="primary"
              icon={busy ? 'loading' : action === 'exCopy' ? 'copy' : 'download'}
              disabled={busy || !chosen.count}
              onClick={start}
            >
              {t(busy ? 'exWorking' : action)}
            </Button>
          </div>
        </div>
      </div>
      {printing && (
        <PrintDocument
          {...printing}
          name={name(t(printing.kind === 'customer' ? 'exFileCustomer' : 'exFileSummary'))}
          look={style ?? 2}
          domain={domain}
          locale={locale}
          t={t}
          done={close}
        />
      )}
    </Dialog>
  )
}

export function neutralBrand(organization: string): ReportBrand {
  const letters = organization.match(/[\p{L}\p{N}]+/gu)?.map((word) => word.slice(0, 1)) ?? []
  return {
    agency: organization,
    initials: (letters.join('') || 'CF').slice(0, 2).toUpperCase(),
    contact: null,
    footer: null,
    primary: '#1f4e5f',
    accent: '#e08a3c',
    font: 'modern',
    logoLight: null,
    logoDark: null,
  }
}

function Group({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <div className="ex-group">
      <span>{title}</span>
      {children}
      {note && <p className="sub">{note}</p>}
    </div>
  )
}
// Three fixed places. Without ticked rows the selection stays visible but off.
function ScopeChoice<R>({
  scopes,
  value,
  change,
  t,
  n,
}: {
  scopes: ExportScopes<R>
  value: ScopeKey
  change: (value: ScopeKey) => void
  t: Translate
  n: (value: number) => string
}) {
  const options = [
    ['picked', 'exPicked'],
    ['page', 'exPage'],
    ['all', 'exAll'],
  ] as const
  return (
    <div className="segment ex-scope" role="group" aria-label={t('exScope')}>
      {options.map(([key, label]) => {
        const { count = 0, most = false } = scopes[key] ?? {}
        // A list without pages has no such place at all.
        if (key === 'page' && !scopes.page) return null
        return (
          <Button
            key={key}
            variant="ghost"
            active={value === key}
            aria-pressed={value === key}
            disabled={!count}
            title={count || key !== 'picked' ? undefined : t('exPickedNone')}
            onClick={() => change(key)}
          >
            {t(label)}
            <b>{!count ? '–' : most ? t('exMost', { count: n(count) }) : n(count)}</b>
          </Button>
        )
      })}
    </div>
  )
}
// What each choice looks like, drawn and not a preview of the data.
function Sketch({ output }: { output: Output }) {
  return (
    <svg className={'ex-sketch ex-sketch-' + output} viewBox="0 0 120 92" aria-hidden="true">
      {output === 'customer' && (
        <>
          <g transform="translate(9 5)">
            <rect className="paper" width="70" height="99" x="26" y="8" />
            <path
              className="line"
              d="M34 21h30M34 29h54M34 37h54M34 45h54M34 53h54M34 61h54M34 69h54M34 77h54"
            />
          </g>
          <rect className="cover" width="70" height="99" x="15" y="9" />
          <path className="light" d="M23 20h12M23 45h42M23 53h30" />
          <path className="thin" d="M23 72h54" />
          <path className="light" d="M23 82h16" />
        </>
      )}
      {output === 'summary' && (
        <>
          <rect className="paper" width="78" height="99" x="21" y="9" />
          <rect className="cover" width="26" height="99" x="21" y="9" />
          <path className="light" d="M26 19h9M26 33h15M26 48h11M26 60h11" />
          <path className="line" d="M54 20h36M54 27h28M54 38h36M54 45h22" />
          <path className="bar" d="M57 82v-14M65 82v-22M73 82v-9M81 82v-16M89 82v-6" />
        </>
      )}
      {output === 'data' && (
        <>
          <rect className="paper" width="98" height="99" x="11" y="9" />
          <rect className="cover" width="98" height="12" x="11" y="9" />
          <path className="light" d="M16 15h18M50 15h10M71 15h10M92 15h10" />
          <path
            className="grid"
            d="M11 33h98M11 45h98M11 57h98M11 69h98M11 81h98M44 21v80M65 21v80M86 21v80"
          />
          <path
            className="line"
            d="M16 27h22M16 39h16M16 51h24M16 63h18M16 75h21M51 27h8M53 39h6M50 51h9M54 63h5M51 75h8M73 27h7M71 39h9M74 51h6M72 63h8M73 75h7M94 27h7M93 39h8M95 51h6M94 63h7M92 75h9"
          />
        </>
      )}
    </svg>
  )
}
