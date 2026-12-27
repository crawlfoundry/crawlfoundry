// A command of the page that changes the own access (live.ts, own) keeps the screen while the new
// authorization loads. Everything else that changes it still empties the page at once.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { liveDashboard } from '../../apps/web/src/live.ts'

const hex = (letter: string) => letter.repeat(64)
type Listener = { onmessage?: (event: { data: string }) => void; closed?: boolean }

async function page() {
  const site = {
    workspaceId: randomUUID(),
    revision: 1,
    accessRevision: hex('b'),
    organizationId: randomUUID(),
    organization: 'Studio',
    domain: 'garten.example',
    canStart: true,
    origin: null,
    httpReady: false,
    latest: null,
    operations: [],
  }
  const answer = { session: hex('a'), orgAccess: hex('c'), sites: [site] }
  const streams: Listener[] = []
  const calls: string[] = []
  let gate = Promise.resolve()
  const listen = { addEventListener: () => undefined, removeEventListener: () => undefined }
  // Only the limit of an own command is shortened.
  const soon = (send: () => void, time = 0) => setTimeout(send, time === 5000 ? 150 : time)
  const browser = {
    window: { setTimeout: soon, clearTimeout, setInterval, clearInterval, ...listen },
    document: { hidden: false, documentElement: { dataset: {} }, ...listen },
    localStorage: { getItem: () => null },
    EventSource: class implements Listener {
      constructor() {
        streams.push(this)
      }
      closed = false
      close() {
        this.closed = true
      }
    },
    fetch: async () => {
      const { session, orgAccess, sites } = answer
      const body = { identity: { subject: 'person', name: 'Ada', session }, orgAccess, sites }
      await gate
      return Response.json(body)
    },
  }
  const before = Object.keys(browser).map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  )
  for (const [name, value] of Object.entries(browser))
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  const note = (name: string) => () => {
    calls.push(name)
    return Promise.resolve()
  }
  const queries = {
    clear: note('clear'),
    fetchQuery: ({ queryFn }: { queryFn: (context: { signal: AbortSignal }) => Promise<unknown> }) =>
      queryFn({ signal: new AbortController().signal }),
    cancelQueries: () => Promise.resolve(),
    invalidateQueries: note('invalidate'),
    removeQueries: note('remove'),
    refetchQueries: note('refetch'),
    resetQueries: note('reset'),
  }
  const feed = liveDashboard(Object.create(queries) as Parameters<typeof liveDashboard>[0])
  const phases: string[] = []
  const leave = feed.subscribe(() => phases.push(feed.getSnapshot().phase))
  const until = async (ready: () => boolean) => {
    for (let i = 0; i < 200 && !ready(); i++) await delay(10)
    assert.ok(ready())
  }
  await until(() => feed.getSnapshot().phase === 'ready')
  phases.length = 0
  calls.length = 0
  return {
    feed,
    answer,
    streams,
    calls,
    phases,
    until,
    hold() {
      const { promise, resolve } = Promise.withResolvers<void>()
      gate = promise
      return resolve
    },
    revoke: () => streams.at(-1)?.onmessage?.({ data: JSON.stringify({ type: 'revoked' }) }),
    [Symbol.dispose]() {
      leave()
      for (const [name, value] of before)
        if (value) Object.defineProperty(globalThis, name, value)
        else Reflect.deleteProperty(globalThis, name)
    },
  }
}

await test('an own command renews the access behind the open page', async () => {
  using p = await page()
  const { generation } = p.feed.getSnapshot()
  const release = p.hold()
  const saved = p.feed.own(() => {
    p.answer.orgAccess = hex('d')
    p.revoke()
    return Promise.resolve('saved')
  })
  await delay(30)
  assert.deepEqual([p.phases, p.streams[0]?.closed], [[], true])
  release()
  assert.equal(await saved, 'saved')
  const now = p.feed.getSnapshot()
  assert.ok(now.phase === 'ready' && now.data.orgAccess === hex('d'))
  assert.equal(now.generation, generation)
  assert.deepEqual([...new Set(p.phases)], ['ready'])
  // The stream follows the new access, and what is still on screen is read again.
  assert.equal(p.streams.length, 2)
  await p.until(() => p.calls.includes('reset'))
  assert.deepEqual(p.calls.slice(0, 4), ['invalidate', 'remove', 'refetch', 'reset'])
  assert.ok(!p.calls.includes('clear'))
  // The command is over, so the next end of the access empties the page at once.
  p.hold()
  p.revoke()
  assert.equal(p.feed.getSnapshot().phase, 'loading')
})

await test('what an own command takes away leaves the page and its memory together', async () => {
  using p = await page()
  const { generation } = p.feed.getSnapshot()
  await p.feed.own(() => {
    p.answer.sites = []
    return Promise.resolve()
  })
  const now = p.feed.getSnapshot()
  assert.ok(now.phase === 'ready' && !now.data.sites.length)
  assert.equal(now.generation, generation + 1)
  assert.deepEqual([[...new Set(p.phases)], p.calls], [['ready'], ['clear']])
})

await test('a change by somebody else empties the page before the next answer', async () => {
  using p = await page()
  p.hold()
  p.revoke()
  assert.equal(p.feed.getSnapshot().phase, 'loading')
  assert.deepEqual(p.calls, ['clear'])
})

await test('an own command without an answer in time empties the page', async () => {
  using late = await page()
  late.hold()
  await late.feed.own(() => Promise.resolve())
  assert.equal(late.feed.getSnapshot().phase, 'loading')
  assert.deepEqual(late.calls, ['clear'])
})

await test('another session behind an own command empties the page', async () => {
  using other = await page()
  await other.feed.own(() => {
    other.answer.session = hex('e')
    return Promise.resolve()
  })
  assert.ok(other.phases.includes('loading'))
  assert.ok(other.calls.includes('clear'))
})
