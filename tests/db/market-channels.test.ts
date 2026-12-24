import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { sql } from 'drizzle-orm'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { DocumentId, SaveDocument } from '@crawlfoundry/contracts/documents'
import { digest, issueReader, marketCatalogue, marketEvidence, storeDocument } from '@crawlfoundry/core'
import { domainProfileService } from '@crawlfoundry/core/domain-profile'
import { setup } from '../setup.ts'
import { marketReceipt } from './market-channel-fixture.ts'

await test('supplier evidence is checked for each market channel, source, grant and recipient', async (suite) => {
  await using t = await setup()
  const { owner, a, b, org, customerA } = t.fixture
  const profile = domainProfileService(t.app)
  const sibling = WorkspaceId.parse(randomUUID())
  await t.admin.query(
    "INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES ($1,$2,$3,'garden-shop.example')",
    [sibling, org, customerA],
  )
  const domain = 'shop.example'
  const date = '2026-01-19'
  const kind = 'marketLinks'
  const market = { market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null }
  const snapshot = (from: string, day = date) => ({
    kind,
    domain,
    date: day,
    market,
    partial: false,
    origin: 'snapshot',
    source: 'Fixture',
    links: [
      {
        from: 'https://' + from + '/',
        to: 'https://shop.example/',
        anchor: null,
        follow: null,
        first: null,
        lost: null,
      },
    ],
  })
  const imported = await storeDocument(
    t.app,
    owner,
    a,
    SaveDocument.parse({
      id: randomUUID(),
      title: 'Import',
      version: null,
      maximumCents: 0,
      body: snapshot('free.example', '2026-01-01'),
    }),
  )
  const paid = DocumentId.parse(randomUUID())
  await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER library_guard')
  try {
    await t.admin.query(
      `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
    VALUES($1,$2,'marketLinks','Synthetic receipt',$3,$4,$5,$5)`,
      [a, paid, { ...snapshot('paid.example'), delivery: 'purchase' }, digest(paid), Date.now()],
    )
  } finally {
    await t.admin.query('ALTER TABLE data.document ENABLE TRIGGER library_guard')
  }
  const reader = async (kind: 'api' | 'mcp') => {
    const grant = await issueReader(
      t.app,
      owner,
      a,
      {
        requestId: randomUUID(),
        client: 'market-reader',
        kind,
        domain: 'garten.example',
        scope: 'audit:read market:read',
        confirmed: true,
      },
      'http://127.0.0.1:3100',
    )
    const actor = { kind, client: grant.client, resource: grant.resource, digest: digest(grant.token) }
    return { actor, id: grant.id }
  }
  const api = await reader('api')
  const mcp = await reader('mcp')
  const page = async (key: typeof api) =>
    (await marketCatalogue(t.app, key.actor, { workspaceId: a, kind, limit: 1 })).items.map(
      (item) => item.id,
    )
  const details = (key: typeof api) =>
    marketEvidence(t.app, key.actor, { workspaceId: a, kind, id: paid })
  const exported = (revision = 0) =>
    profile.exportDecision(owner, a, { kind: 'links', id: paid, revision })
  const list = (site: typeof a) => profile.entities(owner, site, { domain, kind: 'link' })
  const initial = await list(sibling)
  assert.equal(initial.rows.length, 1)
  assert.doesNotMatch(JSON.stringify(initial), /paid\.example/)
  assert.deepEqual(await page(api), [imported.id])
  assert.deepEqual(await page(mcp), [imported.id])
  assert.equal((await exported()).allowed, true)
  assert.equal(
    (
      await profile.exportDecision(owner, a, {
        kind: 'links',
        id: imported.id,
        revision: imported.version,
      })
    ).allowed,
    true,
  )
  const account = await marketReceipt(t, a, paid, false)
  const contract = async (channel: string, recipient: string, scope = account) => {
    const id = randomUUID()
    await t.admin.query(
      `INSERT INTO billing.supplier_contract(id,epoch,mode,organization_id,workspace_id,supplier,account_hash,channel,product,recipient,reference,evidence_hash,expires_at)
  VALUES($1,$2,'selfhost',$3,$4,'dataforseo',$5,$6,'marketLinks',$7,'synthetic-test',$8,$9)`,
      [id, t.epoch, org, a, scope, channel, recipient, digest(id), Date.now() + 60000],
    )
    return id
  }
  const revoke = (id: string) =>
    t.admin.query('UPDATE billing.supplier_contract SET revoked_at=issued_at WHERE id=$1', [id])
  await suite.test(
    'the original selfhost app can read and export its own paid measurement but not share it via API or MCP',
    async () => {
      assert.match(JSON.stringify(await list(a)), /paid\.example/)
      assert.equal((await exported()).allowed, true)
      assert.equal(
        (await profile.exportDecision(owner, a, { kind: 'backlinks', table: 'links', domain, date }))
          .allowed,
        true,
      )
      assert.equal(
        (await profile.exportDecision(owner, b, { kind: 'links', id: paid, revision: 0 })).allowed,
        false,
      )
      await assert.rejects(details(api), { code: 'not_found' })
      await assert.rejects(details(mcp), { code: 'not_found' })
    },
  )
  await suite.test(
    'approval for the wrong account, recipient, or channel discloses nothing',
    async () => {
      await contract('api', api.id, digest(randomUUID()))
      await contract('api', mcp.id)
      assert.deepEqual(await page(api), [imported.id])
      const id = await contract('api', api.id)
      assert.deepEqual(await page(api), [paid])
      assert.equal((await details(api)).entry.id, paid)
      assert.deepEqual(await page(mcp), [imported.id])
      const other = await contract('mcp', mcp.id)
      assert.equal((await details(mcp)).entry.id, paid)
      await revoke(id)
      await assert.rejects(details(api), { code: 'not_found' })
      assert.equal((await details(mcp)).entry.id, paid)
      await revoke(other)
      await assert.rejects(details(mcp), { code: 'not_found' })
    },
  )
  await suite.test(
    'withdrawal during a delayed read defeats the old repeatable-read snapshot',
    async () => {
      const approval = await contract('api', api.id)
      await t.admin.query('BEGIN')
      try {
        await t.admin.query('LOCK TABLE data.document IN ACCESS EXCLUSIVE MODE')
        const pending = details(api)
        for (let n = 0; n < 200; n++) {
          const waiting = await t.admin.query(
            'SELECT FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))',
          )
          if (waiting.rowCount) {
            await revoke(approval)
            await t.admin.query('COMMIT')
            await assert.rejects(pending, { code: 'forbidden' })
            return
          }
          await wait(10)
        }
        assert.fail('market reader did not reach the locked document')
      } finally {
        await t.admin.query('ROLLBACK')
      }
    },
  )
  await suite.test(
    'mixed profiles keep free imports, not revoked sources or their derived rows',
    async () => {
      await contract('reuse', b)
      assert.deepEqual(await list(sibling), initial)
      const id = await contract('reuse', sibling)
      assert.match(JSON.stringify(await list(sibling)), /paid\.example/)
      assert.equal((await exported()).allowed, true)
      const csv = (day: string) =>
        profile.exportDecision(owner, sibling, { kind: 'backlinks', table: 'links', domain, date: day })
      assert.equal((await csv(date)).allowed, true)
      const download = await contract('export', customerA)
      assert.equal((await csv(date)).allowed, true)
      await revoke(id)
      assert.equal((await csv(date)).allowed, false)
      assert.equal((await csv('2026-01-01')).allowed, true)
      await revoke(download)
      assert.deepEqual(await list(sibling), initial)
    },
  )
  await suite.test(
    'a release for the customer cannot open an anonymous frozen copy or authorize CSV',
    async () => {
      const body = {
        kind: 'report',
        language: 'en',
        period: { from: date, to: date },
        intro: 'Links',
        sections: [
          {
            heading: 'Links',
            chapter: 'links',
            source: 'Links',
            date,
            text: 'paid.example',
          },
        ],
      }
      const report = await storeDocument(
        t.app,
        owner,
        a,
        SaveDocument.parse({ id: randomUUID(), title: 'Links', version: null, maximumCents: 0, body }),
      )
      const download = () =>
        profile.exportDecision(owner, a, { kind: 'report', id: report.id, revision: report.version })
      const link = 'abcdefghijkl'
      await t.admin.query(
        `INSERT INTO app.public_report_link(id,workspace_id,document_id,organization_id,secret_hash,content,created_by,created_at,epoch)
    SELECT $1,d.workspace_id,d.id,$2,$3,app.report_projection(d.title,d.body)||jsonb_build_object('domain','garten.example'),'fixture',$4,$5
    FROM data.document d WHERE d.workspace_id=$6 AND d.id=$7`,
        [link, org, digest(link), Date.now(), t.epoch, a, report.id],
      )
      const frozen = () =>
        t.app.read(
          owner,
          async (tx) =>
            (await tx.execute(sql`SELECT app.public_report_lookup(${link}) AS content`)).rows[0]
              ?.content,
        )
      assert.equal((await download()).allowed, true)
      assert.equal(await frozen(), null)
      await contract('report', customerA)
      assert.equal(await frozen(), null)
      assert.equal((await exported()).allowed, true)
      const id = await contract('export', customerA)
      assert.equal((await download()).allowed, true)
      assert.equal((await exported()).allowed, true)
      assert.equal((await exported(1)).allowed, false)
      await revoke(id)
      assert.equal((await download()).allowed, true)
      assert.equal((await exported()).allowed, true)
      assert.equal(await frozen(), null)
    },
  )
})
