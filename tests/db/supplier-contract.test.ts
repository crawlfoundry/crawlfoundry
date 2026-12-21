import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { writeFile, unlink } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Client } from 'pg'
import { sql } from 'drizzle-orm'
import { buyMarket, digest, issueReader, policy, quoteMarket } from '@crawlfoundry/core'
import { marketEntry } from '@crawlfoundry/core/market-library'
import { supplierScope } from '@crawlfoundry/core/market-supplier'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import { bind, listScopes, marketOrders, type Principal } from '@crawlfoundry/database'
import { maintain } from '@crawlfoundry/database/operator'
import { supplierCommand } from '../../deploy/supplier-contract.ts'
import { setup, type TestSystem } from '../setup.ts'
import { snapshotSelection } from '../contracts/market-snapshot.ts'

async function purchased(t: TestSystem) {
  const { a, org, customerA, owner } = t.fixture
  const grant = {
    organizationId: org,
    workspaceId: a,
    customerId: customerA,
    grantId: randomUUID(),
    keepCopy: true as const,
  }
  const config = productionSupplier.parse({
    ...grant,
    provider: 'dataforseo',
    login: 'test@example.org',
    password: randomUUID(),
    validUntil: Date.now() + 3600000,
    priceVersion: 4,
    dailyBudgetCents: 50,
    eurPerUsd: '0.95',
    domainSnapshot: { rows: 100 },
  })
  const accountHash = supplierScope(config)
  const day = new Date().toISOString().slice(0, 10)
  const selection = snapshotSelection(day)
  await t.admin.query(
    "INSERT INTO billing.budget VALUES(gen_random_uuid(),'workspace',$1,'cents','daily',50)",
    [a],
  )
  const { id, priceVersion, maximumCents, pricing } = await quoteMarket(
    t.app,
    owner,
    a,
    { selection, refresh: true },
    config,
  )
  await buyMarket(
    t.app,
    owner,
    a,
    { id, priceVersion, maximumCents, confirmed: true, externalUsd: pricing?.externalUsd },
    config,
  )
  const worker = await t.worker()
  const { item } = marketEntry(
    { ...grant, expiresAt: config.validUntil },
    {
      kind: 'domainSnapshot',
      domain: selection.domain,
      market: selection.market,
      source: 'Local test',
      origin: 'snapshot',
      partial: false,
      date: day,
      depth: 10,
      total: 0,
      rows: [],
    },
    'purchase',
  )
  try {
    const lease = await marketOrders.claim(worker, id, accountHash)
    assert.ok(lease)
    assert.equal(await marketOrders.authorizeDispatch(worker, id, lease.generation), true)
    assert.equal(
      await marketOrders.finish(worker, id, lease.generation, 'complete', {
        taskId: randomUUID(),
        externalUsd: '0.01212',
        chargedCents: 2,
        documentId: item.id,
        token: item.token,
        body: item.body,
      }),
      true,
    )
  } finally {
    await worker.close()
  }
  return { accountHash, document: item.id }
}

await test('supplier evidence is operator-only, bounded and rechecked for a stored purchase', async (suite) => {
  await using t = await setup()
  const {
    admin,
    urls,
    epoch,
    fixture: { a, b, org, owner, customerA },
  } = t
  const { accountHash, document } = await purchased(t)
  await admin.query("SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)", [
    epoch,
    policy,
  ])
  // This test-only definer returns one bit under a real scoped login. No
  // application role gets access to the private approval table or functions.
  await admin.query(`CREATE FUNCTION app.test_supplier(w uuid,doc uuid,channel text)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.market_permitted(w,doc,channel) $$;
 GRANT EXECUTE ON FUNCTION app.test_supplier(uuid,uuid,text) TO cf_app`)
  const allowed = (principal: Principal, channel: string) =>
    t.app.read(principal, async (tx) => {
      const [scope] = await listScopes(tx, a)
      assert.ok(scope)
      await bind(tx, scope, 'read')
      return (await tx.execute(sql`SELECT app.test_supplier(${a},${document},${channel}) AS ok`)).rows[0]
        ?.ok
    })
  const reader = async (kind: 'api' | 'mcp') => {
    const issued = await issueReader(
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
    return {
      id: issued.id,
      principal: {
        kind,
        client: issued.client,
        resource: issued.resource,
        digest: digest(issued.token),
      },
    }
  }
  const first = await reader('api')
  const other = await reader('mcp')
  assert.equal(await allowed(owner, 'app'), true)
  assert.equal(await allowed(first.principal, 'api'), false)
  assert.equal(await allowed(first.principal, 'app'), false)
  const context = {
    epoch,
    mode: 'selfhost',
    organizationId: org,
    workspaceId: a,
    supplier: 'dataforseo',
    accountHash,
    channel: 'api',
    product: 'domainSnapshot',
    recipient: first.id,
    reference: randomUUID(),
    expiresAt: Date.now() + 600000,
  }
  const file = resolve('.agent-work/staging', randomUUID() + '.txt')
  const evidence = 'Only an offline test document'
  await writeFile(file, evidence, { flag: 'wx' })
  suite.after(() => unlink(file))
  const options = { home: 'test', receipt: [file], confirm: true }
  const command = supplierCommand('approve-supplier', options, epoch, JSON.stringify(context))
  assert.ok(command.action === 'approve-supplier')
  const record = () => maintain(urls.migrate, epoch, command)
  await suite.test(
    'an identifier, different epoch, missing confirmation or embedded hash is insufficient',
    async () => {
      assert.throws(() =>
        supplierCommand(
          'approve-supplier',
          { ...options, confirm: false },
          epoch,
          JSON.stringify(context),
        ),
      )
      assert.throws(() =>
        supplierCommand('approve-supplier', options, randomUUID(), JSON.stringify(context)),
      )
      assert.throws(() =>
        supplierCommand(
          'approve-supplier',
          options,
          epoch,
          JSON.stringify(context).replace('{', '{"recipient":"' + randomUUID() + '",'),
        ),
      )
      assert.throws(() =>
        supplierCommand(
          'approve-supplier',
          options,
          epoch,
          JSON.stringify({ reference: context.reference }),
        ),
      )
      assert.throws(() =>
        supplierCommand(
          'approve-supplier',
          options,
          epoch,
          JSON.stringify({ ...context, evidenceHash: accountHash }),
        ),
      )
      assert.doesNotMatch(JSON.stringify(command), /offline test document|\.txt/)
      await assert.rejects(
        maintain(urls.migrate, epoch, {
          ...command,
          scope: { ...command.scope, expiresAt: Date.now() + 90000000 },
        }),
        { code: '23514' },
      )
      await assert.rejects(
        maintain(urls.migrate, epoch, {
          ...command,
          scope: { ...command.scope, organizationId: randomUUID() },
        }),
        { code: '42501' },
      )
    },
  )
  await suite.test(
    'app, worker and authentication roles cannot grant, inspect or bypass permissions',
    async () => {
      for (const url of [urls.app, urls.worker, urls.auth]) {
        const client = new Client({ connectionString: url })
        await client.connect()
        try {
          for (const query of [
            'SELECT * FROM billing.supplier_contract',
            'DELETE FROM billing.supplier_contract',
            'INSERT INTO billing.supplier_contract DEFAULT VALUES',
            'SELECT billing.market_permitted(NULL,NULL,NULL)',
            'SELECT billing.connect_control_checked(NULL,NULL,NULL,NULL)',
          ])
            await assert.rejects(client.query(query), { code: '42501' })
        } finally {
          await client.end()
        }
      }
    },
  )
  const recorded = await record()
  assert.ok('id' in recorded && typeof recorded.id === 'string')
  const id = recorded.id
  await assert.rejects(record(), { code: '23505' })
  await assert.rejects(
    admin.query('UPDATE billing.supplier_contract SET recipient=$1 WHERE id=$2', [other.id, id]),
    { code: '42501' },
  )
  assert.deepEqual(
    (await admin.query('SELECT evidence_hash FROM billing.supplier_contract WHERE id=$1', [id])).rows,
    [{ evidence_hash: createHash('sha256').update(evidence).digest('hex') }],
  )
  assert.equal(await allowed(first.principal, 'api'), true)
  assert.equal(await allowed(other.principal, 'mcp'), false)
  assert.equal(await allowed(first.principal, 'mcp'), false)
  const scope = [org, a, epoch, accountHash, 'domainSnapshot', 'api', first.id]
  const check = async (values: string[]) =>
    (
      await admin.query<{ ok: boolean }>(
        'SELECT billing.supplier_permitted($1,$2,$3,$4,$5,$6,$7) AS ok',
        values,
      )
    ).rows[0]?.ok
  assert.equal(await check(scope), true)
  for (const [index, value] of [
    randomUUID(),
    b,
    randomUUID(),
    digest('different'),
    'marketLinks',
    'export',
    customerA,
  ].entries())
    assert.equal(await check(scope.with(index, value)), false)
  assert.equal(
    (
      await admin.query<{ ok: boolean }>("SELECT billing.market_permitted($1,$2,'export',$3) AS ok", [
        a,
        document,
        customerA,
      ])
    ).rows[0]?.ok,
    false,
  )
  const revoke = supplierCommand('revoke-supplier', { home: 'test', grant: id, confirm: true }, epoch)
  assert.deepEqual(await maintain(urls.migrate, epoch, revoke), { revoked: true })
  assert.deepEqual(await maintain(urls.migrate, epoch, revoke), { revoked: false })
  assert.equal(await allowed(first.principal, 'api'), false)
  assert.equal(await allowed(owner, 'app'), true)
  await maintain(urls.migrate, epoch, {
    ...command,
    scope: { ...command.scope, channel: 'mcp', recipient: other.id, expiresAt: Date.now() + 2000 },
  })
  assert.equal(await allowed(other.principal, 'mcp'), true)
  await admin.query('SELECT pg_sleep(2)')
  assert.equal(await allowed(other.principal, 'mcp'), false)
})
