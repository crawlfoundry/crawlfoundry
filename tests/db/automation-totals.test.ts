import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { UnifiedScheduleRow } from '@crawlfoundry/contracts/automation'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { automationService, storeDocument, visibilityService } from '@crawlfoundry/core'
import { monthWindowMs } from '@crawlfoundry/core/automation-schedule'
import { bind, listScopes } from '@crawlfoundry/database'
import { sql } from 'drizzle-orm'
import { setup } from '../setup.ts'

// Keep the SQL order and every row. Plans tied on all three keys may change places.
const comparable = (items: UnifiedScheduleRow[]) => ({
  order: items.map(({ isLegacy, nextRunAt, name }) => [isLegacy, nextRunAt, name]),
  plans: items.toSorted((x, y) => x.id.localeCompare(y.id)),
})

await test('unified schedule costs use the admitted run once in the requested month', async (suite) => {
  await using t = await setup()
  const { a, b, c, owner, reader, other, org, customerA } = t.fixture
  const { startMs: start, endMs: end } = monthWindowMs(Date.now(), 'Europe/Berlin')
  const boundary = await t.admin.query<{ next_month: string }>(
    "SELECT billing.month_end($1,'Europe/Berlin') AS next_month",
    [start],
  )
  assert.equal(end, Number(boundary.rows[0]?.next_month))
  const visibility = visibilityService(t.app, undefined, () => assert.fail('supplier lookup'))
  const service = automationService(t.app, undefined, visibility.schedulePrices)
  const rows = async () => (await service.listWorkspaceSchedules(reader, a)).items
  const totals = async (id: string) => {
    const row = (await rows()).find((r) => r.id === id || r.scopeSummary === id)
    assert.ok(row)
    assert.equal(row.capPerMonthCents, null)
    return [row.estimatedRunCents, row.monthSpentCents]
  }

  await suite.test('area uses approved FX, an open hold and only a validated late invoice', async () => {
    const id = randomUUID()
    await t.admin.query(
      `INSERT INTO jobs.area_schedule(id,workspace_id,organization_id,customer_id,epoch,actor,
         access_stamp,modules_stamp,config,points_count,units_per_run,cadence,maximum_runs,admitted,
         created_at,updated_at,state,channel,simulated,cap_per_run_cents,cap_total_cents,
         quoted_per_run_cents,quoted_external_usd,approval_hash,approved_rates)
       VALUES ($1,$2,$3,$4,$5,$6,'access','modules',
         '{"location":"Berlin","engine":"google","market":"DE","language":"de","center":{"lat":52,"lon":13},
           "radiusM":1000,"grid":"3x3","keywords":["rosen"],"devices":["desktop"],"depth":10}',
         9,9,'daily',10,4,1,1,'paused','selfhost',false,10,100,0,'0.09',repeat('a',64),
         '{"channel":"selfhost","eurPerUsd":"0.9"}')`,
      [id, a, org, customerA, t.epoch, owner.subject],
    )
    await t.admin.query(
      `INSERT INTO jobs.area_run(schedule_id,workspace_id,organization_id,customer_id,epoch,
         approval_hash,slot_at,accepted_at,maximum_cents,cost_cents,usd,state,next_check)
       SELECT s.id,x.site,s.organization_id,s.customer_id,s.epoch,s.approval_hash,x.at-1000,x.at,
         9,x.cost,0.06,x.state,1
       FROM jobs.area_schedule s CROSS JOIN (VALUES
         ($2::uuid,$3::bigint-1,6,'ready'),($2,$3,6,'partial'),($2,$4::bigint-1,NULL,'running'),
         ($2,$4,6,'ready'),($5::uuid,$3::bigint+1,6,'ready')) x(site,at,cost,state)
       WHERE s.id=$1`,
      [id, a, start, end, b],
    )
    assert.deepEqual(await totals(id), [9, 15])
    await t.admin.query(
      `WITH batch AS (
         INSERT INTO jobs.area_batch(run_id,first_unit,sent_at,tags,cost_usd,tickets,confirmed_usd)
         SELECT id,0,accepted_at,'["one","two"]',0.06,
           jsonb_build_array(jsonb_build_object('taskId',gen_random_uuid(),'tag','one','costUsd','0.01'),
             jsonb_build_object('taskId',gen_random_uuid(),'tag','two','costUsd','0.05')), '["0.01",null]'
         FROM jobs.area_run WHERE schedule_id=$1 AND state='partial'
         RETURNING run_id,tickets
       ) INSERT INTO jobs.area_adjustment(run_id,first_unit,task_id,cost_usd,checked_at)
         SELECT run_id,0,(tickets#>>'{1,taskId}')::uuid,0.01,1 FROM batch`,
      [id],
    )
    assert.deepEqual(await totals(id), [9, 11])
    assert.deepEqual(
      (
        await t.admin.query(
          "SELECT cost_cents FROM jobs.area_run WHERE schedule_id=$1 AND state='partial'",
          [id],
        )
      ).rows,
      [{ cost_cents: 6 }],
    )
  })

  await suite.test(
    'market uses the direct receipt after revocation and holds unsolved orders',
    async () => {
      const id = randomUUID()
      await t.admin.query(
        `INSERT INTO jobs.market_series(id,workspace_id,organization_id,customer_id,epoch,actor,
         access_stamp,modules_stamp,session_hash,profile,plan,cadence,slots,created_at,expires_at,state)
       VALUES ($1,$2,$3,$4,$5,$6,'access','modules',repeat('a',64),'test',
         '{"key":"domain","refresh":true,"selection":{"kind":"domainSnapshot"},"maximumCents":13,
           "simulated":false,"pricing":{"eurPerUsd":"1","externalUsd":"0.13"}}',
         'weekly',ARRAY[1,2,3,4,5,6],1,2,'paused')`,
        [id, a, org, customerA, t.epoch, owner.subject],
      )
      await t.admin.query(
        `WITH evidence AS (
         SELECT gen_random_uuid() AS ref,s.*,x.*
         FROM jobs.market_series s CROSS JOIN (VALUES
           (1,$2::bigint-1,'failed'),(2,$2,'failed'),(3,$3::bigint-1,'unresolved'),
           (4,$3,'failed'),(5,NULL,'quoted'),(6,$2::bigint+1,'failed')) x(slot,admission,phase)
         WHERE s.id=$1
       ) INSERT INTO jobs.market_order(id,workspace_id,organization_id,customer_id,epoch,actor,
         session_hash,access_stamp,modules_stamp,scope_key,purchase_key,plan,kind,state,price,price_version,
         created_at,expires_at,series_id,scheduled_at,accepted_at,sent_at,settled_at,charged,receipt)
       SELECT ref,workspace_id,organization_id,CASE WHEN slot=6 THEN gen_random_uuid() ELSE customer_id END,
         epoch,actor,session_hash,access_stamp,modules_stamp,repeat('b',64),repeat('c',64),plan,
         'domainSnapshot',phase,13,1,1,2,id,slot,admission,admission,admission,
         CASE WHEN phase<>'quoted' THEN 0 END,
         CASE WHEN phase='failed' THEN jsonb_build_object('id',ref,'taskId',gen_random_uuid(),
           'chargedCents',4,'externalUsd','0.04') END
       FROM evidence`,
        [id, start, end],
      )
      assert.deepEqual(await totals(id), [13, 17])
    },
  )

  await suite.test(
    'one prompt keeps operator, wallet and free plans separate, even after reconfiguration',
    async () => {
      const prompt = await storeDocument(t.app, owner, a, {
        id: DocumentId.parse(randomUUID()),
        version: null,
        maximumCents: 0,
        title: 'Rosen',
        body: {
          kind: 'prompt',
          text: 'Wer verkauft Rosen?',
          brand: 'GartenHaus',
          market: 'DE',
          language: 'de',
          tracked: true,
        },
      })
      visibility.configure({
        dataforseo: { login: 'test@example.com', password: 'fake-password', eurPerUsd: '2' },
      })
      const result = await visibility.change(
        owner,
        a,
        { action: 'status', prompt: prompt.id },
        new AbortController().signal,
      )
      const offer = result?.offers.find((o) => o.provider === 'google_ai_overview')
      assert.ok(offer && offer.maximumCents === 0 && offer.externalMaximumCents === 2)
      await t.admin.query(
        "SELECT set_config('cf.epoch',epoch::text,false),set_config('cf.policy',policy,false) FROM app.installation",
      )
      await t.admin.query(
        `INSERT INTO data.visibility_plan(workspace_id,prompt,actor,authority,provider,model,profile,maximum_cents,price_version,interval_days,remaining,next_at)
       SELECT $1,$2,$3,data.visibility_authority($1,$2,$3),x.provider,x.model,x.profile,x.price,1,1,5,$6
       FROM (VALUES ('google_ai_overview',$4,$5,0),('openai','wallet',repeat('c',64),7),
         ('local','local',repeat('d',64),0)) x(provider,model,profile,price)`,
        [a, prompt.id, owner.subject, offer.model, offer.profile, end],
      )
      assert.deepEqual(await totals(offer.model), [2, 0])
      assert.deepEqual(await totals('wallet'), [7, 0])
      assert.deepEqual(await totals('local'), [0, 0])
      const plans = (await rows()).filter((r) => r.source === 'legacy_visibility_plan')
      assert.equal(new Set(plans.map((p) => p.id)).size, 3)
      assert.ok(!JSON.stringify(plans).includes(offer.profile))
      // Same model, different price profile. A legacy plan with no reservation
      // cannot borrow its replacement's price.
      visibility.configure({
        dataforseo: { login: 'test@example.com', password: 'fake-password', eurPerUsd: '1' },
      })
      assert.deepEqual(await totals(offer.model), [0, 0])
      await t.admin.query(
        `WITH admitted AS (
         INSERT INTO data.visibility_run(workspace_id,prompt,actor,authority,provider,model,profile,maximum_cents,
           plan,request,started_at,sent_at,finished_at,charged_cents)
         SELECT v.workspace_id,v.prompt,v.actor,v.authority,v.provider,v.model,v.profile,v.maximum_cents,
           CASE x.phase WHEN 'old' THEN gen_random_uuid() WHEN 'manual' THEN NULL ELSE v.version END,
           CASE WHEN x.phase='manual' THEN gen_random_uuid() END,x.at,x.at,
           CASE WHEN x.phase<>'open' THEN x.at END,
           CASE WHEN x.phase<>'open' THEN least(v.maximum_cents,3) END
         FROM data.visibility_plan v CROSS JOIN (VALUES
           ($2::bigint,'settled'),($2::bigint+1,'open'),($2::bigint+2,'manual'),($2::bigint+3,'old'),
           ($2::bigint-1,'prior'),($3::bigint,'next')) x(at,phase)
         WHERE v.prompt=$1 AND v.provider<>'local' RETURNING *
       ) INSERT INTO app.provider_usage(id,kind,maximum_cents,cost_cents,created_at,settled_at)
         SELECT id,'dataforseo',2,CASE WHEN finished_at IS NOT NULL THEN 1 END,started_at,finished_at
         FROM admitted WHERE provider='google_ai_overview'`,
        [prompt.id, start, end],
      )
      visibility.configure({})
      assert.deepEqual(visibility.schedulePrices(), {})
      assert.deepEqual(await totals(offer.model), [2, 3])
      assert.deepEqual(await totals('wallet'), [7, 10])
      assert.deepEqual(await totals('local'), [0, 0])
      const listed = (await service.listOrganizationSchedules(reader, org)).items
      assert.deepEqual(comparable(listed), comparable(await rows()))
    },
  )

  await suite.test('both entry points require the bound workspace', async () => {
    await assert.rejects(service.listWorkspaceSchedules(other, a), { code: 'not_found' })
    const expected = await rows()
    await t.app.read(reader, async (tx) => {
      const [scope] = await listScopes(tx, a)
      assert.ok(scope)
      await bind(tx, scope, 'read')
      const result = await tx.execute<{ items: UnifiedScheduleRow[] }>(
        sql`SELECT jobs.unified_schedules(${a},${start},${end}) AS items`,
      )
      const items = result.rows[0]?.items
      assert.ok(items)
      assert.deepEqual(comparable(items), comparable(expected))
    })
    for (const extra of [sql``, sql`, '{}'::jsonb`]) {
      await assert.rejects(
        t.app.read(reader, async (tx) => {
          const [scope] = await listScopes(tx, a)
          assert.ok(scope)
          await bind(tx, scope, 'read')
          await tx.execute(sql`SELECT jobs.unified_schedules(${c},${start},${end}${extra})`)
        }),
        { code: 'forbidden' },
      )
    }
  })
})
