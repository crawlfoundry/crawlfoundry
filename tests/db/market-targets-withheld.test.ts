// Lists of one folder whose agreement is missing: the website that paid learns that they
// exist, nobody learns what they hold, and a release opens them for the whole customer.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { digest } from '@crawlfoundry/core'
import { domainProfileService } from '@crawlfoundry/core/domain-profile'
import { organizations, type Principal } from '@crawlfoundry/database'
import { setup, type TestSystem } from '../setup.ts'
import { assertCloud, becomeCloud, openCloud } from './cloud-fixture.ts'
import { market, marketReceipt } from './market-channel-fixture.ts'
import { folder, isLinks, openDocuments, saveBody, type TargetType } from './market-targets-fixture.ts'

const domain = 'garten.example'
const types = ['targetKeywords', 'targetPages', 'targetReferrers', 'targetLinks'] as const
// A path or phrase that only the lists of one kind hold.
const secretOf = (type: TargetType) => 'geheim-' + type.toLowerCase()
// A real purchase under an account of its own.
async function purchase(t: TestSystem, type: TargetType, path = '/blog', ago = 0) {
  const secret = secretOf(type)
  const url = 'https://' + domain + path + '/' + secret
  const row = isLinks(type)
    ? { from: 'https://quelle.example/', to: url, follow: null, anchor: null, first: null, lost: null }
    : type === 'targetPages'
      ? { url, organic: { keywords: 1, traffic: 1 } }
      : { phrase: secret, organic: [{ position: 4, url }] }
  const kind = isLinks(type) ? 'targetLinkReport' : 'targetReport'
  const id = await saveBody(t, t.fixture.a, kind, ago, {
    delivery: 'purchase',
    report: { type, target: folder(path), rows: [row] },
  })
  return { id, account: await marketReceipt(t, t.fixture.a, id, false) }
}
async function agree(t: TestSystem, account: string, product: 'domainSnapshot' | 'marketLinks') {
  const id = randomUUID()
  await t.admin.query(
    `INSERT INTO billing.supplier_agreement(id,epoch,channel,supplier,account_hash,products,uses,
       reference,evidence_hash,starts_at,created_at)
     VALUES($1,$2,'cloud','dataforseo',$3,$4,ARRAY['app','reuse'],'test-agreement',$5,1,1)`,
    [id, t.epoch, account, [product], digest(id)],
  )
}

await test('a closed list of a folder is named, and a release opens it for the customer', async (suite) => {
  await using t = await setup({ price: 1 })
  await becomeCloud(t.admin)
  await using open = new AsyncDisposableStack()
  const app = await openCloud(t, 'app')
  open.defer(() => app.close())
  await openDocuments(t)
  const { a, b, c, org, customerA, owner, other } = t.fixture
  await assertCloud(app, owner)
  const sibling = WorkspaceId.parse(randomUUID())
  await t.admin.query(
    `INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES ($1,$2,$3,'garten-shop.example')`,
    [sibling, org, customerA],
  )
  const profile = domainProfileService(app)
  const read = (type: TargetType, path = '/blog', site = a, who: Principal = owner) =>
    profile.target(who, site, {
      domain,
      group: isLinks(type) ? 'backlinks' : 'keywords',
      market,
      target: folder(path),
    })
  const state = async (type: TargetType, ...args: [string?, WorkspaceId?, Principal?]) => {
    const { documents, modules } = await read(type, ...args)
    const found = modules.find((m) => m.module === type)
    assert.ok(found)
    return [
      found.withheld,
      documents.some((d) => JSON.stringify(d).includes(secretOf(type))),
      found.state,
    ]
  }
  for (const type of types)
    await suite.test(type, async () => {
      const { account } = await purchase(t, type)
      assert.deepEqual(await state(type), [true, false, 'missing'])
      assert.doesNotMatch(JSON.stringify(await read(type)), new RegExp(secretOf(type)))
      // Another folder, website, customer or organization learns nothing.
      assert.deepEqual(await state(type, '/shop'), [false, false, 'missing'])
      assert.deepEqual(await state(type, '/blog', sibling), [false, false, 'missing'])
      assert.deepEqual(await state(type, '/blog', b), [false, false, 'missing'])
      assert.deepEqual(await state(type, '/blog', c, other), [false, false, 'missing'])
      await agree(t, account, isLinks(type) ? 'marketLinks' : 'domainSnapshot')
      assert.deepEqual(await state(type), [false, true, 'ready'])
      assert.deepEqual(await state(type, '/blog', sibling), [false, true, 'ready'])
      assert.deepEqual(await state(type, '/blog', b), [false, false, 'missing'])
    })
  await suite.test('the agreement has to name the data of the list', async () => {
    const words = await purchase(t, 'targetKeywords', '/preise')
    await agree(t, words.account, 'marketLinks')
    assert.deepEqual(await state('targetKeywords', '/preise'), [true, false, 'missing'])
    const links = await purchase(t, 'targetLinks', '/preise')
    await agree(t, links.account, 'domainSnapshot')
    assert.deepEqual(await state('targetLinks', '/preise'), [true, false, 'missing'])
  })
  await suite.test('nothing is offered while such lists are not on sale', async () => {
    for (const type of types) assert.ok((await read(type, '/preise')).modules.every((m) => !m.offered))
  })
  await suite.test('a list too old to be reused is not named', async () => {
    await purchase(t, 'targetLinks', '/alt', 200)
    assert.deepEqual(await state('targetLinks', '/alt'), [false, false, 'missing'])
  })
})

await test('a folder follows its website to another customer and goes with its document', async () => {
  await using t = await setup()
  await openDocuments(t)
  const { a, org, customerA, customerB, owner } = t.fixture
  const { id } = await purchase(t, 'targetKeywords')
  const { id: links } = await purchase(t, 'targetLinks')
  const holder = async (document: string) =>
    (
      await t.admin.query<{ customer: string; key: string; erased: boolean }>(
        `SELECT p.customer_id AS customer,o.target_key AS key,o.erased_at IS NOT NULL AS erased
         FROM data.domain_observation o
         JOIN data.domain_profile p ON p.id=o.profile_id WHERE o.document_id=$1`,
        [document],
      )
    ).rows
  assert.deepEqual(await holder(id), [{ customer: customerA, key: 'folder:/blog', erased: false }])
  for (const [customer, name] of [
    [customerA, 'Gartenbau Nord'],
    [customerB, 'Gartenbau Süd'],
  ])
    await t.admin.query('UPDATE app.customer SET name=$2 WHERE id=$1', [customer, name])
  const info = await t.app.read(owner, (tx) => organizations.info(tx, org))
  assert.ok(info && owner.kind === 'session')
  await t.app.write({ ...owner, expectedAccess: info.accessRevision }, (tx) =>
    organizations.change(
      tx,
      info,
      { action: 'assign', workspaceId: a, customerId: customerB },
      null,
      () => ({}),
      randomUUID(),
    ),
  )
  for (const document of [id, links])
    assert.deepEqual(await holder(document), [
      { customer: customerB, key: 'folder:/blog', erased: false },
    ])
  await t.admin.query('DELETE FROM data.document WHERE id=$1', [links])
  // As for a whole domain, only the dated mark of the erased list stays, at the new customer.
  assert.deepEqual(await holder(links), [{ customer: customerB, key: 'folder:/blog', erased: true }])
  assert.deepEqual(await holder(id), [{ customer: customerB, key: 'folder:/blog', erased: false }])
})
