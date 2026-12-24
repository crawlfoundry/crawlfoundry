import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { MarketExport } from '@crawlfoundry/contracts/domain-profile'
import { digest, policy } from '@crawlfoundry/core'
import { domainProfileService } from '@crawlfoundry/core/domain-profile'
import { openDatabase } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { market, marketReceipt } from './market-channel-fixture.ts'

await test('the keyword window exports only documents this website may show and hand out', async (suite) => {
  await using t = await setup()
  const { owner, other, a, b, c, org, customerA } = t.fixture
  let profile = domainProfileService(t.app)
  const sibling = WorkspaceId.parse(randomUUID())
  await t.admin.query(
    "INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES ($1,$2,$3,'garden-shop.example')",
    [sibling, org, customerA],
  )
  const date = new Date().toISOString().slice(0, 10)
  const save = async (site: string, kind: string, body: object, purchase: boolean) => {
    const id = randomUUID()
    const value = {
      kind,
      domain: 'shop.example',
      date,
      market,
      partial: false,
      source: 'Fixture',
      ...body,
    }
    await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER library_guard')
    await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER market_report_guard')
    try {
      await t.admin.query(
        `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
         VALUES($1,$2,$3,'Fixture',$4,$5,$6,$6)`,
        [site, id, kind, purchase ? { ...value, delivery: 'purchase' } : value, digest(id), Date.now()],
      )
    } finally {
      await t.admin.query('ALTER TABLE data.document ENABLE TRIGGER library_guard')
      await t.admin.query('ALTER TABLE data.document ENABLE TRIGGER market_report_guard')
    }
    return { id, account: purchase ? await marketReceipt(t, site, id, false) : '' }
  }
  const row = (phrase: string) => ({
    phrase,
    organic: [{ position: 4, url: 'https://shop.example/' }],
  })
  const gap = (rival: string) => ({
    report: {
      type: 'gap',
      rival,
      rows: [{ phrase: 'hecke', position: 3, url: 'https://' + rival + '/' }],
    },
  })
  const free = await save(a, 'domainSnapshot', { rows: [row('rosen')] }, false)
  const paid = await save(a, 'domainSnapshot', { rows: [row('hecke')] }, true)
  const rival = await save(a, 'domainReport', gap('rival.example'), true)
  const totals = await save(
    a,
    'domainReport',
    { report: { type: 'totals', rows: [{ organic: { keywords: 3 } }] } },
    true,
  )
  const foreign = await save(b, 'domainSnapshot', { rows: [row('tulpen')] }, false)
  const outside = await save(c, 'domainSnapshot', { rows: [row('nelken')] }, false)
  const modules = await t.admin.query<{ module: string }>(
    'SELECT module FROM data.domain_observation WHERE document_id=ANY($1) ORDER BY module',
    [[free.id, paid.id, rival.id, totals.id]],
  )
  assert.deepEqual(
    modules.rows.map((r) => r.module),
    ['gap', 'ranked', 'ranked', 'totals'],
  )
  const allowed = async (documents: string[], site = a, actor = owner) =>
    (await profile.exportDecision(actor, site, { kind: 'domainKeywords', documents })).allowed
  const release = async (channel: string, recipient: string, from: typeof paid, mode = 'selfhost') => {
    const id = randomUUID()
    await t.admin.query(
      `INSERT INTO billing.supplier_contract(id,epoch,mode,organization_id,workspace_id,supplier,account_hash,
         channel,product,recipient,reference,evidence_hash,expires_at)
       VALUES($1,$2,$3,$4,$5,'dataforseo',$6,$7,'domainSnapshot',$8,'synthetic-test',$9,$10)`,
      [id, t.epoch, mode, org, a, from.account, channel, recipient, digest(id), Date.now() + 60000],
    )
    return () =>
      t.admin.query('UPDATE billing.supplier_contract SET revoked_at=issued_at WHERE id=$1', [id])
  }

  await suite.test('the operator of a selfhost exports own purchases and imports', async () => {
    assert.equal(await allowed([free.id]), true)
    assert.equal(await allowed([free.id, paid.id, rival.id]), true)
    assert.equal(await allowed([paid.id, paid.id]), true)
  })
  await suite.test('one unknown, unfit or foreign document refuses the whole export', async () => {
    assert.equal(await allowed([free.id, randomUUID()]), false)
    assert.equal(await allowed([free.id, totals.id]), false)
    assert.equal(await allowed([free.id, foreign.id]), false)
    assert.equal(await allowed([free.id, outside.id]), false)
    assert.equal(await allowed([free.id], b), false)
    await assert.rejects(allowed([free.id], a, other), { code: 'not_found' })
    assert.throws(() => MarketExport.parse({ kind: 'domainKeywords', documents: [] }))
  })
  await suite.test('another website of the customer needs the reuse of a purchase', async () => {
    assert.equal(await allowed([free.id], sibling), true)
    assert.equal(await allowed([free.id, paid.id], sibling), false)
    const withdraw = await release('reuse', sibling, paid)
    assert.equal(await allowed([free.id, paid.id], sibling), true)
    await withdraw()
    assert.equal(await allowed([free.id, paid.id], sibling), false)
  })
  await suite.test('without the keyword tools nothing is exported', async () => {
    const switched = (modules: string[]) =>
      t.admin.query(
        'UPDATE app.organization SET modules_version=modules_version+1,disabled_modules=$2 WHERE id=$1',
        [org, modules],
      )
    await switched(['keywords'])
    await assert.rejects(allowed([free.id]), { code: 'forbidden' })
    await switched([])
    assert.equal(await allowed([free.id]), true)
  })
  await suite.test('with Connect every purchase needs its own export release', async () => {
    await t.admin.query('ALTER TABLE app.installation DISABLE TRIGGER service_mode_fixed')
    try {
      await t.admin.query("UPDATE app.installation SET service_mode='connect-local'")
    } finally {
      await t.admin.query('ALTER TABLE app.installation ENABLE TRIGGER service_mode_fixed')
    }
    await using resources = new AsyncDisposableStack()
    const app = await openDatabase({
      url: t.urls.app,
      role: 'app',
      epoch: t.epoch,
      policy,
      serviceMode: 'connect-local',
    })
    resources.defer(() => app.close())
    profile = domainProfileService(app)
    assert.equal(await allowed([free.id]), true)
    assert.equal(await allowed([paid.id]), false)
    await release('report', customerA, paid, 'connect-local')
    await release('export', sibling, paid, 'connect-local')
    assert.equal(await allowed([paid.id]), false)
    const withdraw = await release('export', customerA, paid, 'connect-local')
    assert.equal(await allowed([free.id, paid.id]), true)
    assert.equal(await allowed([paid.id, rival.id]), false)
    await withdraw()
    assert.equal(await allowed([paid.id]), false)
  })
})
