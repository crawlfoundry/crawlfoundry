// A held back loss outside the purchase: table, export, detail, report, Action Center
// and the outside interfaces.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DocumentId, Report } from '@crawlfoundry/contracts/documents'
import { Library } from '@crawlfoundry/contracts/keywords'
import { RankingMovers, RankingTable } from '@crawlfoundry/contracts/rankings'
import { addReading, readDocument, reports, sharedReports, storeDocument } from '@crawlfoundry/core'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { agents, listScopes } from '@crawlfoundry/database'
import { connect, modern, readHeaders } from '../client.ts'
import { ok } from '../features.ts'
import { doubtSuite } from '../rank-doubt.ts'
import { admission, agent } from './action-agent-fixture.ts'
import { at, page, today } from './rankings-fixture.ts'

const dayMs = 86400000
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10)

await test('table, export and detail keep the old position and name the open doubt', async () => {
  await using t = await doubtSuite()
  const [term] = (await t.add(['Lupine'])).map((k) => k.id)
  assert.ok(term)
  await t.measure([term], { position: 10 })
  await t.measure([term], { position: 9 })
  const library = async (filter = {}) =>
    Library.parse(
      await ok(
        await t.user.call('keywords/search', { page: 1, order: 'position', desc: false, ...filter }),
      ),
    )
  assert.equal((await library()).summary?.up, 1)
  // Complete pages without the website: open, without a second purchase.
  await t.measure([term], { position: null, hits: 8 })
  const selection = {
    period: { from: iso(Date.now() - 6 * dayMs), to: iso(Date.now()) },
    filter: {},
  }
  const { items: rows } = RankingTable.parse(await ok(await t.user.call('rankings/keywords', selection)))
  assert.equal(rows.length, 1)
  assert.partialDeepStrictEqual(rows[0], {
    position: 9,
    measurement: 'unconfirmed',
    doubt: { state: 'open' },
  })
  const file = await t.user.call('rankings/export', selection)
  assert.equal(file.status, 200)
  const [head, line] = (await file.text()).trim().split('\r\n')
  const cell = (name: string) => line?.split(',')[head?.split(',').indexOf(name) ?? -1]
  assert.equal(cell('position'), '9')
  assert.match(cell('unconfirmed_loss_at') ?? '', /^\d{4}-\d\d-\d\dT/)
  const { entry } = await t.detail(term)
  assert.deepEqual([entry.position?.organic, entry.doubt?.state], [9, 'open'])
  const stock = await library()
  assert.deepEqual([stock.topTen, stock.unconfirmed, stock.items[0]?.doubt?.state], [1, 1, 'open'])
  // The filters agree with the row: the old place counts, a change does not.
  assert.equal(stock.summary?.up, 0)
  assert.equal((await library({ positionMin: 9, positionMax: 9 })).total, 1)
  assert.equal((await library({ focus: 'up' })).total, 0)

  // Found again: no note is left anywhere.
  await t.measure([term], { position: 4 })
  const again = RankingTable.parse(await ok(await t.user.call('rankings/keywords', selection)))
  assert.deepEqual([again.items[0]?.position, again.items[0]?.doubt], [4, undefined])
  assert.equal((await library()).unconfirmed, 0)
  assert.equal((await library({ focus: 'up' })).total, 1)
})

await test('an open doubt is neither a winner nor new, in the lists, the counts and the filter', async () => {
  await using t = await doubtSuite()
  const { db, fixture } = t.site
  const [rise, fresh, control] = (await t.add(['Aster', 'Dahlie', 'Nelke'])).map((k) => k.id)
  assert.ok(rise && fresh && control)
  // The point before the period: position 14 or not found among 20 results.
  for (const [id, own] of [
    [rise, 14],
    [fresh, null],
    [control, 14],
  ] as const)
    await addReading(db, fixture.owner, fixture.a, {
      id,
      reading: {
        kind: 'serp',
        source: 'manual',
        costCents: 0,
        observedAt: at(today - 8),
        value: {
          depth: 20,
          results: Array.from({ length: 20 }, (_, i) => ({
            absolute: i + 1,
            organic: i + 1,
            url: i + 1 === own ? page('beet') : `https://www.rival${i}.example/`,
            title: null,
          })),
        },
      },
    })
  await t.measure([rise, fresh, control], { position: 9 })
  const selection = {
    period: { from: iso(Date.now() - 6 * dayMs), to: iso(Date.now()) },
    filter: {},
  }
  const shown = async () => {
    const movers = RankingMovers.parse(await ok(await t.user.call('rankings/movers', selection)))
    const winners = RankingTable.parse(
      await ok(await t.user.call('rankings/keywords', { ...selection, status: 'up' })),
    )
    return {
      counts: [movers.sinceLast, movers.sinceStart].map((c) => [c.up, c.down, c.new, c.lost]),
      lists: [movers.lists.previous, movers.lists.start].map((list) =>
        (['up', 'down', 'new', 'lost'] as const).map((kind) =>
          (list[kind] ?? []).map((row) => row.phrase).sort(),
        ),
      ),
      table: winners.items.map((row) => row.phrase).sort(),
    }
  }
  const twice = <T>(value: T) => [value, value]
  assert.deepEqual(await shown(), {
    counts: twice([2, 0, 1, 0]),
    lists: twice([['Aster', 'Nelke'], [], ['Dahlie'], []]),
    table: ['Aster', 'Nelke'],
  })
  await t.measure([rise, fresh], { position: null, hits: 8 })
  assert.deepEqual([await t.doubts(rise), await t.doubts(fresh)], [[['open', 9]], [['open', 9]]])
  assert.deepEqual(await shown(), {
    counts: twice([1, 0, 0, 0]),
    lists: twice([['Nelke'], [], [], []]),
    table: ['Nelke'],
  })
  const { readings } = await reports.snapshot(db, fixture.owner, fixture.a, {
    period: selection.period,
  })
  assert.deepEqual(readings.ranks?.moved, {
    ...{ up: 1, down: 0, since: 'start' },
    rows: [{ phrase: 'Nelke', before: 14, now: 9, depth: 10 }],
  })
  assert.equal(readings.ranks.fresh.total, 0)
})

for (const language of ['de', 'en'] as const)
  await test('a report counts the old position and names the open loss · ' + language, async () => {
    await using t = await doubtSuite()
    const { db, fixture } = t.site
    const { a, owner } = fixture
    const [term] = (await t.add(['Salbei'])).map((k) => k.id)
    assert.ok(term)
    await t.measure([term], { position: 9 })
    await t.measure([term], { position: null, hits: 8 })
    assert.deepEqual(await t.doubts(term), [['open', 9]])
    // An edition covers last Monday to Sunday, so the case moves into that week.
    const today = Date.parse(iso(Date.now()))
    const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * dayMs
    await t.db.query(
      'UPDATE data.rank_doubt SET observed_at=$2::bigint,before_at=$2::bigint-1 WHERE keyword_id=$1',
      [term, monday - 3 * dayMs],
    )
    const [scope] = await db.read(owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const manager = { ...owner, expectedAccess: scope.stamp }
    const id = DocumentId.parse(randomUUID())
    await storeDocument(db, manager, a, {
      id,
      title: 'Wochenbericht',
      version: null,
      maximumCents: 0,
      body: {
        kind: 'report',
        language,
        period: { from: '2026-01-01', to: '2026-01-31' },
        intro: 'Woche',
        sections: [{ heading: 'Rankings', date: '2026-01-31', source: 'Manual', text: 'Text' }],
      },
    })
    await sharedReports.changeSchedule(db, manager, a, {
      id,
      version: null,
      action: 'save',
      cadence: 'weekly',
      day: 1,
    })
    const worker = await t.worker()
    const due = Date.now() - 1000
    await reconcileAutomationCompletions(worker)
    await t.db.query(
      "UPDATE jobs.automation_schedule SET next_run_at=$1 WHERE tool_kind='reports' AND scope->>'reportId'=$2",
      [due, id],
    )
    await runAutomationPlannerTick(worker)
    const { rows } = await t.db.query<{ delivery: string }>(
      'SELECT delivery FROM app.report_edition WHERE due_at=$1',
      [due],
    )
    const delivery = rows[0]?.delivery
    assert.ok(delivery)
    assert.equal(await sharedReports.processEdition(worker, delivery), 'ready')
    const { body } = await readDocument(db, manager, a, 'report', DocumentId.parse(delivery))
    const [part] = Report.parse(body).sections
    assert.match(
      part?.text ?? '',
      language === 'de'
        ? /Ein Keyword fehlte in der letzten Messung\. Dieser Verlust ist noch unbestätigt/
        : /One keyword was missing from the last measurement\. This loss is not confirmed yet/,
    )
    // Measured, and still in the top ten.
    assert.deepEqual(
      part?.metrics?.slice(1).map((m) => m.value),
      ['1', '1'],
    )
  })

await test('Action Center and outside interfaces show neither the purchase nor the doubt', async () => {
  await using t = await doubtSuite()
  const { db, fixture, origin } = t.site
  const { a, org, owner } = fixture
  const [term] = (await t.add(['Thymian'])).map((k) => k.id)
  assert.ok(term)
  await t.measure([term], { position: 9 })
  const tasks = async () =>
    (
      await t.db.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM data.work_package WHERE workspace_id=$1',
        [a],
      )
    ).rows[0]?.n
  const before = await tasks()
  await t.measure([term], { position: null, hits: 8 })
  assert.deepEqual(await t.doubts(term), [['open', 9]])
  assert.equal(await tasks(), before)

  const watcher = agent('watcher', 300, a)
  const saved = await db.write(owner, (tx) => agents.configureAgent(tx, org, watcher))
  assert.equal(saved.status, 'created')
  const worker = await t.worker()
  const run = admission(watcher, a, 0)
  assert.equal(await worker.process((tx) => agents.admitRun(tx, run)), 'admitted')
  const generation = await worker.process((tx) => agents.claimRun(tx, run.runId, Date.now()))
  assert.equal(generation, 1)
  const evidence = await worker.process((tx) =>
    agents.evidence(tx, { runId: run.runId, generation: 1 }, 'rankings', { search: 'Thymian' }),
  )
  const { keywords } = evidence as { keywords: { position: number | null; observedAt: number | null }[] }
  assert.deepEqual(
    keywords.map((k) => [k.position, k.observedAt]),
    [[null, null]],
  )
  assert.doesNotMatch(JSON.stringify(evidence), /doubt|unconfirmed/)

  // Access keys read no keyword positions at all, so nothing needs a note there.
  for (const path of ['keywords/' + term, 'rankings/keywords']) {
    const reply = await fetch(origin + '/api/v1/workspaces/' + a + '/' + path, {
      method: path.startsWith('rankings') ? 'POST' : 'GET',
      headers: { ...readHeaders(fixture.apiKey), 'content-type': 'application/json' },
      ...(path.startsWith('rankings') && { body: '{}' }),
    })
    assert.ok([401, 403, 404].includes(reply.status), path + ' ' + String(reply.status))
    assert.doesNotMatch(await reply.text(), /Thymian|doubt|position/)
  }
  const client = await connect(t.site, modern)
  try {
    const { tools } = await client.listTools()
    assert.ok(tools.length)
    assert.deepEqual(
      tools.filter((tool) => /keyword|position|unconfirmed/i.test(tool.name)),
      [],
    )
  } finally {
    await client.close()
  }
})
