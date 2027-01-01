import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import type { AgentArea } from '@crawlfoundry/contracts/agent/common'
import { digest } from '@crawlfoundry/core'
import { bind, listScopes, StorageError, type Principal } from '@crawlfoundry/database'
import { agentServer, origin, without, type Channel, type Program } from '../agent.ts'
import { moduleCommand } from '../../packages/core/src/modules.ts'
import { setup } from '../setup.ts'
import { connectSearch } from './index-fixture.ts'
import { readAt, search, storeReport, windows } from './measured-fixture.ts'

// Other areas read queries from Search Console too. Its own right decides, also in SQL.
for (const channel of ['api', 'mcp'] satisfies Channel[])
  await test(`queries from Search Console in another area as ${channel}`, async () => {
    await using t = await setup()
    await using server = await agentServer(t)
    const { a, b, org, owner } = t.fixture
    const source = await connectSearch(t, a, owner.subject)
    await storeReport(t, source, search)
    const set = randomUUID()
    const { current, previous } = windows
    await t.admin.query(
      `INSERT INTO data.search_row_set(id,workspace_id,organization_id,source_id,span,period_from,period_to,previous_from,previous_to,fetched_at,state,query_count)
       VALUES($1,$2,$3,$4,30,$5,$6,$7,$8,$9,'active',1)`,
      [set, a, org, source, current.from, current.to, previous.from, previous.to, readAt],
    )
    await t.admin.query(
      `INSERT INTO data.search_row(run_id,workspace_id,dimension,key,clicks,impressions,position)
       VALUES($1,$2,'query','hecke im herbst',4,900,12)`,
      [set, a],
    )
    // A year without comparison rows must never borrow the preceding period's results.
    await t.admin.query(
      `INSERT INTO data.search_row_set(workspace_id,organization_id,source_id,span,period_from,period_to,fetched_at,state,compare)
       VALUES($1,$2,$3,30,$4,$5,$6,'active','year')`,
      [a, org, source, current.from, current.to, readAt + 1],
    )
    const stored = async (program: Program, area: AgentArea, site: string = a) => {
      const actor: Principal = {
        ...{ kind: channel, digest: digest(program.token), client: '' },
        ...{ resource: origin + program.address, area, right: 'read' },
      }
      const value = (query: ReturnType<typeof sql>) =>
        t.app.read(actor, async (tx) => {
          const [scope] = await listScopes(tx, a)
          assert.ok(scope)
          await bind(tx, scope, 'read')
          return (await tx.execute<{ value: unknown }>(query)).rows[0]?.value
        })
      const rows =
        value(sql`SELECT (data.list_search_rows(${site},NULL,NULL,NULL,'query',NULL,'all','all',
        NULL,NULL,'impressions','desc',1,10)->>'total')::int AS value`).catch((error: unknown) => {
          assert.ok(error instanceof StorageError)
          return error.code
        })
      const status = value(sql`SELECT data.source_status(${site},'googleSearch')->>'provider' AS value`)
      return [await rows, await status]
    }
    const starts = async (program: Program, site: string, market: Record<string, string> = {}) => {
      const { status, body } =
        channel === 'mcp'
          ? await server.call(program, 'research_ideas', { site, view: 'starts', ...market })
          : await server.rest(
              program,
              'GET',
              `/api/v1/sites/${site}/research/starts?${new URLSearchParams(market)}`,
            )
      const { items = [] } = (body.data ?? {}) as { items?: { phrase: string }[] }
      const missing = (body.missing ?? []) as { reason: string }[]
      return [status, items.map(({ phrase }) => phrase), missing.map(({ reason }) => reason)]
    }

    const full = await server.connect(channel)
    const actor: Principal = {
      kind: channel,
      digest: digest(full.token),
      client: '',
      resource: origin + full.address,
      area: 'search_console',
      right: 'read',
    }
    await t.app.read(actor, async (tx) => {
      const [scope] = await listScopes(tx, a)
      assert.ok(scope)
      await bind(tx, scope, 'read')
      for (const [compare, total] of [
        ['previous', 1],
        ['year', 0],
      ] as const) {
        const result = await tx.execute(sql`SELECT data.list_search_rows(${a},NULL,NULL,30,'query',
          NULL,'all','all',NULL,NULL,'impressions','desc',1,10,${compare}) AS page`)
        assert.partialDeepStrictEqual(result.rows[0]?.page, {
          total,
          hasComparison: compare === 'previous',
          ...(compare === 'year' && { availableFrom: previous.from }),
        })
      }
    })
    for (const area of ['research', 'search_console'] as const)
      assert.deepEqual(await stored(full, area), [1, 'gsc'], area)
    assert.deepEqual(await starts(full, a), [200, ['hecke im herbst'], []])
    // Place 12 and not tracked in this market. Half a market is refused.
    const german = { market: 'DE', language: 'de' }
    assert.deepEqual(await starts(full, a, german), [200, ['hecke im herbst'], []])
    assert.equal((await starts(full, a, { market: 'DE' }))[0], 400)

    // Without the right to read Search Console the area research alone opens nothing.
    const blind = await server.connect(channel, { rights: without('search_console', 'read') })
    assert.deepEqual(await stored(blind, 'research'), ['forbidden', null])
    assert.deepEqual(await starts(blind, a), [200, [], ['no_right']])

    // A website the connection does not name.
    assert.deepEqual(await stored(full, 'research', b), ['forbidden', null])
    assert.deepEqual(await starts(full, b), [404, [], []])
  })

await test('rolling search sync replaces only its own comparison and keeps the old reader', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  const source = await connectSearch(t, a, owner.subject)
  await storeReport(t, source, search)
  const sync = (end: string, year: boolean) =>
    moduleCommand('googleSearch', t.app, owner, a, async (tx) => {
      const result = await tx.execute(sql`WITH dates AS (
          SELECT ${end}::date AS last, ${end}::date-29 AS first
        ), request AS MATERIALIZED (
          SELECT data.begin_search_row_sync(${a},${source},30,first,last,
            CASE WHEN ${year} THEN (first-interval '1 year')::date ELSE first-30 END,
            CASE WHEN ${year} THEN (first-interval '1 year')::date+29 ELSE first-1 END) AS v FROM dates
        ) SELECT data.commit_search_row_sync(${a},(v->>'runId')::uuid,(v->>'lease')::uuid,
            v->>'stamp','[]','[]',true) AS receipt FROM request`)
      assert.partialDeepStrictEqual(result.rows[0]?.receipt, { ok: true })
      const old = await tx.execute(sql`SELECT data.list_search_rows(${a},NULL,NULL,30,'query',
        NULL,'all','all',NULL,NULL,'impressions','desc',1,10) AS page`)
      assert.partialDeepStrictEqual(old.rows[0]?.page, {
        period: { to: year ? '2026-03-30' : end },
      })
    })
  await sync('2026-03-30', false)
  await sync('2026-03-31', true)
  await sync('2026-04-01', false)
  const result = await t.admin.query(
    'SELECT compare,period_to::text FROM data.search_row_set WHERE workspace_id=$1 ORDER BY compare',
    [a],
  )
  assert.deepEqual(result.rows, [
    { compare: 'previous', period_to: '2026-04-01' },
    { compare: 'year', period_to: '2026-03-31' },
  ])
})
