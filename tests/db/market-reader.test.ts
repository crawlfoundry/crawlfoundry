import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { sql } from 'drizzle-orm'
import { SaveDocument } from '@crawlfoundry/contracts/documents'
import {
  changeModule,
  deleteDocument,
  digest,
  issueReader,
  marketEvidence,
  revokeReader,
  storeDocument,
} from '@crawlfoundry/core'
import { bind, listScopes, type Principal } from '@crawlfoundry/database'
import { setup } from '../setup.ts'

await test('market grants restrict database projections and discard reads delayed by withdrawal', async (suite) => {
  await using t = await setup()
  const { a, b, owner, apiKey } = t.fixture
  const kind = 'marketLinks'
  const { id, version } = await storeDocument(
    t.app,
    owner,
    a,
    SaveDocument.parse({
      id: randomUUID(),
      title: 'Private title',
      version: null,
      maximumCents: 0,
      body: {
        kind,
        domain: 'other.example',
        date: '2025-01-02',
        market: { market: 'DE', engine: 'google', device: 'mobile', language: 'de', location: null },
        source: 'Imported links',
        origin: 'snapshot',
        partial: false,
        links: [
          {
            from: 'https://review.example/',
            to: 'https://shop.other.example/',
            follow: null,
            anchor: null,
            first: null,
            lost: null,
            platform: 'Private label',
          },
        ],
      },
    }),
  )
  const request = {
    requestId: randomUUID(),
    client: 'market-reader',
    kind: 'api',
    domain: 'garten.example',
    scope: 'audit:read market:read',
    confirmed: true,
  } as const
  const origin = 'http://127.0.0.1:3100'
  await suite.test(
    'a wrong domain rolls back both permissions. App roles cannot add markers to existing credentials',
    async () => {
      await assert.rejects(
        t.app.write(owner, async (tx) => {
          const [scope] = await listScopes(tx, a)
          assert.ok(scope)
          await bind(tx, scope, 'start')
          await tx.execute(
            sql`SELECT app.issue_market_reader(${owner.subject},${a},'api',${request.client},${origin + '/api/v1'},${digest(randomUUID())},${request.requestId},'wrong.example')`,
          )
        }),
        { code: 'forbidden' },
      )
      assert.equal(
        (await t.admin.query('SELECT FROM app.access_grant WHERE request_id=$1', [request.requestId]))
          .rowCount,
        0,
      )
      await assert.rejects(
        t.app.write(owner, async (tx) => {
          await tx.execute(sql`INSERT INTO app.market_reader(grant_id) VALUES(${apiKey.id})`)
        }),
        { code: 'forbidden' },
      )
    },
  )
  const issued = await issueReader(t.app, owner, a, request, origin)
  const key = {
    kind: issued.kind,
    client: issued.client,
    resource: issued.resource,
    digest: digest(issued.token),
  }
  const target = { workspaceId: a, kind: 'marketLinks', id } as const
  const query = () => marketEvidence(t.app, key, target)
  await suite.test(
    'SQL applies its own identity checks and bounds without exposing the full document',
    async () => {
      const probe = (actor: Principal, workspace = a, label = kind, limit = 10) =>
        t.app.read(actor, async (tx) => {
          const [scope] = await listScopes(tx, a)
          assert.ok(scope)
          await bind(tx, scope, 'read')
          assert.equal((await tx.execute(sql`SELECT body FROM data.document`)).rowCount, 0)
          assert.equal((await tx.execute(sql`SELECT * FROM app.reader_scopes(${a})`)).rowCount, 0)
          return (
            await tx.execute(sql`SELECT * FROM data.market_page(${workspace},${label},${id},0,${limit})`)
          ).rows
        })
      const rows = await probe(key)
      assert.equal(rows.length, 1)
      assert.doesNotMatch(JSON.stringify(rows), /Private|fingerprint|token|actor/)
      for (const [actor, workspace, label, limit] of [
        [apiKey.identity, a, kind, 10],
        [key, b, kind, 10],
        [key, a, 'note', 10],
        [key, a, kind, 11],
      ] as const)
        await assert.rejects(probe(actor, workspace, label, limit), { code: 'forbidden' })
      assert.equal((await query()).entry.observed, 1)
    },
  )
  async function duringRead(action: () => Promise<unknown>, code: string) {
    await t.admin.query('BEGIN')
    try {
      await t.admin.query('LOCK TABLE data.document IN ACCESS EXCLUSIVE MODE')
      const pending = query()
      for (let n = 0; n < 200; n++) {
        const blocked = await t.admin.query(
          'SELECT FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))',
        )
        if (blocked.rowCount) {
          await action()
          await t.admin.query('COMMIT')
          await assert.rejects(pending, { code })
          return
        }
        await wait(25)
      }
      assert.fail('Expected a blocked read of data.document')
    } finally {
      await t.admin.query('ROLLBACK')
    }
  }
  await suite.test('withdrawal and reactivation invalidate a previous read snapshot', async () => {
    const toggle = (enabled: boolean, version: number) =>
      changeModule(t.app, owner, a, { feature: 'backlinks', level: 'organization', enabled, version })
    await duringRead(async () => {
      await toggle(false, 0)
      await toggle(true, 1)
    }, 'conflict')
    assert.equal((await query()).entry.observed, 1)
  })
  await suite.test('revocation while reading defeats the old repeatable-read snapshot', async () => {
    await duringRead(() => revokeReader(t.app, owner, a, issued.id), 'unauthorized')
    await assert.rejects(query(), { code: 'unauthorized' })
  })
  await suite.test(
    'renewed membership cannot revive a prior key. Deletion invalidates a saved ID',
    async () => {
      const renew = async () => {
        const { token } = await issueReader(
          t.app,
          owner,
          a,
          { ...request, requestId: randomUUID() },
          origin,
        )
        return () => marketEvidence(t.app, { ...key, digest: digest(token) }, target)
      }
      const previous = await renew()
      assert.equal((await previous()).entry.id, id)
      for (const active of [false, true]) {
        await t.admin.query(
          'UPDATE app.membership SET active=$1 WHERE user_id=$2 AND organization_id=$3',
          [active, owner.subject, t.fixture.org],
        )
        await assert.rejects(previous(), { code: 'unauthorized' })
      }
      const current = await renew()
      assert.equal((await current()).entry.id, id)
      await deleteDocument(t.app, owner, a, { id, version, kind, confirmed: true })
      await assert.rejects(current(), { code: 'not_found' })
    },
  )
})
