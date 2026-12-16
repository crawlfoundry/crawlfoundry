import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import {
  Detail,
  KeywordResults,
  Library,
  historyLimit,
  type KeywordRow,
} from '@crawlfoundry/contracts/keywords'
import type { KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import { changeModule, keyword, keywordOrderService, library } from '@crawlfoundry/core'
import type { Transport } from '@crawlfoundry/core/providers'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import { bind, listScopes } from '@crawlfoundry/database'
import { dailyRankings, rankSeries } from '../../apps/web/src/rank-trends-data.ts'
import { rankingRow } from '../../apps/web/src/ranking-data.ts'
import { expectProblem } from '../client.ts'
import { featureClient, ok } from '../features.ts'
import { orderFixture } from '../keyword-orders.ts'
import { rankings } from '../keyword-supplier.ts'

const day = 86_400_000

function serpValue(depth: number, hitRank: number, url: string) {
  return JSON.stringify({
    depth,
    results: Array.from({ length: depth }, (_, i) => ({
      organic: i + 1,
      absolute: i + 1,
      url: i + 1 === hitRank ? url : `https://other.example/${i + 1}`,
      title: null,
    })),
  })
}

function message({ id, workspaceId, organizationId }: KeywordQuote) {
  return { v: 1 as const, id, workspaceId, organizationId }
}

await test('long-term compact positions merge behind full SERPs with tenant and profile guards', async (suite) => {
  await using t = await orderFixture()
  const { add, db, offer, order, rates, site, user } = t
  const { a, b, owner, apiKey } = site.fixture
  const reader = await featureClient(site, 'reader')
  const stranger = await featureClient(site, 'other')
  const added = await add(['Rosen ueber 365', 'Dahlien Anbieter', 'Tulpen alt'], 'desktop')
  const [kwLong, kwProvider, kwOnlyCompact] = added
  assert.ok(kwLong && kwProvider && kwOnlyCompact)
  const now = Date.now() - 60_000

  await db.query(
    `INSERT INTO data.keyword_reading(
       workspace_id,keyword_id,kind,observed_at,source,value,depth,position,absolute,landing
     )
     SELECT $1,$2,'serp',$3::bigint + n * $4::bigint,'manual',$5::jsonb,20,
       CASE WHEN n = 2 THEN NULL ELSE 3 END,
       CASE WHEN n = 2 THEN NULL ELSE 3 END,
       CASE WHEN n = 2 THEN '' ELSE 'https://garten.example/rosen' END
     FROM generate_series(1, 370) n`,
    [a, kwLong.id, now - 371 * day, day, serpValue(20, 3, 'https://garten.example/rosen')],
  )
  const counts = await db.query<{ full: number; compact: number }>(
    `SELECT
       (SELECT count(*)::int FROM data.keyword_reading WHERE workspace_id=$1 AND keyword_id=$2 AND kind='serp') AS full,
       (SELECT count(*)::int FROM data.keyword_position WHERE workspace_id=$1 AND keyword_id=$2) AS compact`,
    [a, kwLong.id],
  )
  assert.deepEqual(counts.rows[0], { full: 365, compact: 5 })

  const worker = await t.worker()
  const runSerp = async (offsetMs: number, version: number, fresh = false) => {
    const q = await offer([{ id: kwProvider.id, version }], { kind: 'serp', depth: 10, fresh })
    assert.equal((await order(q)).status, 202)
    const mock = rankings(offsetMs)
    const simulate: Transport = (request) => mock.simulate(request)
    assert.equal(await processKeywordOrder(worker, message(q), { rates, simulate }), 'waiting')
    await db.query('UPDATE jobs.keyword_order SET next_check_at=1 WHERE id=$1', [q.id])
    assert.equal(await processKeywordOrder(worker, message(q), { rates, simulate }), 'completed')
    return q
  }
  const firstOrder = await runSerp(-3000, 0)
  const oldProviderAt = now - 450 * day
  await db.query(
    `INSERT INTO data.keyword_reading(
       workspace_id,keyword_id,kind,observed_at,source,order_id,value,depth,position,absolute,landing
     )
     SELECT workspace_id,keyword_id,kind,$3::bigint,source,order_id,
       jsonb_set(value, '{depth}', '20'),20,9,11,'https://garten.example/dahlien-alt'
     FROM data.keyword_reading
     WHERE workspace_id=$1 AND keyword_id=$2 AND kind='serp' AND order_id=$4`,
    [a, kwProvider.id, oldProviderAt, firstOrder.id],
  )
  await runSerp(0, 1, true)
  const providerCounts = await db.query<{ full: number; compact: number }>(
    `SELECT
       (SELECT count(*)::int FROM data.keyword_reading WHERE workspace_id=$1 AND keyword_id=$2 AND kind='serp') AS full,
       (SELECT count(*)::int FROM data.keyword_position WHERE workspace_id=$1 AND keyword_id=$2) AS compact`,
    [a, kwProvider.id],
  )
  assert.deepEqual(providerCounts.rows[0], { full: 2, compact: 1 })

  const oldManualAt = now - 460 * day
  const recentManualAt = now - day
  await db.query(
    `INSERT INTO data.keyword_reading(
       workspace_id,keyword_id,kind,observed_at,source,value,depth,position,absolute,landing
     ) VALUES
       ($1,$2,'serp',$3,'manual',$5::jsonb,20,6,7,'https://garten.example/tulpen-alt'),
       ($1,$2,'serp',$4,'manual',$6::jsonb,10,2,2,'https://garten.example/tulpen-neu')`,
    [
      a,
      kwOnlyCompact.id,
      oldManualAt,
      recentManualAt,
      serpValue(20, 6, 'https://garten.example/tulpen-alt'),
      serpValue(10, 2, 'https://garten.example/tulpen-neu'),
    ],
  )

  await suite.test(
    'detail appends compact rows seamlessly without full SERPs and preserves misses',
    async () => {
      const detail = Detail.parse(await ok(await reader.call('keywords/' + kwLong.id)))
      assert.equal(detail.history.length, 370)
      assert.equal(detail.historyMore, undefined)
      for (let i = 1; i < detail.history.length; i++) {
        const newer = detail.history[i - 1]
        const older = detail.history[i]
        assert.ok(newer && older && newer.observedAt > older.observedAt)
      }
      assert.ok(detail.history.slice(0, 365).every((point) => point.compact === undefined))
      assert.ok(detail.history.slice(365).every((point) => point.compact === true))
      assert.deepEqual(detail.history[368], {
        organic: null,
        observedAt: now - 369 * day,
        depth: 20,
        absolute: null,
        source: 'manual',
        url: null,
        compact: true,
      })

      const fullPoint = detail.history[0]
      const compactPoint = detail.history[365]
      assert.ok(fullPoint && compactPoint)
      const fullResults = KeywordResults.parse(
        await ok(
          await reader.call('keywords/results', {
            id: kwLong.id,
            version: kwLong.version,
            observedAt: fullPoint.observedAt,
            source: fullPoint.source,
            minimumDepth: 1,
          }),
        ),
      )
      assert.equal(fullResults.position.observedAt, fullPoint.observedAt)
      await expectProblem(
        await reader.call('keywords/results', {
          id: kwLong.id,
          version: kwLong.version,
          observedAt: compactPoint.observedAt,
          source: compactPoint.source,
          minimumDepth: 1,
        }),
        404,
      )
    },
  )

  await suite.test(
    'library search includes archived positions for daily trends and rankDepth filters',
    async () => {
      const filtered = Library.parse(
        await ok(
          await reader.call('keywords/search', {
            page: 1,
            tracked: true,
            daily: true,
            since: now - 480 * day,
            rankDepth: 20,
            order: 'phrase',
            desc: false,
          }),
        ),
      )
      const compactItem = filtered.items.find((item) => item.id === kwOnlyCompact.id)
      const providerItem = filtered.items.find((item) => item.id === kwProvider.id)
      assert.ok(compactItem && providerItem)
      assert.deepEqual(compactItem.position, {
        organic: 6,
        observedAt: oldManualAt,
        depth: 20,
        absolute: 7,
        source: 'manual',
        url: 'https://garten.example/tulpen-alt',
        compact: true,
      })
      assert.deepEqual(compactItem.organicResults, [])
      assert.deepEqual(
        compactItem.rankDepths?.slice().sort((x, y) => x - y),
        [10, 20],
      )
      assert.equal(compactItem.dailyHistory?.length, 1)
      assert.equal(compactItem.dailyHistory?.[0]?.compact, true)

      assert.equal(providerItem.position?.compact, true)
      assert.equal(providerItem.position?.organic, 9)
      assert.equal(providerItem.position?.observedAt, oldProviderAt)
      assert.deepEqual(providerItem.organicResults, [])

      const trends = dailyRankings(
        [compactItem, providerItem].map((item) => rankingRow(item, '480', now + 5000, 20)),
      )
      const series = rankSeries(trends, 'rnMean')
      assert.equal(series[0]?.value, 6)
      assert.equal(series.at(-1)?.value, 9)
      assert.ok(series.slice(1, -1).every((point) => point.value === null))
    },
  )

  await suite.test('tenant, API key, module, RLS and supplier profile boundaries hold', async () => {
    await expectProblem(await stranger.call('keywords/' + kwLong.id), 404)
    await expectProblem(await reader.call('keywords/' + kwLong.id, undefined, b), 404)
    assert.equal(
      Library.parse(
        await ok(
          await user.call(
            'keywords/search',
            { page: 1, tracked: true, daily: true, since: now - 480 * day, order: 'volume', desc: true },
            b,
          ),
        ),
      ).items.length,
      0,
    )

    await assert.rejects(
      site.db.read(owner, async (tx) => {
        const [scope] = await listScopes(tx, a)
        assert.ok(scope)
        await bind(tx, scope, 'read')
        await tx.execute(sql`SELECT keyword_id FROM data.keyword_position`)
      }),
    )

    await site.db.read(apiKey.identity, async (tx) => {
      const [scope] = await listScopes(tx, a)
      assert.ok(scope)
      await bind(tx, scope, 'read')
      const rows = await tx.execute(sql`SELECT * FROM data.keyword_positions(${a}::uuid)`)
      assert.equal(rows.rows.length, 0)
    })
    await assert.rejects(keyword(site.db, apiKey.identity, a, kwProvider.id), { code: 'forbidden' })

    const toggle = (enabled: boolean, version: number) =>
      changeModule(site.db, owner, a, {
        level: 'organization',
        feature: 'keywords',
        enabled,
        version,
      })
    await toggle(false, 0)
    await assert.rejects(keyword(site.db, owner, a, kwLong.id))
    await site.db.read(owner, async (tx) => {
      const [scope] = await listScopes(tx, a)
      assert.ok(scope)
      await bind(tx, scope, 'read')
      const rows = await tx.execute(sql`SELECT * FROM data.keyword_positions(${a}::uuid)`)
      assert.equal(rows.rows.length, 0)
    })
    await toggle(true, 1)

    for (const alt of [
      keywordOrderService(site.db),
      keywordOrderService(site.db, { ...rates, channel: 'connect' }),
      keywordOrderService(site.db, { ...rates, accountId: randomUUID() }),
    ]) {
      const hiddenProvider = await keyword(alt.db, owner, a, kwProvider.id)
      assert.deepEqual(hiddenProvider.history, [])
      const visibleManual = await keyword(alt.db, owner, a, kwLong.id)
      assert.equal(visibleManual.history.length, 370)
      const rawSwitched: unknown = await library(alt.db, owner, a, {
        page: 1,
        tracked: true,
        daily: true,
        since: now - 480 * day,
        rankDepth: 20,
        order: 'phrase',
        desc: false,
      })
      const switchedLibrary: Library = Library.parse(rawSwitched)
      const providerRow: KeywordRow | undefined = switchedLibrary.items.find(
        (item) => item.id === kwProvider.id,
      )
      const manualRow: KeywordRow | undefined = switchedLibrary.items.find(
        (item) => item.id === kwOnlyCompact.id,
      )
      assert.equal(providerRow?.position, null)
      assert.equal(manualRow?.position?.organic, 6)
    }

    const expired = keywordOrderService(site.db, { ...rates, validUntil: Date.now() - 1 })
    const archivedProvider = await keyword(expired.db, owner, a, kwProvider.id)
    assert.ok(
      archivedProvider.history.some(
        (point) => point.observedAt === oldProviderAt && point.compact === true,
      ),
    )
  })

  await suite.test(
    'detail caps history at historyLimit and signals historyMore when truncated',
    async () => {
      await db.query(
        `INSERT INTO data.keyword_position(
         workspace_id,keyword_id,profile,observed_at,source,depth,position,absolute,landing,archived_at
       )
       SELECT $1,$2,'',$3::bigint - n * 60000,'manual',10,1 + (n % 10),1 + (n % 10),
         'https://garten.example/tulpen/' || n,$4::bigint
       FROM generate_series(1, 5005) n`,
        [a, kwOnlyCompact.id, now - 470 * day, now],
      )
      const detail = Detail.parse(await ok(await reader.call('keywords/' + kwOnlyCompact.id)))
      assert.equal(detail.history.length, historyLimit)
      assert.equal(detail.historyMore, true)
      assert.equal(detail.history[0]?.observedAt, recentManualAt)
      assert.equal(detail.history[0]?.compact, undefined)
      assert.equal(detail.history[1]?.observedAt, oldManualAt)
      assert.equal(detail.history[1]?.compact, true)
      assert.equal(detail.history[2]?.observedAt, now - 470 * day - 60000)
      assert.equal(detail.history.at(-1)?.compact, true)
    },
  )
})
