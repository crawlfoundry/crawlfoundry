import type { OrganizationId } from '@crawlfoundry/contracts/access'
import {
  type Approval,
  ApprovalPage,
  ApprovalsQuery,
  type UpdateEvent,
  UpdatePage,
  updatesPollSeconds,
  UpdatesQuery,
} from '@crawlfoundry/contracts/updates'
import {
  bind,
  reportDelivery,
  updates,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './fault.ts'
import { runReader, websites } from './runs.ts'

// What waits for a person on one website. An area with a list of its own adds one line.
const approvalSources: ((tx: Tx, scope: Scope) => Promise<Approval[]>)[] = [
  updates.siteApprovals,
  reportDelivery.approvals,
  updates.purchaseQuestions,
]

const day = 86_400_000

const byTime = (a: UpdateEvent, b: UpdateEvent) => a.at - b.at || (a.id < b.id ? -1 : 1)

// Entries carry the time of their writing and appear with the end of their transaction. The last
// seconds are left for the next question, so none is ever skipped.
export function updateService(db: Database, settleMs = 5_000) {
  async function sitesOf(tx: Tx, org: OrganizationId, sites: string[] | undefined) {
    const all = await websites(tx, org)
    const found = sites ? all.filter(({ site }) => sites.includes(site)) : all
    if (sites && found.length < new Set(sites).size) throw new Fault('not_found')
    return found
  }

  // Everything new since the cursor, oldest first, so an agent reads on where it stopped.
  const events = (actor: Principal, org: OrganizationId, input: UpdatesQuery = {}, now = Date.now()) =>
    db.read(actor, async (tx) => {
      const { sites, kinds, cursor, limit } = UpdatesQuery.parse(input)
      const wants = (...names: UpdateEvent['kind'][]) =>
        !kinds || names.some((name) => kinds.includes(name))
      const until = now - settleMs
      const [at, id = ''] = cursor?.split('.') ?? []
      const after = at === undefined ? until - day : Number(at)
      const w = { after, id, until, size: limit + 1 }
      const found: UpdateEvent[] = []
      const scopes = await sitesOf(tx, org, sites)
      const runs = async (scope: Scope | { org: OrganizationId }) => {
        const ended = await runReader(tx, scope, { ended: w, size: w.size })
        for (const run of ended)
          found.push({ kind: 'run', at: run.finishedAt!, id: run.id, workspaceId: run.workspaceId, run })
      }
      if (!sites) {
        if (wants('approval')) found.push(...(await updates.organizationEvents(tx, org, w)))
        if (wants('run')) await runs({ org })
      }
      const tasks = wants('task')
      const notices = wants('notification')
      const kind = tasks === notices ? null : tasks ? 'task' : 'notification'
      for (const scope of scopes) {
        await bind(tx, scope, 'read')
        if (tasks || notices) found.push(...(await updates.siteEvents(tx, scope, w, kind)))
        if (wants('run')) await runs(scope)
      }
      const items = found
        .filter(({ kind }) => wants(kind))
        .sort(byTime)
        .slice(0, limit)
      const last = items.at(-1)
      const more = found.length > limit
      return UpdatePage.parse({
        items,
        cursor: more && last ? `${last.at}.${last.id}` : `${Math.max(after, until)}.`,
        more,
        pollAfterSeconds: updatesPollSeconds,
      })
    })

  // Newest first: what this person may decide and what they asked others for.
  const approvals = (actor: Principal, org: OrganizationId, input: ApprovalsQuery = {}) =>
    db.read(actor, async (tx) => {
      const { sites, kinds, mine, limit, cursor } = ApprovalsQuery.parse(input)
      const found = sites ? [] : await updates.organizationApprovals(tx, org)
      for (const scope of await sitesOf(tx, org, sites)) {
        await bind(tx, scope, 'read')
        for (const source of approvalSources) found.push(...(await source(tx, scope)))
      }
      const all = found
        .filter((item) => (!kinds || kinds.includes(item.kind)) && (mine ?? item.mine) === item.mine)
        .sort((a, b) => b.since - a.since || (a.id < b.id ? 1 : -1))
      const [at, ...rest] = cursor?.split('.') ?? []
      const id = rest.join('.')
      const open = at
        ? all.filter((item) => item.since < Number(at) || (item.since === Number(at) && item.id < id))
        : all
      const items = open.slice(0, limit)
      const last = items.at(-1)
      return ApprovalPage.parse({
        items,
        nextCursor: open.length > limit && last ? `${last.since}.${last.id}` : null,
        total: all.length,
      })
    })
  return { events, approvals }
}
