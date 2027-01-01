import { SelectionGuide } from './audit-guide.tsx'
import { AuditExport } from './audit-export.tsx'
import { useQuery } from '@tanstack/react-query'
import { AuditId, UrlId } from '@crawlfoundry/contracts/access'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import { PriorityKind } from '@crawlfoundry/contracts/audit-insights'
import { Rule } from '@crawlfoundry/contracts/evidence'
import { Cursor } from '@crawlfoundry/contracts/reader'
import { Button, Loading, Notice, Panel, Select } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { keepRows } from './feature-state.tsx'
import { advice, useExpired, LoadProblem } from './evidence.tsx'
import { FindingCards } from './findings.tsx'
import { PageObservations } from './audit-page-detail.tsx'
import { Inventory, inventoryLens } from './audit-pages.tsx'
import { AffectedUrls } from './audit-affected.tsx'
import { RuleHistory, IssueFacts, IssueIndex, IssueExplanation, RuleHeading } from './audit-issues.tsx'
import { auditRule } from './audit-rule.ts'
import { FindingPage } from './audit-finding-page.tsx'
import { ruleSubject, TaskButton } from './audit-finding.tsx'

export function AuditExplorer({ result, large = false }: { result: AuditSummary; large?: boolean }) {
  const { search, site, t } = usePage()
  const run = AuditId.safeParse(search.report ?? site.latest?.auditId)
  if (!search.report && !site.latest)
    return (
      <Panel>
        <Notice title={t('emptyIntro')} description={t('emptyText')} />
      </Panel>
    )
  if (!run.success) return <Unavailable />
  const kind = search.ansicht === 'findings' && PriorityKind.safeParse(search.rule).data
  if (kind) return <FindingPage result={result} kind={kind} />
  if (search.ansicht === 'findings') return <IssueList auditId={run.data} />
  if (search.url === undefined) {
    if (search.ansicht === 'urls' && search.rule !== undefined)
      return <IssueList auditId={run.data} affected />
    const structured = search.ansicht === 'daten'
    return (
      <Inventory
        auditId={run.data}
        lens={structured ? 'structure' : inventoryLens(search.auditLens ?? (large ? 'issues' : 'index'))}
        structured={structured}
      />
    )
  }
  const page = UrlId.safeParse(search.url)
  return page.success ? <PageEvidence auditId={run.data} urlId={page.data} /> : <Unavailable />
}
function Unavailable() {
  const { t } = usePage()
  return <Notice title={t('notAvailable')} description={t('wrongTarget')} tone="amber" />
}
function Expired() {
  return <LoadProblem error={new RequestError('detail_expired')} />
}

function PageEvidence({ auditId, urlId }: { auditId: AuditId; urlId: UrlId }) {
  const { t, site, generation, client } = usePage()
  const query = useQuery({
    queryKey: ['url', generation, site.workspaceId, site.accessRevision, auditId, urlId],
    queryFn: ({ signal }) => client.url(auditId, urlId, signal),
    gcTime: 0,
    retry: false,
  })
  const expired = useExpired(query.data?.run.expiresAt ?? Infinity)
  if (expired) return <Expired />
  if (query.isError) return <LoadProblem query={query} />
  if (!query.data) return <Loading label={t('loading')} />
  return <PageObservations page={query.data.page} run={query.data.run} />
}

function IssueList({ auditId, affected = false }: { auditId: AuditId; affected?: boolean }) {
  const { client, search, generation, site, t, openSite } = usePage()
  const { rule, cursor } = search
  const checked = Rule.optional().safeParse(rule)
  const filter = {
    ...(checked.success && checked.data ? { rule: checked.data } : {}),
    limit: '20',
    ...(cursor ? { cursor } : {}),
  }
  const valid = checked.success && Cursor.optional().safeParse(cursor).success
  const queryKey = ['findings', generation, site.workspaceId, site.accessRevision, auditId, filter]
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => client.findings(auditId, filter, signal),
    placeholderData: keepRows(queryKey),
    gcTime: 0,
    retry: false,
    enabled: valid && (!!rule || !!cursor),
  })
  const expired = useExpired(query.data?.run.expiresAt ?? Infinity)
  const update = (rule?: string, cursor?: string) =>
    openSite(site, '/audit', { ansicht: 'findings', rule, cursor, report: auditId })
  const result = query.data
  if (!valid) return <Unavailable />
  if (expired) return <Expired />
  if (checked.data && result && !query.isError) {
    const waits = query.isPlaceholderData
    if (affected) return <AffectedUrls result={result} rule={checked.data} waits={waits} />
    const row = auditRule(checked.data, result.total)
    return (
      <>
        <RuleHeading
          run={result.run.summary}
          rule={checked.data}
          row={row}
          actions={<AuditExport key={checked.data} result={result.run.summary} />}
          main={
            !waits &&
            result.total > 0 && (
              <TaskButton
                report={auditId}
                draft={{
                  subject: ruleSubject(checked.data),
                  ...(result.total === 1 &&
                    result.findings.length === 1 &&
                    result.findings[0]!.affectedPages === 1 && {
                      finding: { rule: checked.data, urlId: result.findings[0]!.observation.urlId },
                    }),
                  goal: t(checked.data),
                  rationale: [t(row.why), t(advice(checked.data))].join('\n'),
                  measuredAt: result.run.summary.checkedAt,
                  pages: result.findings.map((item) => item.observation),
                }}
              />
            )
          }
          facts={(ranked, comparison) => (
            <div className="af-page audit-rule">
              <div className="af-column">
                <AffectedUrls result={result} rule={checked.data!} waits={waits} embedded />
                <RuleHistory report={auditId} rule={checked.data!} />
              </div>
              <IssueExplanation
                row={row}
                facts={<IssueFacts row={ranked} comparison={comparison} />}
                guide={<SelectionGuide rows={result.findings.map((item) => item.observation)} />}
              />
            </div>
          )}
        />
      </>
    )
  }
  return (
    <>
      {/* The finding index carries the rule choice in its own filter row. */}
      {(rule || cursor) && (
        <div className="actions">
          <Select
            label={t('selectRule')}
            value={rule ?? ''}
            options={[
              { value: '', label: t('allRules') },
              ...Rule.options.map((value) => ({ value, label: t(value) })),
            ]}
            change={(value) => update(value || undefined)}
          />
          {cursor && <Button onClick={() => update(rule)}>{t('firstPage')}</Button>}
        </div>
      )}
      {!rule && !cursor ? (
        <IssueIndex report={auditId} />
      ) : query.isError ? (
        <LoadProblem query={query} />
      ) : !result ? (
        <Loading label={t('loading')} />
      ) : (
        <FindingCards
          key={cursor ?? rule ?? ''}
          auditId={auditId}
          total={result.total}
          version={result.run.ruleVersion}
          inspect={(url) =>
            openSite(site, '/audit', { ansicht: 'urls', report: auditId, rule, url, cursor })
          }
          issues={result.findings.map((item) => item.observation)}
        >
          {result.nextCursor && (
            <Button
              disabled={query.isPlaceholderData}
              onClick={() => update(rule, result.nextCursor ?? undefined)}
            >
              {t('next')}
            </Button>
          )}
        </FindingCards>
      )}
    </>
  )
}
