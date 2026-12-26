import { Progress, useStartState } from './start.tsx'
import { AuditEmpty } from './audit-empty.tsx'
import { AuditActions, AuditStart } from './first-audit-crawl.tsx'
import { LoadProblem } from './evidence.tsx'
import { AuditExplorer } from './urls.tsx'
import { Findings } from './findings.tsx'
import { useQuery } from '@tanstack/react-query'
import type { AuditSummary, Operation } from '@crawlfoundry/contracts/audit'
import { Rule } from '@crawlfoundry/contracts/evidence'
import { AuditId, OperationId, UrlId } from '@crawlfoundry/contracts/access'
import { Badge, Button, Loading, Metric, Notice, PageHeader, Panel } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import { displayDate, usePage } from './context.ts'
import { Status } from './dashboard.tsx'
import { useEffect, useRef } from 'react'
import { useSiteQuery } from './feature-state.tsx'
import { AuditUnavailable } from './audit-state.tsx'
import { AuditOverview } from './audit-overview.tsx'
import { AuditHistory } from './audit-history.tsx'
import { AuditStatistics } from './audit-statistics.tsx'
import { AuditCompare } from './audit-compare.tsx'
import { AuditLinks } from './audit-links.tsx'
import { AuditPerformance, SpeedTools, useAuditMonitoring, useSpeedView } from './audit-performance.tsx'
import { AuditGoogleIndex } from './index-monitor.tsx'
import { CrawlLive, CrawlRun, LiveLine } from './audit-crawl.tsx'
import { RenderRun } from './audit-page-render.tsx'
import { DeviceRun, DeviceToggle } from './audit-devices.tsx'
import { auditSourceLabel, coverageLabel } from './audit-source.ts'
import { AutomationHeadControl } from './automation-tool.tsx'
import { crawlChargeText } from './audit-runs.tsx'

function AuditFindingList({ result }: { result: AuditSummary }) {
  const { t, site, openSite } = usePage()
  return result.pagesChecked <= 25 ? (
    <Findings key={result.auditId} result={result} />
  ) : (
    <Panel title={t('findings')}>
      <div className="actions">
        <Button
          icon="list"
          onClick={() => openSite(site, '/audit', { ansicht: 'findings', report: result.auditId })}
        >
          {t('allFindings')} · {result.findingCount}
        </Button>
        <Button
          icon="pages"
          onClick={() => openSite(site, '/audit', { ansicht: 'urls', report: result.auditId })}
        >
          {t('urlList')} · {result.pagesChecked}
        </Button>
      </div>
    </Panel>
  )
}
// A saved interim result after a worker stop. The next step is always a new,
// explicitly confirmed audit. Nothing here starts or resumes a crawl.
function InterruptedNotice({ result }: { result: AuditSummary }) {
  const { t, locale, site, path, openSite } = usePage()
  return (
    <Notice
      tone="amber"
      icon="close"
      title={t('auInterrupted')}
      description={
        <>
          <p>
            {t('auInterruptedNote', {
              date: displayDate(result.checkedAt, locale),
              count: result.pagesChecked,
            })}
          </p>
          <p>{t('auInterruptedNext')}</p>
        </>
      }
      action={
        path !== '/audit' && site.canStart ? (
          <Button icon="next" onClick={() => openSite(site, '/audit', { report: result.auditId })}>
            {t('goAudit')}
          </Button>
        ) : undefined
      }
    />
  )
}
export function Summary({ result }: { result: AuditSummary }) {
  const { t, locale, site } = usePage()
  const stopped = coverageLabel(result) === 'auInterrupted'
  return (
    <div className="stack" aria-live="polite">
      <div className="metrics">
        <Metric icon="pages" title={t('pages')} value={result.pagesChecked} />
        <Metric
          icon="error"
          title={t('errors')}
          tone="red"
          value={result.findingCount - result.warningCount}
        />
        <Metric icon="warning" title={t('warnings')} tone="amber" value={result.warningCount} />
      </div>
      <AuditFindingList result={result} />
      <Panel
        title={t('results')}
        tools={
          stopped ? (
            <Badge icon="close" tone="amber">
              {t('auInterrupted')}
            </Badge>
          ) : (
            <Badge icon="done" tone="teal">
              {t('completed')}
            </Badge>
          )
        }
      >
        {stopped ? (
          <InterruptedNotice result={result} />
        ) : (
          result.coverage === 'partial' && (
            <Notice
              tone="amber"
              icon="warning"
              title={t(result.renderFallback ? 'auFallback' : 'partial')}
              description={t(
                result.renderFallback
                  ? 'auFallbackNote'
                  : result.crawlLimits
                    ? 'faScopedNote'
                    : 'partialNote',
              )}
            />
          )
        )}
        <dl className="facts">
          <dt>{t('source')}</dt>
          <dd>
            {t(auditSourceLabel(result.source, site.origin, result.publicHttps, result.renderFallback))}
          </dd>
          <dt>{t('checkedAt')}</dt>
          <dd>{displayDate(result.checkedAt, locale)}</dd>
          <dt>{t('scope')}</dt>
          <dd>
            {t(coverageLabel(result) ?? 'full')} · {t('pageLimit')} {result.pageLimit}
          </dd>
          {result.crawlLimits && (
            <>
              <dt>{t('faScope')}</dt>
              <dd>
                {t('faScopeSummary', {
                  depth: result.crawlLimits.maxDepth ?? 0,
                  included: result.crawlLimits.included,
                  excluded: result.crawlLimits.excluded,
                })}
              </dd>
            </>
          )}
          <dt>{t('revision')}</dt>
          <dd>{result.revision}</dd>
          <dt>{t('resultId')}</dt>
          <dd>
            <code>{result.auditId}</code>
          </dd>
        </dl>
      </Panel>
    </div>
  )
}
// The audit overview shows only its figures. A stopped run keeps its next step.
function AuditSummaryView({ result }: { result: AuditSummary }) {
  return (
    <div className="stack" aria-live="polite">
      {coverageLabel(result) === 'auInterrupted' && <InterruptedNotice result={result} />}
      <AuditOverview result={result} />
      {result.render && <RenderRun summary={result.render} />}
      {result.device && <DeviceRun auditId={result.auditId} summary={result.device} />}
    </div>
  )
}
const sections = [
  'findings',
  'urls',
  'statistik',
  'leistung',
  'daten',
  'links',
  'index',
  'vergleich',
  'history',
] as const
type Section = (typeof sections)[number] | 'summary'
function Report({ selected, result }: { selected: Section; result: AuditSummary }) {
  switch (selected) {
    case 'summary':
      return <AuditSummaryView result={result} />
    case 'findings':
    case 'urls':
      return (
        <>
          {result.device && <DeviceRun auditId={result.auditId} summary={result.device} />}
          <AuditExplorer large={result.pagesChecked > 100} />
        </>
      )
    case 'daten':
      return <AuditExplorer large={result.pagesChecked > 100} />
    case 'links':
      return (
        <AuditLinks
          auditId={result.auditId}
          run={result}
          sampled={
            result.coverage === 'partial' || result.crawlLimits !== undefined || !!result.interrupted
          }
        />
      )
    case 'history':
      return <AuditHistory />
    case 'statistik':
      return <AuditStatistics result={result} />
    case 'vergleich':
      return <AuditCompare />
    case 'index':
    case 'leistung':
      return null
  }
}

export function AuditPage() {
  const { site, t, search, openSite, locale, client } = usePage()
  const start = useStartState()
  const current = site.operations[0]
  const canInspect =
    site.modules?.includes('googleSearch') && site.indicators?.search?.management?.permitted === true
  const selected =
    sections.find((id) => search.ansicht === id && (id !== 'index' || canInspect)) ?? 'summary'
  const requested = AuditId.optional().safeParse(search.report)
  const pinned = requested.data && requested.data !== site.latest?.auditId
  const stored = useSiteQuery(
    ['audit-summary', requested.data],
    async (signal) => {
      if (!requested.data) return null
      const value = await client.summary(requested.data, signal)
      if (value.auditId !== requested.data || value.workspaceId !== site.workspaceId)
        throw new RequestError('not_found')
      return value
    },
    !!pinned,
  )
  const result = pinned ? (stored.data ?? null) : site.latest
  const monitor = useAuditMonitoring(
    selected === 'leistung' || (selected === 'summary' && !!site.indicators?.traffic),
  )
  const monitorActive = selected === 'leistung' && site.modules?.includes('monitoring')
  const speed = useSpeedView(selected === 'leistung', {
    run: !!result,
    source: monitorActive ? monitor.data?.source : undefined,
  })
  const started = useRef<{ workspaceId: string; before: AuditId | undefined }>(undefined)
  useEffect(() => {
    if (start.busy && !started.current)
      started.current = { workspaceId: site.workspaceId, before: site.latest?.auditId }
    if (start.error) started.current = undefined
    if (
      started.current?.workspaceId === site.workspaceId &&
      site.latest &&
      site.latest.auditId !== started.current.before
    ) {
      started.current = undefined
      if (search.report || selected !== 'summary') openSite(site, '/audit')
    }
  }, [start.busy, start.error, site, openSite, search.report, selected])
  const change = (id: Section) =>
    openSite(site, '/audit', {
      // Only real visitors are known for all devices together.
      device: search.device === 'all' ? undefined : search.device,
      ansicht: id === 'summary' ? undefined : id,
      report:
        id === 'history' || id === 'index' || id === 'vergleich'
          ? undefined
          : pinned
            ? requested.data
            : id === 'summary'
              ? undefined
              : site.latest?.auditId,
    })
  const count = (value: number | undefined) =>
    value === undefined ? {} : { count: value.toLocaleString(locale) }
  // Never audited and nothing running: every tab shows the start in place.
  const never = !site.latest && !current && !pinned
  const content = () => {
    if (!requested.success) return <AuditUnavailable />
    if (selected === 'leistung' && !speed && !monitor.isError && !(pinned && stored.isError))
      return <Loading label={t('loading')} />
    if (never && selected !== 'index' && !(selected === 'leistung' && speed === 'real'))
      return <AuditEmpty tab={selected} action={<AuditStart state={start} />} />
    if (pinned && stored.isError) return <LoadProblem query={stored} />
    if (pinned && !result) return <Loading label={t('loading')} />
    if (monitorActive && monitor.isError) return <LoadProblem query={monitor} />
    if (monitorActive && !monitor.isSuccess) return <Loading label={t('loading')} />
    if (selected === 'index') return <AuditGoogleIndex />
    if (selected === 'leistung' && speed && (result || speed === 'real'))
      return (
        <AuditPerformance
          run={result}
          view={speed}
          source={monitor.data?.source ?? null}
          canRefresh={monitor.data?.canRefresh === true}
        />
      )
    if (selected === 'history') return <AuditHistory />
    if (result) return <Report selected={selected} result={result} />
    if (search.url || search.rule || search.report || search.entry || search.cursor || search.position)
      return <AuditUnavailable />
    return current ? null : <AuditEmpty tab={selected} action={<AuditStart state={start} />} />
  }
  const detail =
    requested.success &&
    !(pinned && stored.isError) &&
    result &&
    (selected === 'findings'
      ? Rule.safeParse(search.rule).success
      : (selected === 'urls' || selected === 'daten') && UrlId.safeParse(search.url).success)
  return (
    <div className="stack audit-screen">
      {!detail && (
        <PageHeader
          title={t('audit')}
          tabs={{
            label: t('audit'),
            selected,
            items: [
              { id: 'summary', label: t('overview') },
              { id: 'findings', label: t('findings'), ...count(result?.findingCount) },
              { id: 'urls', label: t('auditPages'), ...count(result?.pagesChecked) },
              { id: 'statistik', label: t('asTabStatistics') },
              { id: 'leistung', label: t('auPerformance') },
              { id: 'daten', label: t('auStructured') },
              { id: 'links', label: t('auLinks') },
              ...(canInspect ? [{ id: 'index' as const, label: t('giTitle') }] : []),
              { id: 'vergleich', label: t('asTabCompare') },
              { id: 'history', label: t('auCrawls') },
            ],
            change,
            more: t('more'),
          }}
          actions={
            <>
              {selected === 'leistung' ? (
                // Loading times have it in their own tool row, also for all devices together.
                // The head keeps its room, so nothing moves from tab to tab.
                <span className="audit-device-room" aria-hidden="true" inert>
                  <DeviceToggle />
                </span>
              ) : (
                <DeviceToggle />
              )}
              <AutomationHeadControl tool="audit" compactOnly />
              <AuditActions state={start} result={result} start={!never} />
            </>
          }
          status={current?.status === 'running' && <LiveLine job={current} />}
        />
      )}
      {current && selected !== 'history' && !pinned && current.status !== 'running' && (
        <Progress job={current} />
      )}
      {selected === 'leistung' && <SpeedTools view={speed} />}
      {content()}
    </div>
  )
}
function Stored({ operation }: { operation: Operation }) {
  const { site, t, generation, client } = usePage()
  const auditId = operation.auditId
  const result = useQuery({
    queryKey: ['result', generation, site.workspaceId, site.accessRevision, auditId],
    enabled: Boolean(auditId),
    queryFn: ({ signal }) => (auditId ? client.summary(auditId, signal) : null),
    retry: false,
    gcTime: 0,
  })
  if (!auditId)
    return operation.status === 'running' ? (
      <>
        {operation.cancelRequested && <Progress job={operation} />}
        <CrawlLive operationId={operation.operationId} job={operation} />
      </>
    ) : (
      <Progress job={operation} />
    )
  if (result.isError)
    return (
      <Notice
        title={t(errorLabel(result.error))}
        action={
          <Button
            onClick={() => {
              result.refetch().catch(() => undefined)
            }}
          >
            {t('retry')}
          </Button>
        }
      />
    )
  if (!result.data) return <Loading label={t('loading')} />
  if (result.data.auditId !== auditId || result.data.workspaceId !== site.workspaceId)
    return <AuditUnavailable />
  return (
    <>
      {coverageLabel(result.data) === 'auInterrupted' && <InterruptedNotice result={result.data} />}
      <CrawlRun operation={operation} result={result.data} />
    </>
  )
}
export function RunPage() {
  const { search, site, t, locale, generation, go, client, openSite } = usePage()
  const target = OperationId.safeParse(search.job)
  const operation = useQuery({
    queryKey: [
      'operation',
      generation,
      site.workspaceId,
      site.accessRevision,
      site.revision,
      search.job,
    ],
    enabled: target.success,
    queryFn: async ({ signal }) => {
      if (!target.success) return null
      const job = await client.operation(target.data, signal)
      if (job.workspaceId !== site.workspaceId || job.operationId !== target.data)
        throw new RequestError('proxy')
      return job
    },
    // A finished run raises the site revision. The same job keeps its last
    // state on screen until the finished one arrives, so the page never blanks.
    placeholderData: (previous, before) =>
      before?.queryKey[2] === site.workspaceId &&
      before.queryKey[3] === site.accessRevision &&
      before.queryKey[5] === search.job
        ? previous
        : undefined,
    retry: false,
    gcTime: 0,
  })
  const packageId = operation.data?.packageId
  const fromHistory = search.from === 'history'
  const back = () =>
    search.from === 'activity'
      ? go('/org/aktivitaet', { org: site.organizationId, filter: search.filter, status: search.status })
      : search.from === 'action'
        ? go('/action', {
            site: site.workspaceId,
            action: search.action,
            position: search.position,
            status: search.status,
          })
        : fromHistory
          ? go('/audit', { site: site.workspaceId, ansicht: 'history', position: search.position })
          : go(search.from === 'organization' ? '/organisation' : '/dashboard', {
              ...search,
              ansicht: 'jobs',
              job: undefined,
              site: undefined,
              from: undefined,
            })
  return (
    <div className="stack audit-screen">
      <PageHeader
        lead={
          <Button icon="left" variant="link" onClick={back}>
            {t(
              search.from === 'activity'
                ? 'orgActivity'
                : search.from === 'action'
                  ? 'acTitle'
                  : fromHistory
                    ? 'backHistory'
                    : 'backJobs',
            )}
          </Button>
        }
        title={
          operation.data ? t('run') + ' · ' + displayDate(operation.data.createdAt, locale) : t('run')
        }
        // Finished runs name their end in the figures; only open runs show a state here.
        context={
          operation.data && (
            <>
              {operation.data.status !== 'completed' && <Status value={operation.data.status} />}
              {operation.data.crawlCharge && (
                <span className="sub">{crawlChargeText(operation.data, t, locale)}</span>
              )}
            </>
          )
        }
      />
      {!target.success ? (
        <Notice title={t('notAvailable')} description={t('wrongTarget')} tone="amber" />
      ) : operation.isError ? (
        <LoadProblem query={operation} />
      ) : !operation.data ? (
        <Loading label={t('loading')} />
      ) : (
        <>
          {packageId && (
            <div>
              <Button
                icon="next"
                onClick={() => openSite(site, '/action', { ...search, task: packageId })}
              >
                {t(operation.data.auditId ? 'apCompare' : 'acOpenPackage')}
              </Button>
            </div>
          )}
          <Stored operation={operation.data} />
        </>
      )}
    </div>
  )
}
