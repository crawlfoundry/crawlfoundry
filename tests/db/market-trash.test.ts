// Saved market lists and domain checks in the trash, and the views as files (market_insights.sql).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { exportService, exportSources, policy, trashService } from '@crawlfoundry/core'
import { domainInsightService } from '@crawlfoundry/core/domain-insights'
import { linkInsightService } from '@crawlfoundry/core/link-insights'
import { savedListService } from '@crawlfoundry/core/saved-lists'
import { emptyTrash } from '@crawlfoundry/core/worker'
import { trashDays } from '@crawlfoundry/contracts/trash'
import { openDatabase, organizations, type Principal } from '@crawlfoundry/database'
import { domainCheckService } from '../../packages/core/src/domain-checks.ts'
import { setup, type TestSystem } from '../setup.ts'
import { date, day, gap, keyword, ranked, save } from './market-lists-fixture.ts'

const domain = 'garten.example'
const referrers = (names: string[]) => ({
  ...{ delivery: 'purchase', total: names.length },
  report: { type: 'referrers', rows: names.map((name) => ({ domain: name, links: 2, rank: 300 })) },
})
let checks = 0
async function check(t: TestSystem, state = 'complete') {
  const id = randomUUID()
  const { org, owner } = t.fixture
  const number = ++checks
  await t.admin.query(
    `INSERT INTO data.domain_check(id,organization_id,number,kind,domain,market_key,scope,actor,state,simulated,created_at,finished_at)
     VALUES($1,$2,$3,'links','fremd.example','global','{"modules":[]}',$4,$5,true,$6,$7)`,
    [id, org, number, owner.subject, state, Date.now(), state === 'running' ? null : Date.now()],
  )
  await t.admin.query(
    `INSERT INTO data.domain_check_page(check_id,module,page,observed_day,rows,total,body)
     VALUES($1,'referrers',1,$2,1,1,$3)`,
    [
      id,
      date(0),
      {
        ...{ kind: 'linkReport', source: 'Fixture', domain: 'fremd.example', date: date(0) },
        ...{
          market: { market: 'DE', language: 'de', device: 'desktop', location: null, engine: 'google' },
        },
        ...{ partial: false, ...referrers(['zeitung.example']) },
      },
    ],
  )
  return { id, number }
}
const text = async (t: TestSystem, actor: Principal, site: WorkspaceId, kind: string, filter = {}) => {
  const files = exportService(t.app, exportSources(t.app))
  const file = await files.create(actor, site, { kind, filter })
  const { body } = await files.open(actor, site, file.id)
  const parts: Uint8Array[] = []
  for await (const part of body) parts.push(part)
  return Buffer.concat(parts).toString('utf8').replace('\uFEFF', '').trim().split('\r\n')
}

await test('a saved list leaves every view with the trash and comes back whole', async (suite) => {
  await using t = await setup()
  const { a, b, owner, editor } = t.fixture
  const [lists, domains, links] = [
    savedListService(t.app),
    domainInsightService(t.app),
    linkInsightService(t.app),
  ]
  const trash = trashService(t.app)
  const kind = 'domains.snapshot'
  const older = await save(t, a, 'domainSnapshot', 40, ranked([keyword('rosen', 9, 10)]))
  const newer = await save(t, a, 'domainSnapshot', 1, ranked([keyword('rosen', 3, 90)]))
  const comparison = await save(t, a, 'domainReport', 2, gap('eins.example', [['dahlie', 4, 500]]))
  const linking = await save(t, a, 'linkReport', 1, referrers(['zeitung.example']))
  const metrics = async () =>
    (
      await t.admin.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM data.domain_metric m JOIN data.domain_observation o ON o.id=m.observation_id
         WHERE o.document_id=$1`,
        [newer],
      )
    ).rows[0]!.n
  const position = async () => (await domains.keywords(owner, a, { domain })).rows[0]?.position ?? null

  await suite.test('the lists of the website are named without those of others', async () => {
    const mine = await lists.list(owner, a, 'keywords', {})
    assert.deepEqual(
      mine.rows.map((row) => [row.id, row.day, row.parts.join(), row.rival]),
      [
        [newer, date(1), 'ranked', null],
        [comparison, date(2), 'gap', 'eins.example'],
        [older, date(40), 'ranked', null],
      ],
    )
    assert.deepEqual(
      (await lists.list(owner, a, 'backlinks', {})).rows.map((row) => row.id),
      [linking],
    )
    assert.equal((await lists.list(owner, b, 'keywords', {})).total, 0)
  })
  await suite.test('only managers delete, and only lists of their website', async () => {
    await assert.rejects(trash.put(editor, a, { kind, items: [older] }), (error: { code: string }) =>
      ['forbidden', 'not_found'].includes(error.code),
    )
    await assert.rejects(trash.put(owner, b, { kind, items: [older] }), { code: 'not_found' })
    await assert.rejects(trash.put(owner, a, { kind, items: [linking] }), { code: 'not_found' })
  })
  await suite.test('the older list takes its place until the list comes back', async () => {
    const before = await metrics()
    assert.equal(await position(), 3)
    const [entry] = await trash.put(owner, a, { kind, items: [newer] })
    assert.equal(entry!.label, `${domain}, ${date(1)}`)
    assert.deepEqual([await position(), await metrics()], [9, 0])
    assert.equal((await lists.list(owner, a, 'keywords', {})).total, 2)
    await trash.restore(owner, a, { ids: [entry!.id] })
    assert.deepEqual([await position(), await metrics()], [3, before])
  })
  await suite.test('after 30 days it is gone for good and cannot be imported again', async () => {
    const [entry] = await trash.put(owner, a, { kind, items: [comparison] })
    await trash.put(owner, a, { kind: 'backlinks.snapshot', items: [linking] })
    assert.equal((await links.overview(owner, a, {})).strongest.length, 0)
    await t.admin.query('UPDATE app.trash_entry SET at=at-$2,expires_at=expires_at-$2 WHERE id=$1', [
      entry!.id,
      (trashDays + 1) * day,
    ])
    const worker = await t.worker()
    try {
      await emptyTrash(worker)
    } finally {
      await worker.close()
    }
    const left = await t.admin.query<{ id: string }>('SELECT id FROM data.document WHERE id=ANY($1)', [
      [comparison, linking],
    ])
    assert.deepEqual(left.rows, [{ id: linking }])
    const receipts = await t.admin.query(
      `SELECT FROM app.erasure WHERE digest=encode(sha256(convert_to('document:'||$1||':'||$2,'UTF8')),'hex')`,
      [a, comparison],
    )
    assert.equal(receipts.rowCount, 1)
  })
})

await test('a domain check waits in the trash of the organization', async () => {
  await using t = await setup()
  const { org, owner, other } = t.fixture
  const service = domainCheckService(t.app, () => undefined)
  const trash = trashService(t.app).organization
  const kind = 'backlinks.check'
  const { accessRevision } = (await t.app.read(owner, (tx) => organizations.info(tx, org)))!
  const viewer = { ...owner, expectedAccess: accessRevision }
  const [done, running] = [await check(t), await check(t, 'running')]
  const shown = async () =>
    (await service.list(viewer, org, { kind: 'links', page: 1, site: null })).items.map((c) => c.number)
  assert.deepEqual((await shown()).sort(), [done.number, running.number])
  await assert.rejects(trash.put(owner, org, { kind, items: [String(running.number)] }), {
    code: 'conflict',
  })
  await assert.rejects(trash.put(other, org, { kind, items: [String(done.number)] }))
  const [entry] = await trash.put(owner, org, { kind, items: [String(done.number)] })
  assert.equal(entry!.label, `fremd.example, ${date(0)}`)
  assert.deepEqual(await shown(), [running.number])
  await assert.rejects(
    service.page(viewer, org, { number: done.number, module: 'referrers', page: 1 }),
    {
      code: 'not_found',
    },
  )
  await trash.restore(owner, org, { ids: [entry!.id] })
  assert.equal((await shown()).length, 2)
})

await test('the views leave as files, purchases only when released', async (suite) => {
  await using t = await setup()
  const { a, org, owner, other } = t.fixture
  await save(t, a, 'domainSnapshot', 1, ranked([keyword('=rosen', 3, 90, { path: '/rosen' })]))
  await save(t, a, 'domainReport', 2, gap('eins.example', [['dahlie', 4, 500]]))
  await save(t, a, 'linkReport', 1, referrers(['zeitung.example', 'blog.example']))
  const files = exportService(t.app, exportSources(t.app))
  await suite.test('every kind of the three areas has its own source', () => {
    const kinds = [...files.kinds('site'), ...files.kinds('organization')]
    for (const area of ['domains', 'competitors', 'backlinks'])
      assert.ok(kinds.filter((kind) => kind.startsWith(area + '.')).length >= 4, area)
    assert.equal(new Set(kinds).size, kinds.length)
  })
  await suite.test('rows and columns are those of the view', async () => {
    const [head, row] = await text(t, owner, a, 'domains.keywords', { domain })
    assert.match(head!, /^"keyword","position"/)
    assert.match(row!, /^"'=rosen","3"/)
    const linking = await text(t, owner, a, 'backlinks.domains', { domain, span: 30 })
    assert.equal(linking.length, 3)
    assert.match(linking.join('\n'), /"zeitung\.example","active","30","2"/)
    const gaps = await text(t, owner, a, 'competitors.keyword_gaps', { rivals: ['eins.example'] })
    assert.match(gaps[1]!, /^"dahlie","500"/)
    await assert.rejects(files.create(owner, a, { kind: 'domains.keywords', filter: {} }), {
      code: 'invalid_request',
    })
    await assert.rejects(files.create(other, a, { kind: 'domains.keywords', filter: { domain } }))
  })
  await suite.test('a check leaves as a file of the organization', async () => {
    const { number } = await check(t)
    const file = await files.organization.create(owner, org, {
      ...{ kind: 'backlinks.check', filter: { number }, format: 'json' },
    })
    assert.equal(file.rows, 1)
  })
  await suite.test('without a release for files the purchase stays', async () => {
    await t.admin.query('ALTER TABLE app.installation DISABLE TRIGGER service_mode_fixed')
    await t.admin.query("UPDATE app.installation SET service_mode='connect-local'")
    await t.admin.query('ALTER TABLE app.installation ENABLE TRIGGER service_mode_fixed')
    await using app = await openDatabase({
      ...{ url: t.urls.app, role: 'app', epoch: t.epoch, policy, serviceMode: 'connect-local' },
    }).then((db) => ({ db, [Symbol.asyncDispose]: () => db.close() }))
    const files = exportService(app.db, exportSources(app.db))
    for (const [kind, filter] of [
      ['domains.keywords', { domain }],
      ['domains.history', { domain }],
      ['competitors.keyword_gaps', { rivals: ['eins.example'] }],
      ['backlinks.domains', { domain, span: 30 }],
      ['backlinks.changes', { from: date(9), to: date(0) }],
    ] as const)
      await assert.rejects(files.create(owner, a, { kind, filter }), { code: 'forbidden' }, kind)
  })
})
