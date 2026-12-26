import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { keyFile } from '@crawlfoundry/contracts/index-ping'
import { Fault, indexPingService, unreportedChanges } from '@crawlfoundry/core'
import { claimWork, createTask, submitResult } from '@crawlfoundry/core/task-work'
import { StorageError } from '@crawlfoundry/database'
import { agentServer, without, type Reply } from '../agent.ts'
import { indexNowWorld } from '../index-now.ts'
import { setup, type TestSystem } from '../setup.ts'
import { signIn } from './route-access-fixture.ts'

const code = (expected: string) => (error: unknown) =>
  (error instanceof Fault || error instanceof StorageError) && error.code === expected
const later = (t: TestSystem, minutes: number) =>
  t.admin.query('UPDATE data.index_ping_batch SET sent_at=sent_at-$1::bigint*60000', [minutes])

await test('changed addresses reach the search engines only with a proof', async (suite) => {
  await using t = await setup()
  const { a, b, c, owner, customerA } = t.fixture
  const people = await signIn(t)
  const world = indexNowWorld()
  const service = indexPingService(t.app, { send: world.send })
  let key = ''

  await suite.test('the key file is read under both names of the website', async () => {
    const before = await service.read(owner, a)
    assert.partialDeepStrictEqual(before, { key: null, host: null, reason: null, used: 0 })
    assert.partialDeepStrictEqual(await service.submit(owner, a, ['/']), { state: 'unproven' })
    const missing = await service.check(owner, a)
    assert.deepEqual([missing.host, missing.reason], [null, 'missing'])
    key = missing.key ?? ''
    assert.match(key, /^[0-9a-f]{32}$/)
    world.files.set(keyFile('garten.example', key), 'etwas anderes')
    assert.equal((await service.check(owner, a)).reason, 'different')
    // The bare name only redirects, the file stands under www.
    world.files.set(keyFile('garten.example', key), 301)
    world.files.set(keyFile('www.garten.example', key), `\uFEFF${key}\r\n`)
    const proven = await service.check(owner, a)
    assert.deepEqual([proven.host, proven.reason, proven.key], ['www.garten.example', null, key])
    world.files.set(keyFile('garten.example', key), 0)
    world.files.set(keyFile('www.garten.example', key), 503)
    assert.equal((await service.check(owner, a)).reason, 'unreachable')
    world.files.delete(keyFile('garten.example', key))
    world.files.set(keyFile('www.garten.example', key), key)
    await service.check(owner, a)
  })

  await suite.test('a report names host, key and addresses, and the same address waits', async () => {
    const pages = ['https://garten.example/beet?utm_source=x', '/rosen', 'www.garten.example/rosen']
    assert.deepEqual(await service.submit(owner, a, pages), {
      ...{ state: 'accepted', reason: null, addresses: 2, skipped: 0 },
    })
    assert.deepEqual(world.reports, [
      {
        host: 'www.garten.example',
        key,
        keyLocation: `https://www.garten.example/${key}.txt`,
        urlList: ['https://www.garten.example/beet', 'https://www.garten.example/rosen'],
      },
    ])
    const again = await service.submit(owner, a, ['/rosen'])
    assert.deepEqual([again.state, again.skipped], ['already_reported', 1])
    assert.partialDeepStrictEqual(await service.submit(owner, a, ['/rosen', '/neu']), {
      ...{ addresses: 1, skipped: 1 },
    })
    await later(t, 11)
    assert.equal((await service.submit(owner, a, ['/rosen'])).state, 'accepted')
    assert.equal(world.reports.length, 3)
    const { total, items } = await service.reported(owner, a, { after: null, size: 2 })
    assert.deepEqual(
      [total, items.map(({ path, state }) => [path, state])],
      [
        3,
        [
          ['/rosen', 'accepted'],
          ['/neu', 'accepted'],
        ],
      ],
    )
    const [, last] = items
    assert.ok(last)
    const rest = await service.reported(owner, a, {
      after: { at: last.sentAt, path: last.path },
      size: 2,
    })
    assert.deepEqual(
      rest.items.map(({ path }) => path),
      ['/beet'],
    )
  })

  await suite.test('foreign hosts, secrets and account pages never leave', async () => {
    const sent = world.reports.length
    for (const [address, expected] of [
      ['https://fremd.example/', 'not_found'],
      ['https://shop.garten.example/', 'not_found'],
      ['/konto?token=abc', 'invalid_request'],
      ['/login', 'invalid_request'],
      ['http://127.0.0.1/', 'not_found'],
    ] as const)
      await assert.rejects(service.submit(owner, a, ['/gut', address]), code(expected), address)
    assert.equal(world.reports.length, sent)
  })

  await suite.test('refusals keep their reason and do not use up the day', async () => {
    await later(t, 11)
    const { used } = await service.read(owner, a)
    world.respond(0)
    assert.deepEqual(await service.submit(owner, a, ['/rosen']), {
      ...{ state: 'failed', reason: 'unavailable', addresses: 1, skipped: 0 },
    })
    // A failure is reported again at once.
    world.respond(429)
    assert.equal((await service.submit(owner, a, ['/rosen'])).reason, 'busy')
    assert.equal((await service.read(owner, a)).used, used)
    await assert.rejects(service.submit(owner, a, ['/beet']), code('rate_limited'))
    await later(t, 11)
    world.respond(403)
    assert.equal((await service.submit(owner, a, ['/beet'])).reason, 'refused')
    const refused = await service.read(owner, a)
    assert.deepEqual([refused.host, refused.reason, refused.last?.reason], [null, 'refused', 'refused'])
    world.respond(200)
    assert.equal((await service.submit(owner, a, ['/beet'])).state, 'unproven')
    await service.check(owner, a)
    assert.equal((await service.submit(owner, a, ['/beet'])).state, 'accepted')
  })

  await suite.test('one day carries ten thousand addresses', async () => {
    await later(t, 11)
    const { used, limit } = await service.read(owner, a)
    await t.admin.query(
      `INSERT INTO data.index_ping_batch(workspace_id,host,addresses,sent_at,state)
      SELECT $1,'www.garten.example',$2,(extract(epoch FROM now())*1000)::bigint-3600000,'accepted'`,
      [a, limit - used - 1],
    )
    await assert.rejects(service.submit(owner, a, ['/eins', '/zwei']), code('limit_reached'))
    assert.equal((await service.submit(owner, a, ['/eins'])).state, 'accepted')
    await t.admin.query('DELETE FROM data.index_ping_batch WHERE addresses>1000')
  })

  await suite.test('who may read, see the key and report', async () => {
    const seen = await service.read(people.reader, a)
    assert.deepEqual([seen.mayRun, seen.key, seen.host], [false, null, 'www.garten.example'])
    const sent = world.calls.length
    await assert.rejects(service.check(people.reader, a), code('forbidden'))
    await assert.rejects(service.submit(people.reader, a, ['/rosen']), code('forbidden'))
    for (const person of [people.client, people.billing, people.foreign]) {
      await assert.rejects(service.read(person, a), code('not_found'))
      await assert.rejects(service.submit(person, a, ['/rosen']), code('not_found'))
    }
    assert.equal(world.calls.length, sent)
    assert.equal((await service.check(people.editor, a)).host, 'www.garten.example')
    await t.app.read(people.foreign, async (tx) => {
      const { rows } = await tx.execute(sql`SELECT data.index_ping_state(${a}) AS value`)
      assert.equal(rows[0]?.value, null)
    })
    await assert.rejects(
      t.app.write(people.foreign, (tx) => tx.execute(sql`SELECT data.index_ping_key(${a})`)),
    )
  })

  await suite.test('programs report with the right to run only', async () => {
    await later(t, 11)
    await using server = await agentServer(t, {
      providers: { external: true, externalSend: world.send },
    })
    const program = await server.connect('mcp')
    const data = (reply: Reply) => {
      assert.equal(reply.status, 200, reply.text)
      return reply.body.data
    }
    assert.partialDeepStrictEqual(
      data(await server.call(program, 'index_now', { site: a, view: 'state' })),
      {
        ...{ state: 'ready', google: 'not_included', host: 'www.garten.example' },
        file: { address: `https://www.garten.example/${key}.txt`, content: key },
      },
    )
    const submit = { site: a, action: 'submit', addresses: ['/moos', '/farn'] }
    assert.deepEqual(data(await server.call(program, 'index_now_submit', submit)), {
      ...{ state: 'accepted', issue: null, submitted: 2, skipped: 0 },
    })
    const list = { site: a, view: 'addresses', limit: 1, search: 'o' }
    const first = await server.call(program, 'index_now', list)
    assert.partialDeepStrictEqual(data(first), {
      items: [{ url: 'https://www.garten.example/moos', state: 'accepted' }],
    })
    const { next } = first.body.page as { next: string }
    const second = await server.call(program, 'index_now', { ...list, cursor: next })
    assert.partialDeepStrictEqual(data(second), {
      items: [{ url: 'https://www.garten.example/rosen' }],
    })

    const sent = world.calls.length
    const reader = await server.connect('mcp', { rights: without('audit', 'run') })
    const shown = await server.call(reader, 'index_now', { site: a, view: 'state' })
    assert.ok(!shown.text.includes(key))
    assert.deepEqual(shown.body.missing, [{ fields: ['file'], reason: 'no_right' }])
    for (const args of [submit, { site: a, action: 'check' }])
      assert.equal((await server.call(reader, 'index_now_submit', args)).status, 403)
    const elsewhere = await server.connect('api', { customer: customerA, sites: [a] })
    for (const site of [b, c])
      for (const [method, path, body] of [
        ['GET', 'index-now', undefined],
        ['GET', 'index-now/addresses', undefined],
        ['POST', 'index-now/check', {}],
        ['POST', 'index-now/submit', { addresses: ['/'] }],
      ] as const) {
        const refused = await server.rest(elsewhere, method, `/api/v1/sites/${site}/${path}`, body)
        assert.deepEqual([refused.status, refused.body.error], [404, 'not_found'], path)
      }
    assert.equal(world.calls.length, sent)
  })

  await suite.test('a change that went live suggests its report and never sends it', async () => {
    const goal = { goal: 'Beet neu beschreiben', rationale: 'Viele fragen danach.' }
    const task = { from: 'free' as const, task: { ...goal, pages: ['https://garten.example/hochbeet'] } }
    const { packageId } = await createTask(t.app, owner, a, task)
    await claimWork(t.app, owner, a, packageId, { key: randomUUID(), minutes: 60 })
    const pages = ['https://garten.example/hochbeet', 'https://garten.example/Größe'].map((url) => ({
      ...{ url, before: '', after: 'Neuer Text' },
    }))
    await submitResult(t.app, owner, a, packageId, {
      ...{ kind: 'instruction', summary: 'Text ersetzt.', briefVersion: 1, key: randomUUID() },
      body: { steps: ['Text ersetzen.'], pages },
    })
    await using server = await agentServer(t, {
      providers: { external: true, externalSend: world.send },
    })
    const program = await server.connect('mcp')
    const next = async (from = program) => {
      const reply = await server.call(from, 'actions_get', { site: a, taskId: packageId })
      assert.equal(reply.status, 200, reply.text)
      return (reply.body.data as { next: unknown }).next
    }
    const sent = world.calls.length
    assert.equal(await next(), null)
    await t.admin.query(
      `UPDATE data.work_package SET decision='applied',decided_at=$2,decided_by='user' WHERE id=$1`,
      [packageId, Date.now() - 60000],
    )
    const addresses = ['/hochbeet', '/Gr%C3%B6%C3%9Fe']
    assert.deepEqual(await next(), { step: 'report_pages', addresses })
    // Only whoever may report sees the suggestion. Others see the task without it.
    const reader = await server.connect('mcp', { rights: without('audit', 'run') })
    assert.equal(await next(reader), null)
    assert.equal((await unreportedChanges(t.app, people.editor, a)).length, 1)
    assert.deepEqual(await unreportedChanges(t.app, people.reader, a), [])
    assert.deepEqual(await unreportedChanges(t.app, owner, b), [])
    await assert.rejects(unreportedChanges(t.app, people.foreign, a), code('not_found'))
    // Without the file the way there comes first.
    await t.admin.query('UPDATE data.index_ping SET host=NULL,checked_at=NULL')
    assert.deepEqual(await next(), { step: 'place_key_file', addresses })
    await service.check(owner, a)
    // A report that failed does not count, one that was taken does.
    const answered = world.calls.length
    await service.submit(owner, a, ['/hochbeet'])
    await t.admin.query("UPDATE data.index_ping_batch SET state='failed',reason='unavailable'")
    assert.deepEqual(await next(), { step: 'report_pages', addresses })
    await service.submit(owner, a, addresses)
    assert.equal(await next(), null)
    assert.equal(world.calls.length, answered + 2)
    assert.ok(sent < answered)
    // Reports from before the change say nothing about it.
    await later(t, 60)
    assert.deepEqual(await next(), { step: 'report_pages', addresses })
    const shift = (days: number) =>
      t.admin.query(
        `UPDATE data.impact_measurement SET changed_at=changed_at+$1::bigint,live_at=live_at+$1::bigint,due_at=due_at+$1::bigint`,
        [days * 86400000],
      )
    await shift(-15)
    assert.equal(await next(), null)
    // A change that was taken back is not live.
    await shift(15)
    assert.deepEqual(await next(), { step: 'report_pages', addresses })
    await t.admin.query('SELECT data.end_impact($1,$2)', [a, packageId])
    assert.equal(await next(), null)
  })

  await suite.test('another domain starts with another key and without reports', async () => {
    await t.admin.query("UPDATE app.workspace SET domain='neu.example' WHERE id=$1", [a])
    const { rows } = await t.admin.query(
      `SELECT 1 FROM data.index_ping WHERE workspace_id=$1
      UNION ALL SELECT 1 FROM data.index_ping_batch WHERE workspace_id=$1
      UNION ALL SELECT 1 FROM data.index_ping_address WHERE workspace_id=$1`,
      [a],
    )
    assert.equal(rows.length, 0)
  })
})
