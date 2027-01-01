import type { OrganizationId } from '@crawlfoundry/contracts/access'
import type { NotificationItem } from '@crawlfoundry/contracts/automation'
import type { ApprovalsQuery, UpdateKind, UpdatesQuery } from '@crawlfoundry/contracts/updates'
import {
  automation,
  bind,
  StorageError,
  type Database,
  type Principal,
  type Tx,
} from '@crawlfoundry/database'
import { notificationPage } from './automation-texts.ts'
import { Fault } from './fault.ts'
import { websites } from './runs.ts'
import { updateService } from './updates.ts'

// A connection asks once and holds one right per area. Every reader stands for one area and
// brings only the kinds of that area. The lists come back in the order of updateService.
export type EventReader = { actor: Principal; kinds: UpdateKind[] }
export type ApprovalReader = { actor: Principal; kinds: NonNullable<ApprovalsQuery['kinds']> }

// An area whose module is off, or that the person behind the connection lost, adds nothing.
async function each<T extends { actor: Principal }, P>(readers: T[], read: (reader: T) => Promise<P>) {
  const pages: P[] = []
  for (const reader of readers)
    try {
      pages.push(await read(reader))
    } catch (error) {
      const refused = error instanceof Fault || error instanceof StorageError
      if (!refused || error.code !== 'forbidden') throw error
    }
  return pages
}

export async function eventsFor(
  db: Database,
  readers: EventReader[],
  org: OrganizationId,
  query: Pick<UpdatesQuery, 'sites' | 'cursor'> & { limit: number },
) {
  const service = updateService(db)
  // Every area must stop at the same instant, including the last page.
  const now = Date.now()
  const pages = await each(readers, ({ actor, kinds }) =>
    service.events(actor, org, { ...query, kinds }, now),
  )
  const seen = new Set<string>()
  const found = pages
    .flatMap((page) => page.items)
    .filter(({ kind, id }) => !seen.has(kind + id) && seen.add(kind + id))
    .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
  const items = found.slice(0, query.limit)
  const last = items.at(-1)
  const more = found.length > items.length || pages.some((page) => page.more)
  // The earliest mark of all areas, so none of them skips an entry.
  const marks = pages
    .map((page) => page.cursor)
    .sort((a, b) => Number(a.split('.')[0]) - Number(b.split('.')[0]))
  return {
    items,
    more,
    cursor: more && last ? `${last.at}.${last.id}` : (marks[0] ?? query.cursor ?? `${Date.now()}.`),
    pollAfterSeconds: pages[0]?.pollAfterSeconds ?? 60,
  }
}

export async function approvalsFor(
  db: Database,
  readers: ApprovalReader[],
  org: OrganizationId,
  query: Pick<ApprovalsQuery, 'sites' | 'cursor' | 'mine'> & { limit: number },
) {
  const service = updateService(db)
  const pages = await each(readers, ({ actor, kinds }) =>
    service.approvals(actor, org, { ...query, kinds }),
  )
  const found = pages
    .flatMap((page) => page.items)
    .sort((a, b) => b.since - a.since || (a.id < b.id ? 1 : -1))
  const items = found.slice(0, query.limit)
  const last = items.at(-1)
  const more = found.length > items.length || pages.some((page) => page.nextCursor !== null)
  return {
    items,
    nextCursor: more && last ? `${last.since}.${last.id}` : null,
    total: pages.reduce((sum, page) => sum + page.total, 0),
  }
}

async function eachSite(
  tx: Tx,
  org: OrganizationId,
  sites: string[] | undefined,
  visit: (scope: Awaited<ReturnType<typeof websites>>[number]) => Promise<void>,
) {
  for (const scope of await websites(tx, org)) {
    if (sites && !sites.includes(scope.site)) continue
    await bind(tx, scope, 'read')
    await visit(scope)
  }
}
// The newest 100 of every website.
export async function notificationsFor(
  db: Database,
  actor: Principal,
  org: OrganizationId,
  { sites, unread }: { sites?: string[] | undefined; unread: boolean },
) {
  const items: NotificationItem[] = []
  let open = 0
  await db.read(actor, (tx) =>
    eachSite(tx, org, sites, async (scope) => {
      const page = notificationPage(await automation.listNotifications(tx, scope, !unread))
      items.push(...page.items)
      open += page.unreadCount
    }),
  )
  return { items: items.sort((a, b) => b.createdAt - a.createdAt), unread: open }
}
// Without IDs every message of the person on these websites.
export async function markNotifications(
  db: Database,
  actor: Principal,
  org: OrganizationId,
  { sites, ids = [] }: { sites?: string[] | undefined; ids?: string[] | undefined },
) {
  let marked = 0
  await db.write(actor, (tx) =>
    eachSite(tx, org, sites, async (scope) => {
      marked += await automation.markNotificationsRead(tx, scope, ids)
    }),
  )
  return { marked }
}
