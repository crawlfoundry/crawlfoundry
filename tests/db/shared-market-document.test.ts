// A bought document that the app offers for free reuse on another website of the customer has
// to open there. It opens for nobody else and only as long as the release for reuse holds.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { DocumentId, type Kind } from '@crawlfoundry/contracts/documents'
import { digest, readDocument } from '@crawlfoundry/core'
import type { Principal } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { market, marketReceipt } from './market-channel-fixture.ts'

await test('a bought document opens on another website of the customer only', async (suite) => {
  await using t = await setup()
  const { owner, other, org, a, b, c, customerA } = t.fixture
  const sibling = WorkspaceId.parse(randomUUID())
  await t.admin.query(
    "INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES($1,$2,$3,'garden-shop.example')",
    [sibling, org, customerA],
  )
  const body = {
    kind: 'marketLinks',
    domain: 'shop.example',
    date: '2026-01-19',
    market,
    partial: false,
    origin: 'snapshot',
    source: 'Fixture',
    delivery: 'purchase',
    links: [
      {
        from: 'https://paid.example/',
        to: 'https://shop.example/',
        anchor: null,
        follow: null,
        first: null,
        lost: null,
      },
    ],
  }
  const paid = DocumentId.parse(randomUUID())
  // Only the worker stores purchased documents. Simulate its delivery.
  await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER library_guard')
  try {
    await t.admin.query(
      `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
       VALUES($1,$2,'marketLinks','Bought links',$3,$4,$5,$5)`,
      [a, paid, body, digest(paid), Date.now()],
    )
  } finally {
    await t.admin.query('ALTER TABLE data.document ENABLE TRIGGER library_guard')
  }
  const account = await marketReceipt(t, a, paid, false)
  const release = async (recipient: string) => {
    const id = randomUUID()
    await t.admin.query(
      `INSERT INTO billing.supplier_contract(id,epoch,mode,organization_id,workspace_id,supplier,
         account_hash,channel,product,recipient,reference,evidence_hash,expires_at)
       VALUES($1,$2,'selfhost',$3,$4,'dataforseo',$5,'reuse','marketLinks',$6,'synthetic-test',$7,$8)`,
      [id, t.epoch, org, a, account, recipient, digest(id), Date.now() + 60000],
    )
    return () =>
      t.admin.query('UPDATE billing.supplier_contract SET revoked_at=issued_at WHERE id=$1', [id])
  }
  const open = (who: Principal, site: WorkspaceId, kind: Kind = 'marketLinks') =>
    readDocument(t.app, who, site, kind, paid)
  const missing = { code: 'not_found' }

  await suite.test('without a release for reuse it opens only where it was bought', async () => {
    assert.equal((await open(owner, a)).id, paid)
    await assert.rejects(open(owner, sibling), missing)
  })

  await suite.test('a release opens it on that website of the customer until it ends', async () => {
    const revoke = await release(sibling)
    const shared = await open(owner, sibling)
    assert.deepEqual([shared.id, shared.workspaceId], [paid, sibling])
    assert.deepEqual(shared.body, (await open(owner, a)).body)
    // The address names the kind, another one finds nothing.
    await assert.rejects(open(owner, sibling, 'linkReport'), missing)
    await revoke()
    await assert.rejects(open(owner, sibling), missing)
  })

  await suite.test('another customer and another organization never open it', async () => {
    // Not even with a release that names their website.
    await release(b)
    await release(c)
    await assert.rejects(open(owner, b), missing)
    await assert.rejects(open(other, c), missing)
    await assert.rejects(open(owner, sibling), missing)
  })
})
