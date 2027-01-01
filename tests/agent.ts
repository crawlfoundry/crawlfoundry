import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import { ConfirmBudget, usualBudget, type BudgetTerms } from '@crawlfoundry/contracts/agent/budgets'
import {
  presetRights,
  type Connection,
  type ConnectionRights,
} from '@crawlfoundry/contracts/agent/connections'
import type { Payer } from '@crawlfoundry/contracts/agent/purchases'
import type { AgentRight } from '@crawlfoundry/contracts/agent/common'
import type { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { agentConnections, Fault } from '@crawlfoundry/core'
import type { Principal } from '@crawlfoundry/database'
import { createApp, type ServerOptions } from '@crawlfoundry/server/app'
import { isShared, type Place } from '@crawlfoundry/core/capabilities'
import type { TestSystem } from './setup.ts'

// Programs against the real server: connections with chosen rights, REST and MCP.
export const origin = 'http://127.0.0.1:3100'
export type Channel = 'api' | 'mcp'
export type Program = { connection: Connection; token: string; channel: Channel; address: string }
export type Reply = {
  status: number
  body: Record<string, unknown>
  text: string
}
// The usual budget as an owner confirms it in the browser, for the websites they see there.
export const budgetOf = (
  payer: Payer,
  sites: readonly string[],
  change: Partial<z.input<typeof BudgetTerms>> = {},
) => ConfirmBudget.parse({ ...usualBudget, ...change, payer, sites, language: 'de', confirmed: true })
const all = presetRights('buy')
export const everyRight = all
// All rights except one. Without read an area is gone, the others need it. A shared place
// asks for its right in the area of what it touches, so it goes missing everywhere.
export function without(area: Place, right: AgentRight): ConnectionRights {
  return Object.fromEntries(
    Object.entries(all).flatMap(([name, rights]) => {
      if (!isShared(area) && name !== area) return [[name, rights]]
      return right === 'read' ? [] : [[name, rights.filter((entry) => entry !== right)]]
    }),
  )
}

type Query = [string, string][]
const word = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value))
// The input of a capability as the parameters of an address.
export function toQuery(input: Record<string, unknown>): string {
  const query: Query = Object.entries(input).flatMap(([name, value]): Query => {
    if (Array.isArray(value)) return value.map((entry) => [`${name}[]`, word(entry)])
    if (value && typeof value === 'object')
      return Object.entries(value).flatMap(([inner, entry]: [string, unknown]): Query =>
        Array.isArray(entry)
          ? entry.map((part) => [`${name}[${inner}][]`, word(part)])
          : [[`${name}[${inner}]`, word(entry)]],
      )
    return [[name, word(value)]]
  })
  return query.length ? '?' + new URLSearchParams(query).toString() : ''
}

export async function agentServer(
  t: Pick<TestSystem, 'app' | 'fixture'>,
  options: Partial<ServerOptions> = {},
) {
  const { owner, org, customerA, a } = t.fixture
  const address = options.origin ?? origin
  const server = await createApp({
    db: t.app,
    origin: address,
    auth: {
      login: () => Promise.resolve([]),
      logout: () => Promise.resolve([]),
      renewed: () => [],
      close: () => Promise.resolve(),
      actor: (headers) =>
        headers.get('cookie') === 'owner'
          ? Promise.resolve(owner)
          : Promise.reject(new Fault('unauthorized')),
    },
    ...options,
    discovery: {
      ...options.discovery,
      send: {
        dataforseo: () => assert.fail('Unexpected supplier request from the program server'),
        ...options.discovery?.send,
      },
    },
  })
  const request = async (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
    server.app.request(
      new Request(new URL(path, address), {
        ...init,
        headers: { host: new URL(address).host, ...init.headers },
      }),
    )
  async function reply(response: Response): Promise<Reply> {
    const text = await response.text()
    const json = response.headers.get('content-type')?.startsWith('text/event-stream')
      ? (/^data: (.+)$/m.exec(text)?.[1] ?? '{}')
      : text || '{}'
    return { status: response.status, text, body: JSON.parse(json) as Record<string, unknown> }
  }
  async function connect(
    channel: Channel,
    {
      rights = all,
      whole = false,
      sites = [a],
      customer = customerA,
      person = owner,
      organization = org,
    }: {
      whole?: boolean
      rights?: ConnectionRights
      sites?: WorkspaceId[]
      customer?: string
      person?: Principal
      organization?: OrganizationId
    } = {},
  ): Promise<Program> {
    const { connection, token, resource } = await agentConnections.createConnection(
      t.app,
      person,
      organization,
      address,
      {
        kind: channel,
        label: 'Test ' + randomUUID().slice(0, 8),
        ...(whole ? { selection: 'allCurrent' as const } : { customerId: customer, sites }),
        rights,
        lifetimeDays: null,
        requestId: randomUUID(),
      },
    )
    return { connection, token, channel, address: new URL(resource).pathname }
  }
  const end = ({ connection }: Program) =>
    agentConnections.endConnection(t.app, owner, org, connection.id)
  async function rest(program: Program, method: string, path: string, body?: unknown) {
    return reply(
      await request(path, {
        method,
        headers: {
          authorization: 'Bearer ' + program.token,
          ...(body !== undefined && { 'content-type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      }),
    )
  }
  async function rpc(program: Program, method: string, params: object = {}, at = program.address) {
    return reply(
      await request(at, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + program.token,
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
          'mcp-protocol-version': '2025-11-25',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      }),
    )
  }
  // The answer of a tool in the form of REST: refusals carry the status of their code.
  async function call(program: Program, name: string, args: object, at?: string): Promise<Reply> {
    const { status, body, text } = await rpc(program, 'tools/call', { name, arguments: args }, at)
    const result = body.result as
      | { isError?: boolean; structuredContent: Record<string, unknown>; content: { text: string }[] }
      | undefined
    if (!result) return { status, text, body: (body.error ?? body) as Record<string, unknown> }
    if (!result.isError)
      assert.deepEqual(JSON.parse(result.content[0]?.text ?? ''), result.structuredContent)
    const refused = result.structuredContent
    return {
      status: result.isError ? Number(refused.status) : 200,
      text: JSON.stringify(result),
      body: refused,
    }
  }
  return {
    origin: address,
    request,
    connect,
    end,
    rest,
    rpc,
    call,
    close: () => server.close(),
    [Symbol.asyncDispose]: () => server.close(),
  }
}
export type AgentServer = Awaited<ReturnType<typeof agentServer>>
