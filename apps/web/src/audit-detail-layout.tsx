import type { ReactNode } from 'react'
import { Badge, Button, Icon, Panel, Tabs, type Tone } from '@crawlfoundry/ui'
import { usePage, type Search } from './context.ts'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import { coverageLabel } from './audit-source.ts'

type Trail = { name: string; to: Search; label?: string }
type Detail = NonNullable<Search['auditDetail']>

export function DetailHeading({
  parent,
  title,
  run,
  info,
  actions,
}: {
  parent: Trail
  title: ReactNode
  run?: AuditSummary | undefined
  info?: ReactNode
  actions?: ReactNode
}) {
  const { t, search, site, openSite } = usePage()
  const pinned = run && run.auditId !== site.latest?.auditId
  const scope = run && coverageLabel(run)
  return (
    <div className="page-heading audit-detail-heading">
      <div>
        <div className="audit-trail">
          <nav aria-label={t('auAuditTrail')}>
            <Button
              variant="link"
              className="audit-crumb-root"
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
          <h1 tabIndex={-1}>{title}</h1>
        </div>
        <div className="sub audit-tags">
          {info}
          {!run && search.auditExample !== undefined && (
            <span className="audit-sample-label">{t('auSample')}</span>
          )}
          {scope && (
            <Badge tone="amber" {...(scope === 'auInterrupted' ? { icon: 'close' as const } : {})}>
              {t(scope)}
            </Badge>
          )}
          {pinned && (
            <Button variant="link" onClick={() => openSite(site, '/audit')}>
              {t('auLatest')}
            </Button>
          )}
        </div>
      </div>
      {actions && <div className="actions">{actions}</div>}
    </div>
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
