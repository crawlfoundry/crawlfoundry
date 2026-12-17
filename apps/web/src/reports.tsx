import { useState } from 'react'
import {
  Badge,
  Button,
  DataTable,
  Field,
  PageHeader,
  Loading,
  Notice,
  Panel,
  Select,
} from '@crawlfoundry/ui'
import { documentPage, ReportStatus, type DocumentInfo } from '@crawlfoundry/contracts/documents'
import type { ReleaseState } from '@crawlfoundry/contracts/shared-reports'
import { displayDate, usePage } from './context.ts'
import { Pages, RemoveDocument, useDocument, useBrowse } from './documents.tsx'
import { ResultPanel } from './feature-state.tsx'
import { useOverviewData } from './overview-sources.ts'
import { ReportPage } from './shared-reports-document.tsx'
import {
  PublicReportLinks,
  ReleasedPreview,
  ReportRelease,
  type ShowRelease,
} from './shared-reports-manage.tsx'
import { JobScheduleBackrefButton } from './automation-job-backref.tsx'
import { AutomationHeadControl, AutomationToolView } from './automation-tool.tsx'
import { ReportEditions, ScheduleButton } from './shared-reports-schedule.tsx'
import { periodLabel } from './reports-data.ts'
import { examples, exampleReport, type Example } from './reports-examples.ts'
import { MeasurementCoverage } from './reports-measurement.tsx'
import { CreateReport, EditReport, ReportsBack } from './reports-editor.tsx'

type Row = {
  id: string
  title: string
  created: string
  author?: string | undefined
  period: string
  draft: boolean
  shared?: boolean
}
function List({
  rows,
  total,
  sample = false,
  pending = false,
  status = 'all',
}: {
  rows: Row[]
  total: number
  sample?: boolean
  pending?: boolean
  status?: ReportStatus
}) {
  const { t, site, openSite, search, filterText, setFilterText, go } = usePage()
  const page = Math.min(search.page ?? 1, 5000)
  const [more, setMore] = useState(false)
  const visible = more ? rows : rows.slice(0, 4)
  const filter = status === 'all' ? undefined : status
  const byName = rows.some((row) => row.author)
  return (
    <Panel className="table-panel rp-list rp-index">
      <div className="toolbar">
        <span className="rp-count">
          {t((filterText.trim() || filter) && !sample ? 'rpMatches' : 'rpAll', { count: total })}
        </span>
        {sample ? (
          <div className="feature-row sub">
            <span className="rp-none-own">{t('rpNoneOwn')}</span>
            <Badge icon="eye">{t('msExampleSite')}</Badge>
          </div>
        ) : (
          <div className="feature-row rp-filters">
            <Select<ReportStatus>
              label={t('rpFilterStatus')}
              value={status}
              options={[
                { value: 'all', label: t('rpFilterAll') },
                { value: 'draft', label: t('rpFilterDraft') },
                { value: 'ready', label: t('rpFilterReady') },
              ]}
              change={(value) => {
                setMore(false)
                openSite(site, '/berichte', { filter: value === 'all' ? undefined : value })
              }}
            />
            <Field
              label={t('rpSearch')}
              value={filterText}
              maxLength={200}
              change={(value) => {
                setMore(false)
                setFilterText(value)
                if (page !== 1) go('/berichte', { site: site.workspaceId, filter }, true)
              }}
            />
          </div>
        )}
      </div>
      <DataTable
        caption={t(sample ? 'rpExamples' : 'rpTitle')}
        rows={visible}
        identify={(r) => r.id}
        columns={[
          {
            id: 'name',
            title: t('rpName'),
            mobile: true,
            display: (r) => (
              <>
                <Button
                  variant="link"
                  onClick={() => openSite(site, '/berichte', { entry: r.id, page, filter })}
                >
                  <bdi>{r.title}</bdi>
                </Button>
                <span className="sub rp-mobile-meta">
                  {r.period} ·{' '}
                  {r.author && (
                    <>
                      <bdi>{r.author}</bdi> ·{' '}
                    </>
                  )}
                  {r.created}
                </span>
              </>
            ),
          },
          {
            id: 'created',
            title: t(sample ? 'rpAuthor' : byName ? 'rpByDate' : 'rpCreatedAt'),
            display: (r) =>
              r.author ? (
                <div className="rp-byline">
                  <bdi>{r.author}</bdi>
                  <span className="sub">{r.created}</span>
                </div>
              ) : (
                r.created
              ),
          },
          { id: 'period', title: t('rpPeriod'), mobile: true, display: (r) => r.period },
          {
            id: 'state',
            title: t('rpStatus'),
            numeric: true,
            mobile: true,
            display: (r) =>
              r.draft ? (
                <span className="sub">{t('rpDraft')}</span>
              ) : (
                <Badge tone="teal">{t(r.shared ? 'rpIsShared' : 'rpReady')}</Badge>
              ),
          },
        ]}
        empty={
          pending ? (
            <Loading label={t('loading')} />
          ) : (
            <Notice icon="search" title={t('docEmptyFilter')} />
          )
        }
      />
      {(rows.length > 0 || (!sample && page > 1 && !pending)) && (
        <div className="feature-row split rp-foot">
          <span className="sub" aria-live="polite">
            {t('rpShown', { shown: visible.length, count: total })}
          </span>
          {rows.length > 4 && (
            <Button variant="ghost" onClick={() => setMore(!more)} aria-expanded={more}>
              {t(more ? 'msLess' : 'rpMore')}
            </Button>
          )}
          {!sample && (
            <Pages
              page={page}
              total={total}
              limit={documentPage}
              change={(next) =>
                openSite(site, '/berichte', {
                  page: Math.min(next, Math.max(1, Math.ceil(total / documentPage))),
                  filter,
                })
              }
            />
          )}
        </div>
      )}
    </Panel>
  )
}

function EmptyReports({ example }: { example?: Example | undefined }) {
  const { t, locale, site } = usePage()
  const overview = useOverviewData()
  if (overview.loading) return <Loading label={t('loading')} />
  if (example)
    return (
      <div className="stack rp-reader">
        <div className="feature-row split rp-tools">
          <ReportsBack />
          {overview.sample && <Button onClick={() => window.print()}>{t('rpPrint')}</Button>}
        </div>
        {overview.sample ? (
          <ReportPage
            example
            title={t(example.title)}
            locale={locale}
            domain="alpenrad.de"
            body={exampleReport(example, locale)}
          />
        ) : (
          <Notice title={t('notAvailable')} />
        )}
      </div>
    )
  if (!overview.sample)
    return (
      <Panel className="rp-empty">
        <h2>{t('rpNone')}</h2>
        <p>{t(site.canStart ? 'rpEmpty' : 'readOnly')}</p>
        {site.canStart && (
          <div className="feature-row sub">
            <Badge>{t('rpAuditExample')}</Badge>
            {site.modules?.includes('monitoring') && <Badge>{t('rpTrafficExample')}</Badge>}
            {site.modules?.includes('googleSearch') && <Badge>{t('rpSearchExample')}</Badge>}
          </div>
        )}
      </Panel>
    )
  const rows = examples.map((item) => ({
    id: item.id,
    title: t(item.title),
    created: item.agent ? t('rpAgent') : 'Jana Kessler',
    period: t(item.period),
    draft: item.id === 'example-comparison',
  }))
  return <List rows={rows} total={rows.length} sample />
}

function hasMeasurements(modules: readonly string[] | undefined) {
  return modules?.includes('monitoring') || modules?.includes('googleSearch')
}
function ReportsIndex({ example }: { example?: Example | undefined }) {
  const { t, site, openSite, locale, filterText, search } = usePage()
  const page = example ? 1 : Math.min(search.page ?? 1, 5000)
  const filter = example ? '' : filterText
  const status = example ? 'all' : (ReportStatus.safeParse(search.filter).data ?? 'all')
  const query = useBrowse({
    kind: 'report',
    page,
    ...(filter.trim() ? { text: filter.trim() } : {}),
    reportStatus: status,
  })
  const data = query.isError ? undefined : query.data
  const valid =
    !data ||
    (data.workspaceId === site.workspaceId &&
      data.items.every((row) => row.kind === 'report' && row.workspaceId === site.workspaceId))
  const empty = valid && status === 'all' && !filter.trim() && page === 1 && data?.total === 0
  if (example)
    return (
      <ResultPanel query={query}>
        {() =>
          empty ? (
            <EmptyReports example={example} />
          ) : (
            <div className="stack">
              <ReportsBack />
              <Notice title={t('notAvailable')} />
            </div>
          )
        }
      </ResultPanel>
    )
  const rows = (valid && data ? data.items : []).map((row) => ({
    id: row.id,
    title: row.title,
    created: displayDate(row.createdAt, locale),
    author: row.author,
    shared: !!row.releasedAt,
    period: row.period ? periodLabel(row.period, locale) : '–',
    draft: !!row.draft,
  }))
  return (
    <div className="stack">
      <PageHeader
        title={t('rpTitle')}
        actions={
          <>
            {!example && <AutomationHeadControl tool="reports" />}
            {hasMeasurements(site.modules) && (
              <Button
                icon="activity"
                onClick={() =>
                  openSite(site, '/berichte', { entry: 'messung', page, filter: search.filter })
                }
              >
                {t('rpInspectData')}
              </Button>
            )}
            {site.canStart && (
              <Button
                variant="primary"
                icon="plus"
                onClick={() =>
                  openSite(site, '/berichte', { entry: 'new', page, filter: search.filter })
                }
              >
                {t('rpCreate')}
              </Button>
            )}
          </>
        }
      />
      {search.ansicht === 'automation' ? (
        <>
          <div>
            <Button
              variant="link"
              icon="left"
              onClick={() => openSite(site, '/berichte', { page, filter: search.filter })}
            >
              {t('back')} · {t('rpTitle')}
            </Button>
          </div>
          <AutomationToolView tool="reports" />
        </>
      ) : query.isError ? (
        <ResultPanel query={query}>{() => null}</ResultPanel>
      ) : !valid ? (
        <Notice title={t('notAvailable')} />
      ) : empty ? (
        <EmptyReports />
      ) : (
        <List rows={rows} status={status} total={data?.total ?? 0} pending={!data} />
      )}
    </div>
  )
}

function Actions({
  record,
  draft,
  preview,
}: {
  record: DocumentInfo
  draft: boolean
  preview: ShowRelease
}) {
  const { t, site, openSite, search } = usePage()
  return (
    <div className="actions">
      {site.canStart && (
        <Button
          icon={draft ? 'edit' : 'copy'}
          onClick={() =>
            openSite(site, '/berichte', {
              entry: record.id,
              status: draft ? 'edit' : 'copy',
              page: search.page,
              filter: search.filter,
            })
          }
        >
          {t(draft ? 'rpEdit' : 'rpCopy')}
        </Button>
      )}
      {!draft && <ReportRelease record={record} preview={preview} />}
      {!draft && <PublicReportLinks record={record} />}
      <ScheduleButton record={record} />
      <JobScheduleBackrefButton workspaceId={site.workspaceId} jobId={record.id} />
      <RemoveDocument record={record} done={() => openSite(site, '/berichte')} />
      <Button variant="primary" onClick={() => window.print()}>
        {t('rpPrintInternal')}
      </Button>
    </div>
  )
}

function Details({ entry }: { entry: string }) {
  const [release, preview] = useState<ReleaseState>()
  return release ? (
    <ReleasedPreview release={release} close={() => preview(undefined)} />
  ) : (
    <InternalReport entry={entry} preview={preview} />
  )
}

function InternalReport({ entry, preview }: { entry: string; preview: ShowRelease }) {
  const { site, t, locale, search } = usePage()
  const query = useDocument('report', entry)
  return (
    <>
      {(!query.data || query.isError) && <ReportsBack />}
      <ResultPanel query={query}>
        {(record) => {
          if (record.body.kind !== 'report' || record.workspaceId !== site.workspaceId)
            return <Notice title={t('notAvailable')} />
          if (
            site.canStart &&
            (search.status === 'copy' || (search.status === 'edit' && record.body.draft))
          )
            return (
              <EditReport
                key={record.id}
                record={record}
                body={record.body}
                copy={search.status === 'copy'}
              />
            )
          return (
            <div className="stack rp-reader">
              <div className="feature-row split rp-tools">
                <ReportsBack />
                <Actions record={record} draft={!!record.body.draft} preview={preview} />
              </div>
              <ReportEditions record={record} />
              <ReportPage domain={site.domain} locale={locale} title={record.title} body={record.body} />
            </div>
          )
        }}
      </ResultPanel>
    </>
  )
}

export function Reports() {
  const { search, site, t, generation } = usePage()
  const example = examples.find((r) => r.id === search.entry)
  if (search.entry === undefined || example) return <ReportsIndex example={example} />
  if (search.entry === 'messung')
    return hasMeasurements(site.modules) ? <MeasurementCoverage /> : <Notice title={t('notAvailable')} />
  if (search.entry !== 'new')
    return (
      <Details
        key={[generation, site.workspaceId, site.accessRevision, search.entry].join(':')}
        entry={search.entry}
      />
    )
  return site.canStart ? (
    <CreateReport key={[generation, site.workspaceId, site.accessRevision].join(':')} />
  ) : (
    <div className="stack">
      <div>
        <ReportsBack />
      </div>
      <PageHeader title={t('rpTitle')} />
      <Notice title={t('forbidden')} />
    </div>
  )
}
