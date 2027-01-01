import { z } from 'zod'
import type { agentLabels } from '../agent-roles.ts'
import type { Knowledge } from './seo-knowledge.ts'
import {
  Cursor,
  pageSizes,
  type AgentArea,
  type AgentRight,
  type DataSource,
  type Interval,
  type Missing,
  type Period,
  type SiteRef,
  type Texts,
} from '@crawlfoundry/contracts/agent/common'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import type { Connection } from '@crawlfoundry/contracts/agent/connections'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { DataSupplier, SuppliedData } from '@crawlfoundry/contracts/data-suppliers'
import { Fault, type PurchaseService } from '../index.ts'
import type { Database, Principal } from '@crawlfoundry/database'

// One capability is described once. From it follow the REST endpoint, the entry
// in the OpenAPI document, the MCP tool, the check of the right and the record
// of the call (docs/adr/0020-agent-access.md).
export type Channel = keyof typeof pageSizes
export type ConnectionActor = Extract<Principal, { kind: 'api' | 'mcp' }>
export type RunActor = Extract<Principal, { kind: 'own_agent' }>
export type ChatActor = Extract<Principal, { kind: 'chat' }>
// The person who reads the answer to an own question again.
export type PersonActor = Extract<Principal, { kind: 'session' }>
export type Actor = ConnectionActor | RunActor | ChatActor | PersonActor
export const isConnection = (actor: Actor): actor is ConnectionActor =>
  actor.kind === 'api' || actor.kind === 'mcp'
export type RunAccess = Pick<Connection, 'organizationId' | 'rights'> & {
  id?: never
  sites: [Connection['sites'][number]]
}
// site: one website of the connection, named by the caller or the only one.
// organization: the organization of the connection. connection: the connection itself.
export type Reach = 'site' | 'organization' | 'connection'
export type CallSite = Omit<SiteRef, 'id'> & { id: WorkspaceId; path: string }
export type Call<R extends Reach = 'site'> = {
  readonly knowledge: Knowledge
  readonly db: Database
  // Hand this to the services. It names the area and right of this capability,
  // and SQL checks both against the connection in every transaction.
  readonly actor: Actor
  readonly channel: Channel
  readonly connection: Connection | RunAccess
  // The ID visible through /me when the call uses a customer grant.
  readonly parentConnectionId?: string
  readonly site: R extends 'site' ? CallSite : undefined
  readonly origin: string
  // Only with paged. after is what the capability answered as next. fields are the values of a
  // row that will be answered, null for all. Whoever has to work for a value reads them.
  readonly page: { limit: number; after: string | null; fields: string[] | null }
  // In UTC, as most data counts.
  readonly today: string
  // Where a period ends that is only named: the last day with data, today without a day of its own.
  readonly through: string
  // The same connection in another area, or undefined without that right.
  readonly as: (area: AgentArea, right: AgentRight) => Actor | undefined
  // Only for shared places, whose area is the one of the thing they touch. Refuses without
  // the right of this call there and names that area in the record.
  readonly within: (area: AgentArea) => Actor
  // Reads across every area this connection may read. SQL leaves out all others.
  readonly reader: Actor
  readonly purchases: PurchaseService | undefined
  // Who delivers this kind of data first. Undefined while only one supplier is connected.
  readonly leading: (kind: SuppliedData) => Promise<DataSupplier | undefined>
}
export function purchaseService(service: PurchaseService | undefined) {
  if (!service) throw new Fault('forbidden')
  return service
}
export type Answer<T> = {
  data: T
  // Only the final page may mark the notifications it contains.
  markRead?: () => Promise<unknown>
  period?: { period: Period; compare?: Period | null; interval?: Interval } | undefined
  asOf?: number | null | undefined
  source?: DataSource | undefined
  // Whose bought figures these are if they do not follow supplied of the capability.
  origin?: DataSupplier | undefined
  coverage?: { known: number; total: number; unmeasured?: number } | undefined
  missing?: Missing[] | undefined
  cents?: number | undefined
  next?: string | null | undefined
  total?: number | null | undefined
  // Path inside the website, such as '/keywords'.
  link?: string | undefined
}
// These belong to no area of their own. They need the right in the area of what they touch:
// the preview, the run, the entry or the source of the file.
const shared = ['purchases', 'runs', 'items', 'exports'] as const
export type Place = AgentArea | (typeof shared)[number]
export const isShared = (place: Place): place is (typeof shared)[number] =>
  shared.some((name) => name === place)
type Through<I> = (call: Call, input: I) => Promise<string | null>
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
type OwnRole = keyof typeof agentLabels
type Spec<I extends z.ZodObject, O extends z.ZodObject, R extends Reach> = {
  id: `${Place}.${string}`
  own?: readonly OwnRole[]
  right: AgentRight
  reach?: R
  title: Texts
  text: Texts
  input: I
  output: O
  // Adds limit, cursor and fields. data then holds its rows under items.
  paged?: true
  // The fields of a row most questions need. A wide list answers only these until fields asks for more.
  brief?: [string, ...string[]]
  // Rows of a tool answer without limit, for long rows: together less than 6,000 characters
  // (tests/db/capabilities.test.ts). The number for all of them if left out.
  usual?: number
  // Below /api/v1/sites/{siteId}, /organizations/{organizationId} or /api/v1.
  // Every {name} is a field of input.
  rest: { method: Method; path: string; status?: 200 | 202 }
  // Fields of data with text from websites or search, such as 'items.phrase'.
  untrusted?: string[]
  // The same call twice leaves the same state.
  idempotent?: true
  // It only adds and never replaces or removes what is there. Programs ask before the others.
  additive?: true
  // It reaches beyond the app: asks another service, reads a public page, opens a link or sends an e-mail.
  outward?: true
  // It names a price beside other things and buys nothing. PurchasePreview alone says so itself.
  prices?: true
  // Its bought figures come from whoever leads for this kind of data. Left out: from the first supplier.
  supplied?: SuppliedData
  // The last day with data. A period the caller only names, or leaves out, ends there.
  through?: Through<z.output<NoInfer<I>>>
  // A valid input. It is documentation and the call of tests/db/capabilities.test.ts,
  // which prepares the named rows in tests/capabilities/<area>.ts.
  example: z.input<NoInfer<I>>
  run: (call: Call<R>, input: z.output<NoInfer<I>>) => Promise<Answer<z.output<NoInfer<O>>>>
}
export type Capability = {
  id: string
  area: Place
  own?: readonly OwnRole[]
  right: AgentRight
  reach: Reach
  title: Texts
  text: Texts
  input: Record<Channel, z.ZodObject>
  output: z.ZodObject
  paged: boolean
  brief: string[] | undefined
  usual: Record<Channel, number>
  // The fields of a row, only with paged.
  columns: string[]
  rest: { method: Method; path: string; params: string[]; status: 200 | 202 }
  untrusted: string[]
  // Required fields a website brings itself when the caller leaves them out.
  home: HomeField[]
  idempotent: boolean
  additive: boolean
  outward: boolean
  // It names a price and buys nothing.
  prices: boolean
  through?: Through<Record<string, unknown>> | undefined
  supplied?: SuppliedData
  // The day it is where the area counts its days, UTC if left out. Exact days end there.
  today?: ((call: Call) => Promise<string>) | undefined
  example: Record<string, unknown>
  run: (call: Call<Reach>, input: Record<string, unknown>) => Promise<Answer<Record<string, unknown>>>
}

// Only directory reads may span the customers of a grouped connection.
export const wholeTeam = (id: string) =>
  [
    'team.invoices',
    'team.billing_report',
    'team.invoice_file',
    'team.member_spending',
    'team.modules',
    'team.installations',
    'team.closures',
    'actions.schedule_save',
  ].includes(id)
export const readsDirectory = (id: string) =>
  wholeTeam(id) ||
  ['sites.list', 'sites.figures', 'sites.my_activity', 'sites.my_budget', 'sites.disconnect'].includes(
    id,
  )
// Where the paths of a capability begin.
export const bases: Record<Reach, string> = {
  site: '/api/v1/sites/{siteId}',
  organization: '/api/v1/organizations/{organizationId}',
  connection: '/api/v1',
}
// GET and DELETE take their input from the address, the others from the body.
export const readsQuery = ({ rest }: Capability) => rest.method === 'GET' || rest.method === 'DELETE'

// What helps where a source is not connected. The first one is told unless a capability says more.
export const connecting = {
  person:
    'Only a person can connect this source, in the settings of the website in the app. Tell the user and go on without these values.',
  operator:
    'Only the operator of this installation can set up this source. Tell the user and go on without these values.',
  // The first one of not_configured.
  source:
    'The operator of this installation has to set up the source of this data in the settings under Operator, Providers. Tell the user and go on without these values.',
  // The one cause of not_shared that a person can remove at once.
  consent:
    'The administrator of this installation has not allowed it yet: settings, Operator, Providers, provider of SEO data, box "Connected programs may read purchased data and buy more". Tell the user.',
  second:
    'Programs get no data of SE Ranking yet. The administrator of this installation can allow it: settings, Operator, Providers, window of SE Ranking, box "Connected programs may read purchased data and buy more". Tell the user.',
} as const
// The country and language of the website, one of the settings every website may have.
const homeFields = ['market', 'language'] as const
export type HomeField = (typeof homeFields)[number]

// These names belong to the frame of a call.
const reserved = ['site', 'siteId', 'organizationId', 'view', 'action', 'limit', 'cursor', 'fields']
// Stops the start. The details are fields, the message stays constant.
export class InvalidCapability extends Error {
  readonly id: string
  readonly problem: string
  constructor(id: string, problem: string) {
    super('A capability is described wrongly')
    this.name = 'InvalidCapability'
    this.id = id
    this.problem = problem
  }
}
export function invariant(condition: unknown, id: string, problem: string): asserts condition {
  if (!condition) throw new InvalidCapability(id, problem)
}
function rowOf(id: string, output: z.ZodObject) {
  const items: unknown = output.shape.items
  invariant(items instanceof z.ZodArray, id, 'a paged answer needs items')
  const row: unknown = items.element
  invariant(row instanceof z.ZodObject, id, 'items must be plain objects')
  return Object.keys(row.shape)
}
// Asks for whole rows.
export const everyField = 'all'
function paging(channel: Channel, usual: number, columns: [string, ...string[]]) {
  const { most } = pageSizes[channel]
  return {
    limit: z
      .int()
      .min(1)
      .max(most)
      .optional()
      .describe(channel === 'mcp' ? `${usual} if left out.` : `Rows per page, ${usual} if left out.`),
    cursor: Cursor.optional().describe(
      'page.next of the answer before. Keep the other fields. Leave it out once page.note says the list changed.',
    ),
    fields: z
      .array(z.enum([everyField, ...columns]))
      .min(1)
      .max(columns.length)
      .optional()
      .describe('Fields of each row, or all.'),
  }
}
export function capability<I extends z.ZodObject, O extends z.ZodObject, R extends Reach = 'site'>(
  spec: Spec<I, O, R>,
): Capability {
  const { id, rest } = spec
  const names = Object.keys(spec.input.shape)
  const params = [...rest.path.matchAll(/\{(\w+)\}/g)].flatMap(([, name]) => (name ? [name] : []))
  for (const name of names) invariant(!reserved.includes(name), id, `${name} is reserved`)
  for (const name of params) invariant(names.includes(name), id, `${name} is no field of input`)
  // The runtime check behind the type: nobody registers a capability without them.
  invariant(spec.right, id, 'a right is missing')
  invariant(spec.example, id, 'an example is missing')
  invariant(spec.paged || !spec.brief, id, 'only a paged answer is brief')
  const shape = spec.input.shape as Partial<Record<string, z.ZodType>>
  const home =
    (spec.reach ?? 'site') === 'site'
      ? homeFields.filter((name) => shape[name]?.safeParse(undefined).success === false)
      : []
  const own = home.length
    ? spec.input.extend(
        Object.fromEntries(
          home.map((name) => {
            const field = spec.input.shape[name] as z.ZodType
            const text = [field.description, "The website's own if left out."].filter(Boolean).join(' ')
            return [name, field.optional().describe(text)]
          }),
        ),
      )
    : spec.input
  let input: Record<Channel, z.ZodObject> = { api: own, mcp: own }
  const usual = { api: pageSizes.api.usual, mcp: spec.usual ?? pageSizes.mcp.usual }
  const columns = spec.paged ? rowOf(id, spec.output) : []
  if (spec.paged) {
    const [first, ...others] = columns
    invariant(first, id, 'rows need fields')
    invariant(!columns.includes(everyField), id, `${everyField} is reserved`)
    for (const name of spec.brief ?? [])
      invariant(columns.includes(name), id, `${name} is no field of a row`)
    input = {
      api: own.extend(paging('api', usual.api, [first, ...others])),
      mcp: own.extend(paging('mcp', usual.mcp, [first, ...others])),
    }
  }
  invariant(spec.input.safeParse(spec.example).success, id, 'the example is invalid')
  return {
    id,
    area: id.slice(0, id.indexOf('.')) as Place,
    ...(spec.own && { own: spec.own }),
    right: spec.right,
    reach: spec.reach ?? 'site',
    title: spec.title,
    text: spec.text,
    input,
    output: spec.output,
    paged: spec.paged ?? false,
    brief: spec.brief,
    usual,
    columns,
    rest: { method: rest.method, path: rest.path, params, status: rest.status ?? 200 },
    untrusted: [
      ...(spec.untrusted ?? []),
      // Text from suppliers and saved places in a price, alone or inside another answer.
      ...(Object.is(spec.output, PurchasePreview)
        ? ['omitted.phrases', 'schedule.grid.location', 'exploration', 'comparison.charges.invoice']
        : []),
      ...(spec.output.shape.purchase instanceof z.ZodNullable &&
      Object.is(spec.output.shape.purchase.unwrap(), PurchasePreview)
        ? [
            'purchase.schedule.grid.location',
            'purchase.exploration',
            'purchase.comparison.charges.invoice',
          ]
        : []),
    ],
    home,
    idempotent: spec.idempotent ?? (spec.right === 'read' || ['PUT', 'DELETE'].includes(rest.method)),
    additive: spec.right === 'read' || (spec.additive ?? false),
    outward: spec.outward ?? false,
    prices: spec.prices ?? Object.is(spec.output, PurchasePreview),
    ...(spec.supplied && { supplied: spec.supplied }),
    ...(spec.through && { through: spec.through as Capability['through'] }),
    example: spec.example,
    // execute checked the input with the schema above, added what home names and knows the reach.
    run: (call, value) => spec.run(call, value as z.output<NoInfer<I>>),
  }
}

// A tool is one capability or several of the same right. view chooses between
// ways to read, action between ways to change. The first view is the usual one.
export type Tool = {
  name: string
  title: Texts
  text: Texts
  core: boolean
  additional?: true
  area: Place
  right: AgentRight
  reach: Reach
  choice: 'view' | 'action' | undefined
  uses: Map<string, Capability>
}
type Choices = { view: Record<string, Capability> } | { action: Record<string, Capability> }
type ToolInfo = { name: string; title: Texts; text: Texts; core?: true }
export function tool(info: ToolInfo, use: Capability | Choices): Tool {
  const [choice, uses] =
    'view' in use
      ? (['view', new Map(Object.entries(use.view))] as const)
      : 'action' in use
        ? (['action', new Map(Object.entries(use.action))] as const)
        : ([undefined, new Map([['', use]])] as const)
  const [first, ...others] = uses.values()
  invariant(first, info.name, 'a tool needs a capability')
  invariant(/^[a-z][a-z_]{2,39}$/.test(info.name), info.name, 'the name is invalid')
  for (const entry of others)
    invariant(
      entry.right === first.right && entry.area === first.area && entry.reach === first.reach,
      info.name,
      `${entry.id} differs in area, right or reach`,
    )
  return {
    ...info,
    core: info.core ?? false,
    area: first.area,
    right: first.right,
    reach: first.reach,
    choice,
    uses,
  }
}

// Keep the same scope and permission for every choice in a tool.
function additionalTools(area: Place, title: Texts, entries: Capability[]) {
  const groups = Map.groupBy(entries, (entry) => entry.reach + '_' + entry.right)
  return Array.from(groups, ([group, uses]) => {
    const first = uses[0]!
    const name = area + '_' + group
    if (uses.length === 1) return tool({ name, title: first.title, text: first.text }, first)
    const choices = Object.fromEntries(
      uses.map((use) => [use.id.slice(area.length + 1).replaceAll('.', '_'), use]),
    )
    invariant(Object.keys(choices).length === uses.length, name, 'duplicate choice')
    const describe = (language: keyof Texts) => uses.map((use) => use.title[language]).join(' · ')
    const text = { de: describe('de'), en: describe('en') }
    const bundle = tool(
      { name, title, text },
      first.right === 'read' ? { view: choices } : { action: choices },
    )
    return { ...bundle, additional: true as const }
  })
}

export type Area = { area: Place; title: Texts; tools: Tool[]; capabilities: Capability[] }
// rest: capabilities grouped by scope and right. through: the last day with data of all that
// take a period and name none themselves.
export function area(
  name: Place,
  title: Texts,
  {
    tools,
    rest = [],
    through,
    today,
  }: { tools: Tool[]; rest?: Capability[] } & Pick<Capability, 'through' | 'today'>,
): Area {
  const capabilities = [...tools.flatMap((entry) => [...entry.uses.values()]), ...rest]
  for (const entry of capabilities) {
    invariant(entry.area === name, entry.id, `it belongs into the file of ${entry.area}`)
    if (through && entry.reach === 'site') entry.through ??= through
    if (today && entry.reach === 'site') entry.today = today
  }
  return {
    area: name,
    title,
    tools: [...tools, ...additionalTools(name, title, rest)],
    capabilities,
  }
}

export type Registry = { areas: Area[]; tools: Tool[]; capabilities: Capability[] }
export function registry(areas: Area[]): Registry {
  const tools = areas.flatMap((entry) => entry.tools)
  const capabilities = areas.flatMap((entry) => entry.capabilities)
  const seen = new Set<string>()
  for (const key of [
    ...tools.map((entry) => entry.name),
    ...capabilities.map((entry) => entry.id),
    ...capabilities.map(
      ({ reach, rest }) => `${rest.method} ${reach} ${rest.path.replaceAll(/\{\w+\}/g, '{}')}`,
    ),
  ]) {
    invariant(!seen.has(key), key, 'it is registered twice')
    seen.add(key)
  }
  return { areas, tools, capabilities }
}

// The areas an own agent may read, each with what stays closed in it. Files belong to whoever
// claimed the task, and live visitors need the sealed access of the source.
const ownReads: Partial<Record<Place, string[]>> = {
  actions: [
    ...['actions.change', 'actions.changes', 'actions.repository', 'actions.runs', 'actions.run'],
    ...['actions.files', 'actions.contents'],
  ],
  audit: ['audit.public_status', 'audit.preview', 'audit.recheck_preview', 'audit.index_now'],
  search_console: ['search_console.connection', 'search_console.properties', 'search_console.bing'],
  visitors: ['visitors.sources', 'visitors.properties', 'visitors.live'],
  knowledge: [],
  content: [],
  keywords: [],
  competitors: [],
  domains: [],
  rankings: [],
}

// Only task proposals and submissions may write, even if a capability declares more roles.
export function allowedFor(role: OwnRole, capability: Capability): boolean {
  const { own, area, id, right, reach, rest, prices } = capability
  if (!own?.includes(role) || prices || rest.method === 'DELETE' || reach === 'organization')
    return false
  if (right === 'write')
    return area === 'actions' && (id === 'actions.create' || id === 'actions.submit')
  if (right !== 'read') return false
  return ownReads[area]?.includes(id) === false
}
// Site reads for chat only. Keep in sync with app.chat_reader.
const chatReads: Partial<Record<Place, string[]>> = {
  backlinks: [
    'backlinks.overview',
    'backlinks.history',
    'backlinks.composition',
    'backlinks.domains',
    'backlinks.links',
    'backlinks.anchors',
    'backlinks.pages',
    'backlinks.changes',
    'backlinks.sources',
    'backlinks.imports',
    'backlinks.second_source',
  ],
  ai_visibility: [
    'ai_visibility.summary',
    'ai_visibility.share_of_voice',
    'ai_visibility.prompts',
    'ai_visibility.prompt',
    'ai_visibility.answers',
    'ai_visibility.answer',
    'ai_visibility.results',
    'ai_visibility.changes',
    'ai_visibility.measurements',
    'ai_visibility.citations',
    'ai_visibility.cited_domains',
  ],
  local: [
    'local.summary',
    'local.days',
    'local.timeline',
    'local.measurements',
    'local.measurement',
    'local.points',
    'local.competitors',
    'local.businesses',
    'local.profiles',
    'local.profile',
    'local.reviews',
  ],
  reports: ['reports.list', 'reports.content'],
}

// Saved studies, beside what the chat shares with autonomous agents in this area.
const chatStudies = ['study_list', 'study_detail', 'study_pages'].map((name) => 'competitors.' + name)

function chatRead(entry: Capability) {
  if (entry.reach !== 'site') return false
  const reads = chatReads[entry.area]
  if (!reads)
    return chatStudies.includes(entry.id) || !!entry.own?.some((name) => allowedFor(name, entry))
  return !entry.prices && !entry.outward && entry.rest.method === 'GET' && reads.includes(entry.id)
}

// What a run may read now. areas are those of its agent whose module is on.
export const readable = (
  role: OwnRole | 'chat',
  areas: readonly AgentArea[],
  entry: Capability,
): entry is Capability & { area: AgentArea } =>
  entry.right === 'read' &&
  areas.some((area) => area === entry.area) &&
  (role === 'chat' ? chatRead(entry) : allowedFor(role, entry))
