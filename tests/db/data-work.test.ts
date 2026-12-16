import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { actionList, changeDataWork, createDataWork, dataWorkList } from '@crawlfoundry/core'
import type { DataWorkPackage } from '@crawlfoundry/contracts/evidence'
import { setup, type TestSystem } from '../setup.ts'

const day = 86400000
const date = (ago: number) => new Date(Date.now() - ago * day).toISOString().slice(0, 10)
const market = { market: 'DE', language: 'de', device: 'desktop', location: null, engine: 'google' }

async function keyword(t: TestSystem, phrase: string, tracked: boolean) {
  const id = randomUUID()
  const at = Date.now() - 30 * day
  await t.admin.query(
    `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,market,language,device,engine,location,source,tracked,lists,created_at,updated_at)
     VALUES ($1,$2,$3,lower($3),'DE','de','desktop','google','','manual',$4,'{}',$5,$5)`,
    [t.fixture.a, id, phrase, tracked, at],
  )
  return id
}
async function reading(
  t: TestSystem,
  id: string,
  at: number,
  position: number | null,
  landing: string | null,
) {
  await t.admin.query(
    `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,value,depth,position,landing)
     VALUES ($1,$2,'serp',$3,'manual','{}'::jsonb,100,$4,$5)`,
    [t.fixture.a, id, at, position, landing],
  )
}
async function report(t: TestSystem, kind: 'domainReport' | 'linkReport', ago: number, body: object) {
  const id = randomUUID()
  const at = Date.now() - ago * day
  await t.admin.query(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
     VALUES ($1,$2,$3,'Report',$4,$5,$6,$6)`,
    [
      t.fixture.a,
      id,
      kind,
      JSON.stringify({
        kind,
        domain: 'garten.example',
        date: date(ago),
        market,
        partial: false,
        source: 'Fixture',
        delivery: 'purchase',
        ...body,
      }),
      randomUUID().replaceAll('-', '').repeat(2),
      at,
    ],
  )
  return id
}
const gap = (rows: object[]) => ({ report: { type: 'gap', rival: 'rival.example', rows } })
const linked = (rows: object[]) => ({ report: { type: 'linkPages', rows } })
function bySource(list: DataWorkPackage[], source: DataWorkPackage['source']) {
  const task = list.find((item) => item.source === source)
  assert.ok(task, source)
  return task
}

await test('stored rankings, gaps and linked pages become work with evidence and a recheck', async (suite) => {
  await using t = await setup()
  const { a, b, owner, editor, reader, other } = t.fixture

  await suite.test('a workspace without stored data gets no package', async () => {
    const run = await createDataWork(t.app, owner, b, {})
    assert.equal(run.created, 0)
    assert.deepEqual(run.packages, [])
    assert.deepEqual((await createDataWork(t.app, owner, a, {})).packages, [])
  })

  // Only the worker stores purchased reports. Simulate stored deliveries directly.
  await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER market_report_guard')
  const rose = await keyword(t, 'Rosen schneiden', true)
  const untracked = await keyword(t, 'Rosen kaufen', false)
  const top = await keyword(t, 'Rosen', true)
  const observed = Date.now() - 2 * day
  await reading(t, rose, observed, 7, 'https://garten.example/rosen')
  await reading(t, untracked, observed, 5, 'https://garten.example/kaufen')
  await reading(t, top, observed, 2, 'https://garten.example/')
  const gapReport = await report(
    t,
    'domainReport',
    5,
    gap([
      { phrase: 'Rosen düngen', position: 3, url: 'https://rival.example/duengen', traffic: 40 },
      { phrase: 'Rosenarten', position: 40, url: 'https://rival.example/arten' },
    ]),
  )
  await report(
    t,
    'linkReport',
    5,
    linked([
      { url: 'https://garten.example/alt', status: 404, links: 12 },
      { url: 'https://garten.example/ok', status: 200, links: 30 },
    ]),
  )

  let packages: DataWorkPackage[] = []
  await suite.test('each source yields one package with source, time and value', async () => {
    const run = await createDataWork(t.app, editor, a, {})
    assert.equal(run.created, 3)
    packages = run.packages
    assert.deepEqual(packages.map((task) => task.source).sort(), ['gap', 'link', 'ranking'])
    for (const task of packages) {
      assert.equal(task.kind, 'data')
      assert.equal(task.state, 'open')
      assert.ok(task.before.state === 'retained' && task.before.outcome === 'baseline')
    }
    const ranking = bySource(packages, 'ranking').before
    assert.ok(ranking.state === 'retained')
    assert.equal(ranking.checkedAt, observed)
    assert.deepEqual(ranking.snapshot, {
      source: 'ranking',
      keyword: 'Rosen schneiden',
      url: 'https://garten.example/rosen',
      position: 7,
    })
    const rival = bySource(packages, 'gap').before
    assert.ok(rival.state === 'retained' && rival.snapshot.source === 'gap')
    assert.equal(rival.snapshot.keyword, 'Rosen düngen')
    assert.equal(rival.snapshot.position, 3)
    assert.equal(rival.checkedAt, Date.parse(date(5)))
    const link = bySource(packages, 'link').before
    assert.ok(link.state === 'retained')
    assert.deepEqual(link.snapshot, {
      source: 'link',
      url: 'https://garten.example/alt',
      status: 404,
      links: 12,
    })
    // Audit and search packages keep their own list and contract.
    assert.deepEqual((await actionList(t.app, owner, a)).packages, [])
  })

  await suite.test('a repeated run adds no duplicate', async () => {
    const again = await createDataWork(t.app, owner, a, {})
    assert.equal(again.created, 0)
    assert.deepEqual(
      again.packages.map((task) => task.packageId).sort(),
      packages.map((task) => task.packageId).sort(),
    )
    const stored = await t.admin.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM data.work_package WHERE workspace_id=$1',
      [a],
    )
    assert.equal(stored.rows[0]?.n, 3)
  })

  await suite.test('another workspace and read-only members are refused', async () => {
    const task = bySource(packages, 'ranking')
    const target = { workspaceId: a, packageId: task.packageId }
    const change = { action: 'applied', revision: task.revision } as const
    await assert.rejects(createDataWork(t.app, other, a, {}), { code: 'not_found' })
    await assert.rejects(dataWorkList(t.app, other, a), { code: 'not_found' })
    await assert.rejects(changeDataWork(t.app, other, target, change), { code: 'not_found' })
    await assert.rejects(
      changeDataWork(t.app, owner, { workspaceId: b, packageId: task.packageId }, change),
      { code: 'not_found' },
    )
    await assert.rejects(createDataWork(t.app, reader, a, {}), { code: 'forbidden' })
    await assert.rejects(changeDataWork(t.app, reader, target, change), { code: 'forbidden' })
    assert.equal((await dataWorkList(t.app, reader, a)).packages.length, 3)
    assert.deepEqual((await dataWorkList(t.app, owner, b)).packages, [])
  })

  await suite.test('a recheck reads only a newer stored observation', async () => {
    const task = bySource(packages, 'ranking')
    const target = { workspaceId: a, packageId: task.packageId }
    await assert.rejects(
      changeDataWork(t.app, owner, target, { action: 'measure', revision: task.revision }),
      {
        code: 'conflict',
      },
    )
    const applied = await changeDataWork(t.app, owner, target, {
      action: 'applied',
      revision: task.revision,
    })
    assert.equal(applied.state, 'waiting')
    const measure = { action: 'measure', revision: applied.revision } as const
    await assert.rejects(changeDataWork(t.app, owner, target, measure), { code: 'conflict' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    await reading(t, rose, Date.now() - 5, 3, 'https://garten.example/rosen')
    const checked = await changeDataWork(t.app, owner, target, measure)
    assert.equal(checked.state, 'improved')
    assert.ok(checked.after?.state === 'retained' && checked.after.snapshot.source === 'ranking')
    assert.equal(checked.after.snapshot.position, 3)
    assert.deepEqual(checked.before, task.before)
  })

  await suite.test('a linked page that answers again counts as improved', async () => {
    const task = bySource(packages, 'link')
    const target = { workspaceId: a, packageId: task.packageId }
    const revision = (await dataWorkList(t.app, owner, a)).revision
    const applied = await changeDataWork(t.app, owner, target, { action: 'applied', revision })
    // Same calendar day as the decision: not yet a later observation.
    await report(
      t,
      'linkReport',
      0,
      linked([{ url: 'https://garten.example/alt', status: 404, links: 12 }]),
    )
    await assert.rejects(
      changeDataWork(t.app, owner, target, { action: 'measure', revision: applied.revision }),
      { code: 'conflict' },
    )
    await t.admin.query(`UPDATE data.work_package SET decided_at=decided_at-2*86400000 WHERE id=$1`, [
      task.packageId,
    ])
    await report(
      t,
      'linkReport',
      0,
      linked([{ url: 'https://garten.example/alt', status: 200, links: 12 }]),
    )
    const revisionNow = (await dataWorkList(t.app, owner, a)).revision
    const checked = await changeDataWork(t.app, owner, target, {
      action: 'measure',
      revision: revisionNow,
    })
    assert.ok(checked.after?.state === 'retained' && checked.after.snapshot.source === 'link')
    assert.equal(checked.after.snapshot.status, 200)
    assert.equal(checked.state, 'improved')
  })

  await suite.test('removing the stored source removes its package', async () => {
    await t.admin.query('DELETE FROM data.document WHERE id=$1', [gapReport])
    const list = await dataWorkList(t.app, owner, a)
    assert.deepEqual(list.packages.map((task) => task.source).sort(), ['link', 'ranking'])
    const left = await t.admin.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM data.work_package WHERE workspace_id=$1',
      [a],
    )
    assert.equal(left.rows[0]?.n, 2)
  })

  await suite.test('a disabled module hides its packages and adds none', async () => {
    await t.admin.query("UPDATE app.organization SET disabled_modules=ARRAY['backlinks'] WHERE id=$1", [
      t.fixture.org,
    ])
    const run = await createDataWork(t.app, owner, a, {})
    assert.equal(run.created, 0)
    assert.deepEqual(
      run.packages.map((task) => task.source),
      ['ranking'],
    )
  })
})
