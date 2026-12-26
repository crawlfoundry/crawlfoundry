// Files of the keyword table and of a research. The rule for bought figures is asked for
// every page. Its own cases are in keyword-channels.test.ts.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  exportService,
  importKeywords,
  exportSources,
  library,
  modifyKeywords,
} from '@crawlfoundry/core'
import { BulkFilter, KeywordId } from '@crawlfoundry/contracts/keywords'
import type { Principal } from '@crawlfoundry/database'
import { setup, type TestSystem } from '../setup.ts'
import { code, denied, world } from './keyword-discovery-fixture.ts'

const service = (t: TestSystem) => exportService(t.app, exportSources(t.app))
type Row = Record<string, unknown>
async function rows(t: TestSystem, actor: Principal, kind: string, filter: Row): Promise<Row[]> {
  const svc = service(t)
  const { a } = t.fixture
  const made = await svc.create(actor, a, { kind, format: 'json', filter })
  const chunks: Uint8Array[] = []
  for await (const chunk of (await svc.open(actor, a, made.id)).body) chunks.push(chunk)
  const content = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Row[]
  assert.equal(content.length, made.rows)
  return content
}

await test('the keyword table is exported completely with its filter and planning', async () => {
  await using t = await setup()
  const { a, b, owner, reader, other } = t.fixture
  const phrases = Array.from({ length: 130 }, (_, i) => 'wort ' + String(i).padStart(3, '0'))
  const { ids } = await importKeywords(t.app, owner, a, {
    market: 'DE',
    language: 'de',
    device: 'desktop',
    location: null,
    engine: 'google',
    source: 'manual',
    list: 'Shop',
    tracked: false,
    maximumCents: 0,
    entries: phrases.map((phrase, i) => ({ phrase, topic: i < 3 ? 'Klein' : null })),
  })
  await modifyKeywords(t.app, owner, a, {
    kind: 'bulk',
    input: {
      selection: { kind: 'ids', ids: [KeywordId.parse(ids[0])] },
      change: { type: 'plan', note: 'Zuerst', priority: 'high' },
    },
  })
  const all = await rows(t, reader, 'keywords.list', {})
  assert.deepEqual(
    all.map((row) => row.keyword),
    phrases,
  )
  assert.deepEqual([all[0]?.note, all[0]?.priority, all[0]?.lists], ['Zuerst', 'high', 'Shop'])
  const part = BulkFilter.parse({ topic: 'Klein' })
  const table = await library(t.app, reader, a, { ...part, page: 1, order: 'phrase', desc: false })
  assert.equal((await rows(t, reader, 'keywords.list', part)).length, table.total)
  await denied('other', () => service(t).create(other, a, { kind: 'keywords.list' }))
  assert.equal((await service(t).create(owner, b, { kind: 'keywords.list' })).rows, 0)
  assert.equal(
    await code(() =>
      service(t).create(owner, a, { kind: 'keywords.list', filter: { order: 'volume' } }),
    ),
    'invalid_request',
  )

  // The last page holds a figure that may not leave the product: no file at all.
  await t.admin.query(`CREATE OR REPLACE FUNCTION data.keyword_csv(w uuid,ids uuid[]) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
    SELECT NOT EXISTS(SELECT FROM data.keyword k WHERE k.workspace_id=w AND k.id=ANY(ids) AND k.phrase='wort 129') $$`)
  assert.equal(await code(() => service(t).create(owner, a, { kind: 'keywords.list' })), 'forbidden')
  assert.equal((await rows(t, reader, 'keywords.list', part)).length, 3)
})

await test('a research is exported like the download of its page', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { a, b, owner, reader, other } = t.fixture
  await w.start()
  await w.confirm(owner, a, 1, await w.discovery.quote(owner, a, 1, { kind: 'metrics' }))
  await w.drain()
  const kind = 'research.keywords'
  const page = await w.discovery.candidates(reader, a, 1, { sort: 'phrase', desc: false, pageSize: 200 })
  const all = await rows(t, reader, kind, { run: 1 })
  assert.deepEqual(
    all.map((row) => [row.keyword, row.volume, row.opportunity]),
    page.rows.map((row) => [row.phrase, row.metrics?.volume ?? null, row.opportunity]),
  )
  const csv = await w.discovery.exportCsv(reader, a, 1, {})
  assert.equal(csv.trim().split('\n').length - 1, all.length)
  const questions = await rows(t, reader, kind, { run: 1, tab: 'questions' })
  assert.equal(questions.length, page.counts.tabs.questions)
  await denied('other', () => service(t).create(other, a, { kind, filter: { run: 1 } }))
  assert.equal(await code(() => service(t).create(owner, b, { kind, filter: { run: 1 } })), 'not_found')

  const withheld = (rule: string) =>
    t.admin.query(`CREATE OR REPLACE FUNCTION data.discovery_csv(w uuid,run_id uuid,keys text[])
      RETURNS SETOF text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
      SELECT k FROM unnest(keys) k WHERE ${rule} $$`)
  await withheld(`k<>'${page.rows[0]!.key}'`)
  assert.equal((await rows(t, reader, kind, { run: 1 })).length, all.length - 1)
  await withheld('false')
  assert.equal(await code(() => service(t).create(owner, a, { kind, filter: { run: 1 } })), 'forbidden')
})
