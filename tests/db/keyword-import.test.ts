import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { importKeywords, modifyKeywords, policy } from '@crawlfoundry/core'
import { openDatabase } from '@crawlfoundry/database'
import {
  importLimit,
  tagLimit,
  type ImportKeywords,
  type KeywordId,
} from '@crawlfoundry/contracts/keywords'
import { setup, type TestSystem } from '../setup.ts'

const base = {
  tracked: false,
  maximumCents: 0,
  source: 'csv',
  list: null,
  market: 'DE',
  language: 'de',
  engine: 'google',
  device: 'desktop',
  location: null,
} as const
const day = 86400000
const today = Math.floor(Date.now() / day) * day
const entry = (phrase: string, volume: number, observedAt = today) =>
  ({
    phrase,
    topic: null,
    metrics: {
      kind: 'metrics',
      source: 'file',
      costCents: 0,
      observedAt,
      value: { volume, difficulty: null, competition: null, cpc: null, intent: null, trend: [] },
    },
  }) satisfies ImportKeywords['entries'][number]

await test('imports name refused entries, save the others and repeat without duplicates', async (suite) => {
  await using t = await setup()
  const { a, b, owner, reader } = t.fixture
  const send = (entries: ImportKeywords['entries'], more: Partial<ImportKeywords> = {}) =>
    importKeywords(t.app, owner, a, { ...base, entries, ...more })
  const count = async (table: 'keyword' | 'keyword_reading') => {
    const { rows } = await t.admin.query<{ n: number }>(`select count(*)::int n from data.${table}`)
    return rows[0]?.n
  }

  await suite.test('without the option one refused entry refuses all of them', async () => {
    await send([entry('alpha', 10)])
    await assert.rejects(send([entry('beta', 5), entry('alpha', 11)]), { code: 'conflict' })
    assert.equal(await count('keyword'), 1)
  })
  await suite.test('with the option only that entry stays out, unchanged', async () => {
    const mixed = [
      entry('beta', 5),
      entry('alpha', 11),
      entry('gamma', 1, today + 3 * day),
      entry('delta', 7),
    ]
    const more = { skipRefused: true, tracked: true } as const
    const result = await send(mixed, more)
    assert.equal(result.changed, 2)
    assert.equal(result.ids.length, 2)
    assert.deepEqual(result.refused, [
      { index: 1, reason: 'conflict' },
      { index: 2, reason: 'invalid_request' },
    ])
    assert.equal(await count('keyword'), 3)
    const { rows } = await t.admin.query('select tracked from data.keyword where phrase=$1', ['alpha'])
    assert.deepEqual(rows, [{ tracked: false }])
    const again = await send(mixed, more)
    assert.equal(again.changed, 0)
    assert.equal(again.refused?.length, 2)
    assert.equal(await count('keyword_reading'), 3)
  })
  await suite.test('a reader and another website stay untouched', async () => {
    const input = { ...base, entries: [entry('epsilon', 1)], skipRefused: true as const }
    await assert.rejects(importKeywords(t.app, reader, a, input))
    const { rows } = await t.admin.query('select 1 from data.keyword where workspace_id=$1', [b])
    assert.equal(rows.length, 0)
  })
  await suite.test('5,000 keywords save completely and a second run changes nothing', async () => {
    const all = Array.from({ length: 5000 }, (_, i) => entry('import ' + i, i))
    const run = async () => {
      const started = performance.now()
      let changed = 0
      for (let i = 0; i < all.length; i += importLimit)
        changed += (await send(all.slice(i, i + importLimit), { skipRefused: true })).changed
      suite.diagnostic(changed + ' changed in ' + Math.round(performance.now() - started) + ' ms')
      return changed
    }
    assert.equal(await run(), 5000)
    assert.equal(await run(), 0)
    assert.equal(await count('keyword'), 5003)
  })
})

await test('an import decides and writes all entries together with the result of single entries', async (suite) => {
  await using t = await setup()
  const { a, b, owner, editor } = t.fixture
  const plain = (phrase: string, topic: string | null = null) => ({ phrase, topic })
  const send = (entries: ImportKeywords['entries'], more: Partial<ImportKeywords> = {}, site = a) =>
    importKeywords(t.app, owner, site, { ...base, entries, ...more })
  type Row = {
    id: string
    phrase: string
    topic: string | null
    lists: string[]
    tags: string[]
    status: string
    tracked: boolean
    version: number
    created: boolean
    volumes: number[] | null
  }
  const rows = async (phrases: string[], site = a) => {
    const result = await t.admin.query<Row>(
      `select id,phrase,topic,lists,tags,status,tracked,version,created_at=updated_at created,
         (select array_agg((r.value->>'volume')::int order by r.observed_at) from data.keyword_reading r
           where r.workspace_id=k.workspace_id and r.keyword_id=k.id) volumes
       from data.keyword k where workspace_id=$1 and phrase=any($2) order by array_position($2,phrase)`,
      [site, phrases],
    )
    return result.rows
  }

  await suite.test('one keyword in two spellings is refused before anything is saved', async () => {
    for (const twin of ['doppelt', ' DOPPELT ', 'ｄｏｐｐｅｌｔ'])
      for (const more of [{}, { skipRefused: true }] as const)
        await assert.rejects(async () => send([plain('Doppelt'), plain('x'), plain(twin)], more), {
          name: 'ZodError',
        })
    assert.deepEqual(await rows(['Doppelt', 'x']), [])
  })

  await suite.test('new and saved entries keep their order, details and versions', async () => {
    const quoted = 'sagt "ja", {nein} \\ NULL'
    const first = await send([plain('Zwei', 'Alt'), entry('Vier', 4), plain('NULL')])
    assert.equal(first.changed, 3)
    await t.admin.query('update data.keyword set created_at=created_at-5000,updated_at=updated_at-5000')
    const names = ['Eins', 'Zwei', quoted, 'Vier', 'Fünf', 'NULL']
    const result = await send(
      [
        plain('Eins', 'Neu'),
        plain('zwei', 'Neu'),
        plain(quoted),
        { ...entry('VIER', 4), topic: 'Neu' },
        entry('Fünf', 5),
        plain('null'),
      ],
      { list: 'Liste', tags: ['T1', 'T2'], tracked: true, status: 'researched' },
    )
    const saved = await rows(names)
    assert.equal(result.changed, 6)
    assert.equal('refused' in result, false)
    assert.deepEqual(
      result.ids,
      saved.map((row) => row.id),
    )
    const common = { lists: ['Liste'], tags: ['T1', 'T2'], tracked: true }
    const fresh = { ...common, status: 'researched', version: 0, created: true, volumes: null }
    const old = { ...common, status: 'backlog', version: 1, created: false, volumes: null }
    assert.deepEqual(
      saved,
      [
        { ...fresh, phrase: 'Eins', topic: 'Neu' },
        { ...old, phrase: 'Zwei', topic: 'Alt' },
        { ...fresh, phrase: quoted, topic: null },
        { ...old, phrase: 'Vier', topic: 'Neu', volumes: [4] },
        { ...fresh, phrase: 'Fünf', topic: null, volumes: [5] },
        { ...old, phrase: 'NULL', topic: null },
      ].map((row, i) => ({ id: saved[i]?.id, ...row })),
    )
    // Only the entry with something new counts and gets a version.
    const next = await send([plain('Eins'), entry('Zwei', 2), entry('Vier', 4), plain('Sechs')])
    assert.equal(next.changed, 2)
    assert.deepEqual(
      (await rows(['Eins', 'Zwei', 'Vier', 'Sechs'])).map((row) => row.version),
      [0, 2, 1, 0],
    )
    assert.deepEqual(await rows(names, b), [])
  })

  await suite.test('the first refused entry names the reason and nothing stays', async () => {
    const late = entry('Spät', 1, today + 3 * day)
    const clash = entry('Vier', 44)
    const before = await rows(['Vier'])
    await assert.rejects(send([plain('Rest'), clash, late]), { code: 'conflict' })
    await assert.rejects(send([plain('Rest'), late, clash]), { code: 'invalid_request' })
    assert.deepEqual(await rows(['Rest', 'Spät']), [])
    assert.deepEqual(await rows(['Vier']), before)
  })

  await suite.test('full lists and tags refuse only their entry, without its reading', async () => {
    await send([plain('Listen'), plain('Tags')])
    await t.admin.query(
      "update data.keyword set lists=array(select 'L'||i from generate_series(1,20) i) where phrase='Listen'",
    )
    await t.admin.query(
      `update data.keyword set tags=array(select 'G'||i from generate_series(1,$1::int) i) where phrase='Tags'`,
      [tagLimit],
    )
    const before = await rows(['Listen', 'Tags'])
    const entries = [
      entry('Listen', 1),
      plain('Sieben'),
      entry('Tags', 2),
      entry('Vier', 44),
      plain('Acht'),
    ]
    const more = { list: 'Liste', tags: ['T3'], tracked: true }
    await assert.rejects(send(entries, more), { code: 'limit_reached' })
    const result = await send(entries, { ...more, skipRefused: true })
    assert.deepEqual(result.refused, [
      { index: 0, reason: 'limit_reached' },
      { index: 2, reason: 'limit_reached' },
      { index: 3, reason: 'conflict' },
    ])
    assert.equal(result.changed, 2)
    assert.deepEqual(
      result.ids,
      (await rows(['Sieben', 'Acht'])).map((row) => row.id),
    )
    assert.deepEqual(await rows(['Listen', 'Tags']), before)
  })

  await suite.test(
    'a full history refuses older readings and drops its oldest for a newer one',
    async () => {
      for (let i = 24; i > 0; i--) await send([entry('Verlauf', i, today - i * day)])
      const result = await send(
        [entry('Verlauf', 99, today - 30 * day), entry('Kurz', 7, today - 30 * day)],
        { skipRefused: true },
      )
      assert.deepEqual(result.refused, [{ index: 0, reason: 'conflict' }])
      assert.equal((await send([entry('Kurz', 8), entry('Verlauf', 0)])).changed, 2)
      const [long, short] = await rows(['Verlauf', 'Kurz'])
      assert.deepEqual(
        long?.volumes,
        Array.from({ length: 24 }, (_, i) => 23 - i),
      )
      assert.deepEqual(short?.volumes, [7, 8])
    },
  )

  await suite.test('two spellings of a purchased keyword both stay marked as its copy', async () => {
    await t.admin.query(
      `insert into data.discovery_metric(workspace_id,market,language,key,phrase,volume,measured_at)
       values($1,'DE','de','garten test','Garten Test',90,$2)`,
      [a, today],
    )
    const phrases = ['Garten-Test', 'Garten Test', 'Garten']
    const { ids } = await send(phrases.map((phrase) => entry(phrase, 90)))
    const copies = await t.admin.query<{ id: string }>(
      'select keyword_id id from billing.discovery_copy where workspace_id=$1',
      [a],
    )
    assert.deepEqual(copies.rows.map((row) => row.id).sort(), ids.slice(0, 2).sort())
  })

  await suite.test('two people importing the same keywords at once save them once', async () => {
    const entries = Array.from({ length: 50 }, (_, i) => entry('gleich ' + i, i))
    const results = await Promise.all([
      send(entries),
      importKeywords(t.app, editor, a, { ...base, entries: entries.toReversed() }),
    ])
    assert.deepEqual(results.map((r) => r.changed).sort(), [0, 50])
    assert.deepEqual(results[0].ids, results[1].ids.toReversed())
  })

  await suite.test('the number of queries does not grow with the entries', async (test) => {
    const { mock } = test.mock.method(Client.prototype, 'query')
    const counted = async (size: number, name: string, tracked: boolean) => {
      mock.resetCalls()
      await send(
        Array.from({ length: size }, (_, i) => entry(name + ' ' + i, i)),
        { tracked, skipRefused: true },
      )
      // The queue may ask the database at any time.
      return mock.calls.filter((call) =>
        JSON.stringify(call.arguments[0]).replace(/[\\"]/g, '').includes('data.keyword'),
      ).length
    }
    for (const tracked of [false, true]) {
      const few = await counted(1, 'wenige', tracked)
      assert.ok(few > 0)
      assert.equal(await counted(importLimit, 'viele', tracked), few)
    }
  })
})

// One connection, so that it keeps its plans from request to request as in a busy server.
const connect = (t: TestSystem) =>
  openDatabase({ url: t.urls.app, role: 'app', epoch: t.epoch, policy, size: 1 })
// Notes how many rows of the keyword tables each transaction has read when it is done writing.
// PostgreSQL adds up the counts of a connection until it reports them, by default once a second.
// Reporting after every transaction keeps the rows of earlier requests out of the next note.
async function noteReads(
  t: TestSystem,
  write: 'insert on data.keyword_reading' | 'update on data.keyword',
) {
  await t.admin.query(`
    alter table data.keyword set (autovacuum_enabled=false);
    alter table data.keyword_reading set (autovacuum_enabled=false);
    alter table data.rank_point set (autovacuum_enabled=false);
    create table data.test_reads(call int generated always as identity,rows int);
    create function data.test_reads() returns trigger language plpgsql security definer as $$
    begin
      insert into data.test_reads(rows) select sum(seq_tup_read+coalesce(idx_tup_fetch,0))
        from pg_stat_xact_all_tables
        where schemaname='data' and relname in ('keyword','keyword_reading','rank_point');
      perform pg_stat_force_next_flush();
      return null;
    end $$;
    create trigger zz_test_reads after ${write} execute function data.test_reads()`)
  return async () => {
    const { rows } = await t.admin.query<{ rows: number }>(
      'select rows from data.test_reads order by call',
    )
    return rows.map((row) => row.rows)
  }
}
// The statistics as they are while a website grows: autovacuum described the small tables, and
// the growth outruns its next pass. Refreshing them later would also drop the kept plans.
const analyze = (t: TestSystem) =>
  t.admin.query('analyze data.keyword, data.keyword_reading, data.rank_point')

await test('saving metrics reads no more rows in a larger table', async (suite) => {
  await using t = await setup()
  await using resources = new AsyncDisposableStack()
  const { a, owner } = t.fixture
  const app = await connect(t)
  resources.defer(() => app.close())
  const reads = await noteReads(t, 'insert on data.keyword_reading')
  let saved = 0
  const send = async (size: number) => {
    const entries = Array.from({ length: size }, (_, i) => entry(`wachstum ${saved + i}`, saved + i))
    const { changed } = await importKeywords(app, owner, a, { ...base, skipRefused: true, entries })
    assert.equal(changed, size)
    saved += size
  }
  await send(10)
  await analyze(t)
  // The connection now makes and keeps its plans for tables of a single page.
  for (let i = 0; i < 8; i++) await send(1)
  for (let i = 0; i < 10; i++) await send(importLimit)
  const all = await reads()
  assert.equal(all.length, 19)
  const requests = all.slice(-10)
  suite.diagnostic(requests.join(' '))
  const [small = 0, large = 0] = [requests[0], requests[9]]
  assert.ok(small > 0)
  assert.ok(large <= small * 1.5, requests.join(' '))
})

// PostgreSQL keeps the plans of the rank triggers per connection. Made for a single changed
// keyword of a small website, they read all positions again for every keyword of a large change.
await test('a change of all keywords follows the growth of the website', async (suite) => {
  await using t = await setup()
  await using resources = new AsyncDisposableStack()
  const { a, owner } = t.fixture
  const size = 300
  // Keywords with one position each.
  const grow = async (from: number, to: number) => {
    await t.admin.query(
      `with k as (insert into data.keyword(workspace_id,phrase,normalized,market,language,device,engine,
           location,source,tracked,lists,created_at,updated_at)
         select $1,'rang '||i,'rang '||i,'DE','de','desktop','google','','manual',false,'{}',$2,$2
         from generate_series($3::int,$4::int) i returning workspace_id,id)
       insert into data.keyword_reading(workspace_id,keyword_id,kind,source,observed_at,value,depth,position,absolute,landing)
       select workspace_id,id,'serp','file',$2::bigint,
         '{"depth":1,"results":[{"absolute":1,"organic":1,"url":"https://rival.example/","title":null}]}',
         10,1,1,'https://garten.example/' from k`,
      [a, today - day, from, to],
    )
    const { rows } = await t.admin.query<{ id: KeywordId }>(
      'select id from data.keyword where workspace_id=$1 order by id',
      [a],
    )
    return rows.map((row) => row.id)
  }
  const assign = async (db: Awaited<ReturnType<typeof connect>>, ids: KeywordId[], topic: string) => {
    const { changed } = await modifyKeywords(db, owner, a, {
      kind: 'bulk',
      input: { selection: { kind: 'ids', ids }, change: { type: 'topic', topic } },
    })
    assert.equal(changed, ids.length)
  }
  const used = await connect(t)
  resources.defer(() => used.close())
  const reads = await noteReads(t, 'update on data.keyword')
  const few = await grow(1, 3)
  await analyze(t)
  for (let i = 0; i < 8; i++) await assign(used, few.slice(0, 1), 'Einzeln ' + i)
  const all = await grow(4, size)
  assert.equal(all.length, size)
  await assign(used, all, 'Alle')
  const fresh = await connect(t)
  resources.defer(() => fresh.close())
  await assign(fresh, all, 'Neu')
  const { rows } = await t.admin.query<{ n: number }>(
    "select count(*)::int n from data.rank_point where workspace_id=$1 and topic='Neu'",
    [a],
  )
  assert.equal(rows[0]?.n, size)
  const noted = await reads()
  assert.equal(noted.length, 10)
  const [kept = 0, made = 0] = noted.slice(-2)
  const both = `${kept} rows read, ${made} on a new connection`
  suite.diagnostic(both)
  assert.ok(made > 0)
  assert.ok(kept <= 3 * made, both)
})
