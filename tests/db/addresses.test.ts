// Readable addresses on a real RLS database (ADR 0010, plan 8.17): slugs are derived,
// unique and reserved after a change, numbers count per owner, and a slug or number
// only resolves for callers who could open the target anyway.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { addresses, startAudit } from '@crawlfoundry/core'
import { setup, standard } from '../setup.ts'

const code = async (run: () => Promise<unknown>) => {
  try {
    await run()
    return 'ok'
  } catch (error) {
    return (error as { code?: string }).code ?? String(error)
  }
}

await test('slugs, numbers and lookups follow membership and survive renames and transfers', async () => {
  await using t = await setup()
  const { org, foreignOrg, a, b, customerC, owner, editor, reader, other } = t.fixture
  const slug = async (table: 'organization' | 'workspace', id: string) =>
    (await t.admin.query<{ slug: string }>(`SELECT slug FROM app.${table} WHERE id=$1`, [id])).rows[0]
      ?.slug

  // Derived from names and domains, with reserved words and collisions resolved.
  assert.equal(await slug('organization', org), 'studio-nord')
  assert.equal(await slug('workspace', a), 'garten-example')
  const reserved = randomUUID()
  const twin = randomUUID()
  await t.admin.query(
    "INSERT INTO app.organization VALUES ($1,'API'),($2,'Studio Nord'),($3,'Ölmühle & Söhne')",
    [reserved, twin, randomUUID()],
  )
  assert.equal(await slug('organization', reserved), 'api-org')
  assert.equal(await slug('organization', twin), 'studio-nord-2')
  assert.equal(
    (
      await t.admin.query<{ slug: string }>(
        "SELECT slug FROM app.organization WHERE name='Ölmühle & Söhne'",
      )
    ).rows[0]?.slug,
    'oelmuehle-soehne',
  )
  const customer = (
    await t.admin.query<{ id: string }>('SELECT id FROM app.customer WHERE organization_id=$1 LIMIT 1', [
      org,
    ])
  ).rows[0]?.id
  const copy = randomUUID()
  await t.admin.query(
    "INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES($1,$2,$3,'www.Garten.example')",
    [copy, org, customer],
  )
  assert.equal(await slug('workspace', copy), 'garten-example-2')

  // Runs count per workspace and jobs per organization, without gaps from other owners.
  const first = await startAudit(t.app, owner, a, randomUUID(), standard)
  const second = await startAudit(t.app, owner, b, randomUUID(), standard)
  const jobs = await t.admin.query<{ id: string; number: number }>(
    'SELECT id,number FROM jobs.operation WHERE id = ANY($1) ORDER BY number',
    [[first.operationId, second.operationId]],
  )
  assert.deepEqual(
    jobs.rows.map((row) => row.number),
    [1, 2],
  )
  const numbers = await addresses.workspaceNumbers(t.app, owner, a)
  assert.ok(numbers.runs.every(([, n]) => n >= 1))

  // Lookups: members get the target, everyone else the same not_found.
  const found = await addresses.resolveAddress(t.app, owner, {
    org: 'studio-nord',
    ws: 'garten-example',
  })
  assert.equal(found.workspaceId, a)
  const job = await addresses.resolveAddress(t.app, owner, { operation: first.operationId })
  assert.equal(job.job, jobs.rows.find((row) => row.id === first.operationId)?.number)
  for (const [label, actor, query] of [
    ['foreign org', other, { org: 'studio-nord' }],
    ['foreign site', other, { org: 'studio-nord', ws: 'garten-example' }],
    ['other customer', editor, { org: 'studio-nord', ws: 'radhaus-example' }],
    ['site-bound reader', reader, { org: 'studio-nord', ws: 'radhaus-example' }],
    ['foreign job', other, { operation: first.operationId }],
    ['job of a hidden site', editor, { operation: second.operationId }],
    ['unknown', owner, { org: 'nirgends' }],
  ] as const)
    assert.equal(await code(() => addresses.resolveAddress(t.app, actor, query)), 'not_found', label)
  // Grants and API keys do not translate addresses.
  assert.equal(
    await code(() => addresses.resolveAddress(t.app, t.fixture.grant.identity, { org: 'studio-nord' })),
    'forbidden',
  )

  // Only owners and admins rename. The old slug stays reserved and redirects members.
  assert.equal(
    await code(() => addresses.renameWorkspace(t.app, reader, a, { slug: 'leser' })),
    'forbidden',
  )
  assert.equal(
    await code(() => addresses.renameOrganization(t.app, other, org, { slug: 'fremd-org' })),
    await code(() =>
      addresses.renameOrganization(t.app, other, randomUUID() as typeof org, { slug: 'fremd-org' }),
    ),
  )
  await addresses.renameWorkspace(t.app, owner, a, { slug: 'garten' })
  assert.equal(
    (await addresses.resolveAddress(t.app, owner, { org: 'studio-nord', ws: 'garten-example' })).ws,
    'garten',
  )
  assert.equal(
    await code(() => addresses.renameWorkspace(t.app, owner, b, { slug: 'garten-example' })),
    'conflict',
  )
  await addresses.renameOrganization(t.app, owner, org, { slug: 'nord' })
  assert.equal(
    await code(() => addresses.renameOrganization(t.app, other, foreignOrg, { slug: 'studio-nord' })),
    'conflict',
  )
  assert.equal((await addresses.resolveAddress(t.app, owner, { org: 'studio-nord' })).org, 'nord')
  assert.equal(
    await code(() => addresses.resolveAddress(t.app, other, { org: 'studio-nord' })),
    'not_found',
  )

  // A transfer keeps the slug when it is free in the target and leaves the old
  // address in the source, where it no longer resolves for anyone.
  // The real transfer is a verified two-party flow (site_transfer.sql). Here only
  // the move itself matters, so the guard of that flow steps aside for one update.
  await t.admin.query('ALTER TABLE app.workspace DISABLE TRIGGER bound_history')
  await t.admin.query('UPDATE app.workspace SET organization_id=$2,customer_id=$3 WHERE id=$1', [
    copy,
    foreignOrg,
    customerC,
  ])
  await t.admin.query('ALTER TABLE app.workspace ENABLE TRIGGER bound_history')
  assert.equal(await slug('workspace', copy), 'garten-example-2')
  assert.equal(
    await code(() => addresses.resolveAddress(t.app, owner, { org: 'nord', ws: 'garten-example-2' })),
    'not_found',
  )
  const moved = await addresses.resolveAddress(t.app, other, {
    org: 'atelier-west',
    ws: 'garten-example-2',
  })
  assert.equal(moved.workspaceId, copy)
  const history = await t.admin.query<{ slug: string }>(
    "SELECT slug FROM app.slug_history WHERE kind='workspace' AND workspace_id=$1",
    [copy],
  )
  assert.deepEqual(
    history.rows.map((row) => row.slug),
    ['garten-example-2'],
  )
})

await test('a denied direct insert neither counts, waits on nor locks the number of any owner', async () => {
  await using t = await setup()
  const { org, foreignOrg, a, c, owner, other } = t.fixture
  await startAudit(t.app, owner, a, randomUUID(), standard)
  await startAudit(t.app, other, c, randomUUID(), standard)
  const owners = [org, foreignOrg, a, c]
  const counters = async () =>
    (
      await t.admin.query<{ owner: string; kind: string; last: number }>(
        'SELECT owner,kind,last FROM app.address_counter WHERE owner = ANY($1) ORDER BY owner,kind',
        [owners],
      )
    ).rows
  const before = await counters()
  assert.ok(before.some((row) => row.owner === foreignOrg && row.kind === 'job'))
  const attacks = [
    // Own session, foreign owner and site chosen in the row.
    [
      'app',
      org,
      'INSERT INTO jobs.operation(id,organization_id,workspace_id) VALUES (gen_random_uuid(),$1,$2)',
      [foreignOrg, c],
    ],
    // Session settings claim the foreign organization without its membership.
    [
      'app',
      foreignOrg,
      'INSERT INTO jobs.operation(id,organization_id,workspace_id,number) VALUES (gen_random_uuid(),$1,$2,1)',
      [foreignOrg, c],
    ],
    ['app', org, 'INSERT INTO jobs.operation(id,workspace_id) VALUES (gen_random_uuid(),$1)', [c]],
    ['worker', foreignOrg, 'INSERT INTO data.audit(workspace_id) VALUES ($1)', [c]],
  ] as const
  // A concurrent writer holds every counter row. A trigger that touched a foreign
  // counter before RLS would wait for it (lock timeout 55P03) and could hold or probe
  // that row for the length of the statement. The denial must come first.
  const holder = new Client({ connectionString: t.urls.migrate })
  await holder.connect()
  try {
    await holder.query('BEGIN')
    const held = await holder.query(
      'SELECT owner FROM app.address_counter WHERE owner = ANY($1) FOR UPDATE',
      [owners],
    )
    assert.equal(held.rowCount, before.length)
    for (const [role, claimed, statement, values] of attacks) {
      const attacker = new Client({ connectionString: t.urls[role] })
      await attacker.connect()
      try {
        await attacker.query('BEGIN')
        await attacker.query(
          "SELECT set_config('cf.org',$1,true),set_config('cf.site',$2,true),set_config('cf.action','start',true),set_config('lock_timeout','2s',true)",
          [claimed, c],
        )
        await assert.rejects(attacker.query(statement, [...values]), { code: '42501' }, statement)
        await attacker.query('ROLLBACK')
      } finally {
        await attacker.end()
      }
    }
  } finally {
    await holder.query('ROLLBACK')
    await holder.end()
  }
  assert.deepEqual(await counters(), before)
  // Allowed inserts keep counting without gaps after the denials.
  await startAudit(t.app, other, c, randomUUID(), standard)
  const after = await counters()
  assert.equal(
    after.find((row) => row.owner === foreignOrg && row.kind === 'job')?.last,
    (before.find((row) => row.owner === foreignOrg && row.kind === 'job')?.last ?? 0) + 1,
  )
})
