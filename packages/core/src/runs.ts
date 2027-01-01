import type { OperationId, OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import type { Order } from '@crawlfoundry/contracts/orders'
import type { FailureFamily } from '@crawlfoundry/contracts/errors'
import { reasonFamilies } from '@crawlfoundry/contracts/reasons'
import {
  OrganizationRunQuery,
  RunQuery,
  type Run,
  type RunKind,
  type RunNext,
  type RunPage,
  type RunState,
} from '@crawlfoundry/contracts/runs'
import {
  bind,
  linkChecks,
  listScopes,
  runs,
  websiteKnowledge,
  type Database,
  type Principal,
  type Tx,
} from '@crawlfoundry/database'
import { Fault, resolveScope, workspaceCommand } from './access.ts'
import { organizationAccess } from './organizations.ts'
import { cancelAudit } from './cancel-audit.ts'
import { stopLabOrder } from './answer-lab.ts'
import { cancelOrder } from './cancellations.ts'

// Codes that are stored without a family of their own.
const otherReasons: Record<string, FailureFamily> = {
  reconcile: 'transient',
  access_changed: 'user',
  timed_out: 'transient',
  check_failed: 'internal',
  fetch_denied: 'site',
  dns_failed: 'site',
  redirect_foreign: 'site',
  robots: 'site',
  unreachable: 'site',
  oversize: 'site',
  unsupported: 'site',
  busy: 'transient',
  permission: 'user',
  rates: 'operator',
  budget: 'user',
  selection: 'user',
  day: 'transient',
  budget_exhausted: 'user',
  limit: 'user',
}
const families = new Map(
  [otherReasons, ...Object.values(reasonFamilies)].flatMap((family) => Object.entries(family)),
)
const afterFailure: Record<FailureFamily, RunNext> = {
  transient: 'retry',
  internal: 'retry',
  user: 'change_request',
  owner: 'change_request',
  site: 'fix_website',
  operator: 'contact_operator',
}
// Seconds until asking again is worth it, as long as nothing says when the next answer is due.
const waits: Partial<Record<RunKind, number>> = {
  tracking: 60,
  visibility: 60,
  area: 60,
  domainCheck: 60,
  domainSnapshot: 15,
  marketLinks: 15,
}
const longestWait = 900
const goesOn = (state: RunState) => state === 'queued' || state === 'running'
// Without an answer it only waits while money is held for it or it is not settled.
const awaited = (state: RunState, { restCents, finishedAt }: Detail) =>
  state === 'unresolved' && ((restCents ?? 0) > 0 || finishedAt === null)

type Detail = {
  subject: string | null
  number?: number | null | undefined
  scheduleId?: string | null | undefined
  finishedAt: number | null
  nextCheckAt?: number | null | undefined
  parts: Run['parts']
  maximumCents: number | null
  chargedCents: number | null
  // Reserved after the end, for example until a receipt arrives.
  restCents?: number | null
  supplierUsd?: Run['cost']['supplierUsd']
  reason: string | null
  stopping?: boolean
  // Something can still be held back.
  open: boolean
  result?: Partial<Run['result']>
}
const sum = <T>(items: T[], of: (item: T) => number) =>
  items.reduce((total, item) => total + of(item), 0)

// A schedule of the planner, or the series or campaign of an area.
const planOf = (schedule: Detail['scheduleId'], own: Detail['scheduleId']) => schedule ?? own
const isWork = (entry: runs.RunRow['entry']): entry is runs.WorkEntry =>
  (runs.work as readonly string[]).includes(entry.kind)
function workDetails({ detail: entry }: runs.WorkEntry): Detail {
  const { done, total, heldCents, cancellable, stopping, taskId, ...detail } = entry
  return {
    ...detail,
    parts: total ? { done: done ?? 0, total } : null,
    restCents: heldCents,
    open: cancellable,
    stopping: stopping ?? false,
    result: { taskId: taskId ?? null, documentId: entry.documentId ?? null },
  }
}
function visibilityDetails(
  entry: Extract<runs.RunRow['entry'], { kind: 'visibility' }>,
  active: boolean,
): Detail {
  if (entry.detail.channel === 'visibility') {
    const { failure, answerId, ...detail } = entry.detail
    return {
      ...detail,
      subject: null,
      parts: null,
      reason: failure,
      open: false,
      result: { documentId: answerId },
    }
  }
  const { lines, ...detail } = entry.detail
  const reasons = lines.flatMap(({ reason }) => reason ?? [])
  const waiting = sum(lines, (line) => line.waiting)
  return {
    ...detail,
    subject: null,
    parts: { done: sum(lines, (line) => line.delivered), total: sum(lines, (line) => line.asked) },
    reason: reasons.includes('cancelled') ? 'cancelled' : (reasons[0] ?? null),
    open: active && waiting > 0,
    stopping: active && reasons.includes('cancelled'),
  }
}

function briefDetails(
  entry: Extract<runs.RunRow['entry'], { detail: { channel: 'brief' } }>,
  active: boolean,
): Detail {
  const { result, ...detail } = entry.detail
  const stopping = active && !!detail.stopping
  const open = active && (entry.kind === 'websiteAnalysis' || entry.kind === 'answerLab') && !stopping
  return { ...detail, subject: null, parts: null, reason: result, open, stopping }
}

function details(
  { entry, progress, state }: Pick<runs.RunRow, 'entry' | 'progress' | 'state'>,
  active: boolean,
): Detail {
  if (isWork(entry)) return workDetails(entry)
  switch (entry.kind) {
    case 'audit': {
      const { auditId, cancelRequested, ...detail } = entry.detail
      return {
        ...detail,
        subject: null,
        parts: progress && { done: progress.checked, total: progress.planned },
        open: active && !cancelRequested && detail.currentAccess !== false,
        stopping: active && cancelRequested,
        result: { auditId },
      }
    }
    case 'domainSnapshot':
    case 'marketLinks': {
      const { domain, failure, documentId, externalUsd, actualUsd, ...detail } = entry.detail
      return {
        ...detail,
        // Without an own account the balance pays, and never for what did not arrive.
        chargedCents: detail.chargedCents ?? (state === 'unresolved' && !detail.budget ? 0 : null),
        subject: domain,
        scheduleId: planOf(detail.scheduleId, detail.seriesId),
        parts: null,
        supplierUsd: externalUsd ? { maximum: externalUsd, actual: actualUsd ?? null } : null,
        reason: failure,
        open: active && detail.sentAt === null,
        result: { documentId },
      }
    }
    case 'visibility':
      return visibilityDetails(entry, active)
    case 'companyBrief':
    case 'reviewAnswer':
    case 'answerLab':
    case 'contentComparison':
    case 'studyWording':
    case 'websiteAnalysis':
      return briefDetails(entry, active)
    case 'localVolume': {
      const { place, requested, delivered, failure, externalUsd, actualUsd, ...detail } = entry.detail
      return {
        ...detail,
        subject: place,
        parts: { done: delivered, total: requested },
        supplierUsd: externalUsd ? { maximum: externalUsd, actual: actualUsd } : null,
        reason: failure,
        open: active && detail.sentAt === null,
      }
    }
    case 'bundle':
      throw new Error('A bundle is listed by its orders')
    case 'metrics':
    case 'serp':
    case 'tracking': {
      const { requested, delivered, cached, failure, campaignId, externalUsd, actualUsd, targets } =
        entry.detail
      return {
        ...entry.detail,
        // One of many keywords would not say what the run is about.
        subject: requested === 1 ? (targets?.[0]?.phrase ?? null) : null,
        scheduleId: planOf(entry.detail.scheduleId, campaignId),
        // What was stored already counts, also when nothing was bought.
        parts: {
          done: Math.min(
            requested,
            state === 'completed' ? requested : delivered + (active ? 0 : cached),
          ),
          total: requested,
        },
        supplierUsd: externalUsd ? { maximum: externalUsd, actual: actualUsd } : null,
        reason: failure,
        open: active && entry.detail.sentAt === null,
      }
    }
  }
}

function mayStop(
  open: boolean,
  kind: string,
  mine: boolean,
  manages: boolean,
  runnable: boolean | null,
) {
  return (
    open &&
    (runnable ?? (mine || manages || kind === 'agent' || kind === 'linkCheck' || kind === 'domainCheck'))
  )
}

export function canStopOrder(order: Order, state: RunState, manages: boolean) {
  if (order.kind === 'bundle') return false
  const { open } = details({ entry: order, progress: null, state }, goesOn(state))
  return mayStop(open, order.kind, order.mine, manages, null)
}

function nextStep(kind: RunKind, state: RunState, d: Detail, now: number): Run['next'] {
  const step = (action: RunNext) => ({ action, afterSeconds: null })
  switch (state) {
    case 'queued':
    case 'running': {
      const least = waits[kind] ?? 30
      const due = d.nextCheckAt ? Math.ceil((d.nextCheckAt - now) / 1000) + 5 : least
      return { action: 'wait', afterSeconds: Math.min(longestWait, Math.max(least, due)) }
    }
    case 'completed':
      return step('use_result')
    case 'partial':
      return step('order_missing')
    // Never ordered again by itself. Once it is settled, a new preview can buy it.
    case 'unresolved':
      return awaited(state, d) ? { action: 'wait', afterSeconds: 3600 } : step('retry')
    case 'cancelled':
      return step('none')
    case 'failed':
      return step(afterFailure[families.get(d.reason ?? '') ?? 'internal'])
  }
}

function dispatch(entry: runs.RunRow['entry']) {
  const d = entry.detail
  if ('sentAt' in d && d.sentAt === null) return 0
  return 'sent' in d ? (d.sent ?? null) : null
}

export function toRun(row: runs.RunRow, site: WorkspaceId | null, manages: boolean, now: number): Run {
  const { id, state, mine, origin, createdAt, agent, bundleId, runnable, entry, second } = row
  const active = goesOn(state)
  const d = details(row, active)
  const waiting = awaited(state, d)
  const { maximumCents, chargedCents } = d
  return {
    id,
    sent: dispatch(entry),
    kind: entry.kind as RunKind,
    ...(isWork(entry) && entry.detail.agentId && { agentId: entry.detail.agentId }),
    area: row.area,
    state,
    workspaceId: site,
    subject: d.subject,
    number: d.number ?? null,
    origin,
    scheduleId: d.scheduleId ?? null,
    bundleId,
    mine,
    second,
    connection: agent,
    createdAt,
    finishedAt: active ? null : d.finishedAt,
    parts: d.parts,
    cost: {
      maximumCents,
      // As long as a receipt can still arrive, nobody knows what it costs.
      chargedCents: active || waiting ? null : chargedCents,
      reservedCents:
        d.restCents ??
        (maximumCents === null
          ? null
          : active
            ? maximumCents
            : waiting
              ? maximumCents - (chargedCents ?? 0)
              : 0),
      supplierUsd: (row.supplier && (d.supplierUsd ?? row.supplierUsd)) || null,
    },
    reason: d.reason,
    // Positions that are being measured once more are not final yet.
    next: nextStep(entry.kind as RunKind, second && goesOn(second.state) ? second.state : state, d, now),
    // Whoever may work with agents may stop one, as in its task.
    cancellable: mayStop(d.open, entry.kind, mine, manages, runnable),
    stopping: d.stopping ?? false,
    result: { auditId: null, documentId: null, taskId: null, ...d.result },
  }
}

// Runs of one bound website, or the checks of an organization that belong to none.
export async function runReader(tx: Tx, scope: Parameters<typeof runs.list>[1], f: runs.RunFilter) {
  const rows = await runs.list(tx, scope, f)
  const manages = rows.length > 0 && (await runs.manager(tx, scope.org))
  return rows.map((row) => {
    const run = toRun(row, 'site' in scope ? scope.site : null, manages, Date.now())
    if ('site' in scope && row.runnable === null && !scope.writable) run.cancellable = false
    return run
  })
}
// An organization without a website still has its checks.
export async function websites(tx: Tx, org: OrganizationId) {
  const own = (await listScopes(tx)).filter((scope) => scope.org === org)
  // A member may see no website yet. A connection always reaches one.
  if (!own.length && !(await runs.member(tx, org))) throw new Fault('not_found')
  return own
}

// One reader and one way to stop for everything that runs. Each area keeps its own rules: the
// reader only sees what the person may see there, and stopping goes to the function of the area.
export function runService(db: Database) {
  const newest = (a: Run, b: Run) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1)
  function filter({ limit, cursor, ...query }: ReturnType<typeof RunQuery.parse>) {
    const [at, id] = cursor?.split('.') ?? []
    return { ...query, size: limit + 1, ...(at && id && { before: { at: Number(at), id } }) }
  }
  function page(found: Run[], limit: number): RunPage {
    const items = found.sort(newest).slice(0, limit)
    const last = items.at(-1)
    return {
      items,
      nextCursor: found.length > limit && last ? `${last.createdAt}.${last.id}` : null,
    }
  }
  async function siteRuns(tx: Tx, scope: Parameters<typeof bind>[1], f: runs.RunFilter) {
    await bind(tx, scope, 'read')
    return runReader(tx, scope, f)
  }

  const list = (actor: Principal, site: WorkspaceId, input: RunQuery = {}) =>
    db.read(actor, async (tx) => {
      const query = RunQuery.parse(input)
      const scope = await resolveScope(tx, site, 'read')
      return page(await siteRuns(tx, scope, filter(query)), query.limit)
    })
  const get = (actor: Principal, site: WorkspaceId, id: string) =>
    db.read(actor, async (tx) => {
      const scope = await resolveScope(tx, site, 'read')
      const [run] = await siteRuns(tx, scope, { id, size: 1 })
      if (!run) throw new Fault('not_found')
      return run
    })
  // One of them that is still open, or all of them. Whoever waits needs no more than the first.
  const openOf = (actor: Principal, site: WorkspaceId, ids: string[]) =>
    db.read(actor, async (tx) => {
      const scope = await resolveScope(tx, site, 'read')
      const ended: Run[] = []
      for (const id of ids) {
        const [run] = await siteRuns(tx, scope, { id, size: 1 })
        if (!run) continue
        if (goesOn(run.state)) return { open: run, ended }
        ended.push(run)
      }
      return { open: null, ended }
    })
  // Holds back what was not sent yet. Each service settles its own receipts. A run that
  // had already ended answers as it is, repeating is harmless.
  async function cancel(actor: Principal, site: WorkspaceId, id: string): Promise<Run> {
    const run = await get(actor, site, id)
    switch (run.kind) {
      case 'audit':
        if (goesOn(run.state)) await cancelAudit(db, actor, site, id as OperationId, { confirmed: true })
        break
      case 'metrics':
      case 'serp':
      case 'tracking':
        await cancelOrder(db, actor, site, 'keywords', id)
        break
      case 'domainSnapshot':
      case 'marketLinks':
        await cancelOrder(db, actor, site, 'market', id)
        break
      case 'localVolume':
      case 'discovery':
        await cancelOrder(db, actor, site, run.kind, id)
        break
      case 'domainCheck':
        await stopCheck(actor, run)
        break
      case 'linkCheck':
        if (run.state === 'running')
          await workspaceCommand(db, actor, site, (tx, s) => linkChecks.stop(tx, s, id))
        break
      case 'visibility':
      case 'area':
      case 'agent': {
        const kind = run.kind
        const done = await workspaceCommand(db, actor, site, (tx, s) => runs.cancel(tx, s, kind, id))
        if (done === 'already_sent') throw new Fault('conflict', { reason: 'already_sent' })
        if (done === 'forbidden' || done === 'not_found') throw new Fault(done)
        break
      }
      case 'answerLab':
        if (goesOn(run.state)) await stopLabOrder(db, actor, site, id)
        break
      case 'websiteAnalysis':
        // Its groups that were not sent yet. A group on its way is still paid.
        if (goesOn(run.state))
          await workspaceCommand(db, actor, site, (tx, s) => websiteKnowledge.cancel(tx, s, id))
        break
      case 'companyBrief':
      case 'reviewAnswer':
      case 'contentComparison':
      case 'studyWording':
        if (run.state === 'running') throw new Fault('conflict', { reason: 'already_sent' })
    }
    return get(actor, site, id)
  }
  async function stopCheck(actor: Principal, run: Run, org?: OrganizationId) {
    const { number } = run
    if (number === null) throw new Fault('not_found')
    const stop = async (tx: Tx, team: OrganizationId) => {
      if ((await runs.stopCheck(tx, team, number, run.id)) === null) throw new Fault('not_found')
    }
    if (run.workspaceId)
      return workspaceCommand(db, actor, run.workspaceId, (tx, scope) => stop(tx, scope.org))
    if (!org) throw new Fault('not_found')
    await db.write(actor, async (tx) => {
      if (actor.kind === 'session' && actor.expectedAccess) await organizationAccess(tx, actor, org)
      await stop(tx, org)
    })
  }

  const organization = {
    list: (actor: Principal, org: OrganizationId, input: OrganizationRunQuery = {}) =>
      db.read(actor, async (tx) => {
        const { sites, ...query } = OrganizationRunQuery.parse(input)
        const scopes = (await websites(tx, org)).filter(({ site }) => !sites || sites.includes(site))
        if (sites && scopes.length < new Set(sites).size) throw new Fault('not_found')
        const f = filter(query)
        const found = sites ? [] : await runReader(tx, { org }, f)
        for (const scope of scopes) found.push(...(await siteRuns(tx, scope, f)))
        return page(found, query.limit)
      }),
    get: (actor: Principal, org: OrganizationId, id: string) =>
      db.read(actor, async (tx) => {
        const scopes = await websites(tx, org)
        const [own] = await runReader(tx, { org }, { id, size: 1 })
        if (own) return own
        for (const scope of scopes) {
          const [run] = await siteRuns(tx, scope, { id, size: 1 })
          if (run) return run
        }
        throw new Fault('not_found')
      }),
    async cancel(actor: Principal, org: OrganizationId, id: string): Promise<Run> {
      const run = await organization.get(actor, org, id)
      if (run.workspaceId) return cancel(actor, run.workspaceId, id)
      await stopCheck(actor, run, org)
      return organization.get(actor, org, id)
    },
  }
  return { list, get, openOf, cancel, organization }
}
