import { instant, type AgentArea } from '@crawlfoundry/contracts/agent/common'
import {
  ApprovalList,
  ApprovalListInput,
  EventList,
  EventListInput,
  MarkedRead,
  MarkReadInput,
  NotificationList,
  NotificationListInput,
} from '@crawlfoundry/contracts/agent/updates'
import {
  UpdatesQuery,
  type Approval,
  type UpdateEvent,
  type UpdateKind,
} from '@crawlfoundry/contracts/updates'
import {
  addresses,
  approvalsFor,
  eventsFor,
  Fault,
  markNotifications,
  notificationsFor,
  type ApprovalReader,
  type EventReader,
} from '../index.ts'
import { wrong } from './execute.ts'
import { slice } from './paging.ts'
import { capability, tool, type Call } from './registry.ts'
import { domainOf, nameOf, websiteOf } from './websites.ts'

// What is new and what waits for a person. Every kind needs the right to read its area.

type Organization = Call<'organization'>
const orgOf = ({ connection }: Organization) => connection.organizationId
const sitesOf = (call: Organization, name: string | undefined) =>
  name === undefined ? undefined : [websiteOf(call, name).id]

const eventAreas: [AgentArea, Exclude<UpdateKind, 'run'>][] = [
  ['sites', 'approval'],
  ['actions', 'task'],
  ['automation', 'notification'],
]
function eventReaders(call: Organization, kinds: UpdateKind[] | undefined) {
  const readers: EventReader[] = []
  const missing: UpdateKind[] = []
  // Every run has an area of its own (jobs.run_area). The list brings those this connection may read.
  if (!kinds || kinds.includes('run')) readers.push({ actor: call.reader, kinds: ['run'] })
  for (const [area, kind] of eventAreas) {
    if (kinds && !kinds.includes(kind)) continue
    const actor = call.as(area, 'read')
    if (actor) readers.push({ actor, kinds: [kind] })
    else missing.push(kind)
  }
  return { readers, missing }
}
function rowOf(call: Organization, entry: UpdateEvent) {
  const row = {
    at: instant(entry.at),
    kind: entry.kind,
    website: domainOf(call, entry.workspaceId),
    id: null,
    number: null,
    run: null,
    mine: null,
  }
  switch (entry.kind) {
    case 'run':
      return {
        ...row,
        event: entry.run.state,
        title: entry.run.subject,
        id: entry.id,
        run: entry.run.kind,
        mine: entry.run.mine,
      }
    case 'task':
      return { ...row, event: entry.step, title: entry.summary, number: entry.number, mine: entry.mine }
    // The message can name measured values that belong to another area.
    case 'notification':
      return { ...row, event: entry.event, title: entry.title }
    case 'approval':
      return { ...row, event: entry.state, title: entry.reason, id: entry.requestId, mine: entry.mine }
  }
}
const events = capability({
  id: 'sites.events',
  right: 'read',
  reach: 'organization',
  paged: true,
  title: { de: 'Neues seit dem letzten Mal', en: 'News since the last time' },
  text: {
    de: 'Beendete Läufe, Schritte an Aufgaben, Meldungen und Freigaben, der älteste Eintrag zuerst. Mit mark aus der letzten Antwort geht es dort weiter.',
    en: 'Finished runs, steps of tasks, messages and approvals, the oldest entry first. Send mark of your last answer as since to go on from there.',
  },
  input: EventListInput,
  output: EventList,
  rest: { method: 'GET', path: '/events' },
  untrusted: ['items.title'],
  example: { kinds: ['task', 'approval'] },
  async run(call, { website, since, kinds }) {
    const { db, page } = call
    const sites = sitesOf(call, website)
    const { readers, missing } = eventReaders(call, kinds)
    const start = since?.includes('T') ? `${Date.parse(since)}.` : since
    // Not a time, or one before 1970.
    if (start && !/^\d/.test(start)) throw wrong('since', 'invalid_value')
    if (page.after !== null && !UpdatesQuery.shape.cursor.safeParse(page.after).success)
      throw wrong('cursor', 'invalid_value')
    const cursor = page.after ?? start
    const found = await eventsFor(db, readers, orgOf(call), {
      limit: Math.min(page.limit, 200),
      ...(sites && { sites }),
      ...(cursor && { cursor }),
    })
    return {
      data: {
        items: found.items.map((entry) => rowOf(call, entry)),
        mark: found.cursor,
        pollAfterSeconds: found.pollAfterSeconds,
      },
      next: found.more ? found.cursor : null,
      missing: missing.map((kind) => ({ fields: [`items.${kind}`], reason: 'no_right' as const })),
      source: 'calculated',
      link: '/activity',
    }
  },
})

const notifications = capability({
  id: 'sites.notifications',
  right: 'read',
  reach: 'organization',
  paged: true,
  title: { de: 'Meldungen', en: 'Messages' },
  text: {
    de: 'Meldungen der Zeitpläne an die Person hinter der Verbindung, die neueste zuerst.',
    en: 'Messages of schedules to the person behind this connection, the newest first.',
  },
  input: NotificationListInput,
  output: NotificationList,
  rest: { method: 'GET', path: '/notifications' },
  untrusted: ['items.schedule', 'items.title', 'items.message'],
  example: { unread: true },
  async run(call, { website, unread = false, markRead = false }) {
    const { db, page } = call
    const sites = sitesOf(call, website)
    const actor = call.as('automation', 'read')
    if (!actor)
      return {
        data: { items: [], unread: 0 },
        missing: [{ fields: ['items', 'unread'], reason: 'no_right' }],
        link: '/activity',
      }
    const writer = markRead ? call.as('sites', 'write') : undefined
    if (markRead && !writer) throw new Fault('forbidden')
    const found = await notificationsFor(db, actor, orgOf(call), { sites, unread })
    const { items, ...rest } = slice(page, found.items)
    const open = items.filter((item) => item.readAt === null).map((item) => item.id)
    // Marked rows leave the unread list, so its next page starts at the front.
    if (writer && unread && rest.next) rest.next = '0'
    return {
      ...rest,
      ...(writer &&
        open.length && {
          markRead: () => markNotifications(db, writer, orgOf(call), { sites, ids: open }),
        }),
      data: {
        items: items.map((item) => ({
          id: item.id,
          at: instant(item.createdAt),
          website: item.domain,
          schedule: item.scheduleName,
          tool: item.toolKind,
          event: item.event,
          title: item.title,
          message: item.event === 'threshold_reached' ? null : item.message,
          read: item.readAt !== null || Boolean(writer),
        })),
        unread: found.unread - (writer ? open.length : 0),
      },
      source: 'calculated',
      link: '/activity',
    }
  },
})
export const markRead = capability({
  id: 'sites.mark_read',
  right: 'write',
  reach: 'organization',
  title: { de: 'Meldungen als gelesen markieren', en: 'Mark messages as read' },
  text: {
    de: 'Markiert Meldungen der Person hinter der Verbindung als gelesen, ohne Kennungen alle.',
    en: 'Marks messages to the person behind this connection as read, without IDs all of them.',
  },
  input: MarkReadInput,
  output: MarkedRead,
  rest: { method: 'POST', path: '/notifications/read' },
  idempotent: true,
  example: {},
  async run(call, { ids, website }) {
    const sites = sitesOf(call, website)
    return { data: await markNotifications(call.db, call.actor, orgOf(call), { sites, ids }) }
  },
})

const approvalAreas: [AgentArea, ApprovalReader['kinds']][] = [
  ['sites', ['purchase', 'access']],
  ['actions', ['result', 'profile']],
  ['reports', ['recipient']],
]
// The page of one purchase that waits for a person.
async function approvalUrl({ origin, db, actor }: Organization, item: Approval) {
  const { number, workspaceId } = item
  if (number === null || workspaceId === null) return null
  const path = addresses.sitePaths.approval(number)
  return addresses.appUrl(origin, await addresses.workspacePath(db, actor, workspaceId, path))
}
const approvals = capability({
  id: 'sites.approvals',
  right: 'read',
  reach: 'organization',
  paged: true,
  title: { de: 'Offene Freigaben', en: 'Open approvals' },
  text: {
    de: 'Was auf einen Menschen wartet: Ergebnisse, Rückfragen, Profile, Empfänger, Zugänge und Budget. Entschieden wird in der App.',
    en: 'What waits for a person: results, questions, profiles, recipients, access and budget. People decide in the app.',
  },
  input: ApprovalListInput,
  output: ApprovalList,
  rest: { method: 'GET', path: '/approvals' },
  untrusted: ['items.title', 'items.reason', 'items.person'],
  example: {},
  async run(call, { website, waiting, mine }) {
    const { db, page } = call
    const sites = sitesOf(call, website)
    const readers: ApprovalReader[] = []
    const missing: string[] = []
    for (const [area, own] of approvalAreas) {
      const kinds = own.filter((kind) => !waiting || waiting.includes(kind))
      const actor = call.as(area, 'read')
      if (actor && kinds.length) readers.push({ actor, kinds })
      else missing.push(...kinds)
    }
    const found = await approvalsFor(db, readers, orgOf(call), {
      limit: Math.min(page.limit, 200),
      ...(sites && { sites }),
      ...(mine !== undefined && { mine }),
      ...(page.after !== null && { cursor: page.after }),
    })
    const links = await Promise.all(found.items.map((item) => approvalUrl(call, item)))
    return {
      data: {
        items: found.items.map((item, i) => ({
          id: item.id,
          kind: item.kind,
          website: domainOf(call, item.workspaceId),
          title: item.title,
          taskId: item.taskId,
          amount:
            item.amountCents === null ? null : { cents: item.amountCents, currency: 'EUR' as const },
          reason: item.reason,
          person: nameOf(item.person),
          mine: item.mine,
          decides: item.decides,
          since: instant(item.since),
          expiresAt: item.expiresAt === null ? null : instant(item.expiresAt),
          link: links[i] ?? null,
        })),
      },
      total: found.total,
      next: found.nextCursor,
      missing: missing.map((kind) => ({ fields: [`items.${kind}`], reason: 'no_right' as const })),
      source: 'calculated',
      link: '/activity',
    }
  },
})

export const updatesList = tool(
  {
    name: 'updates_list',
    title: { de: 'Neues und Offenes', en: 'News and open items' },
    text: {
      de: 'Was seit dem letzten Mal passiert ist, Meldungen der Zeitpläne und was auf eine Freigabe wartet. Kostenlos.',
      en: 'What happened since your last visit, messages of schedules and what waits for the approval of a person. Free of charge. Use it at the start of a session and to see whether a person answered, approved or declined. Do not ask more often than pollAfterSeconds.',
    },
    core: true,
  },
  { view: { events, notifications, approvals } },
)
