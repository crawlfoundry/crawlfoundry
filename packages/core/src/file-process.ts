import { AsyncLocalStorage } from 'node:async_hooks'
import { spawn } from 'node:child_process'
import type { Scope } from '@crawlfoundry/database'
import { Fault } from './fault.ts'

const requests = new AsyncLocalStorage<AbortSignal[]>()

// Keep cancellation across both the HTTP routes and the capability dispatcher.
export function withFileRequest<T>(signal: AbortSignal, run: () => T, shutdown?: AbortSignal) {
  return requests.run(shutdown ? [signal, shutdown] : [signal], run)
}

// Each app counts the last minute across all sites.
const imports = new Map<string, number[]>()
function admitFile(org: Scope['org'], person?: Scope['actor']) {
  const now = Date.now()
  const keys = [`org:${org}`]
  if (person) keys.push(`person:${person}`)
  const entries = keys.map((key) => {
    const recent = (imports.get(key) ?? []).filter((at) => at > now - 60_000)
    if (recent.length >= 6) throw new Fault('rate_limited', { retryAfter: 60 })
    recent.push(now)
    return { key, recent }
  })
  for (const { key, recent } of entries) imports.set(key, recent)
  setTimeout(() => {
    for (const { key, recent } of entries) if (imports.get(key) === recent) imports.delete(key)
  }, 60_000).unref()
}

export type FileScope = Pick<Scope, 'org' | 'actor'>
const busy = new Set<Scope['org']>()
let active = 0

// Only fixed program arguments. All customer data travels through the pipe.
export async function fileProcess(
  args: string[],
  input: Uint8Array | (() => Uint8Array),
  maxBytes: number,
  options: {
    timeoutMs?: number
    signal?: AbortSignal | undefined
    scope?: FileScope
    html?: boolean
  } = {},
) {
  const { signal: cancel, timeoutMs = 5000, scope, html } = options
  const signals = requests.getStore() ?? []
  const signal = AbortSignal.any(cancel ? [...signals, cancel] : signals)
  if (signal.aborted) throw new Fault('unavailable')
  if (active >= 2 || (scope && busy.has(scope.org))) throw new Fault('rate_limited', { retryAfter: 5 })
  if (scope) {
    admitFile(scope.org, scope.actor)
    busy.add(scope.org)
  }
  active++
  try {
    const bytes = typeof input === 'function' ? input() : input
    return await run(args, bytes, maxBytes, signal, timeoutMs, html)
  } catch (error) {
    if (error instanceof Fault) throw error
    throw new Fault('unavailable')
  } finally {
    active--
    if (scope) busy.delete(scope.org)
  }
}

function run(
  args: string[],
  input: Uint8Array,
  maxBytes: number,
  signal: AbortSignal,
  timeoutMs: number,
  html = false,
) {
  const child = spawn(process.execPath, ['--max-old-space-size=96', ...args], {
    env: {},
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  const result = Promise.withResolvers<string>()
  const chunks: Buffer[] = []
  let size = 0
  let failure: Fault | undefined
  const stop = (code: 'too_large' | 'unavailable') => {
    failure ??= new Fault(code)
    if (!child.killed) child.kill('SIGKILL')
  }
  const abort = () => stop('unavailable')
  const timer = setTimeout(() => stop('too_large'), timeoutMs)
  process.once('exit', abort)
  signal.addEventListener('abort', abort, { once: true })
  child.on('error', () => {
    failure ??= new Fault('unavailable')
  })
  // EPIPE can arrive before the reader's exit status.
  child.stdin.on('error', () => {})
  child.stdout.on('error', abort)
  child.stdout.on('data', (chunk: Buffer) => {
    size += chunk.length
    if (size > maxBytes) stop('too_large')
    else chunks.push(chunk)
  })
  // Release the slot only after Node has reaped the process and closed its pipes.
  child.once('close', (code) => {
    clearTimeout(timer)
    process.off('exit', abort)
    signal.removeEventListener('abort', abort)
    if (failure) result.reject(failure)
    else if (code === 1 && html) result.reject(new Fault('invalid_request'))
    else if (code === 1 || (code === 0 && !size)) result.reject(new Fault('unavailable'))
    else if (code !== 0) result.reject(new Fault('too_large'))
    else result.resolve(Buffer.concat(chunks).toString('utf8'))
  })
  child.stdin.end(input)
  return result.promise
}
