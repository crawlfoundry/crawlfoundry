import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import type { PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { ImpactReason, type ChangeImpact } from '@crawlfoundry/contracts/agents'
import { agents, impact } from '@crawlfoundry/database'
import { impactReading } from '../../packages/core/src/impact-reading.ts'
import { shiftDay } from '@crawlfoundry/contracts/monitoring'
import { setup } from '../setup.ts'
import { day, site, task } from './action-agent-fixture.ts'

// From "done" to the result with a fixed clock (impact.sql). All instants are
// given, only the row triggers and the reading functions act.

const page = 'https://garten.example/beete'
const live = Date.parse('2026-06-10T09:00:00Z')
const values = (clicks: number) => ({ clicks, impressions: 100, position: 8 })
const series = (from: string, days: number, clicks: number) =>
  Array.from({ length: days }, (_, i) => [shiftDay(from, i), values(clicks)] as const)

await test('the measurement of an implemented task', async (suite) => {
  await using t = await setup()
  const { owner, other: stranger, a, b, c, org } = t.fixture
  const one = async <T>(query: string, args: unknown[] = []) =>
    (await t.admin.query<{ value: T }>(query, args)).rows[0]?.value
  const finish = (id: PackageId, decision: string | null, at: number | null = live) =>
    t.admin.query(
      `UPDATE data.work_package SET decision=$2,decided_at=$3,decided_by=CASE WHEN $2::text IS NULL THEN NULL ELSE $4 END WHERE id=$1`,
      [id, decision, decision ? at : null, owner.subject],
    )
  const read = (id: PackageId, w: WorkspaceId = a) =>
    site(t, owner, w, 'read', (tx, s) => impact.task(tx, s, id))
  const change = (id: PackageId, input: ChangeImpact, w: WorkspaceId = a) =>
    site(t, owner, w, 'start', (tx, s) => impact.change(tx, s, id, input))
  // A baseline page, as every task from the site audit stores one.
  const about = async (w: WorkspaceId = a, url: string | null = page) => {
    const { id } = await task(t, w)
    if (url)
      await t.admin.query(
        `INSERT INTO data.data_evidence(workspace_id,package_id,source,baseline,checked_at,expires_at,outcome,snapshot)
         VALUES($1,$2,'market',true,1,2,'baseline',$3)`,
        [w, id, { source: 'market', url }],
      )
    return id
  }
  const connect = async (w: WorkspaceId, team: string, user: string) => {
    const source = randomUUID()
    const account = randomUUID()
    await t.admin.query(
      `INSERT INTO app.google_account(id,organization_id,epoch,incarnation,user_id,provider,label,shared,sealed,created_at)
       SELECT $1,$2,$3,m.incarnation,$4,'gsc','Search',false,repeat('y',48),1 FROM app.membership m
       WHERE m.organization_id=$2 AND m.user_id=$4`,
      [account, team, t.epoch, user],
    )
    await t.admin.query(
      `INSERT INTO data.measurement_source(workspace_id,organization_id,customer_id,feature,id,epoch,provider,target,
         label,sealed,fingerprint,created_at)
       SELECT id,organization_id,customer_id,'googleSearch',$2,$3,'gsc','sc-domain:garten.example','Search',
         repeat('x',48),repeat('a',64),1 FROM app.workspace WHERE id=$1`,
      [w, source, t.epoch],
    )
    await t.admin.query('INSERT INTO data.google_binding(source,account) VALUES($1,$2)', [
      source,
      account,
    ])
    return source
  }
  const reading = (
    ticket: impact.Ticket,
    before: number,
    after: number,
    clicks: [number, number] = [2, 3],
  ): impact.Reading => {
    const days = new Map([
      ...series(ticket.windows.before.from, before, clicks[0]),
      ...series(ticket.windows.after.from, after, clicks[1]),
    ])
    return { ...impactReading(ticket.windows, days, days), terms: before + after === 56 ? [] : null }
  }

  await suite.test(
    'windows follow Pacific days, also at midnight and across daylight saving',
    async () => {
      const windows = (changed: string, at: string) =>
        one('SELECT data.impact_windows($1,$2) AS value', [Date.parse(changed), Date.parse(at)])
      // 06:30 UTC is still the evening before in California.
      assert.deepEqual(await windows('2026-06-10T06:30:00Z', '2026-06-10T07:30:00Z'), {
        before: { from: '2026-05-10', to: '2026-06-06' },
        after: { from: '2026-06-11', to: '2026-07-08' },
      })
      const due = async (at: string) =>
        new Date(
          Number(await one('SELECT data.impact_due($1) AS value', [Date.parse(at)])),
        ).toISOString()
      assert.equal(await due('2026-06-10T09:00:00Z'), '2026-07-11T07:00:00.000Z')
      // Clocks change on 1 November 2026 and 14 March 2027.
      assert.equal(await due('2026-10-20T12:00:00Z'), '2026-11-20T08:00:00.000Z')
      assert.equal(await due('2027-03-01T12:00:00Z'), '2027-04-01T07:00:00.000Z')
    },
  )

  await suite.test('every stored reason is a published reason', async () => {
    const check = await one<string>(
      `SELECT pg_get_constraintdef(oid) AS value FROM pg_constraint WHERE conname='impact_measurement_state'`,
    )
    for (const reason of ImpactReason.options) assert.match(check ?? '', new RegExp(`'${reason}'`))
  })

  await suite.test('the confirmed company analysis is no change of a page', async () => {
    const id = await about()
    await t.admin.query(`UPDATE data.work_package SET fingerprint='company:profile:2' WHERE id=$1`, [id])
    await finish(id, 'applied')
    assert.equal((await read(id))?.measurement, null)
    assert.equal(await change(id, { action: 'start', pages: [page] }), 'conflict')
  })

  let source = ''
  await suite.test('done starts it once and it waits for Search Console', async () => {
    const id = await about()
    assert.deepEqual(await read(id), { packageId: id, suggested: [page], measurement: null })
    await finish(id, 'applied')
    const first = (await read(id))?.measurement
    assert.equal(first?.state, 'measuring')
    assert.equal(first.source, 'manual')
    assert.deepEqual(first.pages, [page])
    assert.deepEqual([first.liveAt, first.days, first.before], [live, { before: 0, after: 0 }, null])
    // Reported again, for example by a second click or a repeated request.
    await finish(id, 'applied', live + day)
    assert.deepEqual((await read(id))?.measurement, first)
    assert.equal(await impact.take(t.app, live + day), null, 'no Search Console yet')

    // Connected 40 days later: both windows are still there and get filled.
    source = await connect(a, org, owner.subject)
    const late = live + 40 * day
    const ticket = await impact.take(t.app, late)
    assert.ok(ticket)
    assert.equal(ticket.packageId, id)
    assert.deepEqual(ticket.windows, first.windows)
    assert.equal(ticket.identity.domain, 'garten.example')
    assert.equal(await impact.take(t.app, late), null, 'one reader at a time')
    assert.equal(await impact.finish(t.app, ticket, reading(ticket, 28, 28), late), 'done')
    const done = (await read(id))?.measurement
    assert.deepEqual(
      [done?.state, done?.before?.clicks, done?.after?.clicks, done?.beforeReadAt, done?.dueAt],
      ['done', 56, 84, late, Date.parse('2026-07-11T07:00:00Z')],
    )
    // Reports name it in the period in which it became final, for its website only.
    const due = Date.parse('2026-07-11T07:00:00Z')
    const reported = async (site: string, from: number, to: number) => {
      const { rows } = await t.admin.query<{ value: { before: { clicks: number } }[] }>(
        'SELECT data.report_impact($1,$2,$3) AS value',
        [site, from, to],
      )
      return rows[0]?.value.map((row) => row.before.clicks)
    }
    assert.deepEqual(await reported(a, late, late + day), [56])
    assert.deepEqual(await reported(a, due, late), [], 'not final yet')
    assert.deepEqual(await reported(b, due, late + day), [])
    assert.equal(await impact.finish(t.app, ticket, reading(ticket, 28, 28), late), 'gone')
    // The team page reads the same record.
    const list = await site(t, owner, a, 'read', (tx, s) => agents.impact(tx, s))
    const { agentId, chargedCents, ...card } = list.find((x) => x.packageId === id) ?? {}
    assert.deepEqual(card, done)
    assert.deepEqual([agentId, chargedCents], [null, 0])
  })

  await suite.test('interim values stay provisional and missing days never count as zero', async () => {
    const id = await about(a, 'https://garten.example/rosen')
    await finish(id, 'applied')
    const step = async (at: number, before: number, after: number) => {
      const ticket = await impact.take(t.app, at)
      assert.equal(ticket?.packageId, id)
      const outcome = await impact.finish(t.app, ticket, reading(ticket, before, after), at)
      return { outcome, m: (await read(id))?.measurement }
    }
    const start = await step(live, 28, 0)
    assert.deepEqual([start.outcome, start.m?.after, start.m?.days.after], ['measuring', null, 0])
    assert.equal(await impact.take(t.app, live + day - 1), null, 'once a day')
    const interim = await step(live + 10 * day, 28, 7)
    assert.deepEqual([interim.outcome, interim.m?.days.after, interim.m?.terms], ['measuring', 7, null])
    assert.equal(interim.m?.beforeReadAt, live)
    const due = interim.m?.dueAt ?? 0
    const gap = await step(due, 28, 27)
    assert.deepEqual([gap.outcome, gap.m?.state, gap.m?.after?.clicks], ['measuring', 'measuring', 81])
    // Lost access is not an answer about the website.
    const ticket = await impact.take(t.app, due + day)
    assert.ok(ticket)
    assert.equal(await impact.finish(t.app, ticket, 'access', due + day), 'failed')
    assert.deepEqual((await read(id))?.measurement?.failure, 'access')
    const late = await step(due + 28 * day, 28, 27)
    assert.deepEqual([late.outcome, late.m?.reason], ['not_measurable', 'missing_days'])
    assert.equal(late.m?.failure, null)
    const pending = await one<object[]>('SELECT data.report_impact($1,$2,$3) AS value', [
      a,
      live,
      live + day,
    ])
    assert.partialDeepStrictEqual(pending?.[0], {
      reason: 'missing_days',
      days: { before: 28, after: 27 },
      before: null,
      after: null,
      dueAt: due,
    })
    assert.doesNotMatch(JSON.stringify(pending), /rosen|packageId|terms|context/)
  })

  await suite.test('without a page there is no measurement until a person names one', async () => {
    const id = await about(a, null)
    await finish(id, 'applied')
    const empty = (await read(id))?.measurement
    assert.deepEqual([empty?.state, empty?.reason, empty?.pages], ['not_measurable', 'no_pages', []])
    assert.equal(await change(id, { action: 'pages', pages: ['https://other.example/x'] }), 'invalid')
    assert.equal(
      await change(id, { action: 'pages', pages: [page, 'https://other.example/x'] }),
      'invalid',
    )
    assert.equal(await change(id, { action: 'pages', pages: [page] }), 'changed')
    assert.equal(await change(id, { action: 'pages', pages: [page] }), 'same')
    const named = (await read(id))?.measurement
    assert.deepEqual([named?.state, named?.liveAt, named?.pages], ['measuring', live, [page]])
    assert.ok(named?.context.others.length === 1, 'the first task changed the same page')
    await finish(id, null)
  })

  await suite.test('taking a change back ends it, a restart measures anew', async () => {
    const id = await about(a, 'https://garten.example/hecke')
    assert.equal(await change(id, { action: 'end' }), 'conflict', 'not done yet')
    await finish(id, 'applied')
    const ticket = await impact.take(t.app, live)
    assert.equal(ticket?.packageId, id)
    assert.equal(await change(id, { action: 'end' }), 'changed')
    assert.equal(await change(id, { action: 'end' }), 'same')
    assert.equal(await impact.active(t.app, ticket), false)
    assert.equal(await impact.finish(t.app, ticket, reading(ticket, 28, 28), live), 'gone')
    const ended = (await read(id))?.measurement
    assert.deepEqual([ended?.state, ended?.after], ['ended', null])
    assert.equal(await impact.take(t.app, live + 60 * day), null)
    assert.equal(await change(id, { action: 'start', pages: [page] }), 'changed')
    assert.equal(await change(id, { action: 'start', pages: [page] }), 'same')
    const again = (await read(id))?.measurement
    assert.ok(again && again.state === 'measuring' && again.liveAt > live)
    // Reopening the decision ends it as well.
    await finish(id, null)
    assert.equal((await read(id))?.measurement?.state, 'ended')
  })

  await suite.test('websites and organizations stay apart', async () => {
    const own = await about(b, 'https://radhaus.example/rad')
    await finish(own, 'applied')
    const other = await about(c, 'https://garten.example/fremd')
    await finish(other, 'applied')
    assert.equal(await read(own, a), null)
    assert.equal(await change(own, { action: 'end' }, a), 'not_found')
    await assert.rejects(read(other, c), { code: 'forbidden' })
    await assert.rejects(change(other, { action: 'end' }, c), { code: 'forbidden' })
    assert.equal(await site(t, stranger, c, 'read', (tx, s) => impact.task(tx, s, own)), null)
    // Search Console of one website never fills another one.
    assert.equal(await impact.take(t.app, live + 60 * day), null)
    await connect(b, org, owner.subject)
    const ticket = await impact.take(t.app, live + 60 * day)
    assert.deepEqual([ticket?.packageId, ticket?.identity.site], [own, b])
    assert.ok(ticket)
    const swapped = { ...ticket, identity: { ...ticket.identity, site: a } }
    assert.equal(await impact.finish(t.app, swapped, reading(ticket, 28, 28), live), 'gone')
    // An owner who left takes the Google access along, also during a request.
    await t.admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [owner.subject])
    assert.equal(await impact.active(t.app, ticket), false)
    assert.equal(await impact.finish(t.app, ticket, reading(ticket, 28, 28), live), 'gone')
    await t.admin.query('UPDATE app.membership SET active=true WHERE user_id=$1', [owner.subject])
    // Only the web server may read, never a worker.
    const worker = await t.worker()
    try {
      await assert.rejects(impact.take(worker, live + 60 * day))
    } finally {
      await worker.close()
    }
    assert.ok(source)
  })

  await suite.test('finished tasks of the past are taken over once', async () => {
    const id = await about(a, 'https://garten.example/alt')
    const decided = Date.now() - 100 * day
    await finish(id, 'applied', decided)
    const old = await about(a, 'https://garten.example/uralt')
    await finish(old, 'applied', Date.now() - 460 * day)
    // The state before this version: decided, never measured.
    await t.admin.query('DELETE FROM data.impact_measurement')
    const file = await readFile('packages/database/migrations/impact.sql', 'utf8')
    const start = file.indexOf('SELECT data.begin_impact(p.workspace_id')
    assert.ok(start > 0)
    const takeover = file.slice(start, file.indexOf(';', start))
    await t.admin.query(takeover)
    const taken = (await read(id))?.measurement
    assert.deepEqual([taken?.state, taken?.source, taken?.liveAt], ['measuring', 'manual', decided])
    assert.equal((await read(old))?.measurement, null, 'older than the memory of Google')
    const again = await t.admin.query<{ begin_impact: boolean }>(takeover)
    assert.ok(again.rows.length > 0 && again.rows.every((row) => !row.begin_impact))
    assert.deepEqual((await read(id))?.measurement, taken)
  })
})
