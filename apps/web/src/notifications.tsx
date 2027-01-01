import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { NotificationItem } from '@crawlfoundry/contracts/automation'
import type { AccessNotice, ReportNotice, SpendingNotice } from '@crawlfoundry/contracts/access-requests'
import { Button, Icon } from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { accessNoticeApi } from './access-request-api.ts'
import { useAccessNotices } from './access-request.ts'
import { notificationText } from './automation-alert-text.ts'
import { automationApi, siteAccess, useOrganizationNotifications } from './automation-api.ts'
import { toolRoute, toolView, watchTarget } from './automation-job-backref.tsx'
import { displayDate, useSessionPage } from './context.ts'
import { useStudyNotices } from './competitor-study-notices.ts'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'

const events = {
  finished: 'autoEventFinished',
  failed: 'autoEventFailed',
  threshold_reached: 'autoEventThreshold',
  budget_low: 'autoEventBudgetLow',
} as const satisfies Record<NotificationItem['event'], Label>
const shown = 12
const levels = { customer: 'tmCustomer', read: 'tmRead', edit: 'tmEdit', manage: 'tmManage' } as const
const notices = { asked: 'ntAsked', approved: 'ntApproved', declined: 'ntDeclined' } as const
const allowed = {
  asked: ['ntSpendAsked', 'ntSpendAskedAll'],
  approved: ['ntSpendApproved', 'ntSpendApprovedAll'],
  declined: ['ntDeclined', 'ntDeclined'],
} as const
type Entry = {
  id: string
  at: number
  unread: boolean
  title: string
  hint: string
  detail: string
  href: string
  open: () => void
  mark: () => Promise<void>
}

// The bell of the top bar: every notification of the schedules the member may
// see, across organizations and websites, and access requests to answer or
// answered. A row leads to the results or schedules of its tool, or to the team.
export function NotificationBell() {
  const { t, data, locale, go, href, openSite } = useSessionPage()
  const [open, setOpen] = useState(false)
  const [problem, setProblem] = useState<Label>()
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLSpanElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const queries = useQueryClient()
  const query = useOrganizationNotifications()
  const items = query.data?.items ?? []
  const access = useAccessNotices()
  const winners = useStudyNotices()
  const failure = query.error ?? access.error
  const loading = query.isPending || access.isPending
  const asks = access.data?.items ?? []
  const spending = access.data?.spending ?? []
  const reports = access.data?.reports ?? []
  const unread =
    (query.data?.unreadCount ?? 0) +
    (access.data?.unread ?? 0) +
    (access.data?.spendingUnread ?? 0) +
    (access.data?.reportsUnread ?? 0) +
    winners.length

  useEffect(() => {
    if (!open) return
    panel.current?.focus()
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])

  const close = (refocus: boolean) => {
    setOpen(false)
    if (refocus) trigger.current?.querySelector('button')?.focus()
  }
  async function read(list: NotificationItem[]) {
    const groups = new Map<NotificationItem['workspaceId'], string[]>()
    for (const item of list)
      if (item.readAt === null)
        groups.set(item.workspaceId, [...(groups.get(item.workspaceId) ?? []), item.id])
    setProblem(undefined)
    try {
      for (const [workspace, ids] of groups)
        await automationApi.markRead(
          data.identity.session,
          siteAccess(data.sites, workspace),
          workspace,
          ids,
        )
    } catch (error) {
      setProblem(errorLabel(error))
    }
    await queries.invalidateQueries({ queryKey: ['automation-org-notifications'] })
    await queries.invalidateQueries({ queryKey: ['automation-notifications'] })
  }
  async function readAccess(list: (AccessNotice | SpendingNotice | ReportNotice)[]) {
    const ids = list.filter((item) => !item.read).map((item) => item.id)
    if (!ids.length) return
    setProblem(undefined)
    try {
      for (let i = 0; i < ids.length; i += 50)
        await accessNoticeApi.read(data.identity.session, ids.slice(i, i + 50))
    } catch (error) {
      setProblem(errorLabel(error))
    }
    await queries.invalidateQueries({ queryKey: ['access-notices'] })
  }
  const accessTarget = (item: AccessNotice) => {
    const org = item.organizationId
    if (item.kind === 'asked')
      return { href: href('/org/team', { org }), open: () => go('/org/team', { org }) }
    const { target: scope } = item
    const site =
      scope.kind === 'site' ? data.sites.find((s) => s.workspaceId === scope.workspaceId) : undefined
    return site
      ? { href: href('/dashboard', { site: site.workspaceId }), open: () => openSite(site) }
      : { href: href('/dashboard', { org }), open: () => go('/dashboard', { org }) }
  }
  const target = (item: NotificationItem) => {
    const site = data.sites.find((s) => s.workspaceId === item.workspaceId)
    // A crossed limit leads to the results of its tool, everything else to its schedules.
    const crossed = item.event === 'threshold_reached'
    const watched = crossed && item.toolKind === 'watch' ? watchTarget(item.detail) : undefined
    const route = watched?.route ?? toolRoute(item.toolKind)
    const view = watched
      ? watched.view
      : !crossed
        ? toolView(item.toolKind)
        : item.toolKind === 'index'
          ? { ansicht: 'index' as const, ixMove: 'dropped' as const }
          : {}
    return site && (watched || item.toolKind !== 'watch')
      ? {
          href: href(route, { site: site.workspaceId, ...view }),
          open: () => openSite(site, route, view),
        }
      : {
          href: href('/dashboard', { ansicht: 'planned' }),
          open: () => go('/dashboard', { ansicht: 'planned' }),
        }
  }
  const entries: Entry[] = [
    ...winners,
    ...reports.flatMap((item) => {
      const site = data.sites.find((s) => s.workspaceId === item.workspaceId)
      if (!site) return []
      const view = { entry: item.reportId }
      return [
        {
          id: item.id,
          at: item.at,
          unread: !item.read,
          title: t(item.kind === 'approve' ? 'rpClientApproved' : 'rpClientAsked'),
          hint: item.title,
          detail: site.domain + ' · ' + item.title,
          href: href('/berichte', { site: site.workspaceId, ...view }),
          open: () => openSite(site, '/berichte', view),
          mark: () => readAccess([item]),
        },
      ]
    }),
    ...asks.map((item) => ({
      id: item.id,
      at: item.at,
      unread: !item.read,
      title: t(notices[item.kind], { name: item.person, level: t(levels[item.level]) }),
      hint: item.reason ?? '',
      detail: [item.organization, item.label ?? t('tmAll'), item.reason].filter(Boolean).join(' · '),
      ...accessTarget(item),
      mark: () => readAccess([item]),
    })),
    ...spending.map((item) => ({
      id: item.id,
      at: item.at,
      unread: !item.read,
      title:
        item.maximumCents === null
          ? t(allowed[item.kind][1], { name: item.person })
          : t(allowed[item.kind][0], { name: item.person, limit: euro(item.maximumCents, locale) }),
      hint: item.reason ?? '',
      detail: [item.organization, item.reason].filter(Boolean).join(' · '),
      // The team list shows the request to decide or the own new allowance.
      href: href('/org/team', { org: item.organizationId }),
      open: () => go('/org/team', { org: item.organizationId }),
      mark: () => readAccess([item]),
    })),
    ...items.map((item) => ({
      id: item.id,
      at: item.createdAt,
      unread: item.readAt === null,
      title: item.scheduleName + ' · ' + t(events[item.event]),
      hint: notificationText(item, locale, t),
      detail: item.domain ?? '',
      ...target(item),
      mark: () => read([item]),
    })),
  ].sort((a, b) => b.at - a.at)
  const label = unread ? t('ntUnread', { count: unread }) : t('autoNotificationsBell')
  return (
    <div
      className="nt"
      ref={root}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return
        event.stopPropagation()
        close(true)
      }}
      onBlur={(event) => {
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget))
          setOpen(false)
      }}
    >
      <span ref={trigger}>
        <Button
          variant="ghost"
          icon="bell"
          className="nt-bell"
          aria-label={label}
          title={label}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {unread > 0 && (
            <b className="nt-count" aria-hidden="true">
              {unread > 99 ? '99+' : unread}
            </b>
          )}
        </Button>
      </span>
      {open && (
        <div
          className="nt-pop"
          role="dialog"
          aria-label={t('autoNotificationsBell')}
          tabIndex={-1}
          ref={panel}
        >
          <div className="nt-head">
            <strong>{t('autoNotificationsBell')}</strong>
            <Button
              variant="link"
              disabled={!unread}
              onClick={() => {
                Promise.all([
                  read(items),
                  readAccess([...asks, ...spending, ...reports]),
                  ...winners.map(({ mark }) => mark()),
                ]).catch(() => undefined)
              }}
            >
              {t('autoMarkAllRead')}
            </Button>
          </div>
          {problem && (
            <p className="nt-note" role="alert">
              <Icon name="error" />
              {t(problem)}
            </p>
          )}
          {failure && (
            <p className="nt-note" role="alert">
              <Icon name="error" />
              {t(errorLabel(failure))}
            </p>
          )}
          {!entries.length && !failure && (
            <p className="nt-note">{t(loading ? 'loading' : 'ntEmpty')}</p>
          )}
          {entries.length > 0 && (
            <ul className="nt-list">
              {entries.slice(0, shown).map((item) => (
                <li key={item.id}>
                  <Button
                    variant="row"
                    className="nt-item"
                    title={item.hint || item.title}
                    data-unread={item.unread}
                    href={item.href}
                    onClick={() => {
                      close(false)
                      item.mark().catch(() => undefined)
                      item.open()
                    }}
                  >
                    <i className="nt-dot" aria-hidden="true" />
                    <span className="nt-text">
                      <b className="truncate">
                        {item.unread && <span className="sr">{t('ntNew')} </span>}
                        {item.title}
                      </b>
                      <small className="truncate">
                        {item.detail ? item.detail + ' · ' : ''}
                        {displayDate(item.at, locale)}
                      </small>
                    </span>
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
