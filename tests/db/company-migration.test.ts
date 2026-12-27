import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setup } from '../setup.ts'

// company_profile.sql and evidence_audit_host.sql on their own, without the
// code that uses them.
await test('company proposals stay behind their functions and block a site transfer', async () => {
  await using t = await setup()
  const { a, org, owner } = t.fixture
  const table = await t.admin.query(
    `SELECT relrowsecurity AND relforcerowsecurity AS secured,
      (SELECT count(*)::integer FROM (VALUES('cf_app'),('cf_worker')) r(name)
        WHERE has_table_privilege(name,c.oid,'SELECT,INSERT,UPDATE,DELETE')) AS readers
     FROM pg_class c WHERE oid='data.company_proposal'::regclass`,
  )
  assert.deepEqual(table.rows, [{ secured: true, readers: 0 }])
  const { rows } = await t.admin.query(
    `SELECT p.proname AS name,has_function_privilege('cf_app',p.oid,'EXECUTE') AS app,
      has_function_privilege('cf_worker',p.oid,'EXECUTE') AS worker
     FROM pg_proc p WHERE p.pronamespace='data'::regnamespace AND p.proname ~ 'company|run_site_pages' ORDER BY 1`,
  )
  const inner = { app: false, worker: false }
  const person = { app: true, worker: false }
  const run = { app: false, worker: true }
  assert.deepEqual(rows, [
    { name: 'begin_company_analysis', ...person },
    { name: 'company_available', ...inner },
    { name: 'company_card', ...inner },
    { name: 'company_notes', ...inner },
    { name: 'company_overview', ...person },
    { name: 'company_ready', ...inner },
    { name: 'company_stamp', ...inner },
    { name: 'company_state', ...inner },
    { name: 'decide_company', ...person },
    { name: 'propose_company', ...run },
    { name: 'proposer_company', ...person },
    { name: 'run_company', ...run },
    { name: 'run_company_note', ...run },
    { name: 'run_company_notes', ...run },
    { name: 'run_site_pages', ...run },
    { name: 'suggest_company', ...person },
    { name: 'task_company', ...person },
  ])

  const blocks = async () =>
    (
      await t.admin.query<{ blocks: string[] }>(
        'SELECT app.transfer_blocks(s,$2,$3) AS blocks FROM app.workspace s WHERE id=$1',
        [a, org, owner.subject],
      )
    ).rows[0]!.blocks
  assert.ok(!(await blocks()).includes('documents'))
  await t.admin.query('BEGIN')
  // Only the proposal matters here, so it needs no real run. Rolled back below.
  await t.admin.query(
    'ALTER TABLE data.company_proposal DROP CONSTRAINT company_proposal_run_id_agent_run_id_fk',
  )
  await t.admin.query(
    `INSERT INTO data.company_proposal(id,workspace_id,run_id,body,state,created_at) VALUES($1,$2,$3,'{}','open',1)`,
    [randomUUID(), a, randomUUID()],
  )
  assert.ok((await blocks()).includes('documents'))
  await assert.rejects(
    t.admin.query(
      `INSERT INTO data.company_proposal(id,workspace_id,run_id,body,state,created_at) VALUES($1,$2,$3,'{}','open',2)`,
      [randomUUID(), a, randomUUID()],
    ),
    { constraint: 'one_open_company_proposal' },
  )
  await t.admin.query('ROLLBACK')
})
