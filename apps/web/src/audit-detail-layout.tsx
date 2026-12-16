import type { ReactNode } from 'react'
import { Badge, Button, Icon, PageHeader, Panel, Tabs, type Tone } from '@crawlfoundry/ui'
import { usePage, type Search } from './context.ts'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'

type Trail = { name: string; to: Search; label?: string }
type Detail = NonNullable<Search['auditDetail']>

// One row like the audit head: trail, title, actions. `hint` is the title's
// tooltip, `info` an optional second row of states of the shown object.
export function DetailHeading({
  parent,
  title,
  run,
  info,
  hint,
  actions,
}: {
  parent: Trail
  title: ReactNode
  run?: AuditSummary | undefined
  info?: ReactNode
  hint?: string | undefined
  actions?: ReactNode
}) {
  const { t, search, site, openSite } = usePage()
  const pinned = run && run.auditId !== site.latest?.auditId
  return (
    <>
      <PageHeader
        lead={
          <nav className="audit-crumbs" aria-label={t('auAuditTrail')}>
            <Button
              variant="link"
              aria-label={t('audit') + ' · ' + t('auAuditSummary')}
              onClick={() => openSite(site, '/audit', pinned ? { report: run.auditId } : {})}
            >
              {t('audit')}
            </Button>
            <Icon name="next" />
            <Button
              variant="link"
              aria-label={parent.label ? parent.name + ' · ' + parent.label : undefined}
              onClick={() => openSite(site, '/audit', parent.to)}
            >
              {parent.name}
            </Button>
            <Icon name="next" />
          </nav>
        }
        title={<span title={hint}>{title}</span>}
        actions={
          <>
            {!run && search.auditExample !== undefined && (
              <span className="audit-sample-label">{t('auSample')}</span>
            )}
            {pinned && (
              <Button variant="link" onClick={() => openSite(site, '/audit')}>
                {t('auLatest')}
              </Button>
            )}
            {actions}
          </>
        }
      />
      {info && <div className="sub audit-tags">{info}</div>}
    </>
  )
}

type Fact = [string, string | number | null | undefined, Detail?]
type UrlSummary = {
  parent: Trail
  path: string
  run?: AuditSummary
  back: Trail
  info?: ReactNode
  status: string
  tone: Tone
  note: ReactNode
  count: number
  metrics: Fact[]
  children: ReactNode
}
export function UrlScreen({
  path,
  parent,
  run,
  back,
  info,
  status,
  tone,
  note,
  count,
  metrics,
  children,
}: UrlSummary) {
  const { t, site, openSite, search, locale } = usePage()
  const detail = search.auditDetail ?? 'overview'
  const change = (id: Detail) =>
    openSite(site, '/audit', {
      ...search,
      report: run?.auditId,
      auditDetail: id === 'overview' ? undefined : id,
    })
  return (
    <>
      <DetailHeading
        title={<bdi>{path}</bdi>}
        parent={parent}
        run={run}
        info={info}
        actions={
          <Button icon="left" onClick={() => openSite(site, '/audit', back.to)}>
            {back.name}
          </Button>
        }
      />
      <Panel className="audit-url-summary">
        <div className="audit-verdict">
          <Badge tone={tone}>{status}</Badge>
          <span>{note}</span>
        </div>
        <dl>
          {metrics.map(([label, value, id]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>
                {id && id !== detail && value != null ? (
                  <Button
                    variant="link"
                    aria-label={label + ' · ' + String(value)}
                    onClick={() => change(id)}
                  >
                    {value}
                  </Button>
                ) : (
                  (value ?? '–')
                )}
              </dd>
            </div>
          ))}
        </dl>
      </Panel>
      <Tabs<Detail>
        label={t('auUrlTabs')}
        selected={detail}
        items={[
          { id: 'overview', label: t('overview') },
          { id: 'findings', label: t('findings'), count: count.toLocaleString(locale) },
          { id: 'content', label: t('auContent') },
          { id: 'links', label: t('auLinks') },
          { id: 'performance', label: t('auPerformance') },
          { id: 'structure', label: t('auStructured') },
          { id: 'history', label: t('auDetailHistory') },
        ]}
        change={change}
      />
      {children}
    </>
  )
}
