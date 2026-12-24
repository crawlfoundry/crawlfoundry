// An installation in use gets the alert and backlink schedule changes (automation_alerts.sql,
// backlink_schedules.sql). Its many finished runs with falling scores stay silent and its plans
// keep running. The next new event reports once.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { policy } from '@crawlfoundry/core'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { openDatabase } from '@crawlfoundry/database'
import { migrate } from '@crawlfoundry/database/migrate'
import { beforeMigration } from './before-migration.ts'

const day = 86_400_000

await test('an update of a database in use reports none of its earlier runs', async () => {
  await using resources = new AsyncDisposableStack()
  const { db, f, epoch, urls, upgrade } = await beforeMigration(resources, 'automation_alerts.sql')
  const now = Date.now()
  const plans = 60
  const runs = 700
  await db.query(
    `INSERT INTO jobs.automation_schedule(workspace_id,organization_id,customer_id,epoch,created_by,access_stamp,
       modules_stamp,tool_kind,name,scope,rhythm,next_run_at,estimated_run_cents,cap_per_run_cents,
       cap_per_month_cents,created_at,updated_at)
     SELECT $1,$2,$3,$4,$5,'stamp','modules',tool,tool||' '||n,
       CASE tool WHEN 'audit' THEN '{"kind":"audit","mode":"sample","pageLimit":25}'::jsonb
         ELSE '{"kind":"tracking","filter":"all","depth":100,"fresh":true}'::jsonb END,
       '{"frequency":"weekly","weekdays":[1],"timeOfDay":"07:00","timezone":"Europe/Berlin","startDate":"2026-01-05"}',
       $6::bigint+30*86400000::bigint,5,50,500,$6::bigint-900*86400000::bigint,$6
     FROM generate_series(1,$7::integer) n, LATERAL (SELECT CASE n%2 WHEN 0 THEN 'audit' ELSE 'tracking' END tool) t`,
    [f.a, f.org, f.customerA, epoch, f.owner.subject, now, plans],
  )
  await db.query(
    `INSERT INTO app.automation_rule(schedule_id,workspace_id,event,threshold,channels,recipients,created_at,updated_at)
     SELECT s.id,s.workspace_id,r.event,r.threshold,ARRAY['in_app','email'],ARRAY[s.created_by],s.created_at,s.created_at
     FROM jobs.automation_schedule s CROSS JOIN LATERAL (VALUES ('finished',NULL::jsonb),('failed',NULL),('budget_low',NULL),
       ('threshold_reached',CASE s.tool_kind WHEN 'audit' THEN '{"metric":"score_drop","value":1}'::jsonb
         ELSE '{"metric":"rank_drop","value":1}'::jsonb END)) r(event,threshold)`,
  )
  await db.query(
    `INSERT INTO jobs.automation_run(schedule_id,slot_at,workspace_id,organization_id,status,cost_cents,reason,
       summary,created_at,finished_at)
     SELECT s.id,$1::bigint-n*86400000::bigint,s.workspace_id,s.organization_id,
       CASE n%9 WHEN 0 THEN 'failed' WHEN 1 THEN 'blocked_budget' ELSE 'completed' END,5,
       CASE n%9 WHEN 0 THEN 'start_error' WHEN 1 THEN 'month_cap_exceeded' END,
       jsonb_build_object('score',n%100),$1::bigint-n*86400000::bigint,$1::bigint-n*86400000::bigint+60000
     FROM jobs.automation_schedule s CROSS JOIN generate_series(1,$2::integer) n`,
    [now, runs],
  )
  await db.query('COMMIT')
  await db.query('ANALYZE jobs.automation_run')
  const count = async (query: string) =>
    (await db.query<{ n: number }>(`SELECT count(*)::integer n FROM ${query}`)).rows[0]!.n
  assert.equal(await count('jobs.automation_run'), plans * runs)

  await upgrade('all')
  // A repeated start of the updated release changes nothing more.
  await migrate(urls.migrate, epoch, policy)

  assert.equal(await count('jobs.automation_run'), plans * runs)
  assert.equal(
    await count("jobs.automation_run WHERE alert_state='pending' OR market_order_id IS NOT NULL"),
    0,
  )
  assert.equal(await count("jobs.automation_schedule WHERE state='active'"), plans)
  const worker = await openDatabase({ url: urls.worker, role: 'worker', epoch, policy })
  resources.defer(() => worker.close())
  for (let i = 0; i < 3; i++) {
    await runAutomationPlannerTick(worker)
    await reconcileAutomationCompletions(worker)
  }
  assert.equal(await count('app.automation_notification'), 0)

  // The next failed start of an old plan is new and reports once.
  const at = now + day
  await db.query('BEGIN')
  await db.query(
    `INSERT INTO jobs.automation_run(schedule_id,slot_at,workspace_id,organization_id,status,cost_cents,reason,
       created_at,finished_at,alert_state)
     SELECT id,$1,workspace_id,organization_id,'failed',0,'start_error',$1,$1,'pending'
     FROM jobs.automation_schedule WHERE tool_kind='audit' ORDER BY id LIMIT 1`,
    [at],
  )
  await db.query('COMMIT')
  for (let i = 0; i < 3; i++) await reconcileAutomationCompletions(worker)
  assert.equal(await count("app.automation_notification WHERE event='failed'"), 1)
  assert.equal(await count('app.automation_notification'), 1)
})
