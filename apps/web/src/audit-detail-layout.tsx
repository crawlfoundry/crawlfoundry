import type { ReactNode } from 'react'
import { PageHeader, ToolButton } from '@crawlfoundry/ui'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import { displayDate, usePage, type Search } from './context.ts'
import { useCrumb } from './page-path.ts'

// The head of one object of a crawl: the area and its list in the path, on the left the crawl.
// `hint` is the title's tooltip.
export function DetailHeading({
  parent,
  title,
  run,
  hint,
  actions,
  main,
}: {
  parent: { name: string; to: Search }
  title: ReactNode
  run?: AuditSummary | undefined
  hint?: string | undefined
  actions?: ReactNode
  // The next step of this object as the one main button.
  main?: ReactNode
}) {
  const { t, locale, site, openSite } = usePage()
  const crumb = useCrumb()
  const pinned = run && run.auditId !== site.latest?.auditId
  const own = { site: site.workspaceId }
  return (
    <PageHeader
      trail={[
        crumb(t('audit'), '/audit', pinned ? { ...own, report: run.auditId } : own),
        crumb(parent.name, '/audit', { ...own, ...parent.to }),
      ]}
      title={<span title={hint}>{title}</span>}
      filters={
        run && (
          <span className="sub">{t('auCrawlOf', { date: displayDate(run.checkedAt, locale) })}</span>
        )
      }
      main={main}
      actions={
        <>
          {pinned && (
            <ToolButton icon="history" label={t('auLatest')} onClick={() => openSite(site, '/audit')} />
          )}
          {actions}
        </>
      }
    />
  )
}
