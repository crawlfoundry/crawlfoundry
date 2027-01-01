import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { automationService } from '@crawlfoundry/core'
import { setup } from '../setup.ts'

await test('automation admissions and inventory expose only their original entry points', async (t) => {
  await using system = await setup({ price: 100 })
  const { admin, urls, fixture, app } = system
  await t.test(
    'active SQL bodies including generated definitions stay within 10,000 characters',
    async () => {
      const large = await admin.query(`
      SELECT oid::regprocedure AS routine,length(prosrc) AS characters
      FROM pg_proc WHERE pronamespace::regnamespace::text IN ('app','billing','jobs','data')
        AND length(prosrc)>10000 ORDER BY 1
    `)
      assert.deepEqual(large.rows, [])
    },
  )
  await t.test('helpers are invoker-only and unreachable by the three service logins', async () => {
    const names = [
      'automation_decision',
      'reject_automation_run',
      'admit_automation_crawl',
      'admit_automation_audit',
      'admit_automation_tracking',
      'admit_automation_report',
      'inventory_facts',
      'inventory_page_rows',
      'audit_link_depths',
      'spending_visibility',
    ]
    const helpers = await admin.query<{ proname: string }>(
      `
      SELECT proname FROM pg_proc p WHERE pronamespace::regnamespace::text IN ('billing','jobs','data')
        AND proname=ANY($1) AND NOT prosecdef AND proowner='cf_migrate'::regrole
        AND NOT EXISTS (SELECT FROM unnest(ARRAY['cf_app','cf_worker','cf_auth']) login
          WHERE has_function_privilege(login,p.oid,'execute'))
      ORDER BY 1`,
      [names],
    )
    assert.deepEqual(
      helpers.rows.map((r) => r.proname),
      names.sort(),
    )
    for (const connectionString of [urls.app, urls.worker, urls.auth]) {
      const client = new Client({ connectionString })
      await client.connect()
      try {
        await assert.rejects(
          client.query("SELECT jobs.admit_automation_audit(NULL,NULL,0,0,'',false)"),
          { code: '42501' },
        )
        await assert.rejects(client.query("SELECT data.inventory_facts('{}')"), { code: '42501' })
      } finally {
        await client.end()
      }
    }
  })
  await t.test('inventory excludes private fields at every projected level', async () => {
    const facts = {
      titles: 1,
      title: 'Example',
      private: 'excluded',
      renderFailure: 'excluded',
      structured: {
        private: 'excluded',
        profiles: {
          version: 1,
          checked: 4,
          private: 'excluded',
          hints: { 'Product.name': 1, 'Private.field': 42 },
        },
      },
      technical: { canonical: 'internal', private: 'excluded' },
      content: { words: 25, private: 'excluded' },
    }
    const { rows } = await admin.query<{
      absent: unknown
      facts: {
        title: string
        structured: { profiles: { hints: Record<string, number> } }
        technical: { canonical: string }
        content: { words: number }
      }
    }>('SELECT data.inventory_facts($1) AS facts,data.inventory_facts(NULL) AS absent', [facts])
    const row = rows[0]
    assert.ok(row)
    assert.equal(row.absent, null)
    assert.equal(row.facts.title, 'Example')
    assert.deepEqual(row.facts.structured.profiles.hints, { 'Product.name': 1 })
    assert.equal(row.facts.technical.canonical, 'internal')
    assert.equal(row.facts.content.words, 25)
    assert.doesNotMatch(JSON.stringify(row), /excluded|Private\.field/)
  })
  await t.test(
    'a denied scheduled audit rolls back the operation and holds, then reserves exactly once',
    async () => {
      const { owner, a, org } = fixture
      const svc = automationService(app)
      const schedule = await svc.createSchedule(owner, a, {
        name: 'Budget test',
        toolKind: 'audit',
        scope: { kind: 'audit', mode: 'standard', maxPages: 25 },
        rhythm: {
          frequency: 'daily',
          timeOfDay: '08:00',
          timezone: 'Europe/Berlin',
          startDate: '2026-01-01',
        },
        rules: [],
      })
      const budget = randomUUID()
      await admin.query("INSERT INTO billing.budget VALUES ($1,'workspace',$2,'pages','lifetime',24)", [
        budget,
        a,
      ])
      const denied = await svc.runNow(owner, a, schedule.id)
      assert.equal(denied.status, 'blocked_quota')
      assert.equal(denied.reason, 'budget_counter_exceeded')
      const balances = async () =>
        (
          await admin.query<Record<string, number>>(
            `SELECT
      (SELECT count(*)::int FROM jobs.operation WHERE automation_schedule_id=$1) AS operations,
      (SELECT reserved FROM billing.wallet WHERE organization_id=$2) AS reserved,
      (SELECT coalesce(sum(amount),0)::int FROM billing.hold WHERE budget=$3) AS pages,
      (SELECT coalesce(sum(amount),0)::int FROM billing.journal WHERE workspace_id=$4 AND entry='reserve') AS journal`,
            [schedule.id, org, budget, a],
          )
        ).rows[0]
      assert.deepEqual(await balances(), { operations: 0, reserved: 0, pages: 0, journal: 0 })
      await admin.query('UPDATE billing.budget SET maximum=25 WHERE id=$1', [budget])
      const admitted = await svc.runNow(owner, a, schedule.id)
      assert.equal(admitted.status, 'started')
      await assert.rejects(svc.runNow(owner, a, schedule.id), { code: 'conflict' })
      assert.deepEqual(await balances(), { operations: 1, reserved: 100, pages: 25, journal: 100 })
    },
  )
})
