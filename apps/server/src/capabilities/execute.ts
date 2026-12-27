import { createHash } from 'node:crypto'
import { z } from 'zod'
import {
  answerSizes,
  Frame,
  frame,
  instant,
  type AgentArea,
  type AgentRight,
  type Missing,
} from '@crawlfoundry/contracts/agent/common'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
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
} from '@crawlfoundry/core'
import { logContext, logged } from '@crawlfoundry/core/log'
import type { Database } from '@crawlfoundry/database'
import type { Services } from '../services.ts'
import { issueOf, textIssue } from '../field-issues.ts'
import { checked, codeFor, programInput } from '../transport.ts'
import { homeOf } from './home.ts'
import { requireKnown } from './known.ts'
import {
  connecting,
  everyField,
  isShared,
  type Actor,
  type Answer,
  type Call,
  type CallSite,
  type Capability,
  type Channel,
  type Place,
  type Reach,
} from './registry.ts'

// Who calls: the connection behind the sign-in and the websites it reaches now.
export type Caller = agentConnections.OpenConnection & {
  db: Database
  purchases: PurchaseService
  actor: Actor
  channel: Channel
  origin: string
}
// allowed: what the field takes, if a short list says it.
export const wrong = (path: string, issue: string, allowed?: readonly string[]) =>
  new Fault('invalid_request', { fields: [issueOf(path, issue, allowed)] })

// Undefined for a session and for a key of one website. Those keep their own ways.
// wanted: the website this call names, so that no other one has to be looked up.
export async function openCaller(
  { db, purchases }: Pick<Caller, 'db' | 'purchases'>,
  actor: Awaited<ReturnType<Services['actor']>>,
  origin: string,
  wanted?: string,
): Promise<Caller | undefined> {
  if (actor.kind === 'session') return undefined
  const open = await agentConnections.openConnection(db, actor, wanted)
  return open && { ...open, db, purchases, actor, channel: actor.kind, origin }
}
export const holds = ({ connection }: Pick<Caller, 'connection'>, area: Place, right: AgentRight) =>
  isShared(area)
    ? Object.values(connection.rights).some((rights) => rights.includes(right))
    : (connection.rights[area]?.includes(right) ?? false)

// REST names a website by its ID, a tool also by its domain or, with a single one, not at all.
export function chooseSite({ sites, channel }: Caller, wanted: unknown): CallSite {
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
export async function enterSite(caller: Caller, site: WorkspaceId): Promise<Caller> {
  const customer = caller.connection.sites.find(({ id }) => id === site)?.customerId
  if (!customer) throw new Fault('not_found')
  const actor = { ...caller.actor, targetSite: site, targetCustomer: customer }
  const scoped = await agentConnections.openConnection(caller.db, actor)
  if (!scoped) throw new Fault('not_found')
  return { ...caller, ...scoped, actor }
}

// A cursor only continues the question it came from. It carries no rights, every
// page is authorized like the first. The third value is how many rows there were, null for a
// list that does not count them.
const Position = z.tuple([z.string(), z.string().max(1000), z.int().min(0).nullable().optional()])
function fingerprint(capability: Capability, site: WorkspaceId | undefined, query: object) {
  const text = JSON.stringify([capability.id, site ?? null, query])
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
  return missing.flatMap(({ fields, ...why }) => {
    const left = fields.filter((name) => !out.has(name.replace(/^items\./, '').split('.')[0] ?? ''))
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
  caller: Caller,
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
    link: link === undefined ? null : addresses.appUrl(caller.origin, path + link),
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
export const frameNames = ['data', ...Object.keys(frame)]

// Areas whose bought figures come from a supplier of SEO data.
const suppliedAreas: readonly Place[] = ['keywords', 'research', 'domains', 'backlinks']
export type Target = { site?: unknown; organization?: string | undefined }
// A named period ends on the last day with data, exact days today at the latest.
async function end(capability: Capability, call: Call<Reach>, query: Record<string, unknown>) {
  const measured = query.from || query.to ? undefined : await capability.through?.(call, query)
  return measured || (await capability.today?.(call)) || call.today
}
type Reached = (place: { site?: WorkspaceId; area?: AgentArea; actor?: Actor }) => void

async function resolveCaller(initial: Caller, capability: Capability, target: Target, reached: Reached) {
  let caller = initial
  if (target.organization !== undefined && target.organization !== caller.connection.organizationId)
    throw new Fault('not_found')
  const grouped = caller.connection.selection && capability.id !== 'sites.list'
  const selected = grouped || capability.reach === 'site' ? chooseSite(caller, target.site) : undefined
  if (selected) reached({ site: selected.id })
  if (grouped && selected) {
    caller = await enterSite(caller, selected.id)
    reached({ actor: caller.actor })
    // /me names the credential. Work and its records belong to the child.
    if (capability.id === 'sites.connection') caller.connection.id = initial.connection.id
  }
  return { caller, selected }
}

async function perform(
  initial: Caller,
  capability: Capability,
  target: Target,
  raw: unknown,
  reached: Reached,
) {
  const { area, right, reach } = capability
  const { caller, selected } = await resolveCaller(initial, capability, target, reached)
  const { channel, origin, db, purchases, connection } = caller
  const site = reach === 'site' ? caller.sites.find((entry) => entry.id === selected?.id) : undefined
  if (reach === 'site' && !site) throw new Fault('not_found')
  if (!holds(caller, area, right)) throw new Fault('forbidden')
  const value = programInput(capability.input[channel], raw)
  const broken = textIssue(value)
  if (broken) throw new Fault('invalid_request', { fields: [broken] })
  const query: Record<string, unknown> = { ...value }
  const { limit, cursor, fields } = Paged.parse(capability.paged ? value : {})
  if (capability.paged) for (const name of ['limit', 'cursor', 'fields']) delete query[name]
  const reader: Actor = { ...caller.actor, area: 'any', right: 'read' }
  const left = capability.home.filter((name) => query[name] === undefined)
  if (site && left.length) {
    const home = await homeOf({ db, actor: reader, site })
    const none = left.filter((name) => !home[name])
    if (none.length)
      throw new Fault('invalid_request', { fields: none.map((name) => issueOf(name, 'required')) })
    for (const name of left) query[name] = home[name]
  }
  const mark = fingerprint(capability, selected?.id, query)
  const position = cursor === undefined ? undefined : unseal(mark, cursor)
  const as = (area: AgentArea, right: AgentRight): Actor | undefined =>
    holds(caller, area, right) ? { ...caller.actor, area, right } : undefined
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
    db,
    actor: isShared(area)
      ? right === 'read'
        ? reader
        : { ...caller.actor, right }
      : { ...caller.actor, area, right },
    channel,
    connection,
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
    return framed(
      ...([caller, capability, site, answer, mark, kept, limit, before] as const),
      ...([await unconfirmed, origin] as const),
    )
  }
  const found = await answered(call.page)
  if (right === 'read' && !(Array.isArray(found.data.items) && found.data.items.length))
    await requireKnown(call, query)
  if (channel !== 'mcp' || !capability.paged || right !== 'read') return found
  // Rows with long addresses fill the context of a program. page.next goes on after the last one.
  const rows = fitting(found, limit === undefined ? answerSizes.usual : answerSizes.most)
  return rows === undefined ? found : answered({ ...call.page, limit: rows })
}

// The one way into every capability, whether REST or a tool asks for it.
export async function execute(
  caller: Caller,
  capability: Capability,
  target: Target,
  raw: unknown,
): Promise<Framed> {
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
    await note('ok')
    return result
  } catch (error) {
    await note(codeFor(error))
    throw await withCause(caller.db, actor, error)
  }
}
