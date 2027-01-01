import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { connect } from 'node:net'
import { setTimeout as wait } from 'node:timers/promises'
import { z } from 'zod'
import { entryOf, pathOf } from './catalog.ts'
import { installProgram, type Install } from './install.ts'
import {
  Beat,
  looksSecret,
  Paired,
  Platform,
  release,
  RunEnd,
  Status,
  ToolReply,
  unknownSignIn,
  type Run,
} from './protocol.ts'
import { Denied, originOf, read, send } from './remote.ts'

// The bridge holds the device key and the only way out. It never mounts the
// provider sign-in. It forwards provider traffic as a sealed TLS tunnel.

const seconds = (name: string, fallback: number) => Number(process.env[name] ?? fallback) * 1000
const idle = seconds('CF_BEAT_SECONDS', 10)
const active = Math.min(idle, 5000)
const lost = seconds('CF_LOST_SECONDS', 20)
const log = (event: string, detail: object = {}) =>
  process.stdout.write(JSON.stringify({ at: new Date().toISOString(), event, ...detail }) + '\n')

const Link = Paired.extend({ origin: z.url() })
type Link = z.infer<typeof Link>
const linkFile = '/link/link.json'
// The address of the installation is fixed once. A manipulated run cannot
// point this computer at a different server. Removing the package resets it.
const pinFile = '/link/origin'
let link: Link | null = null
let pinned: string | null = null
async function save(path: string, text: string) {
  await writeFile(path + '.new', text, { mode: 0o600 })
  await rename(path + '.new', path)
}

let install: Install = { state: 'missing' }
let status: Status | null = null
let refused: 'revoked' | 'outdated' | null = null
type Active = {
  run: Run
  method: Status['signIn']['method']
  token: string
  taken: boolean
  stop: boolean
  blocked: boolean
  seen: number
}
let current: Active | null = null

// Repeats only commands that the server applies once per id.
async function certain(path: string, body: object): Promise<unknown> {
  for (const delay of [500, 2000, 5000, 0]) {
    try {
      if (!link) throw new Denied(401)
      return await send(link.origin, path, body, link.key)
    } catch (error) {
      if ((error instanceof Denied && ![502, 503, 504].includes(error.status)) || !delay) throw error
      await wait(delay)
    }
  }
  throw new Denied(503)
}

// Setup

let providing: Promise<void> | null = null
async function load() {
  if (!link) return
  const { program } = link
  install = await installProgram(program, () => (install = { state: 'loading' }))
  log('program', { program, ...install })
}
// Never rejects: a failed download is a state, not an error.
function provide() {
  providing ??= load().finally(() => (providing = null))
  providing.catch(() => (install = { state: 'failed', reason: 'download' }))
}

const Setup = z.strictObject({
  origin: z.string().max(300),
  code: z.string().max(40),
  platform: Platform,
})
async function pair(raw: unknown) {
  const input = Setup.parse(raw)
  const origin = originOf(input.origin)
  if (pinned && pinned !== origin) {
    log('setup_refused', { reason: 'other_origin' })
    throw new Denied(409)
  }
  const reply = Paired.parse(
    await send(origin, '/pair', { code: input.code, platform: input.platform, release }),
  )
  await save(pinFile, (pinned = origin))
  link = { ...reply, origin }
  current = null
  status = null
  await save(linkFile, JSON.stringify(link))
  refused = null
  log('paired', { program: link.program })
  provide()
}
function view() {
  if (!link) return { paired: false, refused }
  const { origin, team, language, program, subscription } = link
  const entry = entryOf(program)
  const { label, maker, version } = entry
  return {
    paired: true,
    refused,
    origin,
    team,
    language,
    program,
    subscription,
    label,
    maker,
    version,
    install,
    path: pathOf(program, entry),
  }
}

// Heartbeat

// Mirror the server's emergency switch for personal sign-ins.
const held = () => status?.signIn.state === 'in' && status.signIn.method !== 'key' && !link?.subscription
function problem(): Status['problem'] {
  if (install.state === 'failed') return { code: 'error', until: null }
  return status?.problem ?? (held() ? { code: 'preview', until: null } : null)
}
async function beat() {
  if (!link) return
  const entry = entryOf(link.program)
  const device = link.computerId
  const signIn = status?.signIn ?? unknownSignIn
  const run = current && { runId: current.run.runId, generation: current.run.generation }
  const reply = Beat.parse(
    await send(
      link.origin,
      '/beat',
      {
        release,
        program: link.program,
        version: install.state === 'ready' ? entry.version : null,
        signIn,
        models: entry.models,
        problem: problem(),
        run,
      },
      link.key,
    ),
  )
  if (device !== link.computerId) return
  if (reply.key || reply.subscription !== link.subscription) {
    link = { ...link, key: reply.key ?? link.key, subscription: reply.subscription }
    await save(linkFile, JSON.stringify(link))
  }
  if (current && run && reply.stop) {
    if (current.taken) current.stop = true
    else current = null
  }
  if (!current && reply.run)
    current = {
      run: reply.run,
      method: signIn.method,
      token: randomBytes(32).toString('hex'),
      taken: false,
      stop: false,
      blocked: false,
      seen: Date.now(),
    }
}
async function missed(status: number) {
  if (status === 401) {
    // Disconnected in the app. Forget the key, keep the pinned address.
    refused = 'revoked'
    link = null
    await rm(linkFile, { force: true })
  } else if (status === 426) refused = 'outdated'
  if (current && (status === 401 || status === 409)) current.stop = true
  log('beat_failed', { status })
}
async function heartbeat() {
  let delay = idle
  let reached = Date.now()
  for (;;) {
    try {
      if (link && refused !== 'revoked') await beat()
      if (refused === 'outdated') refused = null
      delay = current ? active : idle
      reached = Date.now()
    } catch (error) {
      await missed(error instanceof Denied ? error.status : 0)
      // Without contact the server may already have given the run away.
      if (current && Date.now() - reached > 60_000) current.stop = true
      delay = Math.min(delay * 2, 60_000)
    }
    // The agent container stopped or restarted. Never run the same order twice.
    if (current?.taken && Date.now() - current.seen > lost) {
      const gone = current
      current = null
      const tokens = { input: 0, output: 0 }
      await end(gone, { outcome: 'failed', failure: 'device_lost', summary: '', tokens }).catch(() =>
        log('return_failed'),
      )
    }
    await wait(delay)
  }
}

// Runs

async function end(which: Active, result: RunEnd) {
  const safe = looksSecret(result.summary) ? { ...result, summary: '' } : result
  await certain(`/runs/${which.run.runId}/end`, { generation: which.run.generation, ...safe })
  log('run_ended', { outcome: safe.outcome, failure: safe.failure })
}
function owned(request: IncomingMessage) {
  const given = Buffer.from(request.headers.authorization?.replace(/^Bearer /, '') ?? '')
  const wanted = Buffer.from(current?.token ?? '')
  if (!current || given.length !== wanted.length || !timingSafeEqual(given, wanted))
    throw new Denied(401)
  current.seen = Date.now()
  return current
}
const Rpc = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
})
const Call = z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()).default({}) })
async function callTool(which: Active, raw: unknown) {
  const call = Call.parse(raw)
  const refuse = (text: string) => ({ isError: true, content: [{ type: 'text', text }] })
  if (which.stop) return refuse('This run has ended.')
  if (!which.run.tools.some((tool) => tool.name === call.name)) {
    log('tool_refused', { reason: 'unknown_tool' })
    return refuse('Unknown tool. Use only the tools of this run.')
  }
  const text = JSON.stringify(call.arguments)
  if (Buffer.byteLength(text) > 98_304) return refuse('Arguments are too large.')
  if (looksSecret(text)) {
    which.stop = which.blocked = true
    log('tool_refused', { reason: 'secret' })
    return refuse('Refused. This looks like a credential.')
  }
  try {
    const body = { generation: which.run.generation, callId: randomUUID(), ...call }
    const reply = ToolReply.parse(await certain(`/runs/${which.run.runId}/tools`, body))
    return { content: [{ type: 'text', text: reply.content }] }
  } catch (error) {
    if (error instanceof Denied && [401, 409].includes(error.status)) which.stop = true
    return refuse('Crawl Foundry did not accept this call.')
  }
}
// The smallest MCP server that the three programs accept. It offers the tools
// of this run and nothing else. Crawl Foundry executes every call.
async function mcp(which: Active, raw: unknown) {
  const { id, method, params } = Rpc.parse(raw)
  if (id === undefined) return null
  const answer = (result: object) => ({ jsonrpc: '2.0', id, result })
  switch (method) {
    case 'initialize':
      return answer({
        protocolVersion: z.string().catch('2025-06-18').parse(params?.protocolVersion),
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'crawl-foundry', version: release },
      })
    case 'ping':
      return answer({})
    case 'tools/list':
      return answer({
        tools: which.run.tools.map(({ name, description, parameters }) => ({
          name,
          description,
          inputSchema: parameters,
        })),
      })
    case 'tools/call':
      return answer(await callTool(which, params))
    default:
      return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Unknown method' } }
  }
}

// Inside only

function next() {
  // The agent asks again although it already has a run, so it has restarted.
  if (current?.taken) current.stop = true
  if (!current || current.taken || held() || current.method !== status?.signIn.method) return null
  current.taken = true
  current.seen = Date.now()
  return { run: current.run, token: current.token }
}
async function finish(request: IncomingMessage, raw: unknown) {
  const which = owned(request)
  const result = RunEnd.parse(raw)
  await end(which, which.blocked ? { ...result, outcome: 'failed', failure: 'device_blocked' } : result)
  current = null
}
async function route(request: IncomingMessage): Promise<{ code: number; body?: unknown }> {
  const ok = (body: unknown = {}) => ({ code: 200, body })
  const body = async () => JSON.parse((await read(request, 200_000)) || 'null') as unknown
  switch (`${request.method} ${request.url}`) {
    case 'GET /setup':
      return ok(view())
    case 'POST /setup':
      await pair(await body())
      return ok(view())
    case 'POST /setup/retry':
      provide()
      return ok()
    case 'POST /status':
      status = Status.parse(await body())
      return ok()
    case 'GET /next':
      return ok(next())
    case 'GET /run':
      return ok({ stop: owned(request).stop })
    case 'POST /run/end':
      await finish(request, await body())
      return ok()
    case 'POST /mcp': {
      const reply = await mcp(owned(request), await body())
      return reply ? ok(reply) : { code: 202 }
    }
    default:
      return { code: request.url === '/mcp' ? 405 : 404, body: { error: 'not_found' } }
  }
}
function reply(response: ServerResponse, { code, body }: { code: number; body?: unknown }) {
  response.writeHead(code, { 'content-type': 'application/json' })
  response.end(body === undefined ? '' : JSON.stringify(body))
}
const gate = createServer((request, response) => {
  route(request).then(
    (result) => reply(response, result),
    (error: unknown) => {
      const code = error instanceof Denied ? error.status : error instanceof z.ZodError ? 400 : 502
      reply(response, { code, body: { error: 'refused' } })
    },
  )
})

// A tunnel to the hosts of the chosen program, port 443, by name only. The
// certificate is checked by the program itself, so nothing here can read it.
const proxy = createServer((_, response) => response.writeHead(405).end())
proxy.on('connect', (request, client, head) => {
  client.on('error', () => client.destroy())
  const [host = '', port, rest] = (request.url ?? '').toLowerCase().split(':')
  if (!link || !entryOf(link.program).hosts.includes(host) || port !== '443' || rest !== undefined) {
    log('connection_refused', { host: host.replace(/[^a-z0-9.-]/g, '').slice(0, 80) })
    client.end('HTTP/1.1 403 Forbidden\r\n\r\n')
    return
  }
  const remote = connect({ host, port: 443 }, () => {
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    remote.write(head)
    remote.pipe(client)
    client.pipe(remote)
  })
  remote.on('error', () => client.destroy())
  client.on('close', () => remote.destroy())
  remote.on('close', () => client.destroy())
})

// The name exists on the inner network only, so the host and the outer
// network never see these two ports.
export async function bridge() {
  pinned = await readFile(pinFile, 'utf8').catch(() => null)
  link = await readFile(linkFile, 'utf8').then(
    (text) => Link.parse(JSON.parse(text)),
    () => null,
  )
  gate.listen(8700, 'gate')
  proxy.listen(8701, 'gate')
  await Promise.all([once(gate, 'listening'), once(proxy, 'listening')])
  log('ready')
  provide()
  await heartbeat()
}
