// Shared schedules on an installation that already holds schedules of every older kind.
// The release before automation_tools.sql stored rank campaigns, area schedules, market
// series, report schedules, public HTTPS schedules and visibility plans. The upgrade must
// move every live report schedule into jobs.automation_schedule exactly once, retire its
// old dispatch and leave the other five kinds and every guard as they were.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { migrate, validateHistory } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { disposablePostgres } from '../../tools/postgres.ts'

const ours = ['automation_tools.sql', 'automation_legacy.sql', 'automation_requested_by.sql']
const untouched = [
  'jobs.rank_campaign',
  'jobs.area_schedule',
  'jobs.market_series',
  'app.public_https_approval',
  'app.public_https_schedule',
  'data.visibility_plan',
]
const legacy = [...untouched, 'app.report_schedule']

await test('the shared schedule upgrade moves report schedules once and keeps the other schedules', async () => {
  await using pg = await disposablePostgres()
  const { epoch, urls } = await pg.create()
  await migrate(urls.migrate, epoch, policy, { baseline: true })
  const f = await seed(urls.migrate, epoch)
  const now = Date.now()
  const hex = (c: string) => c.repeat(64)
  const docs = { weekly: randomUUID(), monthly: randomUUID(), ended: randomUUID(), prompt: randomUUID() }
  const plans = { weekly: randomUUID(), monthly: randomUUID(), ended: randomUUID() }
  const weeklyNext = now + 3 * 86_400_000
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  const one = async <T>(query: string, values: unknown[] = []) =>
    (await db.query(query, values)).rows as T[]
  const before: Record<string, unknown[]> = {}
  try {
    const { pending } = await validateHistory(db)
    const cut = pending.findIndex(({ source }) =>
      source.includes('Scheduled reports join the shared schedule system'),
    )
    assert.ok(cut > 0)
    await db.query('BEGIN')
    for (const { id, source, digest } of pending.slice(0, cut)) {
      await db.query(source)
      await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [id, digest])
    }
    // Documents keep their numbering triggers. The schedule rows are written as earlier
    // releases stored them, so their write guards are switched off while they are written.
    for (const [kind, id, title] of [
      ['report', docs.weekly, 'Wochenbericht'],
      ['report', docs.monthly, 'Monatsbericht'],
      ['report', docs.ended, 'Alter Bericht'],
      ['note', docs.prompt, 'Prompt'],
    ] as const) {
      await db.query(
        `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
         VALUES ($1,$2,$3,$4,jsonb_build_object('kind',$3::text),repeat('b',64),$5,$5)`,
        [f.a, id, kind, title, now - 10_000],
      )
    }
    for (const table of legacy) await db.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
    const report = (
      id: string,
      doc: string,
      cadence: string,
      day: number,
      state: string,
      next: number | null,
    ) =>
      db.query(
        `INSERT INTO app.report_schedule(id,workspace_id,document_id,organization_id,customer_id,cadence,day,state,
           version,actor,authority,next_at,created_at,epoch)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,3,$9,$10,$11,$12,$13)`,
        [
          id,
          f.a,
          doc,
          f.org,
          f.customerA,
          cadence,
          day,
          state,
          f.owner.subject,
          hex('c'),
          next,
          now - 9000,
          epoch,
        ],
      )
    await report(plans.weekly, docs.weekly, 'weekly', 2, 'active', weeklyNext)
    await report(plans.monthly, docs.monthly, 'monthly', 15, 'paused', null)
    await report(plans.ended, docs.ended, 'weekly', 5, 'ended', null)
    await db.query(
      `INSERT INTO jobs.rank_campaign(id,workspace_id,organization_id,customer_id,epoch,actor,access_stamp,modules_stamp,
         title,plan,approval_hash,cadence,first_at,next_at,created_at,maximum_runs)
       VALUES ($1,$2,$3,$4,$5,$6,'stamp','modules','Rankings Mo',
         '{"quote":{"kind":"tracking","items":[],"maximumCents":120}}',$7,'weekly',$8,$8,$9,10)`,
      [randomUUID(), f.a, f.org, f.customerA, epoch, f.owner.subject, hex('d'), now + 5000, now - 8000],
    )
    await db.query(
      `INSERT INTO jobs.area_schedule(workspace_id,organization_id,customer_id,epoch,actor,access_stamp,modules_stamp,
         config,points_count,units_per_run,cadence,maximum_runs,created_at,updated_at)
       VALUES ($1,$2,$3,$4,$5,'stamp','modules',
         '{"location":"Berlin","engine":"google","market":"DE","language":"de","center":{"lat":52.5,"lon":13.4},
           "radiusM":1000,"grid":"3x3","keywords":["rosen"],"devices":["desktop"],"depth":10}',
         9,9,'weekly',4,$6,$6)`,
      [f.a, f.org, f.customerA, epoch, f.owner.subject, now - 7000],
    )
    await db.query(
      `INSERT INTO jobs.market_series(id,workspace_id,organization_id,customer_id,epoch,actor,access_stamp,modules_stamp,
         session_hash,profile,plan,cadence,slots,next_at,created_at,expires_at,state)
       VALUES ($1,$2,$3,$4,$5,$6,'stamp','modules',$7,'test',
         '{"key":"domain","refresh":true,"selection":{"kind":"domainSnapshot"}}','weekly',
         ARRAY[$8::bigint,$8::bigint+604800000],$8,$9::bigint,$9::bigint+2592000000,'active')`,
      [randomUUID(), f.a, f.org, f.customerA, epoch, f.owner.subject, hex('e'), now + 6000, now - 6000],
    )
    const approval = randomUUID()
    await db.query(
      `INSERT INTO app.public_https_approval(id,workspace_id,organization_id,customer_id,epoch,actor,version,origin,
         authority,approved_at,expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,1,'https://garten.example','stamp',$7::bigint,$7::bigint+60000)`,
      [approval, f.a, f.org, f.customerA, epoch, f.owner.subject, now - 5000],
    )
    await db.query(
      `INSERT INTO app.public_https_schedule(approval_id,request_id,created_at,first_at,page_limit,runs,zone)
       VALUES ($1,$2,$3::bigint,$3::bigint+1000,1,2,'UTC')`,
      [approval, randomUUID(), now - 5000],
    )
    await db.query(
      `INSERT INTO data.visibility_plan(workspace_id,prompt,actor,authority,profile,model,interval_days,remaining,next_at)
       VALUES ($1,$2,$3,repeat('f',64),repeat('f',64),'local-model',7,3,$4)`,
      [f.a, docs.prompt, f.owner.subject, now + 7000],
    )
    for (const table of legacy) await db.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
    for (const table of untouched)
      before[table] = (
        await db.query(`SELECT to_jsonb(x) AS row FROM ${table} x ORDER BY to_jsonb(x)::text`)
      ).rows
    await db.query('COMMIT')

    // The three changes of this step, as an update applies them to the stored data.
    const { pending: rest } = await validateHistory(db)
    const mine = rest.slice(0, ours.length)
    assert.equal(mine.length, ours.length)
    await db.query('BEGIN')
    for (const { id, source, digest } of mine) {
      await db.query(source)
      await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [id, digest])
    }
    await db.query('COMMIT')
  } catch (error) {
    await db.query('ROLLBACK').catch(() => undefined)
    await db.end()
    throw error
  }

  try {
    type Moved = {
      id: string
      tool_kind: string
      state: string
      next_run_at: string | null
      scope: { reportId: string }
      rhythm: {
        frequency: string
        weekdays?: number[]
        monthDay?: number
        timeOfDay: string
        timezone: string
      }
      created_by: string
      access_stamp: string
      cap_per_run_cents: number | null
    }
    const moved = async () =>
      one<Moved>(
        `SELECT id,tool_kind,state,next_run_at,scope,rhythm,created_by,access_stamp,cap_per_run_cents
         FROM jobs.automation_schedule ORDER BY name`,
      )
    const schedules = await moved()
    // The live weekly and the paused monthly schedule moved. The ended one stays history.
    assert.deepEqual(
      schedules.map((s) => [s.scope.reportId, s.state]),
      [
        [docs.monthly, 'paused'],
        [docs.weekly, 'active'],
      ],
    )
    const weekly = schedules.find((s) => s.scope.reportId === docs.weekly)
    const monthly = schedules.find((s) => s.scope.reportId === docs.monthly)
    assert.ok(weekly && monthly)
    assert.equal(Number(weekly.next_run_at), weeklyNext)
    assert.equal(monthly.next_run_at, null)
    assert.deepEqual(weekly.rhythm.weekdays, [2])
    assert.equal(monthly.rhythm.monthDay, 15)
    for (const s of schedules) {
      assert.equal(s.tool_kind, 'reports')
      assert.equal(s.rhythm.timeOfDay, '06:00')
      assert.equal(s.rhythm.timezone, 'UTC')
      assert.equal(s.created_by, f.owner.subject)
      assert.equal(s.access_stamp, hex('c'))
      // Editions are free. A report schedule has no ceilings.
      assert.equal(s.cap_per_run_cents, null)
    }
    const [ids] = await one<{ weekly: string; monthly: string }>(
      `SELECT md5('report_schedule:'||$1)::uuid AS weekly, md5('report_schedule:'||$2)::uuid AS monthly`,
      [plans.weekly, plans.monthly],
    )
    assert.equal(weekly.id, ids?.weekly)
    assert.equal(monthly.id, ids?.monthly)

    // The old rows keep their editions as series and leave the old dispatcher.
    const series = await one<{
      id: string
      state: string
      next_at: string | null
      automation_schedule_id: string | null
    }>('SELECT id,state,next_at,automation_schedule_id FROM app.report_schedule ORDER BY created_at,id')
    for (const row of series) {
      assert.equal(row.state, 'ended')
      assert.equal(row.next_at, null)
    }
    assert.equal(series.find((r) => r.id === plans.weekly)?.automation_schedule_id, weekly.id)
    assert.equal(series.find((r) => r.id === plans.monthly)?.automation_schedule_id, monthly.id)
    assert.equal(series.find((r) => r.id === plans.ended)?.automation_schedule_id, null)
    // Nothing remains for the old dispatcher, so no slot can run twice.
    assert.deepEqual(await one("SELECT id FROM app.report_schedule WHERE state='active'"), [])

    // The author of each moved schedule hears about failures.
    assert.deepEqual(
      await one(
        `SELECT schedule_id,event,channels,recipients FROM app.automation_rule ORDER BY schedule_id`,
      ),
      [weekly, monthly]
        .map((s) => ({
          schedule_id: s.id,
          event: 'failed',
          channels: ['in_app'],
          recipients: [f.owner.subject],
        }))
        .sort((x, y) => x.schedule_id.localeCompare(y.schedule_id)),
    )

    // Running the backfill again changes nothing.
    const source = await readFile(
      new URL('../../packages/database/migrations/automation_legacy.sql', import.meta.url),
      'utf8',
    )
    const backfill = source.slice(source.indexOf('DO $$'), source.indexOf('END $$;') + 'END $$;'.length)
    assert.match(backfill, /^DO \$\$[\s\S]+END \$\$;$/)
    await db.query(backfill)
    assert.deepEqual(await moved(), schedules)
    assert.equal((await one('SELECT FROM app.automation_rule')).length, 2)

    // The other five kinds are left exactly as they were.
    for (const table of untouched)
      assert.deepEqual(
        (await db.query(`SELECT to_jsonb(x) AS row FROM ${table} x ORDER BY to_jsonb(x)::text`)).rows,
        before[table],
        table,
      )
    // The unified read model no longer lists report schedules as legacy rows.
    const unified = await readFile(
      new URL('../../packages/database/migrations/automation_legacy.sql', import.meta.url),
      'utf8',
    )
    assert.doesNotMatch(
      unified.slice(unified.indexOf('jobs.unified_schedules')),
      /legacy_report_schedule/,
    )

    // Every guard runs again.
    assert.deepEqual(
      await one(
        `SELECT count(*)::int AS off FROM pg_trigger WHERE NOT tgisinternal AND tgenabled<>'O'
         AND tgrelid = ANY($1::regclass[])`,
        [[...legacy, 'jobs.automation_schedule', 'data.document']],
      ),
      [{ off: 0 }],
    )
    assert.equal(
      (await one("SELECT FROM pg_trigger WHERE tgname='retire_report_schedule' AND tgenabled='O'"))
        .length,
      1,
    )
  } finally {
    await db.end()
  }
})
