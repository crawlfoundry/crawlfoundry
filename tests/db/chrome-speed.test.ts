import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import type { ChromeSpeedAnswer, ChromeSpeedCompared } from '@crawlfoundry/contracts/agent/speed-api'
import type { SpeedDevice } from '@crawlfoundry/contracts/chrome-speed'
import { chromeSpeedService, Fault, type SpeedService } from '@crawlfoundry/core'
import { StorageError } from '@crawlfoundry/database'
import { providerHub, providerSettingsService } from '@crawlfoundry/core/provider-settings'
import { sql } from 'drizzle-orm'
import type { z } from 'zod'
import { agentServer, without, type Reply } from '../agent.ts'
import { chromeKey, chromeReport, refusal } from '../chrome-ux.ts'
import { setup, type TestSystem } from '../setup.ts'
import { signIn } from './route-access-fixture.ts'

const newest = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10)
const code = (expected: string) => (error: unknown) =>
  (error instanceof Fault || error instanceof StorageError) && error.code === expected
const weeks = (count: number, value = 2400) => Array.from({ length: count }, (_, i) => value + count - i)
// Chrome knows the own website only with www and the competitor without it.
const report = () =>
  chromeReport(
    {
      'https://www.garten.example': {
        ALL: { lcp: weeks(30) },
        PHONE: { lcp: weeks(30, 4100), cls: weeks(30).map(() => 0.05) },
      },
      'https://www.garten.example/beet': { ALL: { lcp: [1900] } },
      'https://beet.example': { ALL: { lcp: weeks(2, 1500) }, PHONE: { lcp: weeks(2, 1700) } },
    },
    newest,
  )
const rival = (t: TestSystem, site: string, host: string, state = 'confirmed') =>
  t.admin.query(
    `INSERT INTO data.competitor(workspace_id,host,state,sources,created_at,updated_at,confirmed_at)
    VALUES($1,$2,$3,ARRAY['manual'],1,1,CASE WHEN $3::text='confirmed' THEN 1 END)`,
    [site, host, state],
  )
const older = (t: TestSystem, days: number) =>
  t.admin.query('UPDATE data.chrome_speed SET checked_at=checked_at-$1::bigint*86400000', [days])

await test('loading times of Chrome users for one website', async (suite) => {
  await using t = await setup()
  const { a, b, c, owner, customerA } = t.fixture
  const people = await signIn(t)
  const api = report()
  const service = chromeSpeedService(t.app, { key: () => chromeKey, send: api.send })
  const readingOf = async (device: SpeedDevice, target = {}, from: SpeedService = service) =>
    (await from.read(owner, a, target)).host.readings.find((entry) => entry.device === device)

  await suite.test('the weeks are read once and kept', async () => {
    assert.deepEqual((await service.read(owner, a, {})).host.readings, [])
    await service.refresh(owner, a, {})
    // The bare name first, then www, which answers for the kinds of devices as well.
    // Both kinds are read at the same time, so either may come first.
    const asked = api.calls.map(({ target, device }) => target + ' ' + device)
    assert.deepEqual(asked.slice(0, 2), ['https://garten.example ALL', 'https://www.garten.example ALL'])
    assert.deepEqual(asked.slice(2).sort(), [
      'https://www.garten.example DESKTOP',
      'https://www.garten.example PHONE',
    ])
    const all = await readingOf('all')
    assert.deepEqual([all?.weeks.length, all?.weeks[0]?.to, all?.reason], [30, newest, null])
    assert.equal(all?.origin, 'https://www.garten.example')
    // Too few visits on computers is an answer, no zero and no failure.
    assert.partialDeepStrictEqual(await readingOf('desktop'), { reason: 'empty', weeks: [] })
    api.calls.length = 0
    await service.refresh(owner, a, {})
    assert.equal(api.calls.length, 0)
  })

  await suite.test('older weeks stay when the source has moved on or fails', async () => {
    await older(t, 2)
    api.calls.length = 0
    await t.admin.query(
      `INSERT INTO data.chrome_speed_week SELECT id,'2025-12-01','2025-12-28','{"lcp":[3000,700,90]}'
      FROM data.chrome_speed WHERE device='all'`,
    )
    await service.refresh(owner, a, {})
    // The address Chrome knows is asked first now.
    assert.equal(api.calls[0]?.target, 'https://www.garten.example')
    assert.equal((await readingOf('all'))?.weeks.length, 31)
    await older(t, 2)
    api.fail(refusal(429, 'RESOURCE_EXHAUSTED', 'Quota exceeded'))
    const { host } = await service.refresh(owner, a, {})
    api.fail()
    const failed = host.readings.find(({ device }) => device === 'all')
    assert.deepEqual([failed?.reason, failed?.weeks.length], ['quota', 31])
    // A failure is asked again at once.
    await service.refresh(owner, a, {})
    assert.equal((await readingOf('all'))?.reason, null)
  })

  await suite.test('pages and confirmed competitors, and nothing else', async () => {
    await service.refresh(owner, a, { page: 'https://garten.example/beet#oben' })
    assert.equal((await readingOf('all', { page: '/beet' }))?.weeks[0]?.metrics.lcp?.[0], 1900)
    assert.deepEqual((await readingOf('phone', { page: '/beet' }))?.reason, 'empty')
    await assert.rejects(service.refresh(owner, a, { competitor: 'beet.example' }), code('not_found'))
    await rival(t, a, 'beet.example')
    await rival(t, a, 'idee.example', 'suggested')
    await service.refresh(owner, a, { competitor: 'www.beet.example' })
    const { hosts } = await service.compare(owner, a)
    assert.deepEqual(
      hosts.map(({ host, own, readings }) => [host, own, readings[0]?.weeks.length ?? 0]),
      [
        ['garten.example', true, 1],
        ['beet.example', false, 1],
      ],
    )
    const asked = api.calls.length
    for (const target of [
      { competitor: 'idee.example' },
      { competitor: 'fremd.example' },
      { page: 'https://fremd.example/beet' },
    ]) {
      await assert.rejects(service.refresh(owner, a, target), code('not_found'))
      await assert.rejects(service.read(owner, a, target), code('not_found'))
    }
    for (const page of ['https://garten.example:8443/', 'https://u:p@garten.example/', 'nicht hier'])
      await assert.rejects(service.refresh(owner, a, { page }), code('invalid_request'))
    assert.equal(api.calls.length, asked)
    // A competitor nobody follows any more leaves with the next request.
    await t.admin.query(
      "UPDATE data.competitor SET state='hidden',confirmed_at=NULL WHERE host='beet.example'",
    )
    await assert.rejects(service.read(owner, a, { competitor: 'beet.example' }), code('not_found'))
    await older(t, 2)
    await service.refresh(owner, a, {})
    const { rows } = await t.admin.query("SELECT 1 FROM data.chrome_speed WHERE host='beet.example'")
    assert.equal(rows.length, 0)
  })

  await suite.test('who may read and who may ask', async () => {
    await older(t, 2)
    const asked = api.calls.length
    assert.equal((await service.read(people.reader, a, {})).mayRun, false)
    assert.equal((await service.read(people.editor, a, {})).mayRun, true)
    await assert.rejects(service.refresh(people.reader, a, {}), code('forbidden'))
    for (const person of [people.client, people.billing, people.foreign]) {
      await assert.rejects(service.read(person, a, {}), code('not_found'))
      await assert.rejects(service.refresh(person, a, {}), code('not_found'))
    }
    assert.equal(api.calls.length, asked)
    await service.refresh(people.editor, a, {})
    // Raw SQL answers a stranger nothing and refuses the write.
    await t.app.read(people.foreign, async (tx) => {
      const { rows } = await tx.execute(sql`SELECT data.read_chrome_speed(${a},NULL,NULL,5) AS value`)
      assert.equal(rows[0]?.value, null)
    })
  })

  await suite.test('without a key nothing is sent and the answer says so', async () => {
    const off = chromeSpeedService(t.app, { key: () => undefined, send: api.send })
    const asked = api.calls.length
    assert.equal((await off.refresh(owner, b, {})).ready, false)
    assert.equal(api.calls.length, asked)
    await assert.rejects(off.refresh(people.reader, a, {}), code('forbidden'))
  })

  await suite.test('the whole installation stays below the limit of the source', async () => {
    const minute = Math.floor(Date.now() / 60000)
    await t.admin.query(
      `INSERT INTO data.chrome_speed_use SELECT v,118 FROM generate_series($1::bigint,$1::bigint+1) v
      ON CONFLICT(minute) DO UPDATE SET used=118`,
      [minute],
    )
    await assert.rejects(service.refresh(owner, b, {}), code('rate_limited'))
    await t.admin.query('DELETE FROM data.chrome_speed_use')
  })

  await suite.test('programs read and ask with their own rights', async () => {
    const connectionKey = randomBytes(32)
    await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
    const settings = providerSettingsService(
      t.app,
      connectionKey,
      providerHub(t.app, connectionKey),
      api.send,
    )
    const saved = await settings.save(owner, {
      ...{ kind: 'crux', version: 0, settings: {}, secret: chromeKey },
    })
    assert.ok(saved.ok)
    await rival(t, a, 'moos.example')
    await older(t, 2)
    await using server = await agentServer(t, {
      connectionKey,
      providers: { external: true, externalSend: api.send },
    })
    const program = await server.connect('mcp')
    const ok = <T>(reply: Reply) => {
      assert.equal(reply.status, 200, reply.text)
      return reply.body.data as T
    }
    const updated = await server.call(program, 'audit_start', { action: 'chrome_speed', site: a })
    assert.deepEqual(
      ok<{ devices: { state: string }[] }>(updated).devices.map(({ state }) => state),
      ['measured', 'measured', 'too_few_visits'],
    )
    const own = await server.call(program, 'chrome_speed', { site: a, view: 'own', device: 'phone' })
    const answer = ok<z.infer<typeof ChromeSpeedAnswer>>(own)
    assert.equal(own.body.source, 'chrome')
    assert.equal(answer.weeks.length, 25)
    assert.deepEqual(answer.values[0], {
      ...{ metric: 'lcp', p75: 4101, rating: 'poor', good: 0.8, poor: 0.05, change: -24 },
    })
    // INP is missing, so nothing is said about all three together.
    assert.equal(answer.passes, null)
    const desktop = await server.call(program, 'chrome_speed', {
      ...{ site: a, view: 'own', device: 'desktop' },
    })
    assert.partialDeepStrictEqual(desktop.body, {
      data: { state: 'too_few_visits', values: [], weeks: [] },
      missing: [{ fields: ['values'], reason: 'not_delivered' }],
    })
    const compare = { site: a, view: 'competitors' }
    const rows = ok<z.infer<typeof ChromeSpeedCompared>>(
      await server.call(program, 'chrome_speed', compare),
    )
    assert.deepEqual(
      rows.items.map(({ domain, state }) => [domain, state]),
      [
        ['garten.example', 'measured'],
        ['moos.example', 'never_read'],
      ],
    )

    // Who the competitors are belongs to another right.
    const narrow = await server.connect('mcp', { rights: without('competitors', 'read') })
    const hidden = await server.call(narrow, 'chrome_speed', compare)
    assert.ok(!hidden.text.includes('moos.example'))
    assert.deepEqual(hidden.body.missing, [{ fields: ['items'], reason: 'no_right' }])
    for (const competitor of ['moos.example', 'fremd.example'])
      assert.equal(
        (await server.call(narrow, 'chrome_speed', { site: a, view: 'own', competitor })).status,
        403,
      )

    const asked = api.calls.length
    const reader = await server.connect('mcp', { rights: without('audit', 'run') })
    assert.equal(
      (await server.call(reader, 'audit_start', { action: 'chrome_speed', site: a })).status,
      403,
    )
    const elsewhere = await server.connect('api', { customer: customerA, sites: [a] })
    for (const site of [b, c])
      for (const [method, path] of [
        ['GET', 'chrome-speed'],
        ['GET', 'chrome-speed/compare'],
        ['POST', 'chrome-speed/update'],
      ] as const) {
        const body = method === 'POST' ? {} : undefined
        const refused = await server.rest(elsewhere, method, `/api/v1/sites/${site}/${path}`, body)
        assert.deepEqual([refused.status, refused.body.error], [404, 'not_found'], path)
      }
    assert.equal(api.calls.length, asked)
  })

  await suite.test('another domain starts without the values of the old one', async () => {
    await t.admin.query("UPDATE app.workspace SET domain='neu.example' WHERE id=$1", [a])
    const { rows } = await t.admin.query('SELECT 1 FROM data.chrome_speed WHERE workspace_id=$1', [a])
    assert.equal(rows.length, 0)
  })
})
