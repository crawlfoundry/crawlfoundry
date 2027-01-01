// A supplier behind the real transport. Its clock moves only while a request is out,
// so a slow answer costs no waiting and every deadline still counts.
import dns from 'node:dns/promises'
import { EventEmitter } from 'node:events'
import type { IncomingMessage } from 'node:http'
import https, { type RequestOptions } from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import { Readable } from 'node:stream'
import type { TestContext } from 'node:test'
import type { ProviderRequest } from '@crawlfoundry/core/providers'

type Reply = { after: number; body: string }

export function liveSupplier(
  t: TestContext,
  reply: (request: ProviderRequest) => Reply | Promise<Reply>,
) {
  let now = 0
  const deadlines: { at: number; stop: AbortController }[] = []
  const pass = (ms: number) => {
    now += ms
    for (const { at, stop } of deadlines) if (at <= now) stop.abort()
  }
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    const stop = new AbortController()
    deadlines.push({ at: now + ms, stop })
    return stop.signal
  })
  const lookup = t.mock.method(dns, 'lookup', () => Promise.resolve([{ address: '8.8.8.8', family: 4 }]))
  // The transport imports lookup by name.
  syncBuiltinESMExports()
  const calls: string[] = []
  const request = (options: RequestOptions, done: (response: IncomingMessage) => void) => {
    const sent = new EventEmitter()
    // Like a real request, the caller learns of its deadline at once.
    const giveUp = () => sent.emit('error', new Error('aborted'))
    options.signal?.addEventListener('abort', giveUp, { once: true })
    const answer = async (body?: string) => {
      const method = options.method === 'POST' ? 'POST' : 'GET'
      const url = `https://${options.servername}${options.path}`
      calls.push(method + ' ' + url)
      const headers = options.headers as Record<string, string>
      const { after, body: raw } = await reply({
        method,
        url,
        headers,
        ...(body !== undefined && { body }),
      })
      pass(after)
      if (options.signal?.aborted) throw new Error('aborted')
      const head: Pick<IncomingMessage, 'statusCode' | 'headers'> = { statusCode: 200, headers: {} }
      const response = Object.assign(Readable.from([Buffer.from(raw)]), head)
      done(response as IncomingMessage)
    }
    const end = (body?: string) => {
      answer(body).catch((error: unknown) => sent.emit('error', error))
    }
    return Object.assign(sent, { end })
  }
  const mockedRequest = t.mock.method(https, 'request', request as typeof https.request)
  t.after(() => {
    // Syncing while request is mocked leaks that named export into the next test file.
    mockedRequest.mock.restore()
    lookup.mock.restore()
    syncBuiltinESMExports()
  })
  return {
    pass,
    elapsed: () => now,
    purchases: () => calls.filter((call) => /^POST .*\/live$/.test(call)),
  }
}

// Both browser suites run in a shared Node process. Keep the offline price
// replies scoped to this file, including the built-in modules' named exports.
// paid: replies to what a test buys on purpose, made from the request.
export function supplierReplies(
  free: ReadonlyMap<string, () => string>,
  paid: ReadonlyMap<string, (body: string | undefined) => Promise<string>> = new Map(),
) {
  const asked: string[] = []
  const lookup = dns.lookup
  const send = https.request
  dns.lookup = (() => Promise.resolve([{ address: '9.9.9.9', family: 4 }])) as never
  https.request = ((options: RequestOptions, done: (response: Readable) => void) => {
    const target = `${String(options.method)} ${String(options.servername)}${String(options.path)}`
    asked.push(target)
    const request = new EventEmitter()
    const end = async (body?: string) => {
      const reply = free.get(target)?.() ?? (await paid.get(target)?.(body))
      if (reply === undefined) throw new Error('no network in this test')
      const raw = Buffer.from(reply)
      done(Object.assign(Readable.from([raw]), { statusCode: 200, headers: {} }))
    }
    const later = (body?: string) =>
      setImmediate(() => {
        end(body).catch((error: unknown) => request.emit('error', error))
      })
    return Object.assign(request, { end: later })
  }) as never
  syncBuiltinESMExports()
  return {
    asked,
    [Symbol.dispose]() {
      https.request = send
      dns.lookup = lookup
      syncBuiltinESMExports()
    },
  }
}
