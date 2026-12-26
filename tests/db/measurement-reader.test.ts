import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { sql, type SQL } from 'drizzle-orm'
import {
  changeModule,
  digest,
  issueReader,
  readerAccess,
  revokeReader,
  startAudit,
  storeDocument,
  visitorDays,
  contentSummary,
} from '@crawlfoundry/core'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { processAudit } from '@crawlfoundry/core/worker'
import { bind, listScopes, type Principal } from '@crawlfoundry/database'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { setup, standard } from '../setup.ts'

await test('measurement projections enforce the permission and selected connection in PostgreSQL', async (suite) => {
  await using t = await setup()
  const { a, b, apiKey, owner } = t.fixture
  const origin = 'http://127.0.0.1:3100'
  const now = Date.now()
  const id = randomUUID()
  const current = {
    period: { from: '2026-03-01', to: '2026-03-31' },
    values: {
      visitors: 42,
      visits: 55,
      views: 62,
      bounce: 35,
      duration: 12,
      privateLabel: 'private-total',
    },
    days: Array.from({ length: 31 }, (_, i) => ({
      date: '2026-03-' + String(i + 1).padStart(2, '0'),
      visitors: 1,
      visits: i === 30 ? 3 : 1,
      views: 2,
      bounce: i === 30 ? 60 : 0,
      duration: i === 30 ? 3 : 0,
      privateLabel: 'private-day',
    })),
  }
  const snapshot = {
    kind: 'traffic',
    current,
    previous: null,
    live: { latest: 'private-visit' },
    groups: { page: 'private-path' },
  }
  await t.admin.query(
    `INSERT INTO data.measurement_source(workspace_id,organization_id,customer_id,feature,id,epoch,
    provider,target,label,fingerprint,created_at,fetched_at,snapshot)
    SELECT id,organization_id,customer_id,'monitoring',$2,$3,'tracking','private-target','private-label',$4,1,$5,$6
    FROM app.workspace WHERE id=$1`,
    [a, id, t.epoch, digest('tracking-fixture'), now, snapshot],
  )
  const {
    rows: [row],
  } = await t.admin.query<{ binding: string }>(
    'SELECT data.period_binding(s) AS binding FROM data.measurement_source s WHERE s.id=$1',
    [id],
  )
  assert.ok(row)
  const approvals = { monitoring: row.binding, content: true } as const
  const request = {
    requestId: randomUUID(),
    client: 'mixed-consent',
    kind: 'api',
    domain: 'garten.example',
    scope: 'audit:read market:read',
    confirmed: true,
    measurements: approvals,
  } as const
  const issued = await issueReader(t.app, owner, a, request, origin)
  const reader = {
    kind: issued.kind,
    client: issued.client,
    resource: issued.resource,
    digest: digest(issued.token),
  }
  const probe = (actor: Principal, query: SQL) =>
    t.app.read(actor, async (tx) => {
      const [scope] = await listScopes(tx, a)
      assert.ok(scope)
      await bind(tx, scope, 'read')
      return (await tx.execute(query)).rows
    })
  const page = (span: 7 | 30 | 60) => visitorDays(t.app, reader, { workspaceId: a, span })
  await suite.test(
    'no raw source, selected detail, grant mutation or broader SQL read is authorized',
    async () => {
      const access = await readerAccess(t.app, reader)
      assert.ok(access.market)
      assert.deepEqual([...access.measurements].sort(), ['content', 'monitoring'])
      assert.deepEqual((await readerAccess(t.app, apiKey.identity)).measurements, [])
      const series = sql`SELECT data.reader_series(${a},'monitoring',7)`
      const values = JSON.stringify(await probe(reader, series))
      assert.match(values, /visitors/)
      assert.doesNotMatch(values, /private|fingerprint|sealed|target|live|groups|account|credential/)
      await assert.rejects(probe(apiKey.identity, series), { code: 'forbidden' })
      for (const query of [
        sql`SELECT data.reader_series(${b},'monitoring',7)`,
        sql`SELECT data.reader_series(${a},'googleSearch',7)`,
        sql`SELECT data.reader_series(${a},'monitoring',28)`,
        sql`SELECT data.reader_activity(${a},'visibility',${now - 1000},${now})`,
        sql`SELECT data.reader_activity(${a},'content',1,${now})`,
        sql`SELECT data.reader_activity(${a},'content',${now},${now + 86400000})`,
        sql`SELECT * FROM app.readable_measurements(${a})`,
        sql`SELECT * FROM app.measurement_reader`,
      ])
        await assert.rejects(probe(reader, query), { code: 'forbidden' })
      assert.deepEqual(await probe(reader, sql`SELECT * FROM app.reader_permissions(${a})`), [])
      await assert.rejects(
        t.app.write(owner, async (tx) => {
          await tx.execute(
            sql`INSERT INTO app.measurement_reader(grant_id,feature) VALUES(${apiKey.id},'content')`,
          )
        }),
        { code: 'forbidden' },
      )
    },
  )
  await suite.test('the content summary counts stored reviews as before and no audits', async () => {
    const summary = () => contentSummary(t.app, reader, { workspaceId: a, span: 7 })
    const { operationId } = await startAudit(t.app, owner, a, randomUUID(), standard)
    const worker = await t.worker()
    await processAudit(worker, sampleSource, operationId)
    await worker.close()
    const empty = await summary()
    assert.deepEqual(
      [empty.reviews, empty.pages, empty.lastUpdatedAt, empty.nextAction],
      [0, 0, null, 'no_saved_records'],
    )
    for (const path of ['rosen', 'rosen', 'balkon'])
      await storeDocument(t.app, owner, a, {
        ...{ id: DocumentId.parse(randomUUID()), version: null, title: path, maximumCents: 0 },
        body: {
          ...{ kind: 'review', url: 'https://garten.example/' + path, title: path },
          ...{ text: 'Entwurf', purpose: 'Prüfung', term: null },
        },
      })
    const { reviews, pages, lastUpdatedAt, nextAction, ...rest } = await summary()
    assert.deepEqual([reviews, pages, nextAction], [3, 2, 'review_records'])
    assert.ok(lastUpdatedAt)
    assert.ok(!('inventory' in rest))
  })
  await suite.test(
    'wrong windows and filtered selections cannot substitute for site-wide totals',
    async () => {
      const wrong = {
        ...snapshot,
        current: {
          ...current,
          period: { ...current.period, from: '2026-03-03' },
          values: { ...current.values, visitors: 500 },
        },
      }
      await t.admin.query(
        `INSERT INTO data.dashboard_period(source,span,selection,binding,attempted_at,fetched_at,series)
      VALUES ($1,30,'{}',$2,1,$3,$4),($1,30,'{"index":1}',$2,1,$3,$5)`,
        [
          id,
          row.binding,
          now,
          wrong,
          { ...snapshot, current: { ...current, values: { ...current.values, visitors: 1000 } } },
        ],
      )
      const month = await page(30)
      assert.equal(month.source, 'snapshot')
      // 30 fixed days out of the stored 31: complete days, unique visitors stay unknown.
      assert.equal(month.expectedDays, 30)
      assert.equal(month.totals?.visitors, null)
      assert.equal(month.totalsBasis, 'complete_days')
      const week = await page(7)
      assert.deepEqual(week.totals, { visitors: null, visits: 9, views: 14, bounce: 20, duration: 1 })
      assert.equal(week.totalsBasis, 'complete_days')
      const longer = await page(60)
      assert.equal(longer.totals, null)
      assert.equal(longer.expectedDays, 60)
      assert.equal(longer.nextAction, 'save_period')
      assert.ok(longer.nextCursor)
      await t.admin.query('UPDATE data.measurement_source SET fetched_at=1 WHERE id=$1', [id])
      assert.equal((await page(30)).nextAction, 'refresh_source')
      await assert.rejects(
        visitorDays(t.app, reader, { workspaceId: a, span: 60, cursor: longer.nextCursor }),
        { code: 'invalid_request' },
      )
    },
  )
  await suite.test(
    'disabled modules withdraw their tool and block issuance without affecting other features',
    async () => {
      const toggle = (enabled: boolean, version: number) =>
        changeModule(t.app, owner, a, { feature: 'monitoring', level: 'organization', enabled, version })
      await toggle(false, 0)
      assert.deepEqual((await readerAccess(t.app, reader)).measurements, ['content'])
      await assert.rejects(page(7), { code: 'forbidden' })
      const attempt = { ...request, client: 'disabled', requestId: randomUUID() }
      await assert.rejects(issueReader(t.app, owner, a, attempt, origin), { code: 'forbidden' })
      assert.equal(
        (await t.admin.query('SELECT FROM app.access_grant WHERE request_id=$1', [attempt.requestId]))
          .rowCount,
        0,
      )
      await toggle(true, 1)
      assert.equal((await page(7)).expectedDays, 7)
    },
  )
  await suite.test('revocation while reading discards the old report snapshot', async () => {
    await t.admin.query('BEGIN')
    try {
      await t.admin.query('LOCK TABLE data.dashboard_period IN ACCESS EXCLUSIVE MODE')
      const pending = page(7)
      for (let n = 0; n < 200; n++) {
        const blocked = await t.admin.query(
          'SELECT FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))',
        )
        if (blocked.rowCount) {
          await revokeReader(t.app, owner, a, issued.id)
          await t.admin.query('COMMIT')
          await assert.rejects(pending, { code: 'unauthorized' })
          return
        }
        await wait(25)
      }
      assert.fail('Expected a blocked dashboard period')
    } finally {
      await t.admin.query('ROLLBACK')
    }
  })
})
