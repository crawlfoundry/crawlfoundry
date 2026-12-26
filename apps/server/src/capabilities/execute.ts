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
import {
  addresses,
  agentConnections,
  consentMissing,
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
export async function openCaller(
  { db, purchases }: Pick<Caller, 'db' | 'purchases'>,
  actor: Awaited<ReturnType<Services['actor']>>,
  origin: string,
): Promise<Caller | undefined> {
  if (actor.kind === 'session') return undefined
  const open = await agentConnections.openConnection(db, actor)
  return open && { ...open, db, purchases, actor, channel: actor.kind, origin }
}
export const holds = ({ connection }: Pick<Caller, 'connection'>, area: Place, right: AgentRight) =>
  isShared(area)
    ? Object.values(connection.rights).some((rights) => rights.includes(right))
    : (connection.rights[area]?.includes(right) ?? false)

// REST names a website by its ID, a tool also by its domain or, with a single one, not at all.
function chooseSite({ sites }: Caller, wanted: unknown): CallSite {
  if (wanted === undefined) {
    const [only, ...others] = sites
    if (!only || others.length) {
      const names = sites.map(({ domain }) => domain)
      throw wrong('site', 'required', names)
    }
    return only
  }
  if (typeof wanted !== 'string') throw wrong('site', 'invalid_type')
  const name = wanted.trim().toLowerCase()
  const [found, ...others] = sites.filter((site) => site.id === name || site.domain === name)
  // The same for a website of somebody else and for one that does not exist.
  if (!found)
    throw new Fault('not_found', {
      fields: [
        issueOf(
          'site',
          'unknown',
          sites.map(({ domain }) => domain),
        ),
      ],
    })
  if (others.length) throw wrong('site', 'ambiguous')
  return found
}

// A cursor only continues the question it came from. It carries no rights, every
// page is authorized like the first.
const Position = z.tuple([z.string(), z.string().max(1000)])
function fingerprint(capability: Capability, site: WorkspaceId | undefined, query: object) {
  const text = JSON.stringify([capability.id, site ?? null, query])
  return createHash('sha256').update(text).digest('base64url').slice(0, 12)
}
function seal(mark: string, next: string) {
  return Buffer.from(JSON.stringify([mark, next])).toString('base64url')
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
  return position.data[1]
}
const Paged = z.object({
  limit: z.int().optional(),
  cursor: z.string().optional(),
  fields: z.array(z.string()).optional(),
})
type Chosen = ReadonlySet<string> | undefined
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
// Nobody asked for the columns that were left out, so nothing is said about them.
function explained(
  all: readonly Missing[],
  columns: readonly string[],
  kept: Chosen,
  unconfirmed: boolean,
) {
  // The cause is the same for all of them and told once.
  const held = unconfirmed ? all.find(isHeld) : undefined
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
const cutAfter = (rows: number) => ({
  note: `Cut after ${rows} rows to stay readable. next goes on.`,
})
function cut(data: Record<string, unknown>, next: string | null | undefined, limit: number) {
  const rows = Array.isArray(data.items) ? data.items.length : limit
  return next && rows < limit ? cutAfter(rows) : {}
}
function framed(
  caller: Caller,
  capability: Capability,
  site: CallSite | undefined,
  answer: Answer<Record<string, unknown>>,
  mark: string,
  chosen: Chosen,
  limit: number,
  unconfirmed = false,
) {
  const { period, next, link } = answer
  const path = site?.path ?? caller.organizationPath
  const data = choose(checked(capability.output, answer.data), chosen)
  const rest = checked(Frame, {
    site: site ? { id: site.id, domain: site.domain } : null,
    period: period
      ? { ...period.period, compare: period.compare ?? null, interval: period.interval ?? null }
      : null,
    asOf: answer.asOf ? instant(answer.asOf) : null,
    source: answer.source ?? null,
    coverage: answer.coverage ?? null,
    missing: explained(answer.missing ?? [], capability.columns, chosen, unconfirmed),
    cost: { cents: answer.cents ?? 0, currency: 'EUR' },
    page: capability.paged
      ? { next: next ? seal(mark, next) : null, total: answer.total ?? null, ...cut(data, next, limit) }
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
  return Math.max(over(room - JSON.stringify(cutAfter(items.length)).length), 1)
}
export const frameNames = ['data', ...Object.keys(frame)]

export type Target = { site?: unknown; organization?: string | undefined }
async function perform(
  caller: Caller,
  capability: Capability,
  target: Target,
  raw: unknown,
  reached: (place: { site?: WorkspaceId; area?: AgentArea }) => void,
) {
  const { connection, channel, origin, db, purchases } = caller
  const { area, right, reach } = capability
  if (target.organization !== undefined && target.organization !== connection.organizationId)
    throw new Fault('not_found')
  const site = reach === 'site' ? chooseSite(caller, target.site) : undefined
  if (site) reached({ site: site.id })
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
  const mark = fingerprint(capability, site?.id, query)
  const as = (area: AgentArea, right: AgentRight): Actor | undefined =>
    holds(caller, area, right) ? { ...caller.actor, area, right } : undefined
  const today = new Date().toISOString().slice(0, 10)
  const chosen = fields ?? capability.brief
  const kept = chosen && !chosen.includes(everyField) ? new Set(['id', ...chosen]) : undefined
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
      after: cursor === undefined ? null : unseal(mark, cursor),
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
  }
  // Exact days stay as they are.
  const named = 'period' in capability.input[channel].shape && !query.from && !query.to
  const through = (named && (await capability.through?.(call, query))) || today
  let unconfirmed: Promise<boolean> | undefined
  const answered = async (page: Call<Reach>['page']) => {
    // Many ways lead to a watched keyword. Whichever was refused names the paid schedule.
    const answer = await guarded(capability.run({ ...call, page, through }, query))
    if (answer.missing?.some(isHeld)) unconfirmed ??= consentMissing(db, caller.actor)
    return framed(caller, capability, site, answer, mark, kept, call.page.limit, await unconfirmed)
  }
  const found = await answered(call.page)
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
  const note = (outcome: string) =>
    agentConnections
      .noteCall(caller.db, caller.actor, {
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
      site = place.site ?? site
      area = place.area ?? area
    })
    await note('ok')
    return result
  } catch (error) {
    await note(codeFor(error))
    throw await withCause(caller.db, caller.actor, error)
  }
}
