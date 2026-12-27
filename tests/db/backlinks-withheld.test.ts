// A bought link list whose agreement is missing stays closed, but the person who could buy
// it again learns that it exists. The answer names the module and nothing of the list.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { LinkReportDocument } from '@crawlfoundry/contracts/market-reports'
import { digest } from '@crawlfoundry/core'
import { backlinkService } from '@crawlfoundry/core/backlinks'
import { organizations, type Principal } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { assertCloud, becomeCloud, openCloud } from './cloud-fixture.ts'
import { buy } from './market-lists-fixture.ts'
import { market, marketReceipt, marketSupplier } from './market-channel-fixture.ts'

const domain = 'fremd.example'
const secret = 'geheime-quelle.example'
const day = (back = 0) => new Date(Date.now() - back * 86400000).toISOString().slice(0, 10)

await test('a stored list without a release is named before it is bought again', async () => {
  await using t = await setup({ price: 1 })
  await becomeCloud(t.admin)
  await using open = new AsyncDisposableStack()
  const app = await openCloud(t, 'app')
  open.defer(() => app.close())
  const { owner, other, org, a, b, c, customerA, customerB } = t.fixture
  await assertCloud(app, owner)

  async function listed(site: WorkspaceId, name: string, date = day()) {
    const id = randomUUID()
    const body = LinkReportDocument.parse({
      kind: 'linkReport',
      domain: name,
      date,
      market,
      partial: false,
      source: 'Synthetic list',
      delivery: 'purchase',
      report: { type: 'referrers', rows: [{ domain: secret, links: 4711, broken: 317 }] },
    })
    await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER market_report_guard')
    await t.admin.query(
      `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
       VALUES($1,$2,'linkReport','Links',$3,$4,$5,$5)`,
      [site, id, body, digest(id), Date.now()],
    )
    await t.admin.query('ALTER TABLE data.document ENABLE TRIGGER market_report_guard')
    return id
  }
  const bought = async (site: WorkspaceId, name: string, date?: string) =>
    marketReceipt(t, site, await listed(site, name, date), false)
  async function agreement(account: string) {
    const id = randomUUID()
    await t.admin.query(
      `INSERT INTO billing.supplier_agreement(id,epoch,channel,supplier,account_hash,products,uses,
         reference,evidence_hash,starts_at,created_at)
       VALUES($1,$2,'cloud','dataforseo',$3,ARRAY['marketLinks'],ARRAY['app'],'test-agreement',$4,1,1)`,
      [id, t.epoch, account, digest(id)],
    )
    return () =>
      t.admin.query('UPDATE billing.supplier_agreement SET revoked_at=created_at WHERE id=$1', [id])
  }
  const prices = (site: WorkspaceId, name = domain, who: Principal = owner) =>
    backlinkService(app, marketSupplier(t, site)).prices(who, site, { domain: name })
  const withheld = async (site: WorkspaceId, name = domain, who: Principal = owner) =>
    (await prices(site, name, who)).withheld
  const date = async () =>
    (await backlinkService(app).table(owner, a, { domain, span: 30, table: 'domains', size: 100 })).date

  const account = await bought(a, domain)
  const broken = async () => {
    const table = await backlinkService(app).table(owner, a, { domain, span: 30, table: 'domains' })
    assert.ok(table.table === 'domains')
    return table.rows[0]?.broken
  }
  assert.equal(await broken(), undefined)

  // The list counts as not fetched and is on sale again. The answer says that it exists.
  assert.equal(await date(), null)
  const offer = await prices(a)
  const source = offer.sources.find((s) => s.id === 'domains')
  assert.ok(source && source.maximumCents > 0)
  assert.deepEqual(offer.withheld, ['referrers'])
  // Nothing of the list itself: the same offer as for a domain without one, but for the name.
  const plain = await prices(a, 'leer.example')
  assert.deepEqual(plain.withheld, [])
  assert.deepEqual(
    { ...offer, withheld: [] },
    JSON.parse(JSON.stringify(plain).replaceAll('leer.example', domain)),
  )
  // With and without www. it is the same domain.
  assert.deepEqual(await withheld(a, 'www.' + domain), ['referrers'])

  // A released list is free again and needs no hint. A revoked release brings it back.
  const revoke = await agreement(account)
  assert.equal(await broken(), 317)
  assert.equal(await date(), day())
  assert.deepEqual(await withheld(a), [])
  await revoke()
  assert.deepEqual(await withheld(a), ['referrers'])
  assert.equal(await broken(), undefined)

  // Page counts and redirect candidates cannot be read from a withheld list either.
  const own = 'garten.example'
  const pages = await buy(
    t,
    a,
    'linkReport',
    0,
    {
      domain: own,
      delivery: 'purchase',
      total: 1,
      report: {
        type: 'linkPages',
        rows: [{ url: 'https://garten.example/alt', links: 7, broken: 7, status: 404 }],
      },
    },
    { simulated: false },
  )
  const targets = async () =>
    (await backlinkService(app).table(owner, a, { domain: own, span: 30, table: 'pages' })).rows
  assert.deepEqual(await targets(), [])
  const closePages = await agreement(pages.account)
  assert.partialDeepStrictEqual((await targets())[0], { broken: 7, status: 404 })
  await closePages()
  assert.deepEqual(await targets(), [])

  // Another domain, website, customer or organization learns nothing.
  const sibling = randomUUID() as WorkspaceId
  await t.admin.query(
    "INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES($1,$2,$3,'garden-shop.example')",
    [sibling, org, customerA],
  )
  assert.deepEqual(await withheld(sibling), [])
  assert.deepEqual(await withheld(b), [])
  assert.deepEqual(await withheld(c, domain, other), [])
  await assert.rejects(prices(a, domain, other))

  // Neither does a purchase that is too old to be used again, nor a list without a receipt.
  await bought(a, 'alt.example', day(7))
  await listed(a, 'ohne-beleg.example')
  assert.deepEqual(await withheld(a, 'alt.example'), [])
  assert.deepEqual(await withheld(a, 'ohne-beleg.example'), [])
  // A newer list that may be read is used for free, so nothing is bought by accident.
  await agreement(await bought(a, domain))
  assert.deepEqual(await withheld(a), [])

  // The receipt belongs to the customer who paid. A website only moves to a customer with a name.
  for (const [id, name] of [
    [customerA, 'Gartenbau Nord'],
    [customerB, 'Gartenbau Süd'],
  ])
    await t.admin.query('UPDATE app.customer SET name=$2 WHERE id=$1', [id, name])
  const assign = async (customerId: string) => {
    const info = await app.read(owner, (tx) => organizations.info(tx, org))
    assert.ok(info && owner.kind === 'session')
    await app.write({ ...owner, expectedAccess: info.accessRevision }, (tx) =>
      organizations.change(
        tx,
        info,
        { action: 'assign', workspaceId: a, customerId },
        null,
        () => ({}),
        randomUUID(),
      ),
    )
  }
  await bought(a, 'kunde.example')
  assert.deepEqual(await withheld(a, 'kunde.example'), ['referrers'])
  await assign(customerB)
  assert.deepEqual(await withheld(a, 'kunde.example'), [])
  await assign(customerA)
  assert.deepEqual(await withheld(a, 'kunde.example'), ['referrers'])

  // Without the module nobody asks at all.
  await t.admin.query("UPDATE app.organization SET disabled_modules=ARRAY['backlinks'] WHERE id=$1", [
    org,
  ])
  await assert.rejects(prices(a))
})
