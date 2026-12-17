import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { AuditId } from '@crawlfoundry/contracts/access'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import { ruleLevel, ruleVersion, type Finding, type Rule } from '@crawlfoundry/contracts/evidence'
import { Badge, Button, DataTable, Loading, Notice, Panel } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { Measurement, advice, useCommand, useExpired, LoadProblem } from './evidence.tsx'

export function Findings({ result }: { result: AuditSummary }) {
  const { t, site, openSite, generation, client } = usePage()
  const { auditId } = result
  const query = useQuery({
    queryKey: ['details', generation, site.workspaceId, site.accessRevision, site.revision, auditId],
    queryFn: ({ signal }) => client.details(auditId, signal),
    gcTime: 0,
  })
  const expired = useExpired(query.data?.expiresAt ?? Infinity)
  if (query.isError || expired)
    return (
      <LoadProblem
        error={expired ? new RequestError('detail_expired') : query.error}
        retry={() => {
          query.refetch().catch(() => undefined)
        }}
      />
    )
  if (!query.data) return <Loading label={t('loading')} />
  const pages = query.data.pages
  const issues = pages
    .flatMap((page) => page.findings)
    .sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1))
  return (
    <FindingCards issues={issues} auditId={auditId} version={query.data.ruleVersion}>
      <div className="toolbar">
        <Button
          variant="link"
          icon="pages"
          onClick={() => openSite(site, '/audit', { ansicht: 'urls', report: auditId })}
        >
          {t('urlList')} · {pages.length}
        </Button>
      </div>
      <details className="page-list">
        <summary>
          {t('pages')} · {pages.length}
        </summary>
        <DataTable
          caption={t('pages')}
          identify={(row) => row.urlId}
          rows={pages}
          empty={null}
          columns={[
            {
              id: 'path',
              title: t('pagePath'),
              mobile: true,
              sort: (row) => row.path,
              display: (row) => (
                <Button
                  variant="link"
                  onClick={() =>
                    openSite(site, '/audit', { ansicht: 'urls', report: auditId, url: row.urlId })
                  }
                >
                  <bdi>{row.path}</bdi>
                </Button>
              ),
            },
            {
              id: 'status',
              title: t('httpShort'),
              mobile: true,
              numeric: true,
              sort: (row) => row.status ?? -1,
              display: (row) => row.status ?? t('notMeasured'),
            },
            {
              id: 'findings',
              title: t('findings'),
              numeric: true,
              mobile: true,
              sort: (row) => row.findings.length,
              display: (row) => row.findings.length,
            },
            {
              id: 'in',
              title: t('incoming'),
              numeric: true,
              sort: (row) => row.incoming,
              display: (row) => row.incoming,
            },
            {
              id: 'out',
              title: t('outgoing'),
              numeric: true,
              sort: (row) => row.outgoing,
              display: (row) => row.outgoing,
            },
          ]}
        />
      </details>
    </FindingCards>
  )
}

export function useFindingActions(auditId: AuditId, enabled: boolean, version: number | null) {
  const { t, site, openSite, generation, client } = usePage()
  const create = useCommand()
  const tasks = useQuery({
    queryKey: ['packages', generation, site.workspaceId, site.accessRevision, site.revision, undefined],
    queryFn: async ({ signal }) => (await client.packages(signal)).packages,
    enabled,
    gcTime: 0,
    retry: false,
  })
  const save = (value: Finding) =>
    create.run(
      () => client.createPackage({ auditId, urlId: value.urlId, rule: value.rule }),
      (task) => openSite(site, '/action', { task: task.packageId }),
    )
  const error = (
    <>
      {create.error !== undefined && (
        <LoadProblem error={create.error} {...(create.retryable ? { retry: create.retry } : {})} />
      )}
      {tasks.isError && (
        <LoadProblem
          error={tasks.error}
          retry={() => {
            tasks.refetch().catch(() => undefined)
          }}
        />
      )}
    </>
  )
  const action = (item: Finding, compact = false) => {
    const linked = tasks.data?.find(
      ({ before, kind }) =>
        kind !== 'search' &&
        before.state === 'retained' &&
        before.auditId === auditId &&
        before.snapshot?.urlId === item.urlId &&
        before.snapshot.rule === item.rule,
    )
    if (!linked && !site.canStart) return null
    // Mirrors data.baseline_supported. Version 3 rules are unchanged in version 4.
    if (
      !linked &&
      version !== ruleVersion &&
      version !== 3 &&
      (version !== 2 || item.rule === 'noindex' || item.rule === 'jsonld_malformed')
    )
      return (
        <Button variant="link" onClick={() => openSite(site, '/audit')}>
          {t('auNewBaseline')}
        </Button>
      )
    const text = t(linked ? 'openPackage' : 'createTask')
    return (
      <Button
        icon="list"
        aria-label={text + ' · ' + t(item.rule) + ' · ' + item.path}
        title={text}
        disabled={!linked && (create.busy || tasks.isPending || tasks.isError)}
        onClick={() => (linked ? openSite(site, '/action', { task: linked.packageId }) : save(item))}
      >
        {compact ? <span className="sr">{text}</span> : text}
      </Button>
    )
  }
  return { error, action }
}

export function FindingCards({
  auditId,
  version,
  issues,
  children,
  total = issues.length,
  inspect,
}: {
  auditId: AuditId
  issues: Finding[]
  version: number | null
  children?: ReactNode
  total?: number
  inspect?: (url: Finding['urlId']) => void
}) {
  const { t, site } = usePage()
  const [shown, setShown] = useState(5)
  const { error, action } = useFindingActions(auditId, issues.length > 0, version)
  return (
    <>
      {error}
      <Panel
        title={t('findings') + ' · ' + total}
        tools={site.canStart ? null : <Badge icon="shield">{t('readOnly')}</Badge>}
      >
        {issues.slice(0, shown).map((item) => {
          return (
            <article className="finding" key={item.urlId + item.rule}>
              <div className="stack compact">
                <div className="actions">
                  <LevelBadge rule={item.rule} />
                  <h3>{t(item.rule)}</h3>
                  {inspect && (
                    <Button
                      variant="link"
                      aria-label={t('inspectPage') + ' · ' + item.path}
                      onClick={() => inspect(item.urlId)}
                    >
                      {t('inspectPage')}
                    </Button>
                  )}
                </div>
                <Measurement value={item} />
                <p className="sub">{t(advice(item.rule))}</p>
              </div>
              {action(item)}
            </article>
          )
        })}
        {!issues.length && <Notice tone="teal" icon="done" title={t('noIssues')} />}
        {issues.length > 0 && site.canStart && <p className="retention sub">{t('retainNote')}</p>}
        {shown < issues.length && (
          <div className="toolbar">
            <Button icon="expand" onClick={() => setShown(shown + 10)}>
              {t('more')} · {issues.length - shown}
            </Button>
          </div>
        )}
        {children}
      </Panel>
    </>
  )
}

// Errors, warnings and notices. Notices are stored as warnings (ruleLevel) and
// carry a quiet blue dot instead of the warning sign.
const badges = {
  error: { tone: 'red', label: 'issueError', icon: 'error' },
  warning: { tone: 'amber', label: 'issueWarning', icon: 'warning' },
  info: { tone: 'blue', label: 'auHint', icon: undefined },
} as const
export function LevelBadge({ rule }: { rule: Rule }) {
  const { t } = usePage()
  const badge = badges[ruleLevel(rule)]
  return (
    <Badge tone={badge.tone} {...(badge.icon && { icon: badge.icon })}>
      {t(badge.label)}
    </Badge>
  )
}
export const levelTone = (rule: Rule) => badges[ruleLevel(rule)].tone
