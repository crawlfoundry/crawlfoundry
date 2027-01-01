// Clear module states, full lists and surfaces of the domain overview
// (domain_states.sql, docs/domain-profile.md): a refused part names its reason, a
// same-day copy is never bought twice, lists page on the server, the gap uses the
// confirmed pool and a surface opens only after its own fetch.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { domainProfileService } from '@crawlfoundry/core/domain-profile'
import { setup, type TestSystem } from '../setup.ts'

const day = 86400000
const date = (ago: number) => new Date(Date.now() - ago * day).toISOString().slice(0, 10)
const market = {
  market: 'DE',
  language: 'de',
  device: 'desktop',
  location: null,
  engine: 'google',
} as const
const hex = () => createHash('sha256').update(randomUUID()).digest('hex')

async function save(t: TestSystem, workspace: string, kind: string, ago: number, body: object) {
  const id = randomUUID()
  const at = Date.now() - ago * day
  await t.admin.query(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
     VALUES ($1,$2,$3,'Fixture',$4,$5,$6,$6)`,
    [
      workspace,
      id,
      kind,
      JSON.stringify({ kind, date: date(ago), market, partial: false, source: 'Fixture', ...body }),
      hex(),
      at,
    ],
  )
  return id
}
// An accepted order of one part, as the worker leaves it.
async function order(
  t: TestSystem,
  workspace: string,
  domain: string,
  type: string,
  state: 'queued' | 'failed' | 'complete' | 'unresolved',
  failure: string | null = null,
  document: string | null = null,
) {
  const { org, customerA } = t.fixture
  const now = Date.now()
  const settled = state === 'queued' ? null : now
  await t.admin.query(
    `INSERT INTO jobs.market_order(id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,
       access_stamp,modules_stamp,scope_key,purchase_key,plan,kind,state,failure,price,price_version,
       created_at,expires_at,accepted_at,settled_at,charged,document_id)
     VALUES ($1,$2,$3,$4,$5,'fixture','x','x','x',$6,$7,$8,'marketLinks',$9,$10,6,1,$11,$12,$11,$13,$14,$15)`,
    [
      randomUUID(),
      workspace,
      org,
      customerA,
      randomUUID(),
      hex(),
      hex(),
      JSON.stringify({
        selection: { kind: 'marketLinks', domain, market, from: date(0), to: date(0), page: 1 },
        report: { type },
        simulated: true,
      }),
      state,
      failure,
      now,
      now + 10 * 60000,
      settled,
      settled === null ? null : 0,
      document,
    ],
  )
}
const anchors = (domain: string, rows: object[], extra: object = {}) => ({
  domain,
  delivery: 'purchase',
  total: rows.length,
  report: { type: 'anchors', rows },
  ...extra,
})
const rivals = (domains: string[]) => ({
  domain: 'garten.example',
  delivery: 'purchase',
  report: {
    type: 'rivals',
    rows: domains.map((domain, i) => ({ domain, intersections: 40 - i })),
  },
})

await test('domain overview states, lists and surfaces', async (suite) => {
  await using t = await setup()
  const { a, b, owner, other } = t.fixture
  const profile = domainProfileService(t.app)
  await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER market_report_guard')

  await suite.test('a same-day partial copy is reused instead of bought again', async () => {
    const id = await save(
      t,
      a,
      'linkReport',
      0,
      anchors('garten.example', [{ anchor: 'rosen', links: 3, domains: 2 }], {
        partial: true,
        total: 59,
      }),
    )
    await order(t, a, 'garten.example', 'anchors', 'complete', null, id)
    const reuse = await t.admin.query<{ id: string | null }>(
      'SELECT jobs.reusable_market($1,$2::jsonb) AS id',
      [
        a,
        JSON.stringify({
          selection: {
            kind: 'marketLinks',
            domain: 'garten.example',
            market,
            from: date(0),
            to: date(0),
            page: 1,
          },
          rows: 100,
          sameDay: true,
          simulated: true,
          report: { type: 'anchors' },
        }),
      ],
    )
    assert.equal(reuse.rows[0]?.id, id)
  })

  await suite.test('every part has one state and a refused part names its reason', async () => {
    await order(t, a, 'garten.example', 'linkDays', 'failed', 'busy')
    await order(t, a, 'garten.example', 'linkHistory', 'queued')
    const status = await profile.status(owner, a, {
      domain: 'garten.example',
      group: 'backlinks',
      market,
    })
    const of = (module: string) => status.modules.find((m) => m.module === module)
    assert.deepEqual([of('linkDays')?.state, of('linkDays')?.reason], ['failed', 'busy'])
    assert.equal(of('linkDays')?.chargedCents, 0)
    const read = await profile.status(t.fixture.reader, a, {
      domain: 'garten.example',
      group: 'backlinks',
      market,
    })
    assert.partialDeepStrictEqual(
      read.modules.find((m) => m.module === 'linkDays'),
      {
        state: 'failed',
        reason: 'busy',
        chargedCents: null,
        retryCents: null,
        price: null,
      },
    )
    assert.equal(read.dueCents, null)
    assert.equal(read.reuse.savedCents, null)
    assert.equal(of('linkHistory')?.state, 'running')
    assert.deepEqual([of('anchors')?.state, of('anchors')?.partial], ['ready', true])
    assert.equal(of('referrers')?.state, 'missing')
    assert.ok(status.running)
    // An unknown refusal is rejected by the table itself.
    await assert.rejects(order(t, a, 'garten.example', 'pages', 'failed', 'unfunded-ish'))
  })

  await suite.test(
    'a fresh copy stays out of the retry price and an order without an answer can be bought again',
    async () => {
      const domain = 'frisch.example'
      const priced = domainProfileService(t.app, {
        organizationId: t.fixture.org,
        workspaceId: a,
        customerId: t.fixture.customerA,
        grantId: randomUUID(),
        origin: 'https://supplier.example',
        bearer: randomUUID(),
        keepCopy: true,
        simulated: true,
        priceVersion: 1,
        validUntil: Date.now() + 3600000,
        dailyBudgetCents: 500,
        marketLinks: { maximumCents: 9, rows: 100 },
      })
      const status = () => priced.status(owner, a, { domain, group: 'backlinks', market })
      const id = await save(
        t,
        a,
        'linkReport',
        1,
        anchors(domain, [{ anchor: 'rosen', links: 3, domains: 2 }]),
      )
      await order(t, a, domain, 'anchors', 'complete', null, id)
      const before = await status()
      assert.ok(before.dueCents && before.reuse.savedCents)
      await order(t, a, domain, 'anchors', 'failed', 'busy')
      const after = await status()
      const copy = after.modules.find((m) => m.module === 'anchors')
      assert.equal(copy?.state, 'failed')
      assert.equal(copy.fresh, true)
      assert.equal(copy.price, null)
      assert.equal(copy.retryCents, null)
      assert.equal(after.dueCents, before.dueCents)
      assert.deepEqual(after.reuse, before.reuse)

      await order(t, a, domain, 'linkPages', 'unresolved')
      const pending = await status()
      const unknown = pending.modules.find((m) => m.module === 'linkPages')
      assert.equal(unknown?.reason, 'unconfirmed')
      assert.deepEqual(unknown.price, { maximumCents: 9, rows: 100 })
      assert.equal(unknown.retryCents, 9)
      assert.equal(pending.dueCents, before.dueCents)
      assert.ok(pending.modules.find((m) => m.module === 'referrers')?.price)
    },
  )

  await suite.test('keyword pages sort the price amount and search the destination', async () => {
    const domain = 'preise.example'
    await save(t, a, 'domainSnapshot', 1, {
      domain,
      origin: 'snapshot',
      depth: 100,
      total: 2,
      rows: ['alpha', 'beta'].map((phrase, i) => ({
        phrase,
        stats: { cpc: { currency: 'USD', minor: i + 1 } },
        organic: [{ position: 1, url: 'https://preise.example/ziel-' + i }],
      })),
    })
    const list = (search?: string) =>
      profile.entities(owner, a, { domain, kind: 'keyword', sort: 'cpc', ...(search && { search }) })
    assert.deepEqual(
      (await list()).rows.map((r) => r.key),
      ['beta', 'alpha'],
    )
    assert.deepEqual(
      (await list('ZIEL-0')).rows.map((r) => r.key),
      ['alpha'],
    )
  })

  await suite.test('link pages sort the displayed first sighting with missing dates last', async () => {
    const domain = 'daten.example'
    await save(
      t,
      a,
      'linkReport',
      1,
      anchors(domain, [
        { anchor: 'a', links: 1 },
        { anchor: 'b', links: 1, first: date(5) },
        { anchor: 'c', links: 1, first: date(3) },
      ]),
    )
    const result = await profile.entities(owner, a, { domain, kind: 'anchor', sort: 'first' })
    assert.deepEqual(
      result.rows.map((r) => r.key),
      ['c', 'b', 'a'],
    )
  })

  await suite.test('lists page on the server, sorted and filtered', async () => {
    const rows = Array.from({ length: 45 }, (_, i) => ({
      anchor: 'anker ' + String(i).padStart(2, '0'),
      links: i,
      domains: 1,
    }))
    await save(t, a, 'linkReport', 1, anchors('seiten.example', rows))
    const page = (input: object) =>
      profile.entities(owner, a, { domain: 'seiten.example', kind: 'anchor', ...input })
    const first = await page({ sort: 'links' })
    assert.deepEqual(
      [first.total, first.rows.length, first.pageSize, first.direction],
      [45, 20, 20, 'desc'],
    )
    assert.equal(first.rows[0]?.key, 'anker 44')
    const third = await page({ sort: 'links', page: 3 })
    assert.deepEqual(
      third.rows.map((r) => r.key),
      ['anker 04', 'anker 03', 'anker 02', 'anker 01', 'anker 00'],
    )
    const found = await page({ sort: 'key', direction: 'asc', search: 'ANKER 1' })
    assert.deepEqual([found.total, found.rows[0]?.key], [10, 'anker 10'])
    // A sort that does not belong to the kind is refused.
    assert.throws(() => page({ sort: 'volume' }), /Sort not available/)
  })

  await suite.test('the gap compares with the confirmed pool or says that none is chosen', async () => {
    await save(t, a, 'domainReport', 0, rivals(['flora.example', 'beet.example', 'youtube.com']))
    const gap = async () =>
      (await profile.status(owner, a, { domain: 'garten.example', group: 'keywords', market }))
        .comparison
    // Suggestions alone never decide the comparison.
    assert.deepEqual(await gap(), { source: 'none', domains: [] })
    const status = await profile.status(owner, a, {
      domain: 'garten.example',
      group: 'keywords',
      market,
    })
    assert.ok(status.modules.some((m) => m.module === 'gap' && m.reason === 'no_competitors'))
    // The person's own choice applies while the pool has none confirmed.
    const chosen = await profile.status(owner, a, {
      domain: 'garten.example',
      group: 'keywords',
      market,
      rivals: ['beet.example'],
    })
    assert.deepEqual(chosen.comparison, { source: 'selected', domains: ['beet.example'] })
    await t.admin.query(
      `UPDATE data.competitor SET state='confirmed',confirmed_at=updated_at WHERE workspace_id=$1 AND host='flora.example'`,
      [a],
    )
    assert.deepEqual(await gap(), { source: 'pool', domains: ['flora.example'] })
    // The comparison list leaves out platforms and names Shared as common keywords.
    const list = await profile.comparison(owner, a, { domain: 'garten.example', market })
    assert.deepEqual(
      list.domains.map((d) => [d.domain, d.pool, d.shared]),
      [['flora.example', 'confirmed', 40]],
    )
    assert.equal(list.source, 'pool')
  })

  await suite.test(
    'recent domains belong to the person and website, including empty profiles',
    async () => {
      const { editor, reader } = t.fixture
      const open = (domain: string) => profile.open(owner, a, { domain, surface: 'domainOverview' })
      for (let i = 0; i < 21; i++) await open(`site${i}.example`)
      await open('site0.example')
      const recent = await profile.recent(owner, a, { market })
      assert.equal(recent.items.length, 20)
      assert.equal(new Set(recent.items.map((row) => row.domain)).size, 20)
      assert.equal(recent.items[0]?.domain, 'site0.example')
      assert.ok(recent.items.every((r, i) => !i || r.opened <= recent.items[i - 1]!.opened))
      assert.ok(recent.items.every((r) => r.day === null && r.visits === null && !r.trend.length))
      const domain = 'site0.example'
      const rows = Array.from({ length: 14 }, (_, i) => {
        const month = new Date()
        month.setUTCDate(1)
        month.setUTCMonth(month.getUTCMonth() - 14 + i)
        return { month: month.toISOString().slice(0, 10), organic: { traffic: 100 + i } }
      })
      await save(t, a, 'domainReport', 0, {
        domain,
        delivery: 'purchase',
        report: { type: 'history', rows },
      })
      const saved = (await profile.recent(owner, a, { market })).items[0]!
      assert.equal(saved.day, date(0))
      assert.equal(saved.visits, 113)
      assert.deepEqual(
        saved.trend,
        rows.slice(-12).map((row) => row.organic.traffic),
      )
      const foreign = { market: { ...market, market: 'AT' as const } }
      assert.equal((await profile.recent(owner, a, foreign)).items[0]?.visits, null)
      assert.deepEqual((await profile.recent(editor, a, { market })).items, [])
      assert.deepEqual((await profile.recent(reader, a, { market })).items, [])
      assert.deepEqual((await profile.recent(owner, b, { market })).items, [])
      await assert.rejects(profile.recent(other, a, { market }), { code: 'not_found' })
      await assert.rejects(profile.recent(reader, b, { market }), { code: 'not_found' })
      await assert.rejects(
        profile.open(reader, a, { domain: 'other.example', surface: 'domainOverview' }),
        {
          code: 'forbidden',
        },
      )
    },
  )

  await suite.test(
    'a surface opens only after its own fetch and stays inside the customer',
    async () => {
      const opened = async () =>
        (await profile.status(owner, a, { domain: 'neu.example', group: 'backlinks', market })).opened
      assert.equal((await opened()).backlinks, null)
      await profile.open(owner, a, { domain: 'neu.example', surface: 'backlinks' })
      const first = (await opened()).backlinks
      assert.ok(first && first.first <= first.last)
      assert.equal((await opened()).domainOverview, null)
      // Another customer and another organization never see it.
      assert.equal(
        (await profile.status(owner, b, { domain: 'neu.example', group: 'backlinks', market })).opened
          .backlinks,
        null,
      )
      await assert.rejects(profile.open(other, a, { domain: 'neu.example', surface: 'backlinks' }))
    },
  )
})
