// What was bought already: the view purchases of project_context. Whatever it calls current
// must be free in the next preview, and nothing leaves the app that a connection may not see.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ProjectContext, Purchases, type PurchasedData } from '@crawlfoundry/contracts/agent/sites'
import { agentServer, without, type Program, type Reply } from '../agent.ts'
import { buying, hosted } from '../purchases.ts'
import { setup } from '../setup.ts'
import { buy, date, day, gap, keyword, linking, ranked } from './market-lists-fixture.ts'

const listed = ({ status, body, text }: Reply) => {
  assert.equal(status, 200, text)
  return Purchases.parse(body.data)
}
const until = (from: string, days: number) => new Date(Date.parse(from) + days * day).toISOString()

await test('bought keyword figures are listed until they are outdated', async () => {
  await using resources = new AsyncDisposableStack()
  const { installation } = await hosted(resources)
  const t = await buying(resources, installation)
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const stock = async () => {
    const answer = await t.server.call(program, 'project_context', { view: 'purchases' })
    return listed(answer).items.filter(({ kind }) => kind === 'keyword_metrics')
  }
  const summary = async () => {
    const { body } = await t.server.call(program, 'project_context', {})
    return ProjectContext.parse(body.data).purchased
  }
  assert.deepEqual(await stock(), [])
  assert.deepEqual(await summary(), { current: 0, partly: 0, outdated: 0, nextOutdatedAt: null })

  const ids = await t.add(['blumen', 'rosen'])
  const { previewId } = await t.preview(program, { keywordIds: ids })
  const { runs } = await t.confirm(program, previewId)
  assert.equal(await t.deliver(runs[0] ?? assert.fail()), 'completed')
  // Never bought, so it is no part of the list.
  const more = await t.add(['tulpen'])

  // The list and the preview follow one rule.
  const free = async () => (await t.preview(program, { keywordIds: [...ids, ...more] })).reused.count
  const [row, ...rest] = await stock()
  assert.ok(row && !rest.length)
  const { rows } = await t.admin.query<{ measured: string; fetched: string }>(
    'SELECT max(observed_at) AS measured,min(fetched_at) AS fetched FROM data.keyword_reading WHERE order_id=$1',
    [runs[0]],
  )
  const receipt = rows[0] ?? assert.fail()
  assert.equal(row.measuredAt, new Date(Number(receipt.measured)).toISOString())
  assert.partialDeepStrictEqual(row, {
    ...{ area: 'keywords', market: 'DE', language: 'de', count: 2, current: 2, state: 'current' },
    ...{
      device: null,
      domain: null,
      part: null,
      freshUntil: until(new Date(Number(receipt.fetched)).toISOString(), 30),
    },
  })
  assert.equal(await free(), 2)
  assert.deepEqual(await summary(), {
    ...{ current: 1, partly: 0, outdated: 0, nextOutdatedAt: row.freshUntil },
  })

  const age = async (days: number, id: string | null) => {
    await t.admin.query('ALTER TABLE data.keyword_reading DISABLE TRIGGER USER')
    await t.admin.query(
      `UPDATE data.keyword_reading SET observed_at=observed_at-$1::bigint,
        fetched_at=fetched_at-$1::bigint WHERE $2::uuid IS NULL OR keyword_id=$2`,
      [days * day, id],
    )
    await t.admin.query('ALTER TABLE data.keyword_reading ENABLE TRIGGER USER')
  }
  await age(31, ids[0] ?? assert.fail())
  const [half] = await stock()
  assert.partialDeepStrictEqual(half, { count: 2, current: 1, state: 'partly' })
  assert.equal(half?.freshUntil, row.freshUntil)
  assert.equal(await free(), 1)
  await age(31, ids[1] ?? assert.fail())
  const [old] = await stock()
  assert.partialDeepStrictEqual(old, { count: 2, current: 0, state: 'outdated' })
  assert.ok(old?.freshUntil && Date.parse(old.freshUntil) < Date.now())
  assert.equal(await free(), 0)
})

await test('bought lists of domains tell their age, their part and what stays hidden', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, b, customerA } = t.fixture
  const { rows } = await t.admin.query<{ domain: string }>(
    'SELECT domain FROM app.workspace WHERE id=$1',
    [a],
  )
  const own = rows[0]?.domain ?? assert.fail()
  const rival = 'radhaus.example'
  const words = ranked([keyword('gartenbank', 3, 50)])
  await buy(t, a, 'domainSnapshot', 20, { ...words, domain: own })
  await buy(t, a, 'domainSnapshot', 5, { ...words, domain: own })
  await buy(t, a, 'domainSnapshot', 20, { ...words, domain: rival })
  await buy(t, a, 'domainReport', 5, { ...gap(rival, [['rasen', 2, 300]]), domain: own })
  await buy(t, a, 'linkReport', 8, {
    ...linking([{ domain: 'zeitung.example', links: 2 }]),
    domain: own,
  })

  const program = await server.connect('mcp')
  const ask = async (args: object = {}, by: Program = program) =>
    listed(await server.call(by, 'project_context', { view: 'purchases', ...args }))
  const brief = ({ area, domain, part, detail, measuredAt, freshUntil, state }: PurchasedData) => [
    ...[area, domain, part, detail, measuredAt.slice(0, 10), freshUntil?.slice(0, 10), state],
  ]

  await suite.test('the newest list of every part, by the rule of its kind', async () => {
    const { items, hidden } = await ask()
    assert.deepEqual(hidden, [])
    assert.deepEqual(items.map(brief).sort(), [
      ['backlinks', own, 'linking_domains', null, date(8), date(1), 'outdated'],
      // Fourteen days for the own domain, thirty for others.
      ['domains', own, 'keyword_gap', rival, date(5), date(-9), 'current'],
      ['domains', own, 'keywords', null, date(5), date(-9), 'current'],
      ['domains', rival, 'keywords', null, date(20), date(-10), 'current'],
    ])
    assert.ok(items.every((row) => row.area === 'backlinks' || row.market === 'DE'))
  })

  await suite.test('areas, state, pages and fields narrow the answer', async () => {
    const outdated = await ask({ state: 'outdated' })
    assert.deepEqual(
      outdated.items.map(({ area }) => area),
      ['backlinks'],
    )
    assert.equal((await ask({ areas: ['domains'] })).items.length, 3)
    const page = `/api/v1/sites/${a}/context/purchases?limit=1&fields[]=kind`
    const { body } = await server.rest(await server.connect('api'), 'GET', page)
    assert.deepEqual((body.data as Purchases).items, [{ kind: 'domain_data' }])
    // Nothing is said about columns that were left out.
    assert.deepEqual(body.untrusted, [])
    assert.ok((body.page as { next: string | null }).next)
  })

  await suite.test('without the right to an area its purchases are named as hidden', async () => {
    const narrow = await server.connect('mcp', { rights: without('backlinks', 'read') })
    const { items, hidden } = await ask({}, narrow)
    assert.deepEqual(hidden, [{ area: 'backlinks', reason: 'no_right' }])
    assert.ok(items.every(({ area }) => area !== 'backlinks'))
    const { body } = await server.call(narrow, 'project_context', {})
    assert.ok(
      (body.missing as { fields: string[]; reason: string }[]).some(
        ({ fields, reason }) => fields.includes('purchased') && reason === 'no_right',
      ),
    )
  })

  await suite.test('another website of the client only says that there is more', async () => {
    await t.admin.query('UPDATE app.workspace SET customer_id=$2 WHERE id=$1', [b, customerA])
    await buy(t, b, 'domainSnapshot', 1, { ...words, domain: 'fremd.example' })
    const { items, hidden } = await ask()
    assert.deepEqual(hidden, [{ area: 'domains', reason: 'not_shared' }])
    assert.equal(items.length, 4)
    assert.ok(items.every(({ domain }) => domain !== 'fremd.example'))
    const both = await ask({}, await server.connect('mcp', { sites: [b] }))
    assert.deepEqual(
      both.items.map(({ domain }) => domain),
      ['fremd.example'],
    )
  })

  await suite.test('data without an agreement for programs stays in the app', async () => {
    const real = { ...words, domain: 'geheim.example' }
    await buy(t, a, 'domainSnapshot', 1, real, { simulated: false })
    const { items, hidden } = await ask()
    assert.deepEqual(hidden, [{ area: 'domains', reason: 'not_shared' }])
    assert.ok(items.every(({ domain }) => domain !== 'geheim.example'))
  })
})
