// Rank campaigns become tracking schedules (automation_end.sql). The release before stored
// running and paused campaigns, one with a check admitted but not yet sent. The upgrade
// moves each live campaign into jobs.automation_schedule once, ends it with a new consent
// so the unsent check is refused and released at dispatch, keeps the measured history and
// leaves every guard running.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { migrate, validateHistory } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { disposablePostgres } from '../../tools/postgres.ts'

const week = 7 * 86_400_000
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10)

await test('the end date upgrade turns live rank campaigns into tracking schedules once', async () => {
  await using pg = await disposablePostgres()
  const { epoch, urls } = await pg.create()
  await migrate(urls.migrate, epoch, policy, { baseline: true })
  const f = await seed(urls.migrate, epoch)
  const now = Date.now()
  const hex = (c: string) => c.repeat(64)
  const ids = { active: randomUUID(), paused: randomUUID(), ended: randomUUID(), order: randomUUID() }
  const keywords = [randomUUID(), randomUUID()]
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  const rows = async <T>(query: string, values: unknown[] = []) =>
    (await db.query(query, values)).rows as T[]
  const firstAt = now + 5000
  let consent: string
  try {
    const { pending } = await validateHistory(db)
    const cut = pending.findIndex(({ source }) =>
      source.includes('Optional end date for every shared schedule'),
    )
    assert.ok(cut > 0)
    await db.query('BEGIN')
    for (const { id, source, digest } of pending.slice(0, cut)) {
      await db.query(source)
      await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [id, digest])
    }
    // The rows are written as the earlier release stored them, so their guards are off.
    for (const table of ['jobs.rank_campaign', 'jobs.keyword_order'])
      await db.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
    const plan = {
      quote: {
        kind: 'tracking',
        depth: 100,
        maximumCents: 12,
        items: keywords.map((id) => ({ id, version: 1, unit: id, measuredAt: null })),
      },
    }
    const campaign = (id: string, title: string, state: string, next: number | null, admitted: number) =>
      db.query(
        `INSERT INTO jobs.rank_campaign(id,workspace_id,organization_id,customer_id,epoch,actor,access_stamp,
           modules_stamp,title,plan,approval_hash,cadence,first_at,next_at,created_at,maximum_runs,admitted,state)
         VALUES ($1,$2,$3,$4,$5,$6,'stamp','modules',$7,$8,$9,'weekly',$10,$11,$12,4,$13,$14)`,
        [
          id,
          f.a,
          f.org,
          f.customerA,
          epoch,
          f.owner.subject,
          title,
          plan,
          hex('d'),
          firstAt,
          next,
          now - 9000,
          admitted,
          state,
        ],
      )
    await campaign(ids.active, 'Rankings Mo', 'active', firstAt + week, 1)
    await campaign(ids.paused, 'Pausiert', 'paused', null, 2)
    await campaign(ids.ended, 'Vorbei', 'ended', null, 4)
    consent = (
      await rows<{ consent: string }>('SELECT consent FROM jobs.rank_campaign WHERE id=$1', [ids.active])
    )[0]!.consent
    // The admitted, unsent check of the running campaign with its reserved price.
    await db.query(
      `INSERT INTO jobs.keyword_order(id,workspace_id,organization_id,customer_id,epoch,actor,access_stamp,
         modules_stamp,scope_key,plan,state,price,price_version,exposure,created_at,expires_at,campaign_id,
         campaign_consent,scheduled_at)
       VALUES ($1,$2,$3,$4,$5,$6,'stamp','modules',repeat('e',64),$7,'queued',12,1,12,$8,$9,$10,$11,$12)`,
      [
        ids.order,
        f.a,
        f.org,
        f.customerA,
        epoch,
        f.owner.subject,
        plan,
        now - 8000,
        now + 300000,
        ids.active,
        consent,
        firstAt,
      ],
    )
    for (const table of ['jobs.rank_campaign', 'jobs.keyword_order'])
      await db.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
    await db.query('COMMIT')

    // This step, as an update applies it to the stored data.
    const { pending: rest } = await validateHistory(db)
    const mine = rest[0]
    assert.ok(mine && mine.source.includes('Optional end date for every shared schedule'))
    await db.query('BEGIN')
    await db.query(mine.source)
    await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [mine.id, mine.digest])
    await db.query('COMMIT')
  } catch (error) {
    await db.query('ROLLBACK').catch(() => undefined)
    await db.end()
    throw error
  }

  try {
    type Moved = {
      id: string
      name: string
      tool_kind: string
      state: string
      next_run_at: string | null
      scope: { kind: string; depth: number; filter: string; keywordIds: string[]; fresh: boolean }
      rhythm: {
        frequency: string
        weekdays: number[]
        timeOfDay: string
        timezone: string
        endDate: string
      }
      cap_per_run_cents: number
      cap_per_month_cents: number
      created_by: string
    }
    const moved = () =>
      rows<Moved>(
        `SELECT id,name,tool_kind,state,next_run_at,scope,rhythm,cap_per_run_cents,cap_per_month_cents,created_by
         FROM jobs.automation_schedule ORDER BY name`,
      )
    const schedules = await moved()
    // The running and the paused campaign moved. The ended one stays history.
    assert.deepEqual(
      schedules.map((s) => [s.name, s.state]),
      [
        ['Pausiert', 'paused'],
        ['Rankings Mo', 'active'],
      ],
    )
    const [ref] = await rows<{ active: string; paused: string }>(
      `SELECT md5('rank_campaign:'||$1)::uuid AS active, md5('rank_campaign:'||$2)::uuid AS paused`,
      [ids.active, ids.paused],
    )
    const active = schedules.find((s) => s.id === ref?.active)
    const paused = schedules.find((s) => s.id === ref?.paused)
    assert.ok(active && paused)
    for (const s of schedules) {
      assert.equal(s.tool_kind, 'tracking')
      assert.equal(s.created_by, f.owner.subject)
      assert.deepEqual(s.scope, {
        kind: 'tracking',
        depth: 100,
        filter: 'selected',
        fresh: true,
        keywordIds: keywords,
      })
      assert.equal(s.rhythm.frequency, 'weekly')
      assert.equal(s.rhythm.timezone, 'UTC')
      assert.deepEqual(s.rhythm.weekdays, [new Date(firstAt).getUTCDay() || 7])
      // The price of one check is the ceiling per run. A month holds up to five weekly checks.
      assert.equal(s.cap_per_run_cents, 12)
    }
    // Three checks remain: the next date and two more weeks. The last one is the end date.
    assert.equal(Number(active.next_run_at), firstAt + week)
    assert.equal(active.rhythm.endDate, utcDay(firstAt + 3 * week))
    assert.equal(active.cap_per_month_cents, 36)
    assert.equal(paused.next_run_at, null)
    assert.equal(paused.cap_per_month_cents, 24)

    // Every campaign has ended. The running one got a new consent, so its unsent check is
    // refused at dispatch and its reservation released. The order keeps its campaign.
    const campaigns = await rows<{ id: string; state: string; next_at: string | null; consent: string }>(
      'SELECT id,state,next_at,consent FROM jobs.rank_campaign ORDER BY created_at,id',
    )
    for (const c of campaigns) {
      assert.equal(c.state, 'ended')
      assert.equal(c.next_at, null)
    }
    assert.notEqual(campaigns.find((c) => c.id === ids.active)?.consent, consent)
    assert.deepEqual(
      await rows('SELECT campaign_id,campaign_consent,state FROM jobs.keyword_order WHERE id=$1', [
        ids.order,
      ]),
      [{ campaign_id: ids.active, campaign_consent: consent, state: 'queued' }],
    )
    // The author hears about failures and a low budget.
    assert.equal((await rows('SELECT FROM app.automation_rule')).length, 4)

    // Running the backfill again changes nothing.
    const source = await readFile(
      new URL('../../packages/database/migrations/automation_end.sql', import.meta.url),
      'utf8',
    )
    const backfill = source.slice(
      source.indexOf('DO $$'),
      source.indexOf('END $$;', source.indexOf('DO $$')) + 7,
    )
    assert.match(backfill, /^DO \$\$[\s\S]+END \$\$;$/)
    const before = await moved()
    await db.query(backfill)
    assert.deepEqual(await moved(), before)
    assert.equal((await rows('SELECT FROM app.automation_rule')).length, 4)

    // The campaign timer and commands are gone, the history functions stay.
    assert.deepEqual(
      await rows(
        `SELECT proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
         WHERE n.nspname='jobs' AND proname IN ('next_campaign','queue_campaign','change_campaign','rank_campaigns')`,
      ),
      [],
    )
    // Every guard runs again.
    assert.deepEqual(
      await rows(
        `SELECT count(*)::int AS off FROM pg_trigger WHERE NOT tgisinternal AND tgenabled<>'O'
         AND tgrelid = ANY($1::regclass[])`,
        [['jobs.rank_campaign', 'jobs.keyword_order', 'jobs.automation_schedule']],
      ),
      [{ off: 0 }],
    )
  } finally {
    await db.end()
  }
})
