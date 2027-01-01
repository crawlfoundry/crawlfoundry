// What is missing from a saved list (domain_list_quality.sql): only a complete list chosen
// the same way proves a loss, in whatever order lists arrive, and an address without its
// path is never taken for the start page.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { createDataWork, digest } from '@crawlfoundry/core'
import { domainProfileService } from '@crawlfoundry/core/domain-profile'
import { setup, type TestSystem } from '../setup.ts'
import { market, marketReceipt } from './market-channel-fixture.ts'

const day = 86400000
const date = (ago: number) => new Date(Date.now() - ago * day).toISOString().slice(0, 10)
type Row = { phrase: string; path?: string; cut?: true }
const words = (rows: Row[], extra: object = {}) => ({
  origin: 'snapshot',
  depth: 100,
  total: rows.length,
  rows: rows.map(({ phrase, path = '/' + phrase, cut }, i) => ({
    phrase,
    organic: [
      { position: 5 + i, url: 'https://garten.example' + (cut ? '/' : path), ...(cut && { cut }) },
    ],
  })),
  ...extra,
})
const rivals = (names: string[], domains?: string[]) => ({
  total: names.length,
  report: {
    type: 'rivals',
    rows: names.map((domain, i) => ({ domain, intersections: 40 - i })),
    ...(domains && { domains }),
  },
})
const linked = (names: string[], extra: object = {}) => ({
  origin: 'snapshot',
  total: names.length,
  links: names.map((name) => ({
    from: 'https://' + name + '/',
    to: 'https://garten.example/',
    follow: null,
    anchor: null,
    first: null,
    lost: null,
  })),
  ...extra,
})
type Saved = { ago: number; body: object; kind?: string; at?: number; site?: string }
async function save(t: TestSystem, { ago, body, kind = 'domainSnapshot', at, site }: Saved) {
  const id = randomUUID()
  await t.admin.query(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
     VALUES ($1,$2,$3,'Fixture',$4,$5,$6,$6)`,
    [
      site ?? t.fixture.a,
      id,
      kind,
      JSON.stringify({
        kind,
        domain: 'garten.example',
        date: date(ago),
        market,
        partial: false,
        source: 'Fixture',
        ...body,
      }),
      digest(id),
      at ?? Date.now() - ago * day,
    ],
  )
  return id
}
const stored = async (t: TestSystem, kind = 'keyword') =>
  (
    await t.admin.query<{ key: string; state: string; lost: string | null; value: { url?: string } }>(
      `SELECT key,state,lost_day AS lost,value FROM data.domain_entity WHERE kind=$1 ORDER BY key`,
      [kind],
    )
  ).rows
const states = async (t: TestSystem, kind?: string) =>
  (await stored(t, kind)).map((row) => [row.key, row.state, row.lost])
// Working everything out again gives the same lists as the arrivals did.
async function settled(t: TestSystem, kind?: string) {
  const before = await stored(t, kind)
  await t.admin.query('SELECT data.domain_rebuild(id) FROM data.domain_profile')
  assert.deepEqual(await stored(t, kind), before)
  return before.map((row) => [row.key, row.state, row.lost])
}
async function system() {
  const t = await setup()
  // Only the worker stores purchased reports. Simulate stored deliveries directly.
  await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER market_report_guard')
  await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER library_guard')
  return t
}

await test('a list that arrives late never revives what a newer one no longer has', async (suite) => {
  const old = words([{ phrase: 'alt' }, { phrase: 'beide', path: '/frueher' }])
  const both = [{ phrase: 'beide' }, { phrase: 'neu' }]
  for (const [name, body, state, lost] of [
    ['complete', words(both), 'lost', date(1)],
    ['excerpt', words(both, { partial: true, total: 900 }), 'outside_latest_sample', null],
    ['other order', words(both, { order: 'traffic' }), 'outside_latest_sample', null],
  ] as const)
    await suite.test(name, async () => {
      await using t = await system()
      await save(t, { ago: 1, body })
      await save(t, { ago: 9, body: old })
      assert.deepEqual(await settled(t), [
        ['alt', state, lost],
        ['beide', 'current', null],
        ['neu', 'current', null],
      ])
      const kept = (await stored(t)).find((row) => row.key === 'beide')
      assert.equal(kept?.value.url, 'https://garten.example/beide')
    })
})

await test('a compacted list keeps what it said about first sighting and count', async () => {
  await using t = await system()
  const old = await save(t, { ago: 200, body: words([{ phrase: 'alt' }, { phrase: 'beide' }]) })
  await save(t, { ago: 1, body: words([{ phrase: 'beide' }]) })
  const seen = async () =>
    (
      await t.admin.query<{ key: string; first: string; count: number }>(
        `SELECT key,first_seen AS first,seen_count::int AS count FROM data.domain_entity
         WHERE kind='keyword' ORDER BY key`,
      )
    ).rows
  const before = await seen()
  assert.deepEqual(before, [
    { key: 'alt', first: date(200), count: 1 },
    { key: 'beide', first: date(200), count: 2 },
  ])
  // Ten newer lists push the old document out of retention. Its sightings stay.
  for (let ago = 150; ago > 140; ago--) await save(t, { ago, body: words([{ phrase: 'beide' }]) })
  await t.admin.query('SELECT data.domain_maintain()')
  assert.equal((await t.admin.query('SELECT FROM data.document WHERE id=$1', [old])).rowCount, 0)
  await save(t, { ago: 5, body: words([{ phrase: 'alt' }, { phrase: 'beide' }]) })
  assert.deepEqual(await seen(), [
    { key: 'alt', first: date(200), count: 2 },
    { key: 'beide', first: date(200), count: 13 },
  ])
})

await test('the first complete list after the last sighting dates the loss', async () => {
  await using t = await system()
  await save(t, { ago: 9, body: words([{ phrase: 'alt' }, { phrase: 'bleibt' }]) })
  await save(t, { ago: 1, body: words([{ phrase: 'bleibt' }]) })
  assert.deepEqual((await states(t))[0], ['alt', 'lost', date(1)])
  await save(t, { ago: 5, body: words([{ phrase: 'bleibt' }]) })
  assert.deepEqual((await settled(t))[0], ['alt', 'lost', date(5)])
})

await test('lists compare only with lists chosen the same way', async () => {
  await using t = await system()
  const list = (names: string[], order?: string) =>
    words(
      names.map((phrase) => ({ phrase })),
      order ? { order } : {},
    )
  await save(t, { ago: 9, body: list(['eins', 'zwei'], 'traffic') })
  await save(t, { ago: 6, body: list(['eins']) })
  assert.deepEqual(await settled(t), [
    ['eins', 'current', null],
    ['zwei', 'outside_latest_sample', null],
  ])
  await save(t, { ago: 3, body: list(['eins'], 'traffic') })
  assert.deepEqual((await settled(t))[1], ['zwei', 'lost', date(3)])
  // An order this release does not know counts as unknown, not as an error.
  await save(t, { ago: 2, body: list(['eins'], 'random') })
  const { rows } = await t.admin.query<{ list_order: string | null }>(
    'SELECT list_order FROM data.domain_observation ORDER BY observed_day',
  )
  assert.deepEqual(
    rows.map((row) => row.list_order),
    ['traffic', null, 'traffic', null],
  )
})

await test('two lists of one day keep the order they were saved in', async () => {
  await using t = await system()
  const now = Date.now()
  const at = (path: string) => words([{ phrase: 'rosen', path }])
  await save(t, { ago: 0, at: now, body: at('/spaeter') })
  await save(t, { ago: 0, at: now - 60000, body: at('/vorher') })
  assert.deepEqual(await settled(t), [['rosen', 'current', null]])
  assert.equal((await stored(t))[0]?.value.url, 'https://garten.example/spaeter')
})

await test('a query for named rivals says nothing about the others', async () => {
  await using t = await system()
  const kind = 'domainReport'
  const now = Date.now()
  await save(t, { ago: 0, at: now - 5000, kind, body: rivals(['eins.example', 'zwei.example']) })
  await save(t, { ago: 0, at: now, kind, body: rivals(['drei.example'], ['drei.example']) })
  await save(t, { ago: 8, kind, body: rivals(['eins.example', 'drei.example', 'weg.example']) })
  assert.deepEqual(await settled(t, 'rival'), [
    ['drei.example', 'current', null],
    ['eins.example', 'current', null],
    ['weg.example', 'lost', date(0)],
    ['zwei.example', 'current', null],
  ])
})

await test('a missing link is never lost, only a loss date of the supplier says so', async () => {
  await using t = await system()
  const kind = 'marketLinks'
  await save(t, { ago: 9, kind, body: linked(['eins.example', 'zwei.example']) })
  await save(t, { ago: 1, kind, body: linked(['eins.example']) })
  assert.deepEqual(
    (await settled(t, 'link')).map(([, state, lost]) => [state, lost]),
    [
      ['current', null],
      ['outside_latest_sample', null],
    ],
  )
})

await test('pages of one delivery never judge each other, in any order of arrival', async (suite) => {
  const page = (n: number, name: string) => ({
    kind: 'linkReport',
    ago: n === 3 ? 4 : 5,
    body: { total: 3, report: { type: 'referrers', rows: [{ domain: name, links: n }] } },
  })
  const lists = [
    {
      ago: 9,
      kind: 'linkReport',
      body: {
        total: 2,
        report: {
          type: 'referrers',
          rows: [
            { domain: 'alt.example', links: 1 },
            { domain: 'eins.example', links: 1 },
          ],
        },
      },
    },
    page(1, 'eins.example'),
    page(2, 'zwei.example'),
    page(3, 'drei.example'),
    {
      ago: 1,
      kind: 'linkReport',
      body: {
        total: 2,
        report: {
          type: 'referrers',
          rows: [
            { domain: 'eins.example', links: 1 },
            { domain: 'drei.example', links: 1 },
          ],
        },
      },
    },
  ]
  for (const order of [
    [0, 1, 2, 3, 4],
    [4, 3, 0, 2, 1],
    [2, 4, 1, 0, 3],
  ])
    await suite.test(order.join(), async () => {
      await using t = await system()
      const delivery = randomUUID()
      for (const index of order) {
        const id = await save(t, lists[index]!)
        if (index < 1 || index > 3) continue
        // As a website holds them after it took over a check.
        await t.admin.query(
          'UPDATE data.domain_observation SET delivery=$2,page=$3 WHERE document_id=$1',
          [id, delivery, index],
        )
        await t.admin.query('SELECT data.domain_rebuild(id) FROM data.domain_profile')
      }
      assert.deepEqual(await settled(t, 'referrer'), [
        ['alt.example', 'lost', date(4)],
        ['drei.example', 'current', null],
        ['eins.example', 'current', null],
        ['zwei.example', 'lost', date(1)],
      ])
    })
})

await test('an address without its path keeps its row and is not the start page', async (suite) => {
  await using t = await system()
  const { owner, a } = t.fixture
  const profile = domainProfileService(t.app)
  await save(t, { ago: 6, body: words([{ phrase: 'konto', cut: true }]) })
  await save(t, { ago: 4, body: words([{ phrase: 'konto', path: '/a' }]) })
  await save(t, { ago: 2, body: words([{ phrase: 'konto', cut: true }]) })
  await suite.test('the profile names it and nothing was lost in between', async () => {
    assert.deepEqual(await settled(t), [['konto', 'current', null]])
    const { rows } = await profile.entities(owner, a, { domain: 'garten.example', kind: 'keyword' })
    assert.deepEqual(rows[0]?.value.cut, true)
  })
  await suite.test('no work package sends anybody to the start page', async () => {
    const { packages, suggestions } = await createDataWork(t.app, owner, a, {})
    assert.doesNotMatch(JSON.stringify(suggestions), /"url":"https:\/\/garten\.example\/"/)
    assert.doesNotMatch(JSON.stringify(packages), /"url":"https:\/\/garten\.example\/"/)
  })
})

await test('a list this website may not show judges nothing and stays unseen', async () => {
  await using t = await system()
  const { owner, org, customerA } = t.fixture
  const sibling = randomUUID() as WorkspaceId
  await t.admin.query(
    `INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES ($1,$2,$3,'garten-shop.example')`,
    [sibling, org, customerA],
  )
  const profile = domainProfileService(t.app)
  const seen = async () =>
    (await profile.entities(owner, sibling, { domain: 'garten.example', kind: 'keyword' })).rows
      .map((row) => [row.key, row.state])
      .toSorted()
  await save(t, { ago: 9, body: words([{ phrase: 'alt' }, { phrase: 'bleibt' }]) })
  const paid = await save(t, {
    ago: 1,
    body: words([{ phrase: 'bleibt' }, { phrase: 'geheim' }], { delivery: 'purchase' }),
  })
  // Bought for real and released for nobody else.
  await marketReceipt(t, t.fixture.a, paid, false)
  assert.deepEqual(await seen(), [
    ['alt', 'current'],
    ['bleibt', 'current'],
  ])
  await save(t, { ago: 5, body: words([{ phrase: 'bleibt' }], { partial: true, total: 40 }) })
  assert.deepEqual(await seen(), [
    ['alt', 'outside_latest_sample'],
    ['bleibt', 'current'],
  ])
  await save(t, { ago: 4, body: words([{ phrase: 'bleibt' }]) })
  assert.deepEqual(await seen(), [
    ['alt', 'lost'],
    ['bleibt', 'current'],
  ])
})
