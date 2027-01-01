import { AsyncLocalStorage } from 'node:async_hooks'
import {
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
  classifyInboundRequest,
  createMcpHandler,
  McpServer,
} from '@modelcontextprotocol/server'
import { z } from 'zod'
import { agentRequestBytes } from '@crawlfoundry/contracts/agent/common'
import { Fault, readerAccess, type PurchaseService } from '@crawlfoundry/core'
import { proposerAccess } from '@crawlfoundry/core/tasks'
import { readerTools } from './reader-tools.ts'
import { repositoryTools } from './repository-tools.ts'
import { writerTools } from './writer-tools.ts'
import type { Database, Principal } from '@crawlfoundry/database'
import { closest } from '@crawlfoundry/core/capabilities/field-issues'
import { openCaller } from './execute.ts'
import { wrong, type ConnectionCaller } from '@crawlfoundry/core/capabilities/execute'
import { capabilities } from '@crawlfoundry/core/capabilities'
import { agentTools, instructions, type ToolMode } from '@crawlfoundry/core/capabilities/tools'
import { registerOffer } from './tools.ts'
import { registerDisplays } from './displays.ts'
import type { Display } from '@crawlfoundry/core/capabilities/displays'
import { guideSkills } from './guides.ts'
import type { McpTool } from './mcp-tool.ts'
import type { Services } from './services.ts'
import { resolveMcpActor } from './auth.ts'
import { HeaderMismatch, programInput, protocolProblem } from './transport.ts'

export const legacy = '2025-11-25'
export const modern = '2026-07-28'
const supported = [legacy, modern]
const Client = z.object({ name: z.string() })
const Params = z.record(z.string(), z.unknown())
const Rpc = z.strictObject({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.int(), z.string().max(120)]).optional(),
  method: z.string().min(1).max(128),
  params: Params.optional(),
})
type Rpc = z.infer<typeof Rpc>

// Reader tools for every key. A proposer key also gets the task tools.
async function toolsFor(services: Services, actor: Principal): Promise<McpTool[]> {
  const access = await readerAccess(services.db, actor)
  const reader = readerTools(access)
  if (!(await proposerAccess(services.db, actor, access.workspaceId))) return reader
  const { repository } = services
  const source = repository ? repositoryTools(access.workspaceId, repository) : []
  return [...reader, ...writerTools(access.workspaceId), ...source]
}

// Only the legacy handshake works without the version header.
function checkVersion(body: Rpc, version: string | null, claim: unknown, isModern: boolean) {
  if (isModern) {
    if (version !== modern || claim !== modern) throw new Fault('unsupported_version')
    return
  }
  // The handshake may name any version. The answer names the one this server speaks, and the client
  // decides. Codex starts with an older one.
  const opens = body.method === 'initialize' && typeof body.params?.protocolVersion === 'string'
  if (
    (version === null ? !opens : version !== legacy) ||
    claim !== undefined ||
    body.method === 'server/discover'
  )
    throw new Fault('unsupported_version')
}

// The field that Mcp-Name repeats.
const nameFields: Record<string, string | undefined> = {
  'tools/call': 'name',
  'resources/read': 'uri',
}
function checkRouting(request: Request, body: Rpc, claim: unknown) {
  const version = request.headers.get('mcp-protocol-version')
  const method = request.headers.get('mcp-method')
  const name = request.headers.get('mcp-name')
  const route = classifyInboundRequest({
    httpMethod: request.method,
    body,
    ...(version === null ? {} : { protocolVersionHeader: version }),
    ...(method === null ? {} : { mcpMethodHeader: method }),
    ...(name === null ? {} : { mcpNameHeader: name }),
  })
  // Preserve the SDK's error precedence without reflecting headers or arguments.
  if (route.kind === 'reject') {
    if (route.code === -32020) throw new HeaderMismatch()
    throw new Fault(route.code === -32022 ? 'unsupported_version' : 'invalid_request')
  }
  const isModern = route.kind === 'modern'
  const named = nameFields[body.method]
  if (isModern && (version === null || method === null || (named && name === null)))
    throw new HeaderMismatch()
  checkVersion(body, version, claim, isModern)
  const expectedName = named && body.params?.[named]
  if ((method !== null && method !== body.method) || (name !== null && name !== expectedName)) {
    if (isModern) throw new HeaderMismatch()
    throw new Fault('invalid_request')
  }
}

const methods = new Set([
  'initialize',
  'notifications/initialized',
  'server/discover',
  'tools/list',
  'tools/call',
  'ping',
])
// A connection also gets displays for its tools and guides for its work.
const connectedMethods = new Set([
  ...methods,
  'resources/list',
  'resources/templates/list',
  'resources/read',
  'resources/directory/read',
  'skills/list',
  'skills/get',
])
// The tool checks its arguments itself, so that its answer names the fields. This only checks the
// frame around them.
const ToolCall = z.looseObject({
  method: z.literal('tools/call'),
  params: z.looseObject({ arguments: z.unknown() }),
})
function frameOf(raw: unknown): Rpc {
  const call = ToolCall.safeParse(raw).data
  if (!call) return programInput(Rpc, raw)
  const { arguments: given, ...params } = call.params
  const body = programInput(Rpc, { ...call, params })
  return given === undefined ? body : { ...body, params: { ...body.params, arguments: given } }
}
function checkBody(request: Request, raw: unknown, allowed = methods) {
  const body = frameOf(raw)
  const meta = Params.safeParse(body.params?._meta).data
  checkRouting(request, body, meta?.[PROTOCOL_VERSION_META_KEY])
  if (!allowed.has(body.method)) {
    if (body.id === undefined) return null
    throw new Fault('not_found')
  }
  const client = body.method === 'initialize' ? body.params?.clientInfo : meta?.[CLIENT_INFO_META_KEY]
  return { body, client }
}
// What one request offers. A server lives for a single request.
type Session = { instructions?: string; resources?: boolean; register: (server: McpServer) => void }
type Accepted = { body: Rpc; session: Session } | null

function unknownTool(name: unknown, tools: readonly { name: string }[]) {
  if (typeof name !== 'string') return wrong('name', 'invalid_type')
  return wrong(
    'name',
    'invalid_value',
    closest(
      name,
      tools.map((tool) => tool.name),
    ),
  )
}

// A key of one website keeps its tools and its header with the name of the client.
async function websiteKey(services: Services, actor: Principal, request: Request, raw: unknown) {
  if (actor.kind === 'own_agent' || actor.kind === 'chat') throw new Fault('forbidden')
  const tools = await toolsFor(services, actor)
  return (): Accepted => {
    const checked = checkBody(request, raw)
    if (!checked) return null
    const { body, client } = checked
    const isOAuth = actor.kind !== 'session' && actor.digest.startsWith('oauth:')
    if (
      !isOAuth &&
      client !== undefined &&
      programInput(Client, client).name !== request.headers.get('x-crawl-client')
    )
      throw new Fault('invalid_request')
    if (body.method === 'tools/call') {
      const tool = tools.find((t) => t.name === body.params?.name)
      if (!tool) throw unknownTool(body.params?.name, tools)
      tool.validate(body.params?.arguments)
    }
    return {
      body,
      session: {
        register(server) {
          for (const tool of tools) tool.register(server, services.db, actor)
        },
      },
    }
  }
}

// ?tools=compact in the address of the connection, for programs without a search of their own.
function modeOf(request: Request): ToolMode {
  const mode = new URL(request.url).searchParams.get('tools') ?? 'full'
  if (mode !== 'full' && mode !== 'compact') throw wrong('tools', 'invalid_value')
  return mode
}
type Offered = { offers: ReturnType<typeof agentTools>; displays: Display[] }
function connected(
  { offers, displays }: Offered,
  caller: ConnectionCaller,
  request: Request,
  raw: unknown,
): Accepted {
  const checked = checkBody(request, raw, connectedMethods)
  if (!checked) return null
  const { body } = checked
  const mode = modeOf(request)
  let tools = offers.listed(caller, mode)
  if (body.method === 'tools/call') {
    // Its arguments are checked where the tool runs, so that the answer names the fields.
    const tool = offers.named(caller, mode, body.params?.name)
    if (!tool) throw unknownTool(body.params?.name, tools)
    tools = [tool]
  }
  return {
    body,
    session: {
      instructions: instructions(caller, mode),
      resources: true,
      register(server) {
        for (const tool of tools) registerOffer(server, caller, tool, offers.beside(caller, mode, tool))
        registerDisplays(server, displays)
        guideSkills.attach(server)
      },
    },
  }
}

// The website a tool call names, also through a found tool. Everything else may show all of them.
const Named = z.object({ site: z.string() })
const Asked = z.object({
  method: z.literal('tools/call'),
  params: z.object({ arguments: z.union([Named, z.object({ input: Named })]) }),
})
function siteOf(raw: unknown) {
  const asked = Asked.safeParse(raw).data?.params.arguments
  return asked && ('site' in asked ? asked.site : asked.input.site)
}

// bound.db binds the sources that may leave the app, see createApp.
export function mcp(
  services: Services,
  bound: { db: Database; purchases: PurchaseService },
  origin: string,
  release: string,
  guard: (actor: Principal) => Promise<Principal>,
  displays: Display[] = [],
) {
  const offered = { offers: agentTools(capabilities, displays), displays }
  const running = new AsyncLocalStorage<Session>()
  const handler = createMcpHandler(
    () => {
      const session = running.getStore()
      if (!session) throw new Fault('unauthorized')
      const server = new McpServer(
        { name: 'crawl-foundry', version: release },
        {
          supportedProtocolVersions: supported,
          capabilities: {
            tools: { listChanged: false },
            ...(session.resources && { resources: { listChanged: false } }),
          },
          ...(session.instructions && { instructions: session.instructions }),
        },
      )
      session.register(server)
      return server
    },
    { legacy: 'stateless', responseMode: 'auto', maxRequestBodySize: agentRequestBytes },
  )
  return {
    close: () => handler.close(),
    async post(request: Request, raw: unknown) {
      const actor = await guard(await resolveMcpActor(services.db, request, origin))
      const caller = await openCaller(bound, actor, origin, siteOf(raw))
      const accept = caller
        ? () => connected(offered, caller, request, raw)
        : await websiteKey(services, actor, request, raw)
      try {
        const accepted = accept()
        if (!accepted) return new Response(null, { status: 202 })
        const { body, session } = accepted
        return await running.run(session, () => handler.fetch(request, { parsedBody: body }))
      } catch (error) {
        return protocolProblem(raw, request.headers.get('mcp-protocol-version'), error, supported)
      }
    },
  }
}
