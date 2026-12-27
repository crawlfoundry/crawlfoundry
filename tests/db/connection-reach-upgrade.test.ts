// Connections from before 0098_connection_reach.sql. The upgrade changes what an owner can
// set, never what an existing key or sign-in reaches.
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { presetRights, type Connection } from '@crawlfoundry/contracts/agent/connections'
import { agentConnections, policy } from '@crawlfoundry/core'
import { openDatabase } from '@crawlfoundry/database'
import { migrate, validateHistory } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { agentServer, origin } from '../agent.ts'
import { sharedPostgres } from '../../tools/shared-postgres.ts'

await test('connections of the release before keep exactly their websites', async () => {
  await using resources = new AsyncDisposableStack()
  const pg = resources.use(await sharedPostgres())
  const { epoch, urls } = await pg.create()
  await migrate(urls.migrate, epoch, policy, { baseline: true })
  const fixture = await seed(urls.migrate, epoch)
  const { a, b, c, org, owner, customerA, customerB } = fixture
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  resources.defer(() => db.end())
  const { pending } = await validateHistory(db)
  const cut = pending.findIndex(({ source }) => source.includes('ADD COLUMN included_customers'))
  assert.ok(cut > 0)
  await db.query('BEGIN')
  for (const { id, source, digest } of pending.slice(0, cut)) {
    await db.query(source)
    await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [id, digest])
  }
  await db.query('COMMIT')
  await db.query(
    "SELECT set_config('cf.epoch',epoch::text,false),set_config('cf.policy',policy,false) FROM app.installation",
  )

  // The functions of the release before write the rows.
  async function start(ask: object) {
    const token = randomBytes(32).toString('hex')
    const id = randomUUID()
    const { rows } = await db.query<{ v: Connection & { error?: string } }>(
      'SELECT app.write_connection($1,$2,$3,$4,$5,$6,$7) AS v',
      [
        owner.subject,
        org,
        JSON.stringify({
          ...{ label: 'Alt', preset: 'buy', rights: presetRights('buy'), lifetimeDays: null },
          requestId: randomUUID(),
          ...ask,
        }),
        'api',
        id,
        origin + '/api/v1',
        createHash('sha256').update(token).digest('hex'),
      ],
    )
    assert.equal(rows[0]?.v.error, undefined)
    const connection = rows[0]?.v ?? assert.fail()
    return { connection, token, channel: 'api' as const, address: '/api/v1' }
  }
  const customer = { customerId: customerA, sites: [a] }
  const keys = {
    customer: await start(customer),
    selected: await start({ selection: 'selected', sites: [b] }),
    current: await start({ selection: 'allCurrent' }),
    future: await start({ selection: 'allIncludingFuture' }),
    website: await start({ selection: 'allIncludingFuture' }),
    client: await start({ selection: 'allIncludingFuture' }),
    ended: await start({ selection: 'allIncludingFuture' }),
  }
  const changed = (id: string) =>
    db.query(
      "SELECT app.connection_changed(g,'grant_changed',$2,'{}') FROM app.access_grant g WHERE id=$1",
      [id, owner.subject],
    )
  await db.query(
    'DELETE FROM app.grant_site WHERE workspace_id=$1 AND grant_id IN (SELECT app.connection_members($2))',
    [a, keys.website.connection.id],
  )
  await changed(keys.website.connection.id)
  await db.query('UPDATE app.access_grant SET revoked=true WHERE parent_id=$1 AND customer_id=$2', [
    keys.client.connection.id,
    customerB,
  ])
  await db.query(
    'DELETE FROM app.grant_site WHERE workspace_id=$1 AND grant_id IN (SELECT app.connection_members($2))',
    [b, keys.client.connection.id],
  )
  await changed(keys.client.connection.id)
  await db.query('UPDATE app.access_grant SET revoked=true WHERE id=$1', [keys.ended.connection.id])

  const reach = async () =>
    (
      await db.query(
        `SELECT g.id,g.parent_id,g.revoked,g.workspace_id,g.expires_at,ARRAY(SELECT t.workspace_id FROM app.grant_site t
           WHERE t.grant_id=g.id ORDER BY 1) AS sites,ARRAY(SELECT r.area||' '||r.need FROM app.grant_right r
           WHERE r.grant_id=g.id ORDER BY 1) AS rights FROM app.access_grant g ORDER BY g.id`,
      )
    ).rows as unknown[]
  const before = await reach()
  // The four keys of the seed are the old kind for one website.
  assert.ok(before.length > 4 + Object.keys(keys).length)
  await db.query('UPDATE app.installation SET paused=true')
  await migrate(urls.migrate, epoch, policy)
  await db.query('UPDATE app.installation SET paused=false')
  assert.deepEqual(await reach(), before)

  const rules = async () =>
    (
      await db.query<{ id: string; excluded: string[] }>(
        `SELECT id,excluded_sites AS excluded FROM app.access_grant
         WHERE cardinality(excluded_sites||included_customers||paused_sites)>0`,
      )
    ).rows
  const kept = [{ id: keys.website.connection.id, excluded: [a] }]
  assert.deepEqual(await rules(), kept)
  // A second run finds nothing more to do.
  const source = pending
    .slice(cut)
    .find((change) => change.source.includes('ADD COLUMN included_customers'))
  const takeover = /UPDATE app\.access_grant p SET excluded_sites=ARRAY\([^;]+;/.exec(
    source?.source ?? '',
  )
  await db.query(takeover?.[0] ?? assert.fail())
  assert.deepEqual([await reach(), await rules()], [before, kept])

  const app = await openDatabase({
    url: urls.app,
    role: 'app',
    epoch,
    policy,
    onError: (error: Error) => assert.fail(error),
  })
  resources.defer(() => app.close())
  const server = resources.use(await agentServer({ app, fixture }))
  const status = async (site: string) =>
    Object.fromEntries(
      await Promise.all(
        Object.entries(keys).map(async ([name, key]) => [
          name,
          (await server.rest(key, 'GET', `/api/v1/sites/${site}/keywords`)).status,
        ]),
      ),
    ) as Record<keyof typeof keys, number>
  const [yes, no, ended] = [200, 404, 401]
  assert.deepEqual(await status(a), {
    ...{ customer: yes, selected: no, current: yes, future: yes },
    ...{ website: no, client: yes, ended },
  })
  assert.deepEqual(await status(b), {
    ...{ customer: no, selected: yes, current: yes, future: yes },
    ...{ website: yes, client: no, ended },
  })
  for (const code of Object.values(await status(c))) assert.ok(code === no || code === ended)

  // What was taken away stays away, new websites follow the old promise.
  const added = WorkspaceId.parse(randomUUID())
  await db.query(
    "INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES($1,$2,$3,'neu.example')",
    [added, org, customerB],
  )
  assert.deepEqual(await status(added), {
    ...{ customer: no, selected: no, current: no, future: yes },
    ...{ website: yes, client: no, ended },
  })
  await db.query('UPDATE app.workspace SET customer_id=$1 WHERE id=$2', [customerB, a])
  assert.deepEqual(await status(a), {
    ...{ customer: 401, selected: no, current: yes, future: yes },
    ...{ website: no, client: no, ended },
  })
  const { connections } = await agentConnections.listConnections(app, owner, org)
  const entry = connections.find((x) => x.id === keys.website.connection.id)
  assert.deepEqual(entry?.excludedSites, [a])
  await agentConnections.changeConnection(app, owner, org, keys.website.connection.id, {
    restoreSites: [a],
  })
  assert.equal((await status(a)).website, yes)
  // A key for one customer never becomes one for several.
  await assert.rejects(
    agentConnections.changeConnection(app, owner, org, keys.current.connection.id, {
      restoreSites: [added],
    }),
    { code: 'not_found' },
  )
})
