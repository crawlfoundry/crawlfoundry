import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { maintain } from '@crawlfoundry/database/operator'
import { agreementCommand, checkAgreement } from '../../deploy/supplier-contract.ts'
import { connectCloud, value } from './connect-link-fixture.ts'

const terms = {
  channel: 'connect',
  supplier: 'dataforseo',
  accountHash: 'a'.repeat(64),
  products: ['organic'],
  uses: ['wallet', 'connect'],
  reference: 'contract-2026-1',
  startsAt: '2026-01-01',
  endsAt: null as string | null,
}

await test('the operator records an agreement, opens sales and limits the purchases of Connect', async (t) => {
  await using stack = new AsyncDisposableStack()
  const cloud = stack.use(await connectCloud())
  const { admin, epoch } = cloud
  const home = await mkdtemp(join(tmpdir(), 'cf-agreement-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const file = join(home, 'contract.txt')
  await writeFile(file, 'A synthetic contract')
  const options = { home, confirm: true }
  const preview = { receipt: [file] }
  assert.deepEqual(checkAgreement(preview, JSON.stringify(terms)), {
    recorded: false,
    channel: terms.channel,
    supplier: terms.supplier,
    products: terms.products,
    uses: terms.uses,
    startsAt: Date.parse(terms.startsAt),
    endsAt: null,
  })
  assert.throws(() => checkAgreement({ ...preview, confirm: true }, JSON.stringify(terms)))
  assert.throws(() => checkAgreement({ receipt: [home] }, JSON.stringify(terms)))
  assert.throws(() => checkAgreement(preview, JSON.stringify({ ...terms, uses: ['connect'] })))
  const record = (change: object = {}) =>
    agreementCommand(
      'record-agreement',
      { ...options, receipt: [file] },
      epoch,
      JSON.stringify({ ...terms, ...change }),
    )
  const run = (command: Parameters<typeof maintain>[2]) => maintain(cloud.urls.migrate, epoch, command)

  assert.throws(() => record({ uses: ['connect'] }), 'Connect also charges a wallet')
  assert.throws(() => record({ products: ['unknown'] }))
  assert.throws(() => record({ startsAt: '2020-01-01', endsAt: '2020-12-31' }), /already ended/)
  const future = {
    startsAt: new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10),
    uses: [...terms.uses, 'app', 'export'],
    reference: 'future-contract',
  }
  assert.equal(checkAgreement(preview, JSON.stringify({ ...terms, ...future })).recorded, false)
  await assert.rejects(run(record(future)), /only after it starts/)
  assert.equal(
    await value(admin, 'EXISTS(SELECT FROM billing.supplier_agreement WHERE reference=$1)', [
      future.reference,
    ]),
    false,
  )
  assert.throws(() => agreementCommand('limit-connect', { ...options, euros: '0' }, epoch))
  assert.throws(() =>
    agreementCommand('open-sales', { ...options, channel: 'selfhost', supplier: 'dataforseo' }, epoch),
  )
  await assert.rejects(
    admin.query(
      `INSERT INTO billing.supplier_agreement(epoch,channel,supplier,account_hash,products,uses,reference,evidence_hash,starts_at,created_at)
       VALUES($1,'connect','dataforseo',$2,ARRAY['organic'],ARRAY['connect'],'half',$3,1,1)`,
      [epoch, terms.accountHash, 'e'.repeat(64)],
    ),
    { code: '23514' },
  )

  const { id } = (await run(record())) as { id: string }
  assert.equal(
    await value(admin, 'ends_at IS NULL FROM billing.supplier_agreement WHERE id=$1', [id]),
    true,
  )
  const covered = (use = 'connect') =>
    value<boolean>(admin, "billing.agreement_covers('connect','dataforseo',$1,'organic',$2)", [
      ...[terms.accountHash, use],
    ])
  assert.deepEqual([await covered(), await covered('mcp')], [true, false])
  const sales = { ...options, channel: 'connect', supplier: 'dataforseo' }
  const open = agreementCommand('open-sales', sales, epoch)
  assert.deepEqual(await run(open), { open: true, changed: true })
  assert.deepEqual(await run(open), { open: true, changed: false })
  assert.deepEqual(await run(agreementCommand('close-sales', sales, epoch)), {
    open: false,
    changed: true,
  })
  assert.deepEqual(await run(agreementCommand('limit-connect', { ...options, euros: '250' }, epoch)), {
    cents: 25000,
  })
  assert.equal(
    await value(admin, 'cents::int FROM billing.connect_supply_limit WHERE epoch=$1', [epoch]),
    25000,
  )
  const end = agreementCommand('end-agreement', { ...options, grant: id }, epoch)
  assert.deepEqual(await run(end), { ended: true })
  assert.deepEqual(await run(end), { ended: false })
  assert.equal(await covered(), false)

  // The same command adds what programs, reports and other websites need.
  const ways = ['app', 'export', 'api', 'mcp', 'report', 'reuse']
  await run(record({ uses: [...terms.uses, ...ways], reference: 'contract-2026-2' }))
  for (const way of ways) assert.equal(await covered(way), true, way)
})
