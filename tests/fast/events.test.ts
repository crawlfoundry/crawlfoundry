import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { Hono } from 'hono'
import { Signal, WorkspaceId } from '@crawlfoundry/contracts/access'
import type { Database, Principal } from '@crawlfoundry/database'
import { events } from '../../apps/server/src/events.ts'

type Session = Extract<Principal, { kind: 'session' }>
const viewer = (subject: string, sessionId = subject): Session => ({
  kind: 'session',
  subject,
  sessionId,
  name: 'Test',
})
const site = WorkspaceId.parse(randomUUID())
function revision(actor: Session, value: number, stamp = 'a'): Signal {
  return {
    type: 'revision',
    session: actor.sessionId.padStart(64, '0'),
    versions: [{ workspaceId: site, revision: value, accessRevision: stamp.repeat(64) }],
  }
}

async function streams(read: (actor: Session) => Promise<Signal>) {
  const handles = new AsyncDisposableStack()
  let notify = () => {}
  const db: Pick<Database, 'read' | 'listen'> = {
    read<T>(actor: Principal) {
      assert.equal(actor.kind, 'session')
      return read(actor) as Promise<T>
    },
    listen(handle) {
      notify = handle
      return Promise.resolve(() => Promise.resolve())
    },
  }
  const actors = new Map<string, Session>()
  const updates = await events({
    db: db as Database,
    actor: (request) => Promise.resolve(actors.get(new URL(request.url).pathname)!),
  })
  handles.defer(updates.close)
  const app = new Hono().get('/:tab', (c) => updates.stream(c))
  async function open(actor: Session) {
    const path = '/' + randomUUID()
    actors.set(path, actor)
    const response = await app.request(path)
    const reader = response.body!.getReader()
    handles.defer(() => reader.cancel())
    const next = async () => {
      const row = await reader.read()
      if (row.done) return null
      return Signal.parse(JSON.parse(new TextDecoder().decode(row.value).replace(/^data: /, '')))
    }
    assert.deepEqual(await next(), revision(actor, 0))
    return next
  }
  return { open, notify, [Symbol.asyncDispose]: () => handles.disposeAsync() }
}

await test('one change checks identical tabs once and bounds concurrent session reads', async () => {
  const actors = Array.from({ length: 20 }, (_, i) => viewer('user' + i))
  actors.push(viewer('user0', 'other'), viewer('other', 'user0'), {
    ...actors[0]!,
    expectedAccess: 'b'.repeat(64),
  })
  let version = 0
  let active = 0
  let peak = 0
  const checked: Session[] = []
  await using feed = await streams(async (actor) => {
    if (version) {
      checked.push(actor)
      peak = Math.max(peak, ++active)
      await setImmediate()
      active--
    }
    return revision(actor, version)
  })
  const tabs = await Promise.all(actors.flatMap((actor) => [feed.open(actor), feed.open(actor)]))
  for (version = 1; version <= 2; version++) {
    feed.notify()
    const frames = await Promise.all(tabs.map((read) => read()))
    assert.deepEqual(
      frames,
      actors.flatMap((a) => [revision(a, version), revision(a, version)]),
    )
    assert.deepEqual(checked.splice(0), actors)
  }
  assert.ok(peak > 1 && peak <= 8, 'A broadcast must leave room for interactive reads')
})

await test('queued checks take a fresh snapshot and a failed check frees its slot', async () => {
  const release = Promise.withResolvers<void>()
  const actors = Array.from({ length: 10 }, (_, i) => viewer('user' + i))
  const reads: string[] = []
  let version = 0
  await using feed = await streams(async (actor) => {
    const snapshot = revision(actor, version)
    if (version) reads.push(actor.subject)
    if (version === 1) await release.promise
    if (actor.subject === 'user0' && version) throw new Error('Session expired')
    return snapshot
  })
  const tabs = await Promise.all(actors.map(feed.open))
  version = 1
  feed.notify()
  assert.equal(reads.length, 8)
  version = 2
  feed.notify()
  release.resolve()
  const frames = await Promise.all(tabs.map((next) => next()))
  assert.deepEqual(frames[0], { type: 'revoked' })
  assert.deepEqual(
    frames.slice(1),
    actors.slice(1).map((a) => revision(a, 2)),
  )
  assert.equal(reads.filter((name) => name === 'user9').length, 1)
  assert.equal(await tabs[0]!(), null)
})

await test('a change during a delayed read suppresses its old approval and revokes both tabs', async () => {
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let version = 0
  await using feed = await streams(async (actor) => {
    const snapshot = revision(actor, version, version === 2 ? 'b' : 'a')
    if (version === 1) {
      started.resolve()
      await release.promise
    }
    return snapshot
  })
  const tabs = await Promise.all([feed.open(viewer('a')), feed.open(viewer('a'))])
  version = 1
  feed.notify()
  await started.promise
  version = 2
  feed.notify()
  release.resolve()
  for (const next of tabs) {
    assert.deepEqual(await next(), { type: 'revoked' })
    assert.equal(await next(), null)
  }
})
