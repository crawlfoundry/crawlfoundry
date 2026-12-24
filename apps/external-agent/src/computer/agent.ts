import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { setTimeout as wait } from 'node:timers/promises'
import { z } from 'zod'
import { adapters, classify, mcpName, mcpUrl, toolName } from './programs.ts'
import { ProgramId, Run, unknownSignIn, type Failure, type RunEnd, type Status } from './protocol.ts'

// Runs the unmodified program of the provider. This container holds the
// sign-in and has no way out except the bridge.

export class Refusal extends Error {
  readonly status: number
  constructor(status: number) {
    super('The bridge refused the request')
    this.status = status
  }
}
export async function ask(path: string, body?: object, token?: string): Promise<unknown> {
  const response = await fetch('http://gate:8700' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) },
    ...(body && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(60_000),
  })
  if (!response.ok) throw new Refusal(response.status)
  return JSON.parse(await response.text())
}
const Refused = z.enum(['revoked', 'outdated']).nullable()
export const View = z.discriminatedUnion('paired', [
  z.object({ paired: z.literal(false), refused: Refused }),
  z.object({
    paired: z.literal(true),
    refused: Refused,
    origin: z.string(),
    team: z.string(),
    language: z.enum(['de', 'en']),
    program: ProgramId,
    subscription: z.boolean(),
    label: z.string(),
    maker: z.string(),
    version: z.string(),
    install: z.object({
      state: z.enum(['missing', 'loading', 'ready', 'failed']),
      reason: z.string().optional(),
    }),
    path: z.string(),
  }),
])
export type Linked = Extract<z.infer<typeof View>, { paired: true }>
export const view = async () => View.parse(await ask('/setup'))

export const keyFile = (program: ProgramId) => `/login/${program}/key`
// Touched by the setup after every completed sign-in, empty content.
export const signFile = (program: ProgramId) => `/login/${program}/signed-in`
const storedKey = (program: ProgramId) => readFile(keyFile(program), 'utf8').catch(() => '')
// The child gets a fixed, short environment and never the one of this process.
export async function environment(program: ProgramId, extra: Record<string, string> = {}) {
  const { env, key: kind } = adapters[program]
  for (const folder of [program, 'home'])
    await mkdir('/login/' + folder, { recursive: true, mode: 0o700 })
  const key = 'env' in kind ? await storedKey(program) : ''
  return {
    PATH: '/usr/local/bin:/usr/bin:/bin',
    HOME: '/login/home',
    LANG: 'C.UTF-8',
    TERM: process.env.TERM ?? 'dumb',
    HTTPS_PROXY: 'http://gate:8701',
    HTTP_PROXY: 'http://gate:8701',
    NO_PROXY: 'gate',
    ...env,
    ...('env' in kind && key && { [kind.env]: key }),
    ...extra,
  }
}

export async function signedIn(program: ProgramId, path: string): Promise<Status['signIn']> {
  const adapter = adapters[program]
  if (!adapter.status)
    return (await storedKey(program))
      ? { state: 'in', method: 'key', until: null }
      : { state: 'out', method: null, until: null }
  const child = spawn(path, adapter.status, {
    env: await environment(program),
    cwd: '/work',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 20_000,
  })
  let output = ''
  const collect = (data: Buffer) => (output = (output + data.toString()).slice(0, 20_000))
  child.stdout.on('data', collect)
  child.stderr.on('data', collect)
  const code = await closing(child)
  if (code === 0) return { state: 'in', method: adapter.method(output), until: adapter.until(output) }
  return { state: code === 1 ? 'out' : 'unknown', method: null, until: null }
}
const closing = (child: ReturnType<typeof spawn>) =>
  once(child, 'close').then(
    ([code]) => code as number | null,
    () => null,
  )

type Reason = 'stopped' | 'time' | 'tools'
type Heard = { text: string; error: string; until: number | null; tokens: RunEnd['tokens'] }
function verdict(reason: Reason | null, code: number | null, heard: Heard) {
  let problem: Status['problem'] = null
  if (reason === 'tools') problem = { code: 'blocked', until: null }
  // An answer counts even if the program complained on the way.
  else if (!reason && !(code === 0 && (heard.text || !heard.error))) {
    problem = classify(heard.error)
    if (heard.until) problem.until = heard.until
  }
  const failure: Failure | null = problem
    ? `device_${problem.code}`
    : reason === 'time'
      ? 'device_error'
      : null
  const end: RunEnd = {
    outcome: reason === 'stopped' ? 'stopped' : failure ? 'failed' : 'completed',
    failure,
    summary: failure || reason ? '' : heard.text.slice(0, 4000),
    tokens: heard.tokens,
  }
  return { end, problem }
}

async function execute(program: ProgramId, path: string, run: Run, token: string) {
  const adapter = adapters[program]
  const files = { system: '/work/system.txt', mcp: '/work/mcp.json' }
  const headers = { Authorization: 'Bearer ${CF_RUN_TOKEN}' }
  await writeFile(files.system, run.system)
  await writeFile(
    files.mcp,
    JSON.stringify({ mcpServers: { [mcpName]: { type: 'http', url: mcpUrl, headers } } }),
  )
  await mkdir('/work/empty', { recursive: true })
  const child = spawn(path, adapter.args(run, files), {
    env: await environment(program, { CF_RUN_TOKEN: token }),
    cwd: '/work/empty',
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: true,
  })
  const closed = closing(child)
  const signal = (name: NodeJS.Signals) => {
    // The whole group, so no helper process of a run survives it.
    try {
      if (child.pid) process.kill(-child.pid, name)
    } catch {
      // The group has already ended.
    }
  }
  let reason: Reason | null = null
  const halt = (why: Reason) => {
    reason ??= why
    signal('SIGTERM')
    setTimeout(() => signal('SIGKILL'), 3000).unref()
  }
  const offered = new Set(run.tools.map((tool) => toolName(tool.name)))
  const heard: Heard = { text: '', error: '', until: null, tokens: { input: 0, output: 0 } }
  child.stdin.on('error', () => undefined)
  child.stdin.end(adapter.prompt(run))
  child.stderr.on('data', (data: Buffer) => (heard.error = (heard.error + data.toString()).slice(-4000)))
  createInterface({ input: child.stdout }).on('line', (text) => {
    const event = parsed(text)
    if (!event) return
    const line = adapter.line(event)
    // The program itself says which tools the model has. One unexpected tool
    // means that a switch no longer works, so the run ends at once.
    if (line.tools?.some((name) => !offered.has(name))) halt('tools')
    if (line.append) heard.text = (heard.text + line.append).slice(-20_000)
    heard.text = line.text ?? heard.text
    heard.error = line.error ?? heard.error
    heard.until = line.until ?? heard.until
    heard.tokens = line.tokens ?? heard.tokens
  })
  const deadline = Date.now() + run.limits.runMs
  let code: number | null | undefined
  while ((code = await Promise.race([closed, wait(1000, undefined)])) === undefined) {
    if (Date.now() > deadline) halt('time')
    const order = await ask('/run', undefined, token).catch((error: unknown) => ({
      stop: error instanceof Refusal && error.status === 401,
    }))
    if (z.object({ stop: z.boolean() }).parse(order).stop) halt('stopped')
  }
  signal('SIGKILL')
  await rm(files.mcp, { force: true })
  return verdict(reason, code, heard)
}
function parsed(text: string) {
  try {
    return z.record(z.string(), z.unknown()).safeParse(JSON.parse(text)).data
  } catch {
    return undefined
  }
}

export async function agent() {
  let problem: Status['problem'] = null
  let checked = 0
  let signIn = unknownSignIn
  let known = ''
  const turn = async () => {
    const link = await view()
    if (!link.paired || link.install.state !== 'ready') return
    const { program, path, version } = link
    // A new version or a completed sign-in clears what stopped us before. The
    // status command alone is no proof, it also accepts a withdrawn login.
    const signed = await stat(signFile(program)).then(
      (file) => file.mtimeMs,
      () => 0,
    )
    const now = [program, version, signed].join()
    if (known !== now) {
      known = now
      problem = null
      checked = 0
    }
    if (Date.now() - checked > (signIn.state === 'in' ? 300_000 : 5000)) {
      signIn = await signedIn(program, path)
      checked = Date.now()
    }
    if (problem?.code === 'signed_out') signIn = { state: 'out', method: null, until: null }
    // After a limit the next try is the provider's reset time or half an hour.
    if (problem?.code === 'limit' && problem.until && problem.until < Date.now()) problem = null
    await ask('/status', { signIn, problem })
    if (signIn.state !== 'in' || problem) return
    const next = z
      .object({ run: Run, token: z.string() })
      .nullable()
      .parse(await ask('/next'))
    if (!next) return
    const result = await execute(program, path, next.run, next.token)
    problem = result.problem?.code === 'error' ? null : result.problem
    if (problem?.code === 'limit') problem.until ??= Date.now() + 1_800_000
    if (problem?.code === 'signed_out') signIn = { state: 'out', method: null, until: null }
    await ask('/status', { signIn, problem })
    await ask('/run/end', result.end, next.token)
  }
  for (;;) {
    await turn().catch((error: unknown) =>
      process.stdout.write(
        JSON.stringify({ event: 'agent_waiting', status: error instanceof Refusal ? error.status : 0 }) +
          '\n',
      ),
    )
    await wait(1000)
  }
}
