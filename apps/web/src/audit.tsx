import { VisitorCheck } from './visitor-check.tsx'
import { Start, Progress, useStartState } from './start.tsx'
import { LoadProblem } from './evidence.tsx'
import { AuditExplorer } from './urls.tsx'
import { Findings } from './findings.tsx'
import { useQuery } from '@tanstack/react-query'
import type { AuditSummary, Operation } from '@crawlfoundry/contracts/audit'
import { Rule } from '@crawlfoundry/contracts/evidence'
import { AuditId, OperationId, UrlId } from '@crawlfoundry/contracts/access'
import { Badge, Button, Heading, Loading, Metric, Notice, Panel, Tabs } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import { displayDate, elapsed, usePage } from './context.ts'
import { Status } from './dashboard.tsx'
import { useEffect, useRef, useState } from 'react'
import { useSiteQuery } from './feature-state.tsx'
import { AuditUnavailable } from './audit-state.tsx'
import { AuditOverview } from './audit-overview.tsx'
import { IssueIndex, SampleIssueDetails } from './audit-issues.tsx'
import { sampleIssues, sampleRows } from './audit-sample.ts'
import { auditTime } from './audit-runs.tsx'
import { SampleInventory, SampleStructure } from './audit-examples.tsx'
import { AuditHistory } from './audit-history.tsx'
import { AuditStatistics, StatisticsSample } from './audit-statistics.tsx'
import { AuditCompare } from './audit-compare.tsx'
import { AuditLinks } from './audit-links.tsx'
import { AuditPerformance, useAuditMonitoring } from './audit-performance.tsx'
import { AuditExport } from './audit-export.tsx'
import { AuditAlerts } from './audit-alerts.tsx'
import { AuditGoogleIndex } from './google-index.tsx'
import { auditSourceLabel, coverageLabel } from './audit-source.ts'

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
function AuditEvidence({ result }: { result: AuditSummary }) {
  const { t } = usePage()
  const [expanded, expand] = useState(false)
  return (
    <details className="panel audit-receipt" onToggle={(event) => expand(event.currentTarget.open)}>
      <summary>
        {t('auFocusIssues')} · {result.findingCount}
      </summary>
      {expanded && <AuditFindingList result={result} />}
    </details>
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
          <Button icon="next" onClick={() => openSite(site, '/audit')}>
            {t('goAudit')}
          </Button>
        ) : undefined
      }
    />
  )
}
export function Summary({ result, audit = false }: { result: AuditSummary; audit?: boolean }) {
  const { t, locale, site } = usePage()
  const stopped = coverageLabel(result) === 'auInterrupted'
  return (
    <div className="stack" aria-live="polite">
      {audit ? (
        <AuditOverview result={result} />
      ) : (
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
      )}
      {audit ? (
        <AuditEvidence key={result.auditId} result={result} />
      ) : (
        <AuditFindingList result={result} />
      )}
      <Panel
        className={audit ? 'audit-receipt-meta' : ''}
        title={audit ? null : t('results')}
        tools={
          !audit &&
          (stopped ? (
            <Badge icon="close" tone="amber">
              {t('auInterrupted')}
            </Badge>
          ) : (
            <Badge icon="done" tone="teal">
              {t('completed')}
            </Badge>
          ))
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
          {!audit && (
            <>
              <dt>{t('source')}</dt>
              <dd>
                {t(
                  auditSourceLabel(
                    result.source,
                    site.origin,
                    result.publicHttps,
                    result.renderFallback,
                  ),
                )}
              </dd>
              <dt>{t('checkedAt')}</dt>
              <dd>{displayDate(result.checkedAt, locale)}</dd>
            </>
          )}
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
function Example({ selected }: { selected: Section }) {
  const { search } = usePage()
  switch (selected) {
    case 'summary':
      return <AuditOverview />
    case 'findings':
      return search.auditExample === undefined ? (
        <IssueIndex />
      ) : (
        <SampleIssueDetails
          key={search.auditExample}
          issue={sampleIssues.find((item) => item.key === search.auditExample)}
        />
      )
    case 'urls':
      return <SampleInventory />
    case 'links':
      return <SampleInventory mode="links" />
    case 'daten':
      return <SampleStructure />
    case 'index':
      return null
    case 'history':
      return <AuditHistory sample />
    case 'statistik':
    case 'vergleich':
      return <StatisticsSample />
    case 'leistung':
      return search.auditExample !== undefined ? (
        <SampleInventory mode="performance" />
      ) : (
        <AuditPerformance source={null} sample />
      )
  }
}

function Report({ selected, result }: { selected: Section; result: AuditSummary }) {
  switch (selected) {
    case 'summary':
      return <Summary result={result} audit />
    case 'findings':
    case 'urls':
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
      return <AuditHistory sample={false} />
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
  const verification = useSiteQuery(
    ['source', 'googleSearch'],
    (signal) => client.source('googleSearch', signal),
    !!canInspect && selected === 'summary',
  )
  const monitorActive = selected === 'leistung' && site.modules?.includes('monitoring')
  const hasMonitor = monitorActive && !!monitor.data?.source
  const sample =
    !result &&
    !current &&
    !search.report &&
    requested.success &&
    !hasMonitor &&
    selected !== 'index' &&
    !search.url &&
    !search.rule &&
    !search.entry &&
    !search.cursor &&
    !search.position &&
    (!monitorActive || monitor.isSuccess)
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
      if (search.report || search.auditExample || selected !== 'summary') openSite(site, '/audit')
    }
  }, [start.busy, start.error, site, openSite, search.report, search.auditExample, selected])
  const change = (id: Section) =>
    openSite(site, '/audit', {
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
  const source = result
    ? t('auSourceDate', {
        source: t(
          auditSourceLabel(result.source, site.origin, result.publicHttps, result.renderFallback),
        ),
        date: displayDate(result.checkedAt, locale),
        count: result.pagesChecked,
      })
    : site.domain
  const scope = result && coverageLabel(result)
  const subtitle =
    selected === 'index' ? (
      t('giAuditSummary', { domain: site.domain })
    ) : sample ? (
      <>
        <span className="audit-sample-label">{t('auSample')}</span> · {t('auSampleDate')}{' '}
        {t('auSampleHelp', { site: site.domain })}
      </>
    ) : hasMonitor ? (
      t('auVitSub', { domain: site.domain })
    ) : (
      <>
        {source}
        {scope && ' · ' + t(scope)}{' '}
        {pinned && (
          <Button variant="link" onClick={() => openSite(site, '/audit')}>
            {t('auLatest')}
          </Button>
        )}
      </>
    )
  const content = () => {
    if (!requested.success) return <AuditUnavailable />
    if (pinned && stored.isError)
      return (
        <LoadProblem
          error={stored.error}
          retry={() => {
            stored.refetch().catch(() => undefined)
          }}
        />
      )
    if (pinned && !result) return <Loading label={t('loading')} />
    if (monitorActive && monitor.isError)
      return (
        <LoadProblem
          error={monitor.error}
          retry={() => {
            monitor.refetch().catch(() => undefined)
          }}
        />
      )
    if (monitorActive && !monitor.isSuccess) return <Loading label={t('loading')} />
    if (selected === 'index') return <AuditGoogleIndex />
    if (sample) return <Example selected={selected} />
    if (selected === 'leistung')
      return (
        <AuditPerformance
          run={result}
          source={monitor.data?.source ?? null}
          canRefresh={monitor.data?.canRefresh === true}
          sample={false}
        />
      )
    if (selected === 'history') return <AuditHistory sample={false} />
    if (result) return <Report selected={selected} result={result} />
    if (search.url || search.rule || search.report || search.entry || search.cursor || search.position)
      return <AuditUnavailable />
    return current ? null : (
      <Panel>
        <Notice
          icon="document"
          tone="teal"
          title={t('emptyIntro')}
          description={t(site.offline ? 'exportIntro' : 'emptyText')}
        />
      </Panel>
    )
  }
  const detail =
    requested.success &&
    !(pinned && stored.isError) &&
    (sample
      ? selected === 'findings'
        ? sampleIssues.some((issue) => issue.key === search.auditExample)
        : ['urls', 'leistung', 'links'].includes(selected) &&
          sampleRows.some((row) => row.id === search.auditExample)
      : result &&
        (selected === 'findings'
          ? Rule.safeParse(search.rule).success
          : (selected === 'urls' || selected === 'daten') && UrlId.safeParse(search.url).success))
  return (
    <div className="stack audit-screen">
      {!detail && (
        <>
          <Heading
            title={t('audit')}
            subtitle={subtitle}
            actions={
              <>
                {selected !== 'index' && (sample || result) && (
                  <AuditExport key={result?.auditId ?? 'sample'} result={result} />
                )}
                {selected === 'summary' && (
                  <>
                    <VisitorCheck state={monitor.data} />
                    <VisitorCheck state={verification.data} />
                  </>
                )}
                <Start state={start} />
              </>
            }
          />
          <Tabs
            label={t('audit')}
            selected={selected}
            items={[
              { id: 'summary', label: t('overview') },
              { id: 'findings', label: t('findings'), ...count(sample ? 23 : result?.findingCount) },
              { id: 'urls', label: t('auditPages'), ...count(sample ? 1284 : result?.pagesChecked) },
              { id: 'statistik', label: t('asTabStatistics') },
              { id: 'leistung', label: t('auPerformance') },
              { id: 'daten', label: t('auStructured') },
              { id: 'links', label: t('auLinks') },
              ...(canInspect ? [{ id: 'index' as const, label: t('giTitle') }] : []),
              { id: 'vergleich', label: t('asTabCompare') },
              { id: 'history', label: t('auCrawls') },
            ]}
            change={change}
          />
        </>
      )}
      {current && selected !== 'history' && !pinned && <Progress job={current} />}
      {!detail && !pinned && selected === 'summary' && <AuditAlerts key={site.workspaceId} />}
      {content()}
    </div>
  )
}
function Stored({ operation }: { operation: Operation }) {
  const { site, t, generation, client, locale, openSite } = usePage()
  const auditId = operation.auditId
  const result = useQuery({
    queryKey: ['result', generation, site.workspaceId, site.accessRevision, auditId],
    enabled: Boolean(auditId),
    queryFn: ({ signal }) => (auditId ? client.summary(auditId, signal) : null),
    retry: false,
    gcTime: 0,
  })
  if (!auditId) return <Progress job={operation} />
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
      <Panel
        title={t('auRunTitle')}
        tools={
          <Button
            variant="link"
            icon="right"
            onClick={() => openSite(site, '/audit', { report: auditId })}
          >
            {t('auOpenRunProfile')}
          </Button>
        }
      >
        <dl className="facts">
          <dt>{t('started')}</dt>
          <dd>{auditTime(operation.createdAt, locale)}</dd>
          <dt>{t('checkedAt')}</dt>
          <dd>{auditTime(result.data.checkedAt, locale)}</dd>
          <dt>{t('auTimeToCapture')}</dt>
          <dd>
            {elapsed(operation.createdAt, result.data.checkedAt, locale)} · {t('auRunTimeHint')}
          </dd>
        </dl>
      </Panel>
      <Summary result={result.data} />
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
    <div className="stack">
      <div>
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
      </div>
      <Heading
        title={t('run')}
        subtitle={site.displayName ? site.displayName + ' · ' + site.domain : site.domain}
        actions={operation.data ? <Status value={operation.data.status} /> : null}
      />
      {!target.success ? (
        <Notice title={t('notAvailable')} description={t('wrongTarget')} tone="amber" />
      ) : operation.isError ? (
        <LoadProblem
          error={operation.error}
          retry={() => {
            operation.refetch().catch(() => undefined)
          }}
        />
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
          <Panel>
            <dl className="facts">
              <dt>{t('operationId')}</dt>
              <dd>
                <code>{operation.data.operationId}</code>
              </dd>
              {!operation.data.auditId && (
                <>
                  <dt>{t('started')}</dt>
                  <dd>{displayDate(operation.data.createdAt, locale)}</dd>
                </>
              )}
            </dl>
          </Panel>
        </>
      )}
    </div>
  )
}
