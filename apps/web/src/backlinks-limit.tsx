import type { Order } from '@crawlfoundry/contracts/orders'
import { Button, Notice } from '@crawlfoundry/ui'
import { api, RequestError } from './api.ts'
import { displayDate, usePage } from './context.ts'
import { orderTitle } from './order-details.tsx'
import { useSiteQuery } from './feature-state.tsx'

// A refused purchase names what blocks it: a running order of the website with its
// start, its latest end and a way to it, or else the spent budget with the way to Balance.
const dayMs = 86400000
const busy = ['running', 'queued', 'checking', 'waiting'] as const

export function LimitNotice({ close }: { close: () => void }) {
  const { t, locale, data, site, go } = usePage()
  const { session } = data.identity
  const { view } = data
  const { workspaceId } = site
  const running = useSiteQuery(['backlinks-blocking', session, view], async (signal) => {
    if (!view) return null
    const pages = await Promise.all(
      busy.map((status) => api.orders(session, { view, workspaceId, status }, signal)),
    )
    return pages.flatMap((p) => p.rows).toSorted((a, b) => a.createdAt - b.createdAt)[0] ?? null
  })
  const order: Order | null | undefined = running.data
  // Only a sent order ends after a day. One that waits for its turn does not expire.
  const end = (o: Order) =>
    'sentAt' in o.detail && o.detail.sentAt !== null ? o.detail.sentAt + dayMs : null
  const open = (o: Order) =>
    go('/dashboard', {
      ansicht: 'jobs',
      filter: workspaceId,
      dienst: o.kind === 'bundle' ? undefined : o.kind,
      status: o.status,
    })
  if (order)
    return (
      <Notice
        tone="amber"
        icon="clock"
        title={t('blLimitBusy', { kind: orderTitle(order, t) })}
        action={
          <>
            <Button icon="external" onClick={() => open(order)}>
              {t('blLimitOpen')}
            </Button>
            <Button onClick={close}>{t('close')}</Button>
          </>
        }
        description={
          end(order) === null
            ? t('blLimitSince', { start: displayDate(order.createdAt, locale) })
            : t('blLimitUntil', {
                start: displayDate(order.createdAt, locale),
                end: displayDate(end(order) ?? undefined, locale),
              })
        }
      />
    )
  return (
    <Notice
      tone="amber"
      icon="wallet"
      title={t('blLimitBudget')}
      action={
        <>
          <Button icon="wallet" onClick={() => go('/org/guthaben', {})}>
            {t('blLimitFunds')}
          </Button>
          <Button onClick={close}>{t('close')}</Button>
        </>
      }
    />
  )
}

export const isLimit = (error: unknown) =>
  error instanceof RequestError && error.code === 'limit_reached'
