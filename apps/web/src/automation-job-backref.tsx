import { useEffect, useState } from 'react'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import type { OrderOrigin } from '@crawlfoundry/contracts/orders'
import { Button, Icon } from '@crawlfoundry/ui'
import { automationApi, useJobBackref } from './automation-api.ts'
import { RunChain } from './automation-helpers.tsx'
import { displayDate, usePage } from './context.ts'

// The tool page that shows the schedules of a tool.
const routes = {
  tracking: '/rankings',
  reports: '/berichte',
  links: '/backlinks',
  visibility: '/ki/tracking',
} as const
export const toolRoute = (tool: string | undefined) =>
  routes[tool as keyof typeof routes] ?? ('/audit' as const)
// The index watch shows its one schedule beside its results.
export const toolView = (tool: string | undefined) => ({
  ansicht: tool === 'index' ? ('index' as const) : ('automation' as const),
})

// Where a person sees what a schedule that only watches has reported.
export function watchTarget(detail: Record<string, unknown> | null) {
  switch (detail?.metric) {
    case 'clicks_drop':
      return { route: '/uebersicht' as const, view: { tab: 'google' as const } }
    case 'visits_drop':
      return { route: '/uebersicht' as const, view: { tab: 'besucher' as const } }
    case 'measurement_stopped':
      return {
        route: '/uebersicht' as const,
        view: { tab: detail.source === 'visits' ? ('besucher' as const) : ('google' as const) },
      }
    case 'local_found_drop':
    case 'local_top3_drop':
      return { route: '/gebiet' as const, view: {} }
    case 'tasks_waiting':
      return { route: '/action' as const, view: {} }
    default:
      return undefined
  }
}

export function JobScheduleBackrefButton({
  workspaceId,
  jobId,
  onOpenSchedule,
}: {
  workspaceId: WorkspaceId
  jobId: string
  onOpenSchedule?: () => void
}) {
  const { locale, t, data, openSite } = usePage()
  const query = useJobBackref(workspaceId, jobId)
  const backref = query.data?.backref

  if (!backref) return null

  const targetSite = data.sites.find((s) => s.workspaceId === workspaceId)
  const handleOpen = () => {
    if (onOpenSchedule) {
      onOpenSchedule()
      return
    }
    if (targetSite) {
      openSite(targetSite, toolRoute(backref.toolKind), toolView(backref.toolKind))
    }
  }

  return (
    <Button variant="row" className="auto-backref" onClick={handleOpen} title={t('autoOpenSchedule')}>
      <Icon name="clock" />
      <span className="auto-backref-text">
        <strong className="auto-backref-title">{backref.scheduleName}</strong>
        <span className="sub auto-backref-sub">
          {t('autoTermCounter', {
            current: backref.runNumber,
            total: backref.totalScheduledRuns,
          })}
          {backref.nextRunAt
            ? ` · ${t('autoNextShort', { date: displayDate(backref.nextRunAt, locale) })}`
            : ''}
          {backref.requestedByName
            ? ` · ${t('autoRequestedBy', { name: backref.requestedByName })}`
            : ''}
        </span>
      </span>
      {backref.recentRuns.length > 0 && <RunChain runs={backref.recentRuns} locale={locale} />}
    </Button>
  )
}

export type ScheduleLinkMap = Map<string, { scheduleId: string; scheduleName: string; toolKind: string }>

export function useBatchJobLinks(
  jobs: Array<{ workspaceId: WorkspaceId; jobId: string }>,
): ScheduleLinkMap {
  const { data } = usePage()
  const [links, setLinks] = useState<ScheduleLinkMap>(new Map())
  const key = jobs
    .map((j) => `${j.workspaceId}:${j.jobId}`)
    .sort()
    .join(',')

  useEffect(() => {
    if (!data.identity.session || jobs.length === 0) {
      setLinks(new Map())
      return
    }
    const grouped = new Map<WorkspaceId, string[]>()
    for (const j of jobs) {
      const arr = grouped.get(j.workspaceId) ?? []
      arr.push(j.jobId)
      grouped.set(j.workspaceId, arr)
    }
    let active = true
    Promise.all(
      [...grouped.entries()].map(([ws, ids]) =>
        automationApi
          .jobLinks(data.identity.session, ws, ids.slice(0, 100))
          .catch(() => ({ items: [] })),
      ),
    )
      .then((results) => {
        if (!active) return
        const next = new Map<string, { scheduleId: string; scheduleName: string; toolKind: string }>()
        for (const res of results) {
          for (const item of res.items) {
            next.set(item.jobId, {
              scheduleId: item.scheduleId,
              scheduleName: item.scheduleName,
              toolKind: item.toolKind,
            })
          }
        }
        setLinks(next)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [data.identity.session, key])

  return links
}

export function JobScheduleCell({
  origin,
  link,
  site,
}: {
  origin: OrderOrigin
  link?: { scheduleId: string; scheduleName: string; toolKind: string }
  site?: WorkspaceOverview
}) {
  const { t, openSite } = usePage()
  if (origin !== 'schedule' && !link) {
    return <span className="sub">{t(origin === 'automatic' ? 'odAutomatic' : 'autoManual')}</span>
  }
  const label = link?.scheduleName ?? t('odSchedule')
  if (!site) return <span>{label}</span>
  return (
    <Button
      variant="link"
      icon="clock"
      onClick={() => openSite(site, toolRoute(link?.toolKind), toolView(link?.toolKind))}
    >
      {label}
    </Button>
  )
}
