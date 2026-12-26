// Files from lists: formats, formulas, who opens a link, limits, expiry and the record.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { z } from 'zod'
import { cursorPages, exportService, exportSource } from '@crawlfoundry/core'
import { expireExports } from '@crawlfoundry/core/worker'
import { setup } from '../setup.ts'

type Row = { name: string; value: number | null; day: string; tags: string[] }
const rows: Row[] = [
  { name: '=SUM(A1)', value: -3, day: '2026-12-01', tags: ['a', 'b'] },
  { name: 'Größe "x", y', value: null, day: '2026-12-02', tags: [] },
]
const columns = [
  {
    key: 'name',
    label: { de: 'Name', en: 'Name' },
    kind: 'text' as const,
    value: (row: Row) => row.name,
  },
  {
    key: 'value',
    label: { de: 'Wert', en: 'Value' },
    kind: 'number' as const,
    value: (row: Row) => row.value,
  },
  {
    key: 'day',
    label: { de: 'Tag', en: 'Day' },
    kind: 'date' as const,
    value: (row: Row) => row.day,
  },
]
const sources = [
  exportSource({
    kind: 'test.rows',
    filter: z.strictObject({ from: z.int().min(0).default(0) }),
    open: ({ filter }) => ({
      file: 'rows',
      columns,
      json: ({ name, tags }: Row) => ({ name, tags }),
      pages: cursorPages((cursor) => {
        const at = filter.from + Number(cursor ?? 0)
        const next = at + 1 < rows.length ? String(Number(cursor ?? 0) + 1) : null
        return Promise.resolve({ items: rows.slice(at, at + 1), nextCursor: next })
      }),
    }),
  }),
  exportSource({
    kind: 'test.large',
    filter: z.strictObject({ megabytes: z.int() }),
    open: ({ filter }) => ({
      columns: columns.slice(0, 1),
      pages: Array.from({ length: filter.megabytes }, () => [
        { name: 'x'.repeat(1_048_576), value: null, day: '', tags: [] },
      ]),
    }),
  }),
  exportSource({
    kind: 'test.team',
    level: 'organization',
    filter: z.strictObject({}),
    open: () => ({ columns, pages: [] as Row[][] }),
  }),
]
const code = (code: string) => ({ code })
async function text(body: AsyncIterable<Uint8Array>) {
  const chunks: Uint8Array[] = []
  for await (const chunk of body) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

await test('a list becomes a CSV, JSON or Excel file and opens only for whoever asked', async () => {
  await using t = await setup()
  const svc = exportService(t.app, sources)
  const { a, b, owner, other, org } = t.fixture
  const made = await svc.create(owner, a, { kind: 'test.rows' })
  assert.equal(made.rows, 2)
  assert.match(made.name, /^rows-\d{4}-\d\d-\d\d\.csv$/)
  assert.equal(made.expiresAt - made.at, 86_400_000)
  const csv = await svc.open(owner, a, made.id)
  assert.equal(csv.type, 'text/csv; charset=utf-8')
  assert.equal(
    await text(csv.body),
    '\uFEFF"name","value","day"\r\n"\'=SUM(A1)","-3","2026-12-01"\r\n"Größe ""x"", y",,"2026-12-02"\r\n',
  )
  const json = await svc.create(owner, a, { kind: 'test.rows', format: 'json', filter: { from: 1 } })
  assert.deepEqual(JSON.parse(await text((await svc.open(owner, a, json.id)).body)), [
    { name: 'Größe "x", y', tags: [] },
  ])
  const xlsx = await svc.create(owner, a, { kind: 'test.rows', format: 'xlsx', locale: 'de' })
  assert.equal((await text((await svc.open(owner, a, xlsx.id)).body)).slice(0, 2), 'PK')
  const empty = await svc.organization.create(owner, org, { kind: 'test.team', format: 'json' })
  assert.equal(await text((await svc.organization.open(owner, org, empty.id)).body), '[]\n')

  await assert.rejects(svc.open(owner, b, made.id), code('not_found'))
  await assert.rejects(svc.open(other, a, made.id), code('not_found'))
  await assert.rejects(svc.organization.open(owner, org, made.id), code('not_found'))
  await assert.rejects(svc.open(owner, a, randomUUID()), code('not_found'))
  await assert.rejects(svc.create(other, a, { kind: 'test.rows' }), code('not_found'))
  await assert.rejects(svc.create(owner, a, { kind: 'test.team' }), code('not_found'))
  await assert.rejects(svc.create(owner, a, { kind: 'test.rows', filter: { from: 'x' } }), {
    code: 'invalid_request',
    details: { fields: [{ path: 'filter.from', issue: 'invalid_type' }] },
  })
})

await test('a file of a connection opens for it and its person, not for another connection', async () => {
  await using t = await setup()
  const svc = exportService(t.app, sources)
  const { a, owner } = t.fixture
  const made = await svc.create(owner, a, { kind: 'test.rows' })
  // As if a connection of the same person had asked.
  await t.admin.query('UPDATE app.export_file SET binding=$1', ['grant:' + randomUUID()])
  assert.equal((await svc.open(owner, a, made.id)).file.id, made.id)
  await t.admin.query(`UPDATE app.export_file SET actor='somebody-else'`)
  await assert.rejects(svc.open(owner, a, made.id), code('not_found'))
})

await test('large files are stored in parts, old ones give way and expire', async () => {
  await using t = await setup()
  const svc = exportService(t.app, sources)
  const { a, owner } = t.fixture
  const worker = await t.worker()
  await using end = new AsyncDisposableStack()
  end.defer(() => worker.close())
  const large = await svc.create(owner, a, { kind: 'test.large', filter: { megabytes: 3 } })
  const parts = await t.admin.query('SELECT count(*)::int AS n FROM app.export_part')
  assert.deepEqual(parts.rows, [{ n: 4 }])
  assert.equal((await text((await svc.open(owner, a, large.id)).body)).length, 3 * 1_048_580 + 9)
  await assert.rejects(
    svc.create(owner, a, { kind: 'test.large', filter: { megabytes: 101 } }),
    code('too_large'),
  )
  for (let i = 0; i < 20; i++) await svc.create(owner, a, { kind: 'test.rows' })
  await assert.rejects(svc.open(owner, a, large.id), code('not_found'))
  await t.admin.query('UPDATE app.export_file SET expires_at=1 WHERE rows IS NOT NULL')
  await expireExports(worker)
  const kept = await t.admin.query(
    'SELECT (SELECT count(*) FROM app.export_part)::int AS parts,(SELECT count(*) FROM app.export_file)::int AS files',
  )
  assert.deepEqual(kept.rows, [{ parts: 0, files: 22 }])
  await t.admin.query('UPDATE app.export_file SET at=1')
  await expireExports(worker)
  assert.equal((await t.admin.query('SELECT FROM app.export_file')).rowCount, 0)
})
