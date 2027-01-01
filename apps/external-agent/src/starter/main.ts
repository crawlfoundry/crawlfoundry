import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { z } from 'zod'
import { StarterKey, StarterResponse, type StarterProblem } from '@crawlfoundry/contracts/computer'
import { Denied, originOf, read } from '../computer/remote.ts'
import { checkProgram, installed, isolated } from './program.ts'
import { message, paired, Stopped } from './messages.ts'
import { runTask, type Send } from './run.ts'

const saved = StarterKey.pick({ expiresAt: true }).extend({
  origin: z.string(),
  key: z.string().regex(/^cfc_[0-9a-f]{64}$/),
  account: z.hex().length(64),
})
const directory = join(homedir(), '.crawl-foundry')
const file = join(directory, 'starter.json')
const platform =
  process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux'
const close = new AbortController()

function address(raw: string) {
  const origin = originOf(raw)
  if (
    origin !== raw ||
    !/^(?:https:\/\/|http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$)/.test(origin)
  )
    throw new Denied(400)
  return origin
}

async function post(
  origin: string,
  method: 'pair' | 'messages',
  auth: string,
  body: object,
  signal: AbortSignal,
) {
  const url = new URL('/api/v1/starter/' + method, origin)
  const data = JSON.stringify(body)
  const timeout = 'op' in body && body.op === 'check' ? 4500 : 35_000
  const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
    method: 'POST',
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    headers: {
      authorization: auth,
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(data),
    },
  })
  req.end(data)
  const [response] = (await once(req, 'response')) as [IncomingMessage]
  const reply = await read(response, 1_500_000)
  if (response.statusCode !== 200) throw new Denied(response.statusCode ?? 500)
  return JSON.parse(reply) as unknown
}

const refused = (error: unknown) => error instanceof Denied && [401, 403, 404].includes(error.status)

async function connect() {
  const [raw, code] = process.argv.slice(2)
  if (!raw && !code) {
    const text = await readFile(file, 'utf8').catch(() => 'null')
    const link = saved.nullable().catch(null).parse(JSON.parse(text))
    if (!link) throw new Stopped('unpaired')
    return link
  }
  if (!raw || !code || !/^[A-Z2-9]{4}(?:-[A-Z2-9]{4}){3}$/.test(code)) throw new Stopped('code')
  const origin = address(raw)
  const key = 'cfc_' + randomBytes(32).toString('hex')
  const keyHash = createHash('sha256').update(key).digest('hex')
  let account = ''
  const program = await installed().catch(() => {
    throw new Stopped('missing')
  })
  const problem = await isolated((dir) =>
    checkProgram(program, dir, close.signal, (id) => {
      account = id
    }),
  ).catch(() => 'blocked' as const)
  if (problem || !account) throw new Stopped(problem ?? 'signed_out')
  const reply = await post(
    origin,
    'pair',
    'Pair ' + code,
    { platform, keyHash, release: 1 },
    close.signal,
  ).catch((error: unknown) => {
    throw refused(error) ? new Stopped('code') : error
  })
  const { expiresAt, displayName } = StarterKey.parse(reply)
  process.stderr.write(paired(origin, displayName) + '\n')
  const link = { origin, key, account, expiresAt }
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = join(directory, randomUUID())
  await writeFile(temporary, JSON.stringify(link), { mode: 0o600, flag: 'wx' })
  await rename(temporary, file)
  return link
}

async function status(account: string): Promise<StarterProblem | null> {
  try {
    return await isolated(async (dir) => checkProgram(await installed(), dir, close.signal, account))
  } catch {
    return 'blocked'
  }
}

async function main() {
  const link = await connect()
  const origin = address(link.origin)
  const send: Send = async (input, signal) =>
    StarterResponse.parse(await post(origin, 'messages', 'Bearer ' + link.key, input, signal))
  let problem = await status(link.account)
  let shown = problem
  process.stderr.write(message[problem ?? 'ready'] + '\n')
  while (!close.signal.aborted && link.expiresAt > Date.now()) {
    try {
      if (problem !== shown) {
        process.stderr.write(message[problem ?? 'ready'] + '\n')
        shown = problem
      }
      const result = await send({ op: 'wait', problem }, close.signal)
      if (result.op === 'stop') break
      if (result.op === 'task' && result.task)
        problem = await runTask(result.task, send, close.signal, installed, link.account)
      else if (problem && problem !== 'limit') problem = await status(link.account)
    } catch (error) {
      if (refused(error)) throw new Stopped('ended')
      await wait(3000, undefined, { signal: close.signal })
    }
  }
  if (!close.signal.aborted) throw new Stopped('ended')
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, () => close.abort())
main().catch((error: unknown) => {
  if (!close.signal.aborted) {
    process.stderr.write(message[error instanceof Stopped ? error.reason : 'error'] + '\n')
    process.exitCode = 1
  }
})
