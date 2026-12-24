// Rankings show national search volume (rank_place_volume.sql). A value entered by hand
// for a keyword with a place is true there only and never appears as national.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addReading, importKeywords } from '@crawlfoundry/core'
import { rankingService } from '@crawlfoundry/core/rankings'
import type { KeywordId } from '@crawlfoundry/contracts/keywords'
import { exampleRates } from '../keyword-orders.ts'
import { setup } from '../setup.ts'
import { at, iso, keywords, page, today } from './rankings-fixture.ts'
import { legacyTopThree, rankingsBefore } from './rankings-upgrade.ts'

const values = (volume: number, minor: number) => ({
  volume,
  difficulty: null,
  competition: null,
  cpc: { minor, currency: 'EUR' as const },
  intent: null,
  trend: [],
})

await test('an own value of a keyword with a place is not national', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const service = rankingService(t.app, exampleRates())
  const list = keywords([{ phrase: 'Zahnarzt', topic: null }])
  const [local] = (await importKeywords(t.app, owner, a, { ...list, location: 'München' })).ids
  const [national] = (await importKeywords(t.app, owner, a, list)).ids
  assert.ok(local && national && local !== national)
  const measure = (id: KeywordId, day: number) =>
    addReading(t.app, owner, a, {
      id,
      reading: {
        kind: 'serp',
        source: 'manual',
        costCents: 0,
        observedAt: at(day),
        value: {
          depth: 10,
          results: Array.from({ length: 10 }, (_, i) => ({
            absolute: i + 1,
            organic: i + 1,
            url: i === 1 ? page('praxis') : `https://www.rival${i}.example/`,
            title: null,
          })),
        },
      },
    })
  const enter = (id: KeywordId, day: number) =>
    addReading(t.app, owner, a, {
      id,
      reading: {
        kind: 'metrics',
        source: 'manual',
        costCents: 0,
        observedAt: at(day),
        value: values(70, 310),
      },
    })
  const period = { from: iso(today - 6), to: iso(today) }
  // The table with and without sorting by the value, the detail rows and the stored points.
  const shown = async (id: KeywordId) => {
    const base = { period, filter: {} }
    const tables = [
      await service.table(owner, a, base),
      await service.table(owner, a, { ...base, sort: 'volume', desc: true }),
      await service.table(owner, a, { ...base, sort: 'cpc', desc: true }),
    ]
    const rows = tables.map((table) => table.items.find((item) => item.id === id))
    const points = await t.admin.query<{ volume: number | null; known: number | null }>(
      `SELECT volume,data.rank_known_volume(workspace_id,keyword_id,profile) AS known
       FROM data.rank_point WHERE keyword_id=$1 ORDER BY day`,
      [id],
    )
    return {
      rows: rows.map((row) => [row?.volume, row?.cpc?.minor ?? null]),
      points: points.rows.map((row) => [row.volume, row.known]),
    }
  }
  for (const id of [local, national]) {
    // One point is stored before the value is entered, one after it.
    await measure(id, today - 4)
    await enter(id, today - 3)
    await measure(id, today - 2)
  }
  assert.deepEqual(await shown(local), {
    rows: Array.from({ length: 3 }, () => [null, null]),
    points: Array.from({ length: 2 }, () => [null, null]),
  })
  assert.deepEqual(await shown(national), {
    rows: Array.from({ length: 3 }, () => [70, 310]),
    points: Array.from({ length: 2 }, () => [70, 70]),
  })
  // Agents see the market next to the volume, so the value of a place is left out.
  const evidence = await t.admin.query<{ id: string; volume: string | null }>(
    `SELECT item->>'keywordId' AS id,item->>'volume' AS volume
     FROM jsonb_array_elements(data.evidence_rankings($1,NULL,10)->'keywords') item`,
    [a],
  )
  assert.deepEqual(
    new Map(evidence.rows.map((row) => [row.id, row.volume])),
    new Map([
      [local, null],
      [national, '70'],
    ]),
  )
  const filtered = await service.table(owner, a, { period, filter: {}, volume: { min: 1 } })
  assert.deepEqual(
    filtered.items.map((item) => item.id),
    [national],
  )

  // National data from keyword research counts at the place, even when it is older.
  await t.admin.query(
    `INSERT INTO data.discovery_metric(workspace_id,market,language,key,phrase,volume,cpc_minor,cpc_currency,measured_at)
     VALUES ($1,'DE','de','zahnarzt','Zahnarzt',9000,150,'EUR',$2)`,
    [a, at(today - 5)],
  )
  assert.deepEqual(await shown(local), {
    rows: Array.from({ length: 3 }, () => [9000, 150]),
    points: Array.from({ length: 2 }, () => [9000, 9000]),
  })
})

await test('the upgrade takes own values of a place out of stored points', async () => {
  await using resources = new AsyncDisposableStack()
  const { db, f, keyword, upgrade } = await rankingsBefore(
    resources,
    'rank_place_volume.sql',
    'A value entered by hand or from a file for a keyword with a place',
  )
  const local = await keyword(f.a, 'Zahnarzt')
  const national = await keyword(f.a, 'Friseur')
  await db.query("UPDATE data.keyword SET location='München' WHERE id=$1", [local])
  const store = (id: string, kind: 'serp' | 'metrics', day: number, value: object) =>
    db.query(
      `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,value,depth,"position",
         absolute,landing) VALUES ($1,$2,$3,$4,'manual',$5,$6,$7,$7,NULL)`,
      [
        f.a,
        id,
        kind,
        at(day),
        JSON.stringify(value),
        kind === 'serp' ? 100 : null,
        kind === 'serp' ? 1 : null,
      ],
    )
  for (const id of [local, national]) {
    await store(id, 'metrics', today - 3, values(70, 310))
    await store(id, 'serp', today - 2, { depth: 100, results: legacyTopThree(1) })
  }
  const stored = async () =>
    (
      await db.query<{ id: string; point: number | null; latest: number | null }>(
        `SELECT p.keyword_id AS id,p.volume AS point,l.volume AS latest
         FROM data.rank_point p JOIN data.rank_latest l USING (workspace_id,keyword_id,profile)
         WHERE p.keyword_id=ANY($1) ORDER BY p.keyword_id=$2 DESC`,
        [[local, national], local],
      )
    ).rows
  assert.deepEqual(await stored(), [
    { id: local, point: 70, latest: 70 },
    { id: national, point: 70, latest: 70 },
  ])
  await upgrade()
  assert.deepEqual(await stored(), [
    { id: local, point: null, latest: null },
    { id: national, point: 70, latest: 70 },
  ])
  const sums = await db.query<{ volume: string }>(
    'SELECT sum(volume_sum)::text AS volume FROM data.rank_day WHERE workspace_id=$1 AND day=$2',
    [f.a, today - 2],
  )
  assert.deepEqual(sums.rows, [{ volume: '70' }])
})
