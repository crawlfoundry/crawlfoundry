import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { test } from 'node:test'
import { Client } from 'pg'
import { buildCatalog, type CatalogData } from '@crawlfoundry/core/agent-model-catalog-source'
import { platformModels } from '@crawlfoundry/core/agent-loop'
import { maintain, Maintenance } from '@crawlfoundry/database/operator'
import { seed } from '@crawlfoundry/database/testing'
import { sellerDocuments, sellerTerms } from '../agent-contract.ts'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { cloudBank } from '../cloud-funding.ts'

await test('only an exact Cloud model and three distinct private originals can form a seller command', () => {
  const scope = sellerTerms(randomUUID(), randomUUID(), randomUUID(), randomUUID())
  using files = sellerDocuments(scope)
  const { command, result } = files.approve()
  assert.equal(command.action, 'approve-agent-seller')
  const [sellerHash, modelHash, disclosureHash] = files.texts.map((text) =>
    createHash('sha256').update(text).digest('hex'),
  )
  assert.deepEqual(command.terms, { ...scope, sellerHash, modelHash, disclosureHash })
  const wire = JSON.stringify(command)
  assert.ok(wire.length < 4096)
  for (const privateValue of [...files.receipt, ...files.texts]) assert.ok(!wire.includes(privateValue))
  assert.equal(result.safeParse({ status: 'approved', email: command.email }).success, false)
  const raw = JSON.stringify(scope)
  for (const { model } of platformModels) files.approve(JSON.stringify({ ...scope, model }))
  const model = 'anthropic/claude-opus-5.6'
  const release = model + '-20261201'
  const current = files.approve(JSON.stringify({ ...scope, model, release }))
  assert.equal(current.command.action, 'approve-agent-seller')
  assert.equal(current.command.terms.release, release)
  assert.throws(() => files.approve(JSON.stringify({ ...scope, model })))
  for (const mismatch of [
    { epoch: randomUUID() },
    { workspace: randomUUID() },
    { organization: randomUUID() },
    { approvalId: undefined },
    { accountId: undefined },
    { accountVersion: 0 },
    { model: 'some/other' },
    { product: 'maker' },
    { channel: 'selfhost' },
    { maximumCents: 0 },
    { maximumCents: 1_000_001 },
    { maximumCents: 1.5 },
    { expiresAt: Date.now() },
    { expiresAt: Date.now() + 86_500_000 },
    { sellerHash },
    { login: 'forbidden' },
  ])
    assert.throws(() => files.approve(JSON.stringify({ ...scope, ...mismatch })))
  assert.throws(() => files.approve(raw.replace('{', '{"maximumCents":1,')))
  assert.throws(() => files.approve(raw.replace('500,', '500.00000000000001,')))
  for (const extra of [
    { confirm: false },
    { receipt: files.receipt.slice(0, 2) },
    { receipt: [...files.receipt, files.receipt[0]] },
    { grant: scope.id },
  ])
    assert.throws(() => files.approve(raw, extra))
  assert.throws(() => files.revoke({ confirm: false }))
  assert.throws(() => files.revoke({ receipt: files.receipt }))
  for (const override of [
    { confirmed: false },
    { terms: { ...command.terms, disclosureHash: sellerHash } },
  ])
    assert.equal(Maintenance.safeParse({ ...command, ...override }).success, false)
  writeFileSync(files.receipt[2]!, files.texts[0]!)
  assert.throws(() => files.approve())
  writeFileSync(files.receipt[2]!, '')
  assert.throws(() => files.approve())
})

await test('the installation operator can grant and revoke one scoped Cloud seller approval only alongside funding', async () => {
  await using pg = await sharedPostgres()
  const { urls, epoch } = await pg.live('cloud')
  const { a, b, owner, org, foreignOrg } = await seed(urls.migrate, epoch)
  const bank = cloudBank(urls.migrate, {
    organization: org,
    workspace: a,
    epoch,
    accountId: randomUUID(),
    priceVersion: 2,
  })
  const scope = sellerTerms(epoch, org, a, bank.approval.id)
  using files = sellerDocuments(scope)
  const admin = new Client({ connectionString: urls.migrate })
  await admin.connect()
  await using resources = new AsyncDisposableStack()
  resources.defer(() => admin.end())
  const approve = files.approve().command
  assert.equal(approve.action, 'approve-agent-seller')
  const send = (request = approve) => maintain(urls.migrate, epoch, request)
  await assert.rejects(send())
  await admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await admin.query(
    `INSERT INTO app.provider_setting(kind, settings, sealed, version, grant_id, updated_at, tested_at, test_outcome)
    VALUES('openrouter',$1,'simulation-only',$2,$3,1,2,'ok')`,
    [
      { models: [scope.model], eurPerUsd: '1', monthlyLimitCents: 10000 },
      scope.accountVersion,
      scope.accountId,
    ],
  )
  await assert.rejects(send())
  await bank.approve()
  await assert.rejects(send({ ...approve, email: 'other@demo.example' }))
  for (const patch of [
    { epoch: randomUUID() },
    { organization: foreignOrg },
    { approvalId: randomUUID() },
    { accountVersion: 2 },
    { accountId: randomUUID() },
    { expiresAt: bank.approval.expiresAtMs + 1 },
  ])
    await assert.rejects(send({ ...approve, terms: { ...approve.terms, ...patch } }))
  assert.deepEqual(await send(), { status: 'approved' })
  assert.deepEqual(await send(), { status: 'same' })
  await assert.rejects(send({ ...approve, terms: { ...approve.terms, maximumCents: 501 } }))
  const revoke = (extra: object = {}) => maintain(urls.migrate, epoch, files.revoke(extra).command)
  await assert.rejects(revoke({ email: 'other@demo.example' }))
  await assert.rejects(revoke({ organization: foreignOrg }))
  assert.deepEqual(await revoke({ workspace: b }), { revoked: false })
  assert.deepEqual(await revoke(), { revoked: true })
  assert.deepEqual(await revoke(), { revoked: false })
  await assert.rejects(send())

  const file = new URL('../fast/agent-model-catalog-fixture.json', import.meta.url)
  const data = JSON.parse(readFileSync(file, 'utf8')) as CatalogData
  const { catalog } = buildCatalog(data, [], null, Date.now())!
  await admin.query('INSERT INTO app.agent_model_catalog(fetched_at,value) VALUES($1,$2)', [
    catalog.fetchedAt,
    catalog,
  ])
  const { model, release } = catalog.models.find((m) => m.model === 'anthropic/claude-opus-5.6')!
  const current = { ...approve, terms: { ...approve.terms, id: randomUUID(), model, release } }
  await assert.rejects(send({ ...current, terms: { ...current.terms, release: 'other' } }))
  assert.deepEqual(await send(current), { status: 'approved' })
})
