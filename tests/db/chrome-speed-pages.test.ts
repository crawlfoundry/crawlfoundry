import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { z } from 'zod'
import type { Missing } from '@crawlfoundry/contracts/agent/common'
import type { ChromeSpeedCompared, ChromeSpeedPages } from '@crawlfoundry/contracts/agent/speed-api'
import type { SpeedPageFilter } from '@crawlfoundry/contracts/chrome-speed'
import { chromeSpeedService, Fault, speedTasks } from '@crawlfoundry/core'
import { StorageError, type Principal } from '@crawlfoundry/database'
import { agentServer, without } from '../agent.ts'
import { chromeKey, chromeReport } from '../chrome-ux.ts'
import { prepare } from '../capabilities/audit.ts'
import { setup } from '../setup.ts'
import { connectSearch } from './index-fixture.ts'
import { search, storeReport } from './measured-fixture.ts'
import { signIn } from './route-access-fixture.ts'

// The pages of a website beside what Chrome users wait on them, several addresses in one go and
// slow pages as tasks.
const newest = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10)
const code = (expected: string) => (error: unknown) =>
  (error instanceof Fault || error instanceof StorageError) && error.code === expected
const origin = 'https://garten.example'

await test('loading times of the single pages', async (suite) => {
  await using t = await setup()
  const { a, b, org, customerA, owner } = t.fixture
  const people = await signIn(t)
  await prepare({ admin: t.admin, app: t.app, owner, site: a, org, customer: customerA })
  const api = chromeReport(
    {
      [origin]: { ALL: { lcp: [2000] }, PHONE: { lcp: [2900, null, 2600] } },
      [origin + '/werkzeug']: {
        ALL: { lcp: [2000] },
        PHONE: { lcp: [3600, null, 4400], cls: [0.05, null, 0.18] },
      },
      [origin + '/scheren']: { ALL: { lcp: [1800] }, PHONE: { lcp: [2100, 1900] } },
      'https://beet.example': { ALL: { lcp: [1700] }, PHONE: { lcp: [2000, 1900] } },
      'https://moos.example': { ALL: { lcp: [1700] }, PHONE: { lcp: [3000, 2600] } },
    },
    newest,
  )
  const service = chromeSpeedService(t.app, { key: () => chromeKey, send: api.send })
  const list = (filter: SpeedPageFilter = {}, person: Principal = owner, limit = 25, offset = 0) =>
    service.pages(person, a, filter, { limit, offset })
  const paths = async (filter: SpeedPageFilter) => (await list(filter)).items.map(({ path }) => path)

  await suite.test('pages of the audit, before anything was fetched', async () => {
    const { items, counts, clicks, audit } = await list()
    assert.deepEqual(
      items.map(({ path, state, clicks }) => [path, state, clicks]),
      [
        ['/werkzeug', 'never_read', null],
        ['/werkzeug/spaten', 'never_read', null],
      ],
    )
    assert.deepEqual(counts, { all: 2, slow: 0, few: 0, unread: 2 })
    assert.equal(clicks, null)
    assert.ok(audit && items.every(({ urlId }) => urlId))
  })

  await suite.test('pages Google shows join them, each address once', async () => {
    const source = await connectSearch(t, a, owner.subject)
    await storeReport(t, source, search)
    const { items, clicks } = await list()
    const known = new Map(items.map((page) => [page.path, page]))
    const shown = new Set((search.groups.page ?? []).map(({ name }) => new URL(name).pathname))
    for (const path of shown) assert.ok(known.has(path), path)
    assert.equal(new Set(items.map(({ path }) => path.replace(/\/$/, ''))).size, items.length)
    assert.ok(clicks)
    const amounts = items.map((page) => page.clicks ?? -1)
    assert.deepEqual(
      amounts,
      amounts.toSorted((x, y) => y - x),
    )
  })

  await suite.test('several pages in one go, each address once', async () => {
    api.calls.length = 0
    const { items } = await service.refreshAll(owner, a, {
      pages: ['/werkzeug', origin + '/werkzeug/', '/scheren', '/werkzeug/spaten'],
    })
    assert.deepEqual(
      items.map(({ path, outcome, state }) => [path, outcome, state]),
      [
        ['/werkzeug', 'read', 'measured'],
        ['/scheren', 'read', 'measured'],
        ['/werkzeug/spaten', 'read', 'too_few_visits'],
      ],
    )
    const asked = api.calls.length
    const again = await service.refreshAll(owner, a, { pages: ['/werkzeug'] })
    assert.deepEqual([again.items[0]?.outcome, api.calls.length], ['fresh', asked])
    // One foreign address, and nothing is sent at all.
    await assert.rejects(
      service.refreshAll(owner, a, { pages: ['/balkon', 'https://fremd.example/'] }),
      code('not_found'),
    )
    await assert.rejects(
      service.refreshAll(owner, a, { pages: Array.from({ length: 26 }, (_, i) => `/${String(i)}`) }),
    )
    assert.equal(api.calls.length, asked)
  })

  await suite.test('search, quick filters and order', async () => {
    const [slow] = (await list({ show: 'slow' })).items
    assert.partialDeepStrictEqual(slow, {
      ...{ path: '/werkzeug', state: 'measured', to: newest, change: 800 },
      course: [3600, null, 4400],
      metrics: { lcp: [4400, 800, 50], cls: [0.18, 800, 50] },
    })
    assert.deepEqual(await paths({ find: 'SPATEN' }), ['/werkzeug/spaten'])
    assert.deepEqual(await paths({ find: 'werkzeug', sort: 'path', dir: 'desc' }), [
      '/werkzeug/spaten',
      '/werkzeug',
    ])
    // Pages without a value come last either way.
    for (const [dir, first] of [
      ['desc', '/werkzeug'],
      ['asc', '/scheren'],
    ] as const) {
      const [one, two, ...rest] = (await list({ sort: 'lcp', dir })).items
      assert.equal(one?.path, first)
      assert.ok(two?.metrics.lcp)
      assert.ok(rest.every(({ metrics }) => !metrics.lcp))
    }
    const { counts, total } = await list({ show: 'few' })
    assert.deepEqual([counts.slow, counts.few, total], [1, 1, 1])
    const all = await list({}, owner, 1, 1)
    assert.deepEqual([all.items.length, all.total], [1, counts.all])
    // Other devices have their own values.
    assert.equal((await list({ device: 'desktop' })).counts.slow, 0)
  })

  await suite.test('everybody at once, and the next pages by their clicks', async () => {
    for (const [host, state] of [
      ['beet.example', 'confirmed'],
      ['moos.example', 'confirmed'],
      ['idee.example', 'suggested'],
    ])
      await t.admin.query(
        `INSERT INTO data.competitor(workspace_id,host,state,sources,created_at,updated_at,confirmed_at)
        VALUES($1,$2,$3,ARRAY['manual'],1,1,CASE WHEN $3::text='confirmed' THEN 1 END)`,
        [a, host, state],
      )
    const { items } = await service.refreshAll(owner, a, { all: 'hosts' })
    assert.deepEqual(
      items.map(({ host, path, state }) => [host, path, state]),
      [
        ['garten.example', null, 'measured'],
        ['beet.example', null, 'measured'],
        ['moos.example', null, 'measured'],
      ],
    )
    const { hosts } = await service.compare(owner, a, 26)
    assert.deepEqual(
      hosts.map(({ readings }) => readings.find(({ device }) => device === 'phone')?.weeks.length),
      // A week without enough visits is a gap between two known ones, not a stored value.
      [2, 2, 2],
    )
    const waiting = (await list({ show: 'unread', device: 'all' })).items.map(({ path }) => path)
    assert.ok(waiting.length)
    const next = await service.refreshAll(owner, a, { all: 'unread' })
    assert.deepEqual(
      next.items.map(({ path }) => path),
      waiting,
    )
    assert.equal((await list({ device: 'all' })).counts.unread, 0)
    assert.deepEqual((await service.refreshAll(owner, a, { all: 'unread' })).items, [])
  })

  await suite.test('what finds no room is named and keeps its values', async () => {
    const minute = Math.floor(Date.now() / 60000)
    await t.admin.query('UPDATE data.chrome_speed SET checked_at=checked_at-172800000')
    await t.admin.query(
      `INSERT INTO data.chrome_speed_use SELECT v,116 FROM generate_series($1::bigint,$1::bigint+1) v
      ON CONFLICT(minute) DO UPDATE SET used=116`,
      [minute],
    )
    const { items } = await service.refreshAll(owner, a, { pages: ['/werkzeug', '/scheren'] })
    assert.deepEqual(items.map(({ outcome }) => outcome).sort(), ['read', 'waiting'])
    assert.ok(items.every(({ state }) => state === 'measured'))
    await t.admin.query('DELETE FROM data.chrome_speed_use')
  })

  await suite.test('slow pages become one task each', async () => {
    const hands = { reader: owner, writer: owner }
    const pages = ['/werkzeug', '/scheren', '/werkzeug/spaten']
    assert.deepEqual(await speedTasks(t.app, hands, a, { pages }), {
      ...{ created: 1, known: 0, skipped: 2 },
    })
    assert.deepEqual(await speedTasks(t.app, hands, a, { pages: ['/werkzeug/'] }), {
      ...{ created: 0, known: 1, skipped: 0 },
    })
    const { reader } = people
    await assert.rejects(speedTasks(t.app, { reader, writer: reader }, a, { pages }), code('forbidden'))
    await assert.rejects(
      speedTasks(t.app, hands, b, { pages: [origin + '/werkzeug'] }),
      code('not_found'),
    )
  })

  await suite.test('who may read and who may fetch', async () => {
    const asked = api.calls.length
    assert.equal((await list({}, people.reader)).mayRun, false)
    await assert.rejects(service.refreshAll(people.reader, a, { all: 'hosts' }), code('forbidden'))
    for (const person of [people.client, people.billing, people.foreign]) {
      await assert.rejects(list({}, person), code('not_found'))
      await assert.rejects(service.refreshAll(person, a, { all: 'unread' }), code('not_found'))
    }
    assert.equal(api.calls.length, asked)
  })

  await suite.test('programs read the pages with their own rights', async () => {
    await using server = await agentServer(t)
    const program = await server.connect('mcp')
    const asked = { site: a, view: 'pages', device: 'phone', sort: 'lcp', limit: 1 }
    const first = await server.call(program, 'chrome_speed', asked)
    type Pages = z.infer<typeof ChromeSpeedPages>
    const { items, counts } = first.body.data as Pages
    assert.partialDeepStrictEqual(items, [
      { path: '/werkzeug', state: 'measured', lcp: 4400, cls: 0.18 },
    ])
    assert.equal(counts.slow, 1)
    const { next } = first.body.page as { next: string }
    const second = await server.call(program, 'chrome_speed', { ...asked, cursor: next })
    assert.equal((second.body.data as Pages).items[0]?.path, '/scheren')
    // Clicks belong to Search Console, competitors to their own area.
    const narrow = await server.connect('mcp', { rights: without('search_console', 'read') })
    const found = await server.call(narrow, 'chrome_speed', { ...asked, sort: 'clicks' })
    assert.ok((found.body.data as Pages).items.every(({ clicks }) => clicks === null))
    const gaps = (found.body.missing as Missing[]).map(({ fields, reason }) => ({ fields, reason }))
    assert.deepEqual(gaps, [
      { fields: ['items.lcp'], reason: 'not_connected' },
      { fields: ['items.clicks'], reason: 'no_right' },
    ])
    const compared = await server.call(program, 'chrome_speed', {
      ...{ site: a, view: 'competitors', device: 'phone', weeks: 5 },
    })
    const { places, items: hosts } = compared.body.data as z.infer<typeof ChromeSpeedCompared>
    assert.deepEqual(places, { lcp: { place: 2, of: 3 }, inp: null, cls: null })
    assert.deepEqual(
      hosts.map(({ weeks }) => weeks.map(({ lcp }) => lcp)),
      [
        [2600, 2900],
        [1900, 2000],
        [2600, 3000],
      ],
    )
    // Which pages come next may rest on addresses strangers made up, as in the list of pages.
    await t.admin.query("DELETE FROM data.chrome_speed WHERE workspace_id=$1 AND path='/scheren'", [a])
    const fetched = await server.call(program, 'audit_start', {
      ...{ site: a, action: 'chrome_speed', all: 'unread' },
    })
    assert.partialDeepStrictEqual(fetched.body.data, { items: [{ page: '/scheren' }] })
    assert.deepEqual(fetched.body.untrusted, ['items.page'])
    const both = await server.call(program, 'audit_start', {
      site: a,
      action: 'chrome_speed',
      page: '/x',
      all: 'hosts',
    })
    assert.equal(both.status, 400)
  })
})
