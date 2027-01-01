import { createHash } from 'node:crypto'
import { z } from 'zod'
import { comparisonTools } from '@crawlfoundry/contracts/agent/content-comparison'
import {
  answerSizes,
  Frame,
  frame,
  instant,
  type AgentArea,
  type AgentRight,
  type Missing,
} from '@crawlfoundry/contracts/agent/common'
import type { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import type { DataSupplier, DataSources } from '@crawlfoundry/contracts/data-suppliers'
import {
  addresses,
  agentConnections,
  consentMissing,
  dataSourceService,
  Fault,
  guarded,
  withCause,
  type PurchaseService,
} from '../index.ts'
import { logContext, logged } from '../log.ts'
import { agents, agentTeam, chat, listScopes, type Database } from '@crawlfoundry/database'
import type { ErrorCode } from '@crawlfoundry/contracts/errors'
import { issueOf, textIssue } from './field-issues.ts'
import { checked, programInput } from './transport.ts'
import { homeOf } from './home.ts'
import { requireKnown } from './known.ts'
import {
  wholeTeam,
  connecting,
  readsDirectory,
  everyField,
  isShared,
  type Actor,
  type ChatActor,
  type ConnectionActor,
  type PersonActor,
  isConnection,
  type RunActor,
  type RunAccess,
  readable,
  type Answer,
  type Call,
  type CallSite,
  type Capability,
  type Channel,
  type Place,
  type Reach,
} from './registry.ts'

// Who calls: the connection behind the sign-in and the websites it reaches now.
export type ConnectionCaller = agentConnections.OpenConnection & {
  db: Database
  knowledge: Call['knowledge']
  codeFor: (error: unknown) => ErrorCode
  purchases: PurchaseService
  actor: ConnectionActor
  channel: Channel
  origin: string
}
export type RunCaller = Pick<ConnectionCaller, 'db' | 'knowledge' | 'origin' | 'organizationPath'> & {
  channel: 'own_agent'
  actor: RunActor
  sites: [CallSite]
  connection: RunAccess
  purchases?: never
  scope: agents.OwnCatalog
}
type ChatCaller = Omit<RunCaller, 'actor' | 'scope'> & { actor: ChatActor | PersonActor }
export type Caller = ConnectionCaller | RunCaller
type Reader = Caller | ChatCaller

// allowed: what the field takes, if a short list says it.
export const wrong = (path: string, issue: string, allowed?: readonly string[]) =>
  new Fault('invalid_request', { fields: [issueOf(path, issue, allowed)] })

export const holds = ({ connection }: Pick<Caller, 'connection'>, area: Place, right: AgentRight) =>
  isShared(area)
    ? Object.values(connection.rights).some((rights) => rights.includes(right))
    : (connection.rights[area]?.includes(right) ?? false)

// REST names a website by its ID, a tool also by its domain or, with a single one, not at all.
export function chooseSite({ sites, channel }: Reader, wanted: unknown): CallSite {
  if (wanted === undefined) {
    const [only, ...others] = sites
    if (!only || others.length) {
      const names = sites.map(({ domain }) => domain).filter((name) => name.length <= 120)
      throw new Fault('invalid_request', {
        fields: [issueOf('site', 'required', names)],
        callWith: channel === 'mcp' ? 'sites_list' : 'GET /api/v1/sites',
      })
    }
    return only
  }
  if (typeof wanted !== 'string') throw wrong('site', 'invalid_type')
  const found = agentConnections.resolveSite(sites, wanted)
  // The same for a website of somebody else and for one that does not exist.
  if (!found)
    throw new Fault('not_found', {
      fields: [
        issueOf(
          'site',
          'unknown',
          sites.map(({ domain }) => domain).filter((name) => name.length <= 120),
        ),
      ],
    })
  if (found === 'ambiguous') throw wrong('site', 'ambiguous')
  return found
}

// A connection for several customers works on a website with the grant of its customer.
export async function enterSite(caller: ConnectionCaller, site: WorkspaceId): Promise<ConnectionCaller> {
  return { ...caller, ...(await scopeSite(caller, site)) }
}

async function scopeSite(
  caller: Pick<ConnectionCaller, 'connection' | 'db' | 'actor'>,
  site: WorkspaceId,
) {
  const customer = caller.connection.sites.find(({ id }) => id === site)?.customerId
  if (!customer) throw new Fault('not_found')
  const actor = { ...caller.actor, targetSite: site, targetCustomer: customer }
  const scoped = await agentConnections.openConnection(caller.db, actor)
  if (
    !scoped ||
    scoped.connection.organizationId !== caller.connection.organizationId ||
    scoped.connection.customerId !== customer ||
    !scoped.sites.some((entry) => entry.id === site)
  )
    throw new Fault('not_found')
  return { ...scoped, actor }
}

export async function overviewCall(call: Call<'organization'>, id: WorkspaceId): Promise<Call> {
  const { db, actor, connection } = call
  if (!isConnection(actor) || !connection.id) throw new Fault('forbidden')
  const scoped = connection.selection
    ? await scopeSite({ db, actor, connection }, id)
    : { ...(await agentConnections.openConnection(db, actor)), actor }
  const site = scoped.sites?.find((s) => s.id === id)
  if (!site || scoped.connection?.organizationId !== connection.organizationId)
    throw new Fault('not_found')
  if (!holds({ connection: scoped.connection }, 'sites', 'read')) throw new Fault('forbidden')
  const rights = scoped.connection
  const person = scoped.actor
  const as: Call['as'] = (area, right) =>
    right === 'read' && holds({ connection: rights }, area, right)
      ? { ...person, area, right }
      : undefined
  return {
    ...call,
    site,
    connection: scoped.connection,
    actor: { ...person, area: 'sites', right: 'read' },
    reader: { ...person, area: 'any', right: 'read' },
    as,
    within(area) {
      const current = as(area, 'read')
      if (!current) throw new Fault('forbidden')
      return current
    },
  }
}

// A cursor only continues the question it came from. It carries no rights, every
// page is authorized like the first. The third value is how many rows there were, null for a
// list that does not count them.
const Position = z.tuple([z.string(), z.string().max(1000), z.int().min(0).nullable().optional()])
function fingerprint(
  capability: Capability,
  site: WorkspaceId | undefined,
  query: object,
  connection: Reader['connection'],
) {
  const key: unknown[] = [capability.id, site ?? null, query]
  if (['runs.list', 'runs.organization.list', 'team.billing_report'].includes(capability.id)) {
    const rights = Object.entries(connection.rights)
      .map(([area, values]) => [area, ...values.toSorted()].join('/'))
      .sort()
    const sites = connection.sites.map(({ id, customerId }) => [id, customerId].join('/')).sort()
    key.push(connection.id, rights, sites)
  }
  const text = JSON.stringify(key)
  return createHash('sha256').update(text).digest('base64url').slice(0, 12)
}
function seal(mark: string, next: string, total: number | null | undefined) {
  return Buffer.from(JSON.stringify([mark, next, total ?? null])).toString('base64url')
}
function unseal(mark: string, cursor: string) {
  let raw: unknown
  try {
    raw = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
  } catch {
    throw wrong('cursor', 'invalid_value')
  }
  const position = Position.safeParse(raw)
  if (!position.success || position.data[0] !== mark) throw wrong('cursor', 'invalid_value')
  const [, after, total = null] = position.data
  return { after, total }
}
const Paged = z.object({
  limit: z.int().optional(),
  cursor: z.string().optional(),
  fields: z.array(z.string()).optional(),
})
type Chosen = ReadonlySet<string> | undefined
// A figure never leaves without saying who measured it and on which scale.
const always = ['metricsOrigin', 'scale']
function choose(data: Record<string, unknown>, kept: Chosen) {
  if (!kept || !Array.isArray(data.items)) return data
  return {
    ...data,
    items: data.items.map((row: object) =>
      Object.fromEntries(Object.entries(row).filter(([name]) => kept.has(name))),
    ),
  }
}
// Whether a path such as 'items.phrase' leads to anything in this answer, in any of its rows.
function delivered(value: unknown, path: readonly string[]): boolean {
  if (value === null || value === undefined || value === '') return false
  if (Array.isArray(value)) return value.some((entry) => delivered(entry, path))
  const [name, ...rest] = path
  if (name === undefined) return typeof value !== 'object' || Object.keys(value).length > 0
  return (
    typeof value === 'object' &&
    Object.hasOwn(value, name) &&
    delivered((value as Record<string, unknown>)[name], rest)
  )
}
const isHeld = ({ reason }: Missing) => reason === 'not_shared'
// The second supplier has a consent of its own and names it itself.
const isFirstHeld = (entry: Missing) => isHeld(entry) && entry.next !== connecting.second
// Nobody asked for the columns that were left out, so nothing is said about them.
function explained(
  all: readonly Missing[],
  columns: readonly string[],
  kept: Chosen,
  unconfirmed: boolean,
) {
  // The cause is the same for all of them and told once.
  const held = unconfirmed ? all.find(isFirstHeld) : undefined
  const missing = all.map((entry) =>
    entry.reason === 'not_connected'
      ? { next: connecting.person, ...entry }
      : entry.reason === 'not_configured'
        ? { next: connecting.source, ...entry }
        : entry === held
          ? { ...entry, next: connecting.consent }
          : entry,
  )
  if (!kept) return missing
  const out = new Set(columns.filter((name) => !kept.has(name)))
  // 'assistants.openai' stands beside the rows and is not their column of the same name.
  const column = (name: string) => (name.startsWith('items.') ? (name.split('.')[1] ?? '') : name)
  return missing.flatMap(({ fields, ...why }) => {
    const left = fields.filter((name) => !out.has(column(name)))
    return left.length ? [{ fields: left, ...why }] : []
  })
}

// Long rows end an answer before the limit. Without a word a program takes them for all of them.
const cutAfter = (rows: number) => `Cut after ${rows} rows to stay readable. next goes on.`
// Rows are counted from the start of the list, so one that came or went moves all behind it.
const moved = (before: number, now: number) =>
  `The list had ${before} rows on the page before and now has ${now}. Rows may be missing or repeated, read it again without cursor.`
function noteOf(
  { data, next, total }: Answer<Record<string, unknown>>,
  limit: number,
  before: number | null,
) {
  const rows = Array.isArray(data.items) ? data.items.length : limit
  const notes = next && rows < limit ? [cutAfter(rows)] : []
  if (before !== null && typeof total === 'number' && total !== before)
    notes.unshift(moved(before, total))
  return notes.length ? { note: notes.join(' ') } : {}
}
function framed(
  caller: Reader,
  capability: Capability,
  site: CallSite | undefined,
  answer: Answer<Record<string, unknown>>,
  mark: string,
  chosen: Chosen,
  limit: number,
  // How many rows the list had when the page before was read.
  before: number | null,
  unconfirmed = false,
  origin?: DataSupplier,
) {
  const { period, next, link, total = null } = answer
  const path = site?.path ?? caller.organizationPath
  const data = choose(checked(capability.output, answer.data), chosen)
  const rest = checked(Frame, {
    site: site ? { id: site.id, domain: site.domain } : null,
    period: period
      ? { ...period.period, compare: period.compare ?? null, interval: period.interval ?? null }
      : null,
    asOf: answer.asOf ? instant(answer.asOf) : null,
    source: answer.source ?? null,
    ...(origin && { origin }),
    coverage: answer.coverage ?? null,
    missing: explained(answer.missing ?? [], capability.columns, chosen, unconfirmed),
    cost: { cents: answer.cents ?? 0, currency: 'EUR' },
    page: capability.paged
      ? { next: next ? seal(mark, next, total) : null, total, ...noteOf(answer, limit, before) }
      : null,
    link:
      link === undefined || caller.actor.kind === 'chat'
        ? null
        : addresses.appUrl(caller.origin, path + link),
    untrusted: capability.untrusted.filter((name) => delivered(data, name.split('.'))),
  })
  return { ...rest, data }
}
export type Framed = z.infer<typeof Frame> & { data: Record<string, unknown> }
// How many rows of an answer fit, one at least. Undefined: all of them.
function fitting(answer: Framed, room: number) {
  const { items } = answer.data
  if (!Array.isArray(items) || items.length < 2) return undefined
  const frame = JSON.stringify({ ...answer, data: { ...answer.data, items: [] } }).length
  const over = (space: number) => {
    let size = frame
    return items.findIndex((row) => (size += JSON.stringify(row).length + 1) > space)
  }
  if (over(room) < 0) return undefined
  // An answer that ends early also says so.
  return Math.max(over(room - JSON.stringify({ note: cutAfter(items.length) }).length), 1)
}
// SQL already binds the turn of a chat to one area and a person to the live role.
const fixed = (actor: Reader['actor']): actor is ChatActor | PersonActor =>
  actor.kind === 'chat' || actor.kind === 'session'
export const frameNames = ['data', ...Object.keys(frame)]
// The loop of an agent cuts an answer after 16,000 characters. Rows behind the cut would be lost,
// because page.next goes on after them.
const runRoom = 14_000

// Areas whose bought figures come from a supplier of SEO data.
const suppliedAreas: readonly Place[] = ['keywords', 'research', 'domains', 'backlinks']
export type Target = { site?: unknown; organization?: string | undefined }
// A named period ends on the last day with data, exact days today at the latest.
async function end(capability: Capability, call: Call<Reach>, query: Record<string, unknown>) {
  const measured = query.from || query.to ? undefined : await capability.through?.(call, query)
  return measured || (await capability.today?.(call)) || call.today
}
type Reached = (place: { site?: WorkspaceId; area?: AgentArea; actor?: ConnectionActor }) => void

async function resolveCaller(
  initial: Reader,
  capability: Capability,
  target: Target,
  reached: Reached,
  raw: unknown,
) {
  if (initial.channel === 'own_agent') {
    if (target.organization !== undefined) throw new Fault('not_found')
    return { caller: initial, selected: chooseSite(initial, target.site) }
  }
  let caller = initial
  if (target.organization !== undefined && target.organization !== caller.connection.organizationId)
    throw new Fault('not_found')
  // A selection error can name websites. Check again on the selected customer below.
  if (!holds(caller, capability.area, 'read')) throw new Fault('forbidden')
  const grouped = caller.connection.selection && !readsDirectory(capability.id)
  // A check's website can select the customer. The input and membership are checked again below.
  const check = ['backlinks.organization_preview_domain_check', 'ai_visibility.checks'].includes(
    capability.id,
  )
  let wanted = target.site
  if (grouped && check && wanted === undefined && raw && typeof raw === 'object' && 'websiteId' in raw)
    wanted = raw.websiteId
  const selected = grouped || capability.reach === 'site' ? chooseSite(caller, wanted) : undefined
  if (selected) reached({ site: selected.id })
  if (grouped && selected) {
    caller = await enterSite(caller, selected.id)
    reached({ actor: caller.actor })
    // /me names the credential. Work and its records belong to the child.
    if (capability.id === 'sites.connection') caller.connection.id = initial.connection.id
  }
  return { caller, selected }
}

async function checkTeam(caller: Reader, capability: Capability) {
  const { db, connection } = caller
  const { area, right } = capability
  if (wholeTeam(capability.id)) {
    if (
      !isConnection(caller.actor) ||
      (area !== 'team' && area !== 'actions') ||
      (right !== 'read' && right !== 'run') ||
      !(await db.read({ ...caller.actor, area, right }, (tx) =>
        agentTeam.whole(tx, connection.organizationId, area, right),
      ))
    )
      throw new Fault('not_found')
  }
}

const comparisons = new Set<string>(Object.values(comparisonTools))

function comparisonRights(caller: Reader, { area, right, id }: Capability) {
  if (
    !holds(caller, area, 'read') ||
    !holds(caller, area, right) ||
    !holds(caller, 'research', 'read') ||
    (right === 'buy' && !holds(caller, 'research', 'buy')) ||
    (id === comparisonTools.task && !holds(caller, 'actions', 'write'))
  )
    throw new Fault('forbidden')
}

function validatedInput(schema: Capability['input']['api'], raw: unknown) {
  const value = programInput(schema, raw)
  const broken = textIssue(value)
  if (broken) throw new Fault('invalid_request', { fields: [broken] })
  return value
}

async function perform(
  initial: Reader,
  capability: Capability,
  target: Target,
  raw: unknown,
  reached: Reached,
) {
  const { area, right, reach } = capability
  const channel = initial.channel === 'own_agent' ? 'mcp' : initial.channel
  const comparison = comparisons.has(capability.id)
  if (comparison) comparisonRights(initial, capability)
  const early = comparison ? validatedInput(capability.input[channel], raw) : undefined
  const { caller, selected } = await resolveCaller(initial, capability, target, reached, raw)
  const { origin, db, purchases, connection } = caller
  const site = reach === 'site' ? caller.sites.find((entry) => entry.id === selected?.id) : undefined
  if (reach === 'site' && !site) throw new Fault('not_found')
  if (!holds(caller, area, right)) throw new Fault('forbidden')
  // A missing right answers first, a wrong input before the whole organization is asked for.
  if (comparison && caller !== initial) comparisonRights(caller, capability)
  const value = early ?? validatedInput(capability.input[channel], raw)
  await checkTeam(caller, capability)
  const query: Record<string, unknown> = { ...value }
  const { limit, cursor, fields } = Paged.parse(capability.paged ? value : {})
  if (capability.paged) for (const name of ['limit', 'cursor', 'fields']) delete query[name]
  const reader: Actor = fixed(caller.actor)
    ? caller.actor
    : { ...caller.actor, area: 'any', right: 'read' }
  const left = capability.home.filter((name) => query[name] === undefined)
  if (site && left.length) {
    const home = await homeOf({ db, actor: reader, site })
    const none = left.filter((name) => !home[name])
    if (none.length)
      throw new Fault('invalid_request', { fields: none.map((name) => issueOf(name, 'required')) })
    for (const name of left) query[name] = home[name]
  }
  const mark = fingerprint(capability, selected?.id, query, connection)
  const position = cursor === undefined ? undefined : unseal(mark, cursor)
  const as = (area: AgentArea, right: AgentRight): Actor | undefined => {
    if (!holds(caller, area, right)) return undefined
    if (fixed(caller.actor))
      return right === 'read' && area === capability.area ? caller.actor : undefined
    if (caller.channel === 'own_agent') return right === 'read' ? { ...caller.actor, area } : undefined
    return { ...caller.actor, area, right }
  }
  const today = new Date().toISOString().slice(0, 10)
  const chosen = fields ?? capability.brief
  const kept = chosen && !chosen.includes(everyField) ? new Set(['id', ...always, ...chosen]) : undefined
  // Asked once for all pages of a call, and only where a figure was bought.
  let sources: Promise<DataSources> | undefined
  const leading: Call['leading'] = async (kind) => {
    if (!site) return undefined
    const { second, kinds } = await (sources ??= dataSourceService(db).website(reader, site.id))
    return second ? kinds.find((entry) => entry.kind === kind)?.leading : undefined
  }
  const originOf = async ({ origin, source }: Answer<unknown>) => {
    if (origin || !suppliedAreas.includes(area)) return origin
    if (source !== 'purchased' && source !== 'mixed') return undefined
    const first = await leading(capability.supplied ?? 'keywordMetrics')
    return first && (capability.supplied ? first : 'dataforseo')
  }
  const call: Call<Reach> = {
    knowledge: caller.knowledge,
    db,
    actor:
      caller.channel === 'own_agent'
        ? caller.actor
        : isShared(area)
          ? right === 'read'
            ? reader
            : { ...caller.actor, right }
          : { ...caller.actor, area, right },
    channel,
    connection,
    ...(caller !== initial && initial.connection.id && { parentConnectionId: initial.connection.id }),
    // The reach of the capability decides whether run expects a website.
    site,
    origin,
    page: {
      limit: limit ?? capability.usual[channel],
      after: position?.after ?? null,
      fields: kept ? [...kept] : null,
    },
    ...{ today, through: today },
    as,
    within(area) {
      reached({ area })
      const actor = as(area, right)
      if (!actor) throw new Fault('forbidden')
      return actor
    },
    reader,
    purchases,
    leading,
  }
  const through =
    'period' in capability.input[channel].shape ? await end(capability, call, query) : today
  let unconfirmed: Promise<boolean> | undefined
  const answered = async (page: Call<Reach>['page']) => {
    // Many ways lead to a watched keyword. Whichever was refused names the paid schedule.
    const answer = await guarded(capability.run({ ...call, page, through }, query))
    if (answer.missing?.some(isFirstHeld)) unconfirmed ??= consentMissing(db, caller.actor)
    const { limit } = call.page
    const before = position?.total ?? null
    const origin = await originOf(answer)
    const result = framed(
      ...([caller, capability, site, answer, mark, kept, limit, before] as const),
      ...([await unconfirmed, origin] as const),
    )
    return { result, markRead: answer.markRead }
  }
  const finalPage = async () => {
    const first = await answered(call.page)
    const { items } = first.result.data
    if (right === 'read' && !(Array.isArray(items) && items.length)) await requireKnown(call, query)
    if (channel !== 'mcp' || !capability.paged || right !== 'read') return first
    const most = caller.channel === 'own_agent' ? runRoom : answerSizes.most
    const rows = fitting(first.result, limit === undefined ? answerSizes.usual : most)
    return rows === undefined ? first : answered({ ...call.page, limit: rows })
  }
  const answer = await finalPage()
  if (answer.markRead) await guarded(answer.markRead())
  return answer.result
}

export async function authorizeRun({ db, actor, scope }: RunCaller) {
  const current = await db.read(actor, agents.ownCatalog)
  if (
    !current ||
    current.site !== scope.site ||
    current.agent_id !== scope.agent_id ||
    current.type !== scope.type ||
    current.org !== scope.org ||
    scope.modules.some((name) => !current.modules.includes(name))
  )
    throw new Fault('forbidden')
}

async function executeRun(caller: RunCaller, entry: Capability, target: Target, raw: unknown) {
  const { type, areas, site } = caller.scope
  if (caller.actor.kind !== 'own_agent' || caller.sites.length !== 1 || caller.sites[0].id !== site)
    throw new Fault('forbidden')
  if (!readable(type, areas, entry)) throw new Fault('forbidden')
  const actor = { ...caller.actor, capability: entry.id, area: entry.area }
  const scoped = { ...caller, actor }
  await authorizeRun(scoped)
  try {
    return await perform(scoped, entry, target, raw, () => undefined)
  } finally {
    await authorizeRun(scoped)
  }
}

// The one way into every capability, whether REST or a tool asks for it.
export async function execute(
  caller: Caller,
  capability: Capability,
  target: Target,
  raw: unknown,
): Promise<Framed> {
  if (caller.channel === 'own_agent') return executeRun(caller, capability, target, raw)
  if (caller.actor.kind !== caller.channel) throw new Fault('forbidden')
  const started = performance.now()
  let site: WorkspaceId | null = null
  // A shared place names its area once it is known what the call touches.
  let area: AgentArea = isShared(capability.area) ? 'sites' : capability.area
  let actor = caller.actor
  const note = (outcome: string) =>
    agentConnections
      .noteCall(caller.db, actor, {
        site,
        area,
        right: capability.right,
        capability: capability.id,
        outcome,
        milliseconds: Math.round(performance.now() - started),
        requestId: String(logContext().requestId),
      })
      // An answer that exists is given even when its record fails.
      .catch(logged('connection.note_failed'))
  try {
    const result = await perform(caller, capability, target, raw, (place) => {
      actor = place.actor ?? actor
      site = place.site ?? site
      area = place.area ?? area
    })
    if (capability.id !== 'sites.disconnect') await note('ok')
    return result
  } catch (error) {
    await note(caller.codeFor(error))
    throw await withCause(caller.db, actor, error)
  }
}

export async function executeChat(
  db: Database,
  knowledge: Call['knowledge'],
  origin: string,
  lease: chat.Lease,
  entry: Capability,
  input: Record<string, unknown>,
) {
  if (isShared(entry.area) || !readable('chat', [entry.area], entry)) throw new Fault('forbidden')
  const actor = chat.principal(lease, entry.area, entry.id)
  const authorize = () =>
    db.read(actor, async (tx) => {
      const [s] = await listScopes(tx, lease.workspaceId)
      if (!s || s.org !== lease.organizationId || s.site !== lease.workspaceId || s.writable)
        throw new Fault('forbidden')
      return s
    })
  const { site: id, domain, org } = await authorize()
  const caller: ChatCaller = {
    db,
    knowledge,
    origin,
    actor,
    channel: 'own_agent',
    organizationPath: addresses.appPaths.dashboard(),
    sites: [{ id, domain, path: addresses.appPaths.dashboard() }],
    connection: {
      organizationId: org,
      sites: [{ id, domain }],
      rights: { [entry.area]: ['read'] },
    },
  }
  const answer = await perform(caller, entry, { site: id }, input, () => undefined)
  await authorize()
  return answer
}

// The figures below an own question, read again with the live rights of the person who asked. The
// caller checked the website and the module of the area.
export function executePerson(
  db: Database,
  knowledge: Call['knowledge'],
  origin: string,
  actor: PersonActor,
  site: CallSite & { organizationId: OrganizationId },
  entry: Capability,
  input: Record<string, unknown>,
) {
  if (isShared(entry.area) || !readable('chat', [entry.area], entry)) throw new Fault('forbidden')
  const { organizationId, ...own } = site
  const caller: ChatCaller = {
    ...{ db, knowledge, origin, actor, channel: 'own_agent', organizationPath: own.path },
    sites: [own],
    connection: {
      organizationId,
      sites: [{ id: own.id, domain: own.domain }],
      rights: { [entry.area]: ['read'] },
    },
  }
  return perform(caller, entry, { site: own.id }, input, () => undefined)
}
