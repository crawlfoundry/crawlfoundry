// The page behind a long command follows at a calmer pace (live.ts, hold). It keeps what it is
// still reading: a read stopped seconds before the next refresh would leave a part empty.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { liveDashboard } from '../../apps/web/src/live.ts'

type Query = { queryKey: unknown[] }
type Fetch = { queryFn: (context: { signal: AbortSignal }) => Promise<unknown> }

await test('a held page stops an outdated read only when the next one follows', async () => {
  const session = 'a'.repeat(64)
  const version = { workspaceId: randomUUID(), revision: 1, accessRevision: 'b'.repeat(64) }
  let reads = 0
  let stopped = 0
  const streams: { onmessage?: (event: { data: string }) => void }[] = []
  const listen = { addEventListener: () => undefined, removeEventListener: () => undefined }
  const browser = {
    window: { setTimeout, clearTimeout, setInterval, clearInterval, ...listen },
    document: { hidden: false, documentElement: { dataset: {} }, ...listen },
    localStorage: { getItem: () => null },
    EventSource: class {
      onmessage?: (event: { data: string }) => void
      constructor() {
        streams.push(this)
      }
      close() {
        return undefined
      }
    },
    fetch: () => {
      reads++
      const site = {
        ...version,
        organizationId: randomUUID(),
        organization: 'Studio',
        domain: 'garten.example',
        canStart: true,
        origin: null,
        httpReady: false,
        latest: null,
        operations: [],
      }
      const identity = { subject: 'person', name: 'Ada', session }
      return Promise.resolve(Response.json({ identity, sites: [site] }))
    },
  }
  const before = Object.keys(browser).map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  )
  for (const [name, value] of Object.entries(browser))
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  // One part of the page is still reading the first revision.
  const open = { queryKey: ['feature', 1, version.workspaceId, version.accessRevision, 1, 'list'] }
  // Figures of a measurement follow without a reload. A price somebody is reading stays.
  const measured = ['rankings', 1, version.workspaceId, 'overview']
  const price = ['rankings', 1, version.workspaceId, 'measure-price']
  const foreign = ['rankings', 1, randomUUID(), 'overview']
  const again: unknown[] = []
  const queries = {
    clear: () => undefined,
    fetchQuery: ({ queryFn }: Fetch) => queryFn({ signal: new AbortController().signal }),
    cancelQueries: ({ predicate }: { predicate: (query: Query) => boolean }) => {
      if (predicate(open)) stopped++
      return Promise.resolve()
    },
    invalidateQueries: ({ predicate }: { predicate: (query: Query) => boolean }) => {
      for (const part of [measured, price, foreign]) if (predicate({ queryKey: part })) again.push(part)
      return Promise.resolve()
    },
  }
  // Only what live.ts calls. A real client would also run timers of its own.
  const feed = liveDashboard(Object.create(queries) as Parameters<typeof liveDashboard>[0])
  const until = async (ready: () => boolean) => {
    for (let i = 0; i < 200 && !ready(); i++) await delay(20)
    assert.ok(ready())
  }
  const changed = () => {
    version.revision++
    streams
      .at(-1)
      ?.onmessage?.({ data: JSON.stringify({ type: 'revision', versions: [version], session }) })
  }
  const leave = feed.subscribe(() => undefined)
  try {
    await until(() => feed.getSnapshot().phase === 'ready')
    assert.equal(reads, 1)

    const command = Promise.withResolvers<void>()
    const held = feed.hold(() => command.promise)
    changed()
    // An ordinary refresh follows within 1.4 s, even during an outage.
    await delay(1500)
    assert.deepEqual([reads, stopped], [1, 0])
    command.resolve()
    await held
    await until(() => reads === 2)
    assert.equal(stopped, 1)
    await until(() => again.length > 0)
    assert.deepEqual(again, [measured])

    // Without a command the read stops at once.
    changed()
    assert.equal(stopped, 2)
  } finally {
    leave()
    for (const [name, value] of before)
      if (value) Object.defineProperty(globalThis, name, value)
      else Reflect.deleteProperty(globalThis, name)
  }
})
