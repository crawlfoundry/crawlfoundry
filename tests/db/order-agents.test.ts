import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { jobsPerPage } from '@crawlfoundry/contracts/audit'
import { OrderPage } from '@crawlfoundry/contracts/orders'
import type { AccessRequest, Issued } from '@crawlfoundry/contracts/settings'
import { bind, listScopes, type Principal } from '@crawlfoundry/database'
import {
  Fault,
  cancelAudit,
  dashboard,
  digest,
  issueReader,
  ordersPage,
  revokeReader,
  startAudit,
} from '@crawlfoundry/core'
import { setup, standard } from '../setup.ts'

const origin = 'http://127.0.0.1:3100'

const grantPrincipal = (key: Issued): Extract<Principal, { kind: 'mcp' | 'api' }> => ({
  kind: key.kind,
  digest: digest(key.token),
  client: key.client,
  resource: key.resource,
})

const readerRequest = (client: string, kind: 'mcp' | 'api', domain: string): AccessRequest => ({
  requestId: randomUUID(),
  client,
  kind,
  domain,
  scope: 'audit:read',
  confirmed: true,
})

await test('order agents capture connection identity, filter cleanly, preserve snapshots and enforce tenant isolation', async (suite) => {
  await using t = await setup()
  const { a, b, c, org, foreignOrg, owner, editor, reader, other, grantB } = t.fixture

  const mcpKey = await issueReader(
    t.app,
    owner,
    a,
    readerRequest('claude-desktop', 'mcp', 'garten.example'),
    origin,
  )
  const apiKey = await issueReader(
    t.app,
    owner,
    a,
    readerRequest('sync-bot', 'api', 'garten.example'),
    origin,
  )
  const duplicateClientKey = await issueReader(
    t.app,
    owner,
    b,
    readerRequest('claude-desktop', 'mcp', 'radhaus.example'),
    origin,
  )
  const foreignKey = await issueReader(
    t.app,
    other,
    c,
    readerRequest('foreign-agent', 'mcp', 'atelier.example'),
    origin,
  )

  // The dashboard names the current order view of a member.
  const viewOf = async (who: Principal) => {
    const { view } = await dashboard(t.app, who)
    assert.ok(view)
    return view
  }

  let now = 1_760_000_000_000
  const tick = () => ++now

  const ownerAudit = await startAudit(t.app, owner, a, randomUUID(), standard, undefined, tick)
  const editorAudit = await startAudit(t.app, editor, a, randomUUID(), standard, undefined, tick)
  const mcpOp = await startAudit(t.app, owner, a, randomUUID(), standard, undefined, tick)
  const apiOp = await startAudit(t.app, owner, a, randomUUID(), standard, undefined, tick)
  const dupOp = await startAudit(t.app, owner, b, randomUUID(), standard, undefined, tick)
  const otherSiteOp = await startAudit(t.app, owner, b, randomUUID(), standard, undefined, tick)
  const foreignOp = await startAudit(t.app, other, c, randomUUID(), standard, undefined, tick)

  await t.admin.query(
    'UPDATE jobs.operation SET grant_id=$1, grant_client=$2, grant_kind=$3 WHERE id=$4',
    [mcpKey.id, mcpKey.client, mcpKey.kind, mcpOp.operationId],
  )
  await t.admin.query(
    'UPDATE jobs.operation SET grant_id=$1, grant_client=$2, grant_kind=$3 WHERE id=$4',
    [apiKey.id, apiKey.client, apiKey.kind, apiOp.operationId],
  )
  await t.admin.query(
    'UPDATE jobs.operation SET grant_id=$1, grant_client=$2, grant_kind=$3 WHERE id=$4',
    [duplicateClientKey.id, duplicateClientKey.client, duplicateClientKey.kind, dupOp.operationId],
  )
  await t.admin.query(
    'UPDATE jobs.operation SET grant_id=$1, grant_client=$2, grant_kind=$3 WHERE id=$4',
    [grantB.id, grantB.identity.client, grantB.identity.kind, otherSiteOp.operationId],
  )
  await t.admin.query(
    'UPDATE jobs.operation SET grant_id=$1, grant_client=$2, grant_kind=$3 WHERE id=$4',
    [foreignKey.id, foreignKey.client, foreignKey.kind, foreignOp.operationId],
  )

  await suite.test(
    'cf_app cannot spoof or alter grant metadata while app and worker updates preserve it',
    async () => {
      const template = await t.admin.query<{ actor: string; access_revision: string }>(
        'SELECT actor, access_revision FROM jobs.operation WHERE id=$1',
        [ownerAudit.operationId],
      )
      const { actor, access_revision: accessRevision } = template.rows[0]!
      const scopeA = await t.app.read(owner, async (tx) => {
        const scopes = await listScopes(tx)
        const found = scopes.find((s) => s.site === a)
        assert.ok(found)
        return found
      })

      const spoofId = randomUUID()
      await assert.rejects(
        t.app.write(owner, async (tx) => {
          await bind(tx, scopeA, 'start')
          await tx.execute(sql`
          INSERT INTO jobs.operation (
            id, organization_id, workspace_id, customer_id, actor, input, created_at,
            status, result_id, generation, price, price_version, access_revision,
            grant_id, grant_client, grant_kind
          ) VALUES (
            ${spoofId}::uuid, ${org}::uuid, ${a}::uuid, ${t.fixture.customerA}::uuid,
            ${actor}, '{"mode":"sample","pageLimit":25}'::jsonb, ${tick()}::bigint,
            'queued', ${randomUUID()}::uuid, 0, 0, 1, ${accessRevision},
            ${mcpKey.id}::uuid, 'claude-desktop', 'mcp'
          )
        `)
        }),
      )

      await assert.rejects(
        t.app.write(owner, async (tx) => {
          await bind(tx, scopeA, 'start')
          await tx.execute(
            sql`UPDATE jobs.operation SET grant_client='tampered' WHERE id=${mcpOp.operationId}::uuid`,
          )
        }),
      )

      await cancelAudit(t.app, owner, a, apiOp.operationId, { confirmed: true })

      const workerDb = await t.worker()
      try {
        await workerDb.process(async (tx) => {
          const claimed = await tx.execute<{ claim: number | null }>(
            sql`SELECT jobs.claim(${mcpOp.operationId}::uuid, ${Date.now()}::bigint) AS claim`,
          )
          const fence = claimed.rows[0]?.claim
          assert.ok(typeof fence === 'number' && fence > 0)
          await tx.execute(
            sql`SELECT jobs.finish(${mcpOp.operationId}::uuid, ${fence}::int, 'failed', 'timed_out', ${Date.now()}::bigint, NULL::text, 0)`,
          )
        })
      } finally {
        await workerDb.close()
      }

      for (const [opId, expected] of [
        [mcpOp.operationId, { grant_id: mcpKey.id, grant_client: 'claude-desktop', grant_kind: 'mcp' }],
        [apiOp.operationId, { grant_id: apiKey.id, grant_client: 'sync-bot', grant_kind: 'api' }],
      ] as const) {
        const stored = await t.admin.query<{
          grant_id: string | null
          grant_client: string | null
          grant_kind: string | null
        }>('SELECT grant_id, grant_client, grant_kind FROM jobs.operation WHERE id=$1', [opId])
        assert.deepEqual(stored.rows[0], expected)
      }

      await assert.rejects(
        t.admin.query('UPDATE jobs.operation SET grant_client=NULL WHERE id=$1', [mcpOp.operationId]),
      )
      await assert.rejects(
        t.admin.query('UPDATE jobs.operation SET grant_kind=NULL WHERE id=$1', [mcpOp.operationId]),
      )
      await assert.rejects(
        t.admin.query("UPDATE jobs.operation SET grant_kind='session' WHERE id=$1", [mcpOp.operationId]),
      )
    },
  )

  const ownerView = await viewOf(owner)

  await suite.test(
    'ordersPage exposes connection snapshots, facets, filters, cursor checks and preserves revoked grants',
    async () => {
      const all = OrderPage.parse(await ordersPage(t.app, owner, { view: ownerView }))
      assert.equal(all.total, 6)
      const ownerRow = all.rows.find((row) => row.operationId === ownerAudit.operationId)
      assert.ok(ownerRow && !('agent' in ownerRow))
      const editorRow = all.rows.find((row) => row.operationId === editorAudit.operationId)
      assert.ok(editorRow && editorRow.agent === undefined)
      const mcpRow = all.rows.find((row) => row.operationId === mcpOp.operationId)
      assert.deepEqual(mcpRow?.agent, { id: mcpKey.id, client: 'claude-desktop', kind: 'mcp' })
      const apiRow = all.rows.find((row) => row.operationId === apiOp.operationId)
      assert.deepEqual(apiRow?.agent, { id: apiKey.id, client: 'sync-bot', kind: 'api' })

      assert.equal(all.agents?.length, 4)
      assert.ok(all.agents?.every((agent) => agent.id !== foreignKey.id))
      assert.doesNotMatch(JSON.stringify(all), /cfk_|grantId|token_hash|foreign-agent/)

      const personOnly = await ordersPage(t.app, owner, { view: ownerView, agent: 'person' })
      assert.equal(personOnly.total, 2)
      assert.deepEqual(
        new Set(personOnly.rows.map((row) => row.operationId)),
        new Set([ownerAudit.operationId, editorAudit.operationId]),
      )
      assert.equal(personOnly.agents?.length, 4)

      const connectionsOnly = await ordersPage(t.app, owner, {
        view: ownerView,
        agent: 'connection',
      })
      assert.equal(connectionsOnly.total, 4)
      assert.ok(connectionsOnly.rows.every((row) => row.agent !== undefined))

      const singleAgent = await ordersPage(t.app, owner, { view: ownerView, agent: apiKey.id })
      assert.equal(singleAgent.total, 1)
      assert.equal(singleAgent.rows[0]?.operationId, apiOp.operationId)
      assert.equal(singleAgent.agents?.length, 4)

      const byTerm = await ordersPage(t.app, owner, { view: ownerView, term: 'sync-bot' })
      assert.equal(byTerm.total, 1)
      assert.equal(byTerm.rows[0]?.operationId, apiOp.operationId)

      await revokeReader(t.app, owner, a, mcpKey.id)
      const afterRevokeView = await viewOf(owner)
      const afterRevoke = await ordersPage(t.app, owner, { view: afterRevokeView, agent: mcpKey.id })
      assert.equal(afterRevoke.total, 1)
      assert.deepEqual(afterRevoke.rows[0]?.agent, {
        id: mcpKey.id,
        client: 'claude-desktop',
        kind: 'mcp',
      })
    },
  )

  await suite.test(
    'cursor validation rejects agent filter mutations and tenant boundaries isolate connections',
    async () => {
      for (let i = 0; i < jobsPerPage; i++) {
        await startAudit(t.app, owner, a, randomUUID(), standard, undefined, tick)
      }
      const currentView = await viewOf(owner)
      const first = await ordersPage(t.app, owner, { view: currentView })
      assert.ok(first.next)
      await assert.rejects(
        ordersPage(t.app, owner, { view: currentView, cursor: first.next, agent: 'person' }),
        (error: unknown) => error instanceof Fault && error.code === 'conflict',
      )

      const readerView = await viewOf(reader)
      const readerOrders = await ordersPage(t.app, reader, { view: readerView })
      assert.ok(readerOrders.rows.every((row) => row.workspaceId === a))
      assert.deepEqual(
        readerOrders.agents?.map((agent) => agent.id).sort(),
        [apiKey.id, mcpKey.id].sort(),
      )
      assert.ok(!readerOrders.agents?.some((agent) => agent.id === grantB.id))

      const otherView = await viewOf(other)
      await assert.rejects(
        ordersPage(t.app, other, { view: otherView, workspaceId: a }),
        (error: unknown) => error instanceof Fault && error.code === 'not_found',
      )
      await assert.rejects(
        ordersPage(t.app, other, { view: otherView, organizationId: org }),
        (error: unknown) => error instanceof Fault && error.code === 'not_found',
      )
      const otherFiltered = await ordersPage(t.app, other, {
        view: otherView,
        organizationId: foreignOrg,
        agent: apiKey.id,
      })
      assert.equal(otherFiltered.total, 0)
      assert.equal(otherFiltered.rows.length, 0)
      assert.deepEqual(otherFiltered.agents, [
        { id: foreignKey.id, client: 'foreign-agent', kind: 'mcp' },
      ])

      await assert.rejects(
        ordersPage(t.app, grantPrincipal(apiKey), { view: currentView }),
        (error: unknown) => error instanceof Fault && error.code === 'forbidden',
      )
    },
  )
})
