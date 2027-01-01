import { memo, useEffect, useState } from 'react'
import {
  Button,
  DataTable,
  EmptyState,
  Field,
  GhostChart,
  GhostGrid,
  GhostKpis,
  GhostList,
  HeadNote,
  Icon,
  PageHeader,
  Loading,
  Notice,
  Panel,
  Segments,
  ToolButton,
} from '@crawlfoundry/ui'
import {
  documentPage,
  ReportStatus,
  type DocumentInfo,
  type Report,
  type Stored,
} from '@crawlfoundry/contracts/documents'
import {
  defaultReportSettings,
  periodLabel,
  type ReleaseState,
  type ReportActivity,
} from '@crawlfoundry/contracts/shared-reports'
import { usePage } from './context.ts'
import { useMarketExport } from './market-export.tsx'
import { Pages, useDocument, useBrowse } from './documents.tsx'
import { useReportAnswers } from './report-answers.tsx'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { ReportPage } from './shared-reports-document.tsx'
import {
  PublicReportLinks,
  ReleasedPreview,
  ReportRelease,
  useRelease,
  type ShowRelease,
} from './shared-reports-manage.tsx'
import { JobScheduleBackrefButton } from './automation-job-backref.tsx'
import { AutomationHeadControl, AutomationToolView, useSchedulePlace } from './automation-tool.tsx'
import { ReportEditions, ScheduleButton } from './shared-reports-schedule.tsx'
import { deliveryApi } from './reports-api.ts'
import { SourceBoard } from './reports-board.tsx'
import { CreateReportModal, PlanButton, useReportDraft, useSourceStatus } from './reports-create.tsx'
import { BrandModal } from './reports-brand.tsx'
import { MeasurementCoverage } from './reports-measurement.tsx'
import { NewRecipients, ReportMenu } from './reports-more.tsx'
import { CreateReport, EditReport } from './reports-editor.tsx'
import { focusTitle } from './page-path.ts'
import { useReportsTrail } from './reports-trail.ts'

type Row = {
  id: DocumentInfo['id']
  title: string
  author: string | undefined
  theme: 'seo' | 'work'
  period: string
  layout: string
  draft: boolean
  released: boolean
}
type Activity = ReportActivity['items'][number]

function Status({ row, activity }: { row: Row; activity: Activity | undefined }) {
  const { t } = usePage()
  const opened = activity?.firstViewedAt ? (
    <span className="rs-opened" title={t('rsOpenedHint')}>
      <Icon name="eye" />
      {t('rsOpened')}
    </span>
  ) : null
  if (row.draft) return <span className="sub">{t('rpDraft')}</span>
  const failed = activity?.recipients.some((r) => r.state === 'failed')
  // Through Connect a report waits for an answer or for the news that it arrived.
  const open = activity?.recipients.find((r) => r.state === 'pending' && r.connect)?.connect
  if (open)
    return (
      <span className="rs-status">
        <span>
          <Icon name="clock" />
          {t(open.unclear ? 'rsUnclear' : open.consent === 'asked' ? 'rxListWaiting' : 'rsQueued')}
        </span>
        {opened}
      </span>
    )
  if (activity && (activity.sentAt || failed))
    return (
      <span className="rs-status">
        <span className={failed ? 'rs-failed' : 'rs-sent'}>
          <Icon name={failed ? 'warning' : 'mail'} />
          {t(
            failed
              ? 'rsFailed'
              : activity.recipients.some((r) => r.state === 'pending')
                ? 'rsQueued'
                : 'rsSent',
          )}
        </span>
        {opened}
      </span>
    )
  if (activity?.links)
    return (
      <span className="rs-status">
        <span>
          <Icon name="link" />
          {t('rsLinkOnly')}
        </span>
        {opened}
      </span>
    )
  return <span className="sub">{t(row.released ? 'rpIsShared' : 'rpReady')}</span>
}

function List({ rows, total, pending }: { rows: Row[]; total: number; pending: boolean }) {
  const { t, site, openSite, search, filterText, setFilterText, go, data } = usePage()
  const page = Math.min(search.page ?? 1, 5000)
  const status = ReportStatus.safeParse(search.filter).data ?? 'all'
  const filter = status === 'all' ? undefined : status
  const api = deliveryApi(data.identity.session, site)
  const ids = rows.map((r) => r.id)
  const answers = useReportAnswers(ids)
  const activity = useSiteQuery(
    ['report-activity', ids],
    (signal) => api.activity(ids, signal),
    ids.length > 0 && site.canStart,
  )
  const find = (id: string) => activity.data?.items.find((item) => item.id === id)
  const layoutLabel = { letter: 'rpLetter', ledger: 'rpLedger', cards: 'rpCards' } as const
  return (
    <Panel className="table-panel rs-list">
      <div className="toolbar">
        <Field
          label={t('rpSearch')}
          value={filterText}
          maxLength={200}
          change={(value) => {
            setFilterText(value)
            if (page !== 1) go('/berichte', { site: site.workspaceId, filter }, true)
          }}
        />
      </div>
      <DataTable
        caption={t('rpTitle')}
        rows={rows}
        identify={(r) => r.id}
        columns={[
          {
            id: 'name',
            title: t('rsReport'),
            mobile: true,
            display: (r) => (
              <span className="rs-name">
                <span className="rs-theme" aria-hidden="true">
                  <Icon name={r.theme === 'work' ? 'list' : 'chart'} />
                </span>
                <span className="rp-byline">
                  <Button
                    variant="link"
                    onClick={() => openSite(site, '/berichte', { entry: r.id, page, filter })}
                  >
                    <bdi>{r.title}</bdi>
                  </Button>
                  {r.author && (
                    <span className="sub">
                      {t('rpAuthor')} <bdi>{r.author}</bdi>
                    </span>
                  )}
                </span>
              </span>
            ),
          },
          {
            id: 'theme',
            title: t('rsTheme'),
            display: (r) => t(r.theme === 'work' ? 'rsThemeWork' : 'rsThemeSeo'),
          },
          { id: 'period', title: t('rpPeriod'), display: (r) => r.period },
          {
            id: 'layout',
            title: t('rpDesign'),
            display: (r) => t(layoutLabel[r.layout as keyof typeof layoutLabel] ?? 'rpLetter'),
          },
          {
            id: 'to',
            title: t('rsRecipients'),
            display: (r) => {
              const list = find(r.id)?.recipients ?? []
              return (
                <PlanButton report={r.id} draft={r.draft}>
                  {list.length ? (
                    <span className="rs-avatars" title={list.map((x) => x.address).join(', ')}>
                      {list.slice(0, 3).map((x) => (
                        <span key={x.address}>{x.address.slice(0, 2).toUpperCase()}</span>
                      ))}
                    </span>
                  ) : (
                    '–'
                  )}
                </PlanButton>
              )
            },
          },
          {
            id: 'state',
            title: t('rpStatus'),
            mobile: true,
            display: (r) => (
              <div className="rp-byline">
                <Status row={r} activity={find(r.id)} />
                {answers(r.id)}
              </div>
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
      <div className="feature-row split rp-foot">
        <span className="sub" aria-live="polite">
          {t('rsRange', {
            from: rows.length ? (page - 1) * documentPage + 1 : 0,
            to: rows.length ? (page - 1) * documentPage + rows.length : 0,
            count: total,
          })}
        </span>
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
      </div>
    </Panel>
  )
}

// No report yet: the first report as it would look from the stored data.
function FirstReport({ create }: { create: () => void }) {
  const { t, site, locale } = usePage()
  const [depth, setDepth] = useState<'changes' | 'full'>('full')
  const [layout, setLayout] = useState<'letter' | 'ledger' | 'cards'>('cards')
  const draft = useReportDraft({ ...defaultReportSettings(locale), depth, layout })
  if (draft.loading) return <Loading label={t('loading')} />
  // Without changes there is still a full report, so only that one decides.
  if (!draft.body && depth === 'full')
    return (
      <EmptyState
        state="connect"
        backdrop={
          <GhostGrid columns="1fr 2fr">
            <GhostList label={t('rsDepth')} rows={6} />
            <div>
              <GhostKpis labels={[t('msClicks'), t('msImpressions'), t('msVisitors')]} />
              <GhostChart label={t('rpTitle')} />
            </div>
          </GhostGrid>
        }
        title={t('rsNothingMeasured')}
        action={
          site.canStart ? (
            <Button variant="primary" icon="plus" onClick={create}>
              {t('rpCreate')}
            </Button>
          ) : undefined
        }
      />
    )
  return (
    <Panel className="rs-first">
      <div className="rs-first-side">
        <h2>{t('rsFirstTitle')}</h2>
        <Segments
          label={t('rsDepth')}
          value={depth}
          change={setDepth}
          options={[
            { value: 'changes', label: t('rsDepthChanges') },
            { value: 'full', label: t('rsDepthFull') },
          ]}
        />
        <Segments
          label={t('rpDesign')}
          value={layout}
          change={setLayout}
          options={[
            { value: 'letter', label: t('rpLetter') },
            { value: 'ledger', label: t('rpLedger') },
            { value: 'cards', label: t('rpCards') },
          ]}
        />
        <ol className="rs-first-chapters">
          {draft.body?.sections.map((section, i) => (
            <li key={i}>{section.heading}</li>
          ))}
        </ol>
        {site.canStart && (
          <Button variant="primary" icon="plus" onClick={create}>
            {t('rpCreate')}
          </Button>
        )}
      </div>
      <div className="rs-first-preview">
        {draft.body ? (
          <ReportPage
            domain={site.domain}
            locale={locale}
            title={draft.title}
            body={draft.body}
            preview
          />
        ) : (
          <Notice icon="chart" title={t('rsNoChanges')} />
        )}
      </div>
    </Panel>
  )
}

function hasMeasurements(modules: readonly string[] | undefined) {
  return modules?.includes('monitoring') || modules?.includes('googleSearch')
}

// The data board builds a full draft from every stored source. It lives in its own
// component, so opening a dialog on the page never rebuilds it.
const ReportSources = memo(function ReportSources() {
  const sources = useSourceStatus()
  return sources.length > 0 ? <SourceBoard states={sources} /> : null
})

function ReportsIndex() {
  const { t, site, openSite, locale, filterText, search } = usePage()
  const open = (entry: 'new' | 'messung') =>
    openSite(site, '/berichte', { entry, page: search.page, filter: search.filter, zeit: search.zeit })
  const [creating, setCreating] = useState(false)
  const [branding, setBranding] = useState(false)
  const planning = search.ansicht === 'automation'
  const place = useSchedulePlace(t('rpTitle'))
  const page = Math.min(search.page ?? 1, 5000)
  const filter = filterText
  const status = ReportStatus.safeParse(search.filter).data ?? 'all'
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
  // Before the first report its start stands first and the sources follow below.
  const narrowed = status !== 'all' || !!filter.trim() || page > 1
  const rows: Row[] = (valid && data ? data.items : []).map((row) => ({
    id: row.id,
    title: row.title,
    author: row.author,
    theme: row.theme ?? 'seo',
    released: !!row.releasedAt,
    period: row.period ? periodLabel(row.period, locale) : '–',
    layout: row.layout ?? 'letter',
    draft: !!row.draft,
  }))
  return (
    <div className="stack">
      <PageHeader
        {...place}
        tabs={{
          label: t('rpFilterStatus'),
          // The schedule is none of them.
          selected: planning ? ('' as ReportStatus) : status,
          items: [
            { id: 'all', label: t('rpFilterAll') },
            { id: 'ready', label: t('rpFilterReady') },
            { id: 'draft', label: t('rpFilterDraft') },
          ],
          change: (id) => openSite(site, '/berichte', { filter: id === 'all' ? undefined : id }),
        }}
        actions={
          <>
            <AutomationHeadControl tool="reports" />
            {hasMeasurements(site.modules) && (
              <ToolButton icon="activity" label={t('rpInspectData')} onClick={() => open('messung')} />
            )}
            {site.canStart && (
              <>
                <ToolButton icon="sliders" label={t('rsBranding')} onClick={() => setBranding(true)} />
                <ToolButton icon="edit" label={t('rpNewDraft')} onClick={() => open('new')} />
              </>
            )}
          </>
        }
        main={
          site.canStart && (
            // The empty state below carries the primary action.
            <Button
              variant={empty ? 'plain' : 'primary'}
              icon="plus"
              data-help="new-report"
              onClick={() => setCreating(true)}
            >
              {t('rpCreate')}
            </Button>
          )
        }
      />
      {planning ? (
        <AutomationToolView tool="reports" />
      ) : (
        <>
          <NewRecipients />
          {!empty && (query.data || query.isError || narrowed) && <ReportSources />}
          {query.isError ? (
            <ResultPanel query={query}>{() => null}</ResultPanel>
          ) : !valid ? (
            <Notice title={t('notAvailable')} />
          ) : empty ? (
            <FirstReport create={() => setCreating(true)} />
          ) : (
            <List rows={rows} total={data?.total ?? 0} pending={!data} />
          )}
          {empty && <ReportSources />}
        </>
      )}
      {creating && <CreateReportModal close={() => setCreating(false)} />}
      {branding && <BrandModal close={() => setBranding(false)} />}
    </div>
  )
}

function ReaderHead({ record, body, preview }: { record: Stored; body: Report; preview: ShowRelease }) {
  const { t, locale, site, openSite, search } = usePage()
  const trail = useReportsTrail()
  const output = useMarketExport(record.id + ':' + record.version)
  const draft = !!body.draft
  const released = !!useRelease(record).state.data?.releasedAt
  const answers = useReportAnswers([record.id])
  useEffect(() => {
    focusTitle()
  }, [])
  return (
    <PageHeader
      title={<span dir="auto">{record.title}</span>}
      trail={trail}
      filters={
        <span className="sub">
          <span>{t(draft ? 'rpDraft' : released ? 'rpReleased' : 'rpReady')}</span> ·{' '}
          {periodLabel(body.period, locale)}
        </span>
      }
      actions={
        <>
          {answers(record.id)}
          {!draft && <ReportRelease record={record} preview={preview} />}
          {site.canStart && (
            <ToolButton
              icon={draft ? 'edit' : 'copy'}
              label={t(draft ? 'rpEdit' : 'rpCopy')}
              onClick={() =>
                openSite(site, '/berichte', {
                  entry: record.id,
                  status: draft ? 'edit' : 'copy',
                  page: search.page,
                  filter: search.filter,
                })
              }
            />
          )}
          {!draft && <PublicReportLinks record={record} />}
          {!draft && <PlanButton report={record.id} />}
          <ScheduleButton record={record} />
          <ReportMenu record={record} draft={draft} removed={() => openSite(site, '/berichte')} />
          <HeadNote>{output.problem}</HeadNote>
        </>
      }
      main={
        <Button
          variant="primary"
          icon="print"
          disabled={output.pending}
          onClick={() =>
            output.run({
              checks: [{ kind: 'report', id: record.id, revision: record.version }],
              write: () => window.print(),
            })
          }
        >
          {t('rpPrintInternal')}
        </Button>
      }
    />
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
  const head = <PageHeader title={t('rsReport')} trail={useReportsTrail()} />
  return (
    <>
      <ResultPanel query={query} head={head}>
        {(record) => {
          if (record.body.kind !== 'report' || record.workspaceId !== site.workspaceId)
            return (
              <>
                {head}
                <Notice title={t('notAvailable')} />
              </>
            )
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
              <ReaderHead record={record} body={record.body} preview={preview} />
              <JobScheduleBackrefButton workspaceId={site.workspaceId} jobId={record.id} />
              <ReportEditions record={record} />
              <ReportPage
                inside
                domain={site.domain}
                locale={locale}
                title={record.title}
                body={record.body}
              />
            </div>
          )
        }}
      </ResultPanel>
    </>
  )
}

export function Reports() {
  const { search, site, t, generation } = usePage()
  const trail = useReportsTrail()
  if (search.entry === undefined) return <ReportsIndex />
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
      <PageHeader title={t('rpCreate')} trail={trail} />
      <Notice title={t('forbidden')} />
    </div>
  )
}
