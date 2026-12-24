import { AsyncLocalStorage } from 'node:async_hooks'
import {
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
  classifyInboundRequest,
  createMcpHandler,
  McpServer,
} from '@modelcontextprotocol/server'
import { z } from 'zod'
import { Fault, readerAccess } from '@crawlfoundry/core'
import { proposerAccess } from '@crawlfoundry/core/tasks'
import { readerTools } from './reader-tools.ts'
import { repositoryTools } from './repository-tools.ts'
import { writerTools } from './writer-tools.ts'
import type { Principal } from '@crawlfoundry/database'
import type { McpTool } from './mcp-tool.ts'
import type { Services } from './services.ts'
import { resolveMcpActor } from './auth.ts'
import { HeaderMismatch, input, protocolProblem } from './transport.ts'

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

// Only the legacy handshake can supply the version in place of its header.
function checkVersion(body: Rpc, version: string | null, claim: unknown, isModern: boolean) {
  if (isModern) {
    if (version !== modern || claim !== modern) throw new Fault('unsupported_version')
    return
  }
  const requested = body.method === 'initialize' ? body.params?.protocolVersion : version
  if (
    requested !== legacy ||
    (version !== null && version !== legacy) ||
    claim !== undefined ||
    body.method === 'server/discover'
  )
    throw new Fault('unsupported_version')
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
  const call = body.method === 'tools/call'
  if (isModern && (version === null || method === null || (call && name === null)))
    throw new HeaderMismatch()
  checkVersion(body, version, claim, isModern)
  const expectedName = call ? body.params?.name : undefined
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
function validate(request: Request, raw: unknown, tools: McpTool[], isOAuth: boolean) {
  const body = input(Rpc, raw)
  const meta = Params.safeParse(body.params?._meta).data
  checkRouting(request, body, meta?.[PROTOCOL_VERSION_META_KEY])
  const client = body.method === 'initialize' ? body.params?.clientInfo : meta?.[CLIENT_INFO_META_KEY]
  if (
    !isOAuth &&
    client !== undefined &&
    input(Client, client).name !== request.headers.get('x-crawl-client')
  )
    throw new Fault('invalid_request')
  if (!methods.has(body.method)) throw new Fault('not_found')
  if (body.method === 'tools/call') {
    const tool = tools.find((t) => t.name === body.params?.name)
    if (!tool) throw new Fault('invalid_request')
    tool.validate(body.params?.arguments)
  }
  return body
}

export function mcp(
  services: Services,
  origin: string,
  release: string,
  guard: (actor: Principal) => Promise<Principal>,
) {
  const caller = new AsyncLocalStorage<{ actor: Principal; tools: McpTool[] }>()
  const handler = createMcpHandler(
    () => {
      const current = caller.getStore()
      if (!current) throw new Fault('unauthorized')
      const server = new McpServer(
        { name: 'crawl-foundry', version: release },
        { supportedProtocolVersions: supported, capabilities: { tools: { listChanged: false } } },
      )
      for (const tool of current.tools) tool.register(server, services.db, current.actor)
      return server
    },
    { legacy: 'stateless', responseMode: 'auto', maxRequestBodySize: 65536 },
  )
  return {
    close: () => handler.close(),
    async post(request: Request, raw: unknown) {
      const actor = await guard(await resolveMcpActor(services.db, request, origin))
      const tools = await toolsFor(services, actor)
      try {
        const isOAuth = actor.kind !== 'session' && actor.digest.startsWith('oauth:')
        const parsedBody = validate(request, raw, tools, isOAuth)
        return await caller.run({ actor, tools }, () => handler.fetch(request, { parsedBody }))
      } catch (error) {
        return protocolProblem(raw, request.headers.get('mcp-protocol-version'), error, supported)
      }
    },
  }
}
