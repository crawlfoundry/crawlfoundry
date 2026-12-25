// An installation in use gets the Google index watch and its alerts (index_monitor.sql,
// index_alerts.sql). Schedules, rules, runs and messages stay as they are, a finished run that was
// not reported yet is reported once, and every tool keeps its rules.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { policy } from '@crawlfoundry/core'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { openDatabase } from '@crawlfoundry/database'
import { migrate } from '@crawlfoundry/database/migrate'
import { beforeMigration } from './before-migration.ts'

const day = 86_400_000
// The tools of the predecessor with a scope it stores. AI visibility has its own rules and tests.
const scopes = {
  audit: { kind: 'audit', mode: 'sample', maxPages: 25 },
  tracking: { kind: 'tracking', filter: 'all', depth: 100, fresh: true },
  market: { kind: 'market' },
  links: { kind: 'links' },
  competitors: { kind: 'competitors' },
  reports: { kind: 'reports' },
}
const free = ['audit', 'reports']

await test('an update keeps every schedule and alert of a database in use', async () => {
  await using resources = new AsyncDisposableStack()
  const { db, f, epoch, urls, upgrade } = await beforeMigration(resources, 'index_monitor.sql')
  const now = Date.now()
  const tools = Object.keys(scopes)
  const insert = (tool: string, scope: object, capped = !free.includes(tool)) =>
    db.query<{ id: string }>(
      `INSERT INTO jobs.automation_schedule(workspace_id,organization_id,customer_id,epoch,created_by,access_stamp,
         modules_stamp,tool_kind,name,scope,rhythm,next_run_at,estimated_run_cents,cap_per_run_cents,
         cap_per_month_cents,created_at,updated_at)
       VALUES($1,$2,$3,$4,$5,'stamp','modules',$6,$6,$7,
         '{"frequency":"weekly","weekdays":[1],"timeOfDay":"07:00","timezone":"Europe/Berlin","startDate":"2026-01-05"}',
         $8,0,$9,$10,$11,$11) RETURNING id`,
      [
        f.a,
        f.org,
        f.customerA,
        epoch,
        f.owner.subject,
        tool,
        JSON.stringify(scope),
        now + 30 * day,
        capped ? 50 : null,
        capped ? 500 : null,
        now - 90 * day,
      ],
    )
  for (const [tool, scope] of Object.entries(scopes)) await insert(tool, scope)
  await db.query("UPDATE jobs.automation_schedule SET state='paused' WHERE tool_kind='market'")
  await db.query(
    `INSERT INTO app.automation_rule(schedule_id,workspace_id,event,enabled,threshold,channels,recipients,bundling,
       created_at,updated_at)
     SELECT s.id,s.workspace_id,r.event,r.enabled,r.threshold,ARRAY['in_app','email'],ARRAY[s.created_by],'daily_08',
       s.created_at,s.created_at
     FROM jobs.automation_schedule s CROSS JOIN LATERAL (VALUES ('failed',true,NULL::jsonb),('finished',false,NULL),
       ('threshold_reached',true,CASE s.tool_kind WHEN 'audit' THEN '{"metric":"score_drop","value":3}'::jsonb
         WHEN 'tracking' THEN '{"metric":"rank_drop","value":5}' WHEN 'links' THEN '{"metric":"links_lost","value":1}' END))
       r(event,enabled,threshold)`,
  )
  // Two reported runs of every schedule and one failure whose message is still due.
  await db.query(
    `INSERT INTO jobs.automation_run(schedule_id,slot_at,workspace_id,organization_id,status,cost_cents,reason,
       summary,created_at,finished_at,alert_state)
     SELECT s.id,$1::bigint-n*86400000::bigint,s.workspace_id,s.organization_id,
       CASE n WHEN 1 THEN 'failed' ELSE 'completed' END,0,CASE n WHEN 1 THEN 'start_error' END,
       jsonb_build_object('score',50+n),$1::bigint-n*86400000::bigint,$1::bigint-n*86400000::bigint+60000,
       CASE WHEN n=1 AND s.tool_kind='audit' THEN 'pending' ELSE 'done' END
     FROM jobs.automation_schedule s CROSS JOIN generate_series(1,3) n`,
    [now],
  )
  await db.query(
    `INSERT INTO app.automation_notification(workspace_id,organization_id,schedule_id,rule_id,recipient_user_id,event,
       title,message,detail,read_at,created_at)
     SELECT s.workspace_id,s.organization_id,s.id,r.id,s.created_by,r.event,'Früher','Schon gemeldet',
       jsonb_build_object('metric','links_lost'),CASE s.tool_kind WHEN 'links' THEN $1::bigint END,$1::bigint
     FROM jobs.automation_schedule s JOIN app.automation_rule r ON r.schedule_id=s.id AND r.event='threshold_reached'`,
    [now - 2 * day],
  )
  await db.query('COMMIT')

  type Row = { id: string; row: Record<string, unknown> }
  const tables = [
    'jobs.automation_schedule',
    'app.automation_rule',
    'jobs.automation_run',
    'app.automation_notification',
  ]
  const stored = async () => {
    const result: Record<string, Row[]> = {}
    for (const table of tables)
      result[table] = (
        await db.query<Row>(`SELECT id,to_jsonb(x) AS row FROM ${table} x ORDER BY id`)
      ).rows
    return result
  }
  const before = await stored()
  assert.deepEqual(
    tables.map((table) => before[table]!.length),
    [tools.length, tools.length * 3, tools.length * 3, tools.length],
  )

  await upgrade('all')
  // A repeated start of the updated release changes nothing more.
  await migrate(urls.migrate, epoch, policy)
  // A later step may add columns. What was stored keeps every value.
  const after = await stored()
  for (const table of tables) {
    assert.equal(after[table]!.length, before[table]!.length, table)
    assert.partialDeepStrictEqual(after[table], before[table], table)
  }

  const count = async (query: string, values: unknown[] = []) =>
    (await db.query<{ n: number }>(`SELECT count(*)::integer n FROM ${query}`, values)).rows[0]!.n
  const worker = await openDatabase({ url: urls.worker, role: 'worker', epoch, policy })
  resources.defer(() => worker.close())
  for (let i = 0; i < 3; i++) {
    await runAutomationPlannerTick(worker)
    await reconcileAutomationCompletions(worker)
  }
  // Nothing was due, so no run started. Only the open failure is reported, once.
  assert.equal(await count('jobs.automation_run'), tools.length * 3)
  assert.equal(await count("jobs.automation_run WHERE alert_state='pending'"), 0)
  assert.equal(await count('app.automation_notification WHERE title<>$1', ['Früher']), 1)
  assert.equal(
    await count("app.automation_notification WHERE title<>$1 AND event='failed'", ['Früher']),
    1,
  )
  assert.equal(await count('app.automation_notification WHERE title=$1', ['Früher']), tools.length)

  // The widened list still refuses unknown tools, and paid tools still need their limits.
  await assert.rejects(insert('unknown', { kind: 'unknown' }), /tool_kind_check/)
  await assert.rejects(insert('tracking', { ...scopes.tracking, depth: 7 }), /automation_schedule_scope/)
  await assert.rejects(insert('links', scopes.links, false), /automation_schedule_paid_caps/)
  // The new tool is free and exists once per website.
  await insert('index', { kind: 'index' }, false)
  await assert.rejects(insert('index', { kind: 'index' }, false), /automation_schedule_index/)
})
