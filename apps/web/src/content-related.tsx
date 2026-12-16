import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import type { PageInsight } from '@crawlfoundry/contracts/audit-insights'
import { Button, DataTable, Panel, Select } from '@crawlfoundry/ui'
import { useState } from 'react'
import { useInsights } from './audit-state.tsx'
import { useObservedPages } from './content-source.tsx'
import { displayDate, usePage } from './context.ts'

type Context = { page: PageInsight; summary: AuditSummary }

function Compare({ scope, prior }: { scope: Context; prior: AuditSummary }) {
  const { t, site, openSite } = usePage()
  const { page, summary } = scope
  const directory = useObservedPages(prior)
  if (!directory.pages) return directory.status
  const older = directory.pages.find((item) => item.path === page.path)
  if (!older) return <p className="feature-pad">{t('ctMissingBefore')}</p>
  const comparable = !!(older.facts && page.facts)
  const added = comparable ? page.issues.filter((rule) => !older.issues.includes(rule)) : []
  const resolved = comparable ? older.issues.filter((rule) => !page.issues.includes(rule)) : []
  const comparisons = [
    ['statusHttp', older.status, page.status],
    ['auWords', older.facts?.content?.words, page.facts?.content?.words],
    ['ctH2ToH6', older.facts?.content?.subheadings, page.facts?.content?.subheadings],
    ['auTitle', older.facts?.title, page.facts?.title],
    ['ctDescription', older.facts?.description, page.facts?.description],
    ['auIncoming', older.incoming, page.incoming],
    ['auOutgoing', older.outgoing, page.outgoing],
  ] as const
  return (
    <>
      <DataTable
        rows={[...comparisons]}
        caption={t('ctComparePages')}
        identify={(row) => row[0]}
        empty={null}
        columns={[
          { id: 'name', title: t('ctMeasurement'), mobile: true, display: (row) => t(row[0]) },
          { id: 'before', title: t('before'), mobile: true, display: (row) => row[1] ?? '–' },
          { id: 'after', title: t('ctThisRun'), mobile: true, display: (row) => row[2] ?? '–' },
        ]}
      />
      <div className="feature-pad stack compact">
        {comparable ? (
          <>
            <p>
              {t('ctNewFindings')} ·{' '}
              {added.length ? added.map((rule) => t(rule)).join(', ') : t('ctNone')}
            </p>
            <p>
              {t('ctResolved')} ·{' '}
              {resolved.length ? resolved.map((rule) => t(rule)).join(', ') : t('ctNone')}
            </p>
          </>
        ) : (
          <p>{t('ctNonComparable')}</p>
        )}
        <div className="actions">
          <Button
            onClick={() => openSite(site, '/content', { report: prior.auditId, url: older.urlId })}
          >
            {t('ctEarlier')}
          </Button>
          <Button
            icon="history"
            onClick={() =>
              openSite(site, '/audit', {
                ansicht: 'history',
                entry: prior.auditId,
                report: summary.auditId,
              })
            }
          >
            {t('auCompare')}
          </Button>
        </div>
      </div>
    </>
  )
}

export function History(scope: Context) {
  const { t, locale } = usePage()
  const { data, status } = useInsights(scope.summary.auditId, { part: 'overview' })
  const [selected, select] = useState<string>()
  if (!data) return status
  const prior = data.prior.filter(
    (run) =>
      run.workspaceId === scope.summary.workspaceId &&
      run.domain === scope.summary.domain &&
      run.source === scope.summary.source &&
      run.checkedAt < scope.summary.checkedAt,
  )
  const previous = prior.find((item) => item.auditId === selected) ?? prior[0]
  return (
    <Panel
      className="ct-compare"
      title={t('ctComparePages')}
      tools={
        previous && (
          <Select
            label={t('auBefore')}
            options={prior.map((item) => ({
              value: item.auditId,
              label: displayDate(item.checkedAt, locale),
            }))}
            change={select}
            value={previous.auditId}
          />
        )
      }
    >
      {previous && <Compare scope={scope} prior={previous} />}
      <footer className="ct-empty">{t(previous ? 'ctHistoryHint' : 'ctNoHistory')}</footer>
    </Panel>
  )
}
