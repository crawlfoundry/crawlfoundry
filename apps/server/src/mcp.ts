import { AsyncLocalStorage } from 'node:async_hooks'
import { classifyInboundRequest, createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { Fault, readerAccess } from '@crawlfoundry/core'
import { readerTools } from './reader-tools.ts'
import type { Principal } from '@crawlfoundry/database'
import type { Services } from './services.ts'
import { resolveMcpActor } from './auth.ts'
import { HeaderMismatch, input, protocolProblem } from './transport.ts'

export const legacy = '2025-11-25'
export const modern = '2026-07-28'
const Rpc = z.strictObject({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.int(), z.string().max(120)]).optional(),
  method: z.string().min(1).max(128),
  params: z.record(z.string(), z.unknown()).optional(),
})

function validate(
  request: Request,
  raw: unknown,
  tools: ReturnType<typeof readerTools>,
  isOAuth: boolean,
) {
  const body = input(Rpc, raw)
  const version = request.headers.get('mcp-protocol-version')
  const meta = z.record(z.string(), z.unknown()).safeParse(body.params?._meta)
  const claim = meta.success ? meta.data['io.modelcontextprotocol/protocolVersion'] : undefined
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
  if (route.kind === 'modern') {
    if (version === null || method === null || (body.method === 'tools/call' && name === null))
      throw new HeaderMismatch()
    if (version !== modern || claim !== modern) throw new Fault('unsupported_version')
  } else if (body.method === 'initialize') {
    if (
      body.params?.protocolVersion !== legacy ||
      (version !== null && version !== legacy) ||
      claim !== undefined
    )
      throw new Fault('unsupported_version')
  } else if (version !== legacy || claim !== undefined || body.method === 'server/discover') {
    throw new Fault('unsupported_version')
  }
  if (
    (method !== null && method !== body.method) ||
    (name !== null && (body.method !== 'tools/call' || name !== body.params?.name))
  ) {
    if (route.kind === 'modern') throw new HeaderMismatch()
    throw new Fault('invalid_request')
  }
  const client =
    body.method === 'initialize'
      ? body.params?.clientInfo
      : meta.success
        ? meta.data['io.modelcontextprotocol/clientInfo']
        : undefined
  if (
    !isOAuth &&
    client !== undefined &&
    input(z.object({ name: z.string() }), client).name !== request.headers.get('x-crawl-client')
  )
    throw new Fault('invalid_request')
  if (
    ![
      'initialize',
      'notifications/initialized',
      'server/discover',
      'tools/list',
      'tools/call',
      'ping',
    ].includes(body.method)
  )
    throw new Fault('not_found')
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
  const caller = new AsyncLocalStorage<{ actor: Principal; tools: ReturnType<typeof readerTools> }>()
  const handler = createMcpHandler(
    () => {
      const current = caller.getStore()
      if (!current) throw new Fault('unauthorized')
      const server = new McpServer(
        { name: 'crawl-foundry', version: release },
        { supportedProtocolVersions: [legacy, modern], capabilities: { tools: { listChanged: false } } },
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
      const tools = readerTools(await readerAccess(services.db, actor))
      try {
        const isOAuth = actor.kind !== 'session' && actor.digest.startsWith('oauth:')
        const parsedBody = validate(request, raw, tools, isOAuth)
        return await caller.run({ actor, tools }, () => handler.fetch(request, { parsedBody }))
      } catch (error) {
        return protocolProblem(raw, request.headers.get('mcp-protocol-version'), error, [legacy, modern])
      }
    },
  }
}
