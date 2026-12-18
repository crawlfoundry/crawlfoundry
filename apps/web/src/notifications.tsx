import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { NotificationItem } from '@crawlfoundry/contracts/automation'
import { Button, Icon } from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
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

// The bell of the top bar: every notification of the schedules the member may
// see, across organizations and websites. A row leads to the website's schedules.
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
  const unread = query.data?.unreadCount ?? 0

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
                read(items).catch(() => undefined)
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
          {query.isError ? (
            <p className="nt-note" role="alert">
              <Icon name="error" />
              {t(errorLabel(query.error))}
            </p>
          ) : items.length === 0 ? (
            <p className="nt-note">{t(query.isPending ? 'loading' : 'ntEmpty')}</p>
          ) : (
            <ul className="nt-list">
              {items.slice(0, shown).map((item) => {
                const link = target(item)
                return (
                  <li key={item.id}>
                    <Button
                      variant="row"
                      className="nt-item"
                      title={item.message}
                      data-unread={item.readAt === null}
                      href={link.href}
                      onClick={() => {
                        close(false)
                        read([item]).catch(() => undefined)
                        link.open()
                      }}
                    >
                      <i className="nt-dot" aria-hidden="true" />
                      <span className="nt-text">
                        <b className="truncate">
                          {item.readAt === null && <span className="sr">{t('ntNew')} </span>}
                          {item.scheduleName} · {t(events[item.event])}
                        </b>
                        <small className="truncate">
                          {item.domain ? item.domain + ' · ' : ''}
                          {displayDate(item.createdAt, locale)}
                        </small>
                      </span>
                    </Button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
