// The enriching domain profile (domain_profile.sql, domain_work.sql,
// docs/domain-profile.md): every saved market document becomes a dated
// observation, figures and merged lists derive from them, every website of a
// customer shares the profile and nobody else sees it, reuse follows the
// freshness of the module, retention compacts raw documents only.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { z } from 'zod'
import { TaskSuggestion } from '@crawlfoundry/contracts/task-work'
import { moduleQuery } from '../../packages/core/src/modules.ts'
import { taskWork } from '@crawlfoundry/database'
import { createDataWork, library } from '@crawlfoundry/core'
import { domainInsightService } from '@crawlfoundry/core/domain-insights'
import { domainProfileService } from '@crawlfoundry/core/domain-profile'
import { setup, type TestSystem } from '../setup.ts'
import { buy, date, market, save } from './market-lists-fixture.ts'

// Foreign websites answer like missing ones.
const denied = /^(forbidden|not_found)$/
const code = async (run: () => Promise<unknown>) => {
  try {
    await run()
    return 'ok'
  } catch (error) {
    return (error as { code?: string }).code ?? String(error)
  }
}

const hit = (position: number, url: string, extra: object = {}) => ({ position, url, ...extra })
const stats = (volume: number) => ({
  volume,
  difficulty: 30,
  competition: null,
  cpc: null,
  intent: 'informational',
  trend: [],
})
const snapshot = (rows: object[], extra: object = {}) => ({
  domain: 'garten.example',
  origin: 'snapshot',
  depth: 100,
  total: rows.length,
  rows,
  ...extra,
})
const totals = (domain: string, keywords: number) => ({
  domain,
  delivery: 'purchase',
  report: { type: 'totals', rows: [{ organic: { keywords, traffic: keywords * 3 } }] },
})
const referrers = (domain: string, rows: object[], extra: object = {}) => ({
  domain,
  delivery: 'purchase',
  total: rows.length,
  report: { type: 'referrers', rows },
  ...extra,
})
const count = async (t: TestSystem, sql: string, values: unknown[] = []) =>
  Number((await t.admin.query<{ n: unknown }>(sql, values)).rows[0]?.n)
const metricsOf = (t: TestSystem, document: string) =>
  count(
    t,
    `SELECT count(*) AS n FROM data.domain_metric m
     JOIN data.domain_observation o ON o.id=m.observation_id WHERE o.document_id=$1`,
    [document],
  )

await test('the domain profile enriches, shares within a customer and stays inside it', async (suite) => {
  await using t = await setup()
  const { a, b, c, org, customerA, owner, editor, reader, other } = t.fixture
  const profile = domainProfileService(t.app)
  const keywordsOf = (domain: string) => ({ domain, group: 'keywords' as const })
  // A second website of the same customer.
  const a2 = randomUUID() as WorkspaceId
  await t.admin.query(
    `INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES ($1,$2,$3,'garten-shop.example')`,
    [a2, org, customerA],
  )

  await suite.test('each fetch is a dated observation with figures and merged lists', async () => {
    await save(
      t,
      a,
      'domainSnapshot',
      3,
      snapshot(
        [
          {
            phrase: 'Rosen schneiden',
            organic: [
              hit(6, 'https://garten.example/rosen', {
                absolute: 9,
                authority: { name: 'Page rank', value: 100, max: 1000 },
              }),
            ],
            stats: stats(1000),
            traffic: 40,
            serpTypes: ['featured_snippet', 'video'],
            serpLinks: { links: 900, domains: 120, rank: 400 },
          },
          {
            phrase: 'Rasen düngen',
            organic: [hit(15, 'https://garten.example/rasen')],
            stats: stats(500),
          },
        ],
        { traffic: 40 },
      ),
    )
    await buy(t, a, 'domainReport', 3, totals('garten.example', 120))
    assert.equal(await count(t, 'SELECT count(*) AS n FROM data.domain_profile'), 1)
    assert.equal(await count(t, 'SELECT count(*) AS n FROM data.domain_observation'), 2)
    const latest = await profile.latest(owner, a, keywordsOf('garten.example'))
    const figure = latest.figures.find((f) => f.metric === 'organic.keywords')
    assert.equal(figure?.value, 120)
    assert.equal(figure?.day, date(3))
    assert.equal(figure?.own, true)
    assert.equal(latest.figures.find((f) => f.metric === 'ranked.traffic')?.value, 40)
    const words = await profile.entities(owner, a, { domain: 'garten.example', kind: 'keyword' })
    assert.equal(words.total, 2)
    assert.ok(words.rows.every((row) => row.state === 'current' && row.firstSeen === date(3)))
  })

  await suite.test('every website of the customer feeds and reads the same profile', async () => {
    await buy(t, a2, 'domainReport', 1, totals('garten.example', 150))
    await buy(t, b, 'domainReport', 0, totals('garten.example', 999))
    await buy(t, c, 'domainReport', 0, totals('garten.example', 777))
    // One profile per organization, customer and domain.
    assert.equal(
      await count(t, `SELECT count(*) AS n FROM data.domain_profile WHERE domain='garten.example'`),
      3,
    )
    const own = await profile.latest(owner, a, keywordsOf('garten.example'))
    const figure = own.figures.find((f) => f.metric === 'organic.keywords')
    assert.equal(figure?.value, 150)
    assert.equal(figure?.own, false)
    const series = await profile.timeline(owner, a, {
      ...keywordsOf('garten.example'),
      metrics: ['organic.keywords'],
    })
    assert.deepEqual(
      series.points.map((p) => p.value),
      [120, 150],
    )
    // Customer B and the foreign organization keep their own profiles.
    const valuesOf = async (actor: typeof owner, site: WorkspaceId) =>
      (await profile.latest(actor, site, keywordsOf('garten.example'))).figures
        .filter((f) => f.metric === 'organic.keywords')
        .map((f) => f.value)
    assert.deepEqual(await valuesOf(owner, b), [999])
    assert.deepEqual(await valuesOf(other, c), [777])
    assert.match(await code(() => valuesOf(other, a)), denied)
    // Members limited to website a or customer A never read website b.
    assert.match(await code(() => valuesOf(reader, b)), denied)
    assert.match(await code(() => valuesOf(editor, b)), denied)
    assert.deepEqual(await valuesOf(reader, a), [150])
  })

  await suite.test('only complete organic lists prove losses, other reports stay separate', async () => {
    const domain = 'fallen.example'
    const insights = domainInsightService(t.app)
    const read = (actor: typeof owner) => insights.keywords(actor, a, { domain, state: 'lost', market })
    await assert.rejects(read(other), { code: 'not_found' })
    const word = { phrase: 'Nelken', organic: [hit(6, 'https://fallen.example/')] }
    const add = (ago: number, rows: object[], partial = false) =>
      save(
        t,
        a,
        'domainSnapshot',
        ago,
        snapshot(rows, { domain, partial, total: rows.length + Number(partial) }),
      )
    await add(6, [word])
    assert.equal((await read(reader)).unknown, 'no_earlier')
    await add(5, [word], true)
    assert.equal((await read(reader)).unknown, 'later_partial')
    await add(4, [word])
    assert.equal((await read(reader)).unknown, 'earlier_partial')
    await add(3, [{ ...word, phrase: 'Rosen' }])
    await buy(t, a, 'domainReport', 2, {
      domain,
      delivery: 'purchase',
      source: 'Lost keywords',
      report: { type: 'lostKeywords', rows: [{ phrase: 'Tulpen', position: null, url: null }] },
    })
    await buy(
      t,
      a,
      'domainSnapshot',
      1,
      snapshot([{ phrase: 'Anzeige', paid: [hit(1, 'https://fallen.example/')] }], {
        domain,
        source: 'Paid keywords',
        delivery: 'purchase',
      }),
    )
    const result = await read(reader)
    assert.equal(result.unknown, null)
    assert.deepEqual(
      result.rows.map((row) => row.phrase),
      ['Nelken'],
    )
  })

  await suite.test('losses require the same source, depth and ordering across saved lists', async () => {
    const domain = 'scope.example'
    const insights = domainInsightService(t.app)
    const add = (ago: number, phrase: string, extra = {}) =>
      save(
        t,
        a,
        'domainSnapshot',
        ago,
        snapshot([{ phrase, organic: [hit(6, 'https://scope.example/')] }], { domain, ...extra }),
      )
    const lost = () => insights.keywords(reader, a, { domain, market, state: 'lost' })
    await add(6, 'Rosen')
    for (const [i, extra] of [{ depth: 10 }, { source: 'Other' }, { order: 'traffic' }].entries()) {
      await add(5 - i, 'Nelken', extra)
      const result = await lost()
      assert.equal(result.unknown, 'no_earlier')
      assert.equal(result.earlier, null)
      assert.deepEqual(result.rows, [])
    }
    await add(2, 'Tulpen')
    const result = await lost()
    assert.equal(result.earlier?.day, date(6))
    assert.deepEqual(
      result.rows.map((row) => row.phrase),
      ['Rosen'],
    )
    const changes = await insights.changes(reader, a, { domain, market, from: date(3), to: date(2) })
    assert.equal(changes.earlier?.day, date(6))
    assert.equal(changes.counts.lost, 1)
  })

  await suite.test('lost needs a complete list, a partial one only leaves the sample', async () => {
    const rows = [
      { domain: 'one.example', links: 3 },
      { domain: 'two.example', links: 1 },
    ]
    await buy(t, a, 'linkReport', 5, referrers('rival.example', rows))
    await buy(
      t,
      a,
      'linkReport',
      4,
      referrers('rival.example', rows.slice(0, 1), { partial: true, total: 2 }),
    )
    const listed = async () =>
      (await profile.entities(owner, a2, { domain: 'rival.example', kind: 'referrer' })).rows
    assert.deepEqual(
      (await listed()).map((row) => [row.key, row.state]),
      [
        ['one.example', 'current'],
        ['two.example', 'outside_latest_sample'],
      ],
    )
    await buy(t, a, 'linkReport', 2, referrers('rival.example', rows.slice(0, 1)))
    const lost = (await listed()).find((row) => row.key === 'two.example')
    assert.equal(lost?.state, 'lost')
    assert.equal(lost?.lostDay, date(2))
    assert.equal(lost?.firstSeen, date(5))
    assert.equal(lost?.lastSeen, date(5))
  })

  await suite.test('erasing a document keeps the dated observation without its figures', async () => {
    const { id } = await buy(t, a, 'domainReport', 0, totals('erase.example', 5))
    assert.equal(await metricsOf(t, id), 2)
    await t.admin.query('DELETE FROM data.document WHERE workspace_id=$1 AND id=$2', [a, id])
    assert.equal(
      await count(
        t,
        'SELECT count(*) AS n FROM data.domain_observation WHERE document_id=$1 AND erased_at IS NOT NULL',
        [id],
      ),
      1,
    )
    assert.equal(await metricsOf(t, id), 0)
  })

  await suite.test('the takeover is idempotent', async () => {
    const before = await count(t, 'SELECT count(*) AS n FROM data.domain_entity')
    assert.equal(await count(t, 'SELECT data.domain_backfill() AS n'), 0)
    await t.admin.query('DELETE FROM data.domain_observation WHERE erased_at IS NULL')
    await t.admin.query('DELETE FROM data.domain_entity')
    assert.ok((await count(t, 'SELECT data.domain_backfill() AS n')) > 0)
    assert.equal(await count(t, 'SELECT count(*) AS n FROM data.domain_entity'), before)
    assert.equal(await count(t, 'SELECT data.domain_backfill() AS n'), 0)
  })

  await suite.test('reuse follows the freshness of the module across the customer', async () => {
    const terms = (domain: string, extra: object = {}) =>
      JSON.stringify({
        selection: { kind: 'marketLinks', domain, market, from: date(0), to: date(0), page: 1 },
        rows: 1,
        ...extra,
      })
    const links = (domain: string) => ({
      domain,
      origin: 'snapshot',
      links: [
        {
          from: 'https://one.example/',
          to: 'https://' + domain + '/',
          follow: null,
          anchor: null,
          first: null,
          lost: null,
        },
      ],
    })
    const reuse = async (w: string, body: string) =>
      (
        await t.admin.query<{ id: string | null }>('SELECT jobs.reusable_market($1,$2::jsonb) AS id', [
          w,
          body,
        ])
      ).rows[0]?.id
    const fresh = await save(t, a2, 'marketLinks', 3, links('links.example'))
    // Another website of the customer reuses a fetch three days old.
    assert.equal(await reuse(a, terms('links.example')), fresh)
    // Another customer never does.
    assert.equal(await reuse(b, terms('links.example')), null)
    // A refresh on the same day returns that day's fetch instead of buying again.
    assert.equal(await reuse(a, terms('links.example', { sameDay: true })), null)
    const today = await save(t, a, 'marketLinks', 0, links('links.example'))
    assert.equal(await reuse(a, terms('links.example', { sameDay: true })), today)
    // Link modules stay fresh for seven days.
    await save(t, a, 'marketLinks', 9, links('old.example'))
    assert.equal(await reuse(a, terms('old.example')), null)
  })

  await suite.test('organic competitors become suggestions, rejected ones stay hidden', async () => {
    const rivals = (domains: string[]) => ({
      domain: 'garten.example',
      delivery: 'purchase',
      report: {
        type: 'rivals',
        rows: domains.map((domain, i) => ({ domain, intersections: 10 - i })),
      },
    })
    const pool = async () =>
      (
        await t.admin.query<{ host: string; state: string }>(
          'SELECT host,state FROM data.competitor WHERE workspace_id=$1 ORDER BY host',
          [a],
        )
      ).rows
    await buy(t, a, 'domainReport', 1, rivals(['flora.example', 'beet.example']))
    assert.deepEqual(await pool(), [
      { host: 'beet.example', state: 'suggested' },
      { host: 'flora.example', state: 'suggested' },
    ])
    await t.admin.query(
      `UPDATE data.competitor SET state='hidden' WHERE workspace_id=$1 AND host='beet.example'`,
      [a],
    )
    await buy(t, a, 'domainReport', 0, rivals(['beet.example']))
    assert.deepEqual(
      (await pool()).find((row) => row.host === 'beet.example'),
      { host: 'beet.example', state: 'hidden' },
    )
    // Never into another customer's pool.
    assert.equal(
      await count(t, 'SELECT count(*) AS n FROM data.competitor WHERE workspace_id=$1', [b]),
      0,
    )
  })

  await suite.test('keyword library fills gaps from the profile, measured values win', async () => {
    const id = randomUUID()
    await t.admin.query(
      `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,market,language,device,engine,location,source,tracked,lists,created_at,updated_at)
       VALUES ($1,$2,'Rosen schneiden','rosen schneiden','DE','de','desktop','google','','manual',false,'{}',$3,$3)`,
      [a, id, Date.now()],
    )
    const read = async () =>
      (await library(t.app, owner, a, { page: 1, order: 'changed', desc: true })).items.find(
        (row) => row.id === id,
      )
    let row = await read()
    assert.equal(row?.metrics?.value.volume, 1000)
    assert.deepEqual(row?.metrics?.value.serpTypes, ['featured_snippet', 'video'])
    await t.admin.query(
      `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,value)
       VALUES ($1,$2,'metrics',$3,'manual',$4)`,
      [
        a,
        id,
        Date.now(),
        JSON.stringify({
          volume: 70,
          difficulty: null,
          competition: null,
          cpc: null,
          intent: null,
          trend: [],
        }),
      ],
    )
    row = await read()
    assert.equal(row?.metrics?.value.volume, 70)
    assert.equal(row?.metrics?.value.difficulty, 30)
    // The profile is national, so the same keyword with a place gets nothing.
    const munich = randomUUID()
    await t.admin.query(
      `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,market,language,device,engine,location,source,tracked,lists,created_at,updated_at)
       VALUES ($1,$2,'Rosen schneiden','rosen schneiden','DE','de','desktop','google','Munich,Bavaria,Germany','manual',false,'{}',$3,$3)`,
      [a, munich, Date.now()],
    )
    const all = await library(t.app, owner, a, { page: 1, order: 'changed', desc: true })
    const local = all.items.find((item) => item.id === munich)
    assert.ok(local)
    assert.equal(local.metrics, null)
  })

  await suite.test('the action center reads market signals and spam from the profile', async () => {
    await buy(
      t,
      a,
      'linkReport',
      1,
      referrers('garten.example', [
        { domain: 'spam.example', links: 40, spam: 80 },
        { domain: 'fine.example', links: 2, spam: 5 },
      ]),
    )
    const raw = await moduleQuery(
      'agents',
      t.app,
      owner,
      a,
      z.array(TaskSuggestion),
      taskWork.suggestions,
    )
    const snapshots = raw.map(({ finding }) => finding)
    const preview = await createDataWork(t.app, owner, a, {})
    assert.deepEqual(
      preview.suggestions?.map((row) => row.finding.source),
      ['spam'],
    )
    const selected = preview.suggestions?.[0]
    assert.ok(selected)
    const result = await createDataWork(t.app, owner, a, { refs: [selected.ref] })
    assert.deepEqual(
      result.packages.map((row) => row.source),
      ['spam'],
    )
    const signals = snapshots.flatMap((s) => (s.source === 'market' ? [[s.signal, s.position]] : []))
    assert.deepEqual(
      signals.toSorted((x, y) => String(x[0]).localeCompare(String(y[0]))),
      [
        ['authority', 6],
        ['feature', 6],
        ['pageTwo', 15],
        ['striking', 6],
      ],
    )
    assert.deepEqual(
      snapshots.flatMap((s) => (s.source === 'spam' ? [s.domain] : [])),
      ['spam.example'],
    )
    // A second run adds nothing.
    assert.equal((await createDataWork(t.app, owner, a, {})).created, 0)
  })

  await suite.test('a website moving to another customer takes its fetches along', async () => {
    const { customerB } = t.fixture
    // The transfer itself is covered by site-transfer tests. Only the move matters here.
    await t.admin.query('ALTER TABLE app.workspace DISABLE TRIGGER bound_history')
    await t.admin.query('UPDATE app.workspace SET customer_id=$1 WHERE id=$2', [customerB, a2])
    await t.admin.query('ALTER TABLE app.workspace ENABLE TRIGGER bound_history')
    const valuesOf = async (site: WorkspaceId) =>
      (await profile.latest(owner, site, keywordsOf('garten.example'))).figures
        .filter((f) => f.metric === 'organic.keywords')
        .map((f) => f.value)
    assert.deepEqual(await valuesOf(a), [120])
    assert.deepEqual(await valuesOf(b), [999])
    // The test move above bypasses normal transfer restrictions. An old
    // customer's receipt cannot authorize reuse by the new customer.
    const history = () =>
      profile.timeline(owner, b, {
        ...keywordsOf('garten.example'),
        metrics: ['organic.keywords'],
      })
    assert.deepEqual(
      (await history()).points.map((p) => p.value),
      [999],
    )
    await t.admin.query(
      `UPDATE jobs.market_order SET customer_id=$1
      WHERE workspace_id=$2 AND plan->'simulated'='true'::jsonb`,
      [customerB, a2],
    )
    const series = await history()
    assert.deepEqual(series.points.map((p) => p.value).toSorted(), [150, 999])
  })

  await suite.test('retention compacts old raw documents and keeps their figures', async () => {
    for (let i = 0; i < 12; i++)
      await buy(t, a, 'domainReport', 200 + i, totals('archive.example', 10 + i))
    assert.equal(await count(t, 'SELECT data.domain_maintain() AS n'), 2)
    assert.equal(
      await count(
        t,
        `SELECT count(*) AS n FROM data.document WHERE workspace_id=$1 AND body->>'domain'='archive.example'`,
        [a],
      ),
      10,
    )
    assert.equal(
      await count(
        t,
        `SELECT count(*) AS n FROM data.domain_metric m JOIN data.domain_profile p ON p.id=m.profile_id
         WHERE p.domain='archive.example' AND m.metric='organic.keywords'`,
      ),
      12,
    )
    const seen = await profile.observations(owner, a, {
      domain: 'archive.example',
      group: 'keywords',
    })
    assert.equal(seen.observations.filter((o) => o.compacted && o.documentId === null).length, 2)
  })
})
