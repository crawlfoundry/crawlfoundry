import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { NotificationItem } from '@crawlfoundry/contracts/automation'
import type { AccessNotice } from '@crawlfoundry/contracts/access-requests'
import { Button, Icon } from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { accessNoticeApi } from './access-request-api.ts'
import { useAccessNotices } from './access-request.ts'
import { automationApi, siteAccess, useOrganizationNotifications } from './automation-api.ts'
import { displayDate, useSessionPage } from './context.ts'
import type { Label } from './messages.ts'

const events = {
  finished: 'autoEventFinished',
  failed: 'autoEventFailed',
  threshold_reached: 'autoEventThreshold',
  budget_low: 'autoEventBudgetLow',
} as const satisfies Record<NotificationItem['event'], Label>
const shown = 12
const levels = { customer: 'tmCustomer', read: 'tmRead', edit: 'tmEdit', manage: 'tmManage' } as const
const notices = { asked: 'ntAsked', approved: 'ntApproved', declined: 'ntDeclined' } as const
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
// answered. A row leads to the website's schedules or to the team.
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
  const asks = access.data?.items ?? []
  const unread = (query.data?.unreadCount ?? 0) + (access.data?.unread ?? 0)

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
  async function readAccess(list: AccessNotice[]) {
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
      : { href: href('/org', { org }), open: () => go('/org', { org }) }
  }
  const target = (item: NotificationItem) => {
    const site = data.sites.find((s) => s.workspaceId === item.workspaceId)
    return site
      ? {
          href: href('/audit', { site: site.workspaceId, ansicht: 'automation' }),
          open: () => openSite(site, '/audit', { ansicht: 'automation' }),
        }
      : {
          href: href('/dashboard', { ansicht: 'planned' }),
          open: () => go('/dashboard', { ansicht: 'planned' }),
        }
  }
  const entries: Entry[] = [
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
    ...items.map((item) => ({
      id: item.id,
      at: item.createdAt,
      unread: item.readAt === null,
      title: item.scheduleName + ' · ' + t(events[item.event]),
      hint: item.message,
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
                Promise.all([read(items), readAccess(asks)]).catch(() => undefined)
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
          {query.isError && entries.length === 0 ? (
            <p className="nt-note" role="alert">
              <Icon name="error" />
              {t(errorLabel(query.error))}
            </p>
          ) : entries.length === 0 ? (
            <p className="nt-note">{t(query.isPending ? 'loading' : 'ntEmpty')}</p>
          ) : (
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
