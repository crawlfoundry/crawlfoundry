// Files from lists: formats, formulas, who opens a link, limits, expiry and the record.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { z } from 'zod'
import { comparisonId, comparisonRows } from '../capabilities/content.ts'
import { cursorPages, exportService, exportSource, exportSources } from '@crawlfoundry/core'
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

await test('comparison files protect formulas, tenant scope and revoked sources', async () => {
  await using t = await setup()
  const { a, b, owner } = t.fixture
  await comparisonRows({ admin: t.admin, owner, site: a })
  const service = exportService(t.app, exportSources(t.app))
  const request = { kind: 'content.comparison', format: 'json', filter: { id: comparisonId } } as const
  const created = await service.create(owner, a, request)
  const exported = await text((await service.open(owner, a, created.id)).body)
  assert.partialDeepStrictEqual(JSON.parse(exported), [
    {
      phrase: '=SUM(A1)',
      chargedCents: null,
      entries: { amount: '30 Euro' },
      result: { topics: [{ cells: [{ quote: { text: '25 Euro' } }] }] },
    },
  ])
  assert.doesNotMatch(exported, /buyer_hash|private-buyer|orderId|requestHash|stamp/)
  const csv = await service.create(owner, a, { ...request, format: 'csv' })
  assert.ok((await text((await service.open(owner, a, csv.id)).body)).includes('"\'=SUM(A1)"'))
  await assert.rejects(service.open(owner, b, created.id), code('not_found'))
  await assert.rejects(service.create(owner, b, request), code('not_found'))
  await t.admin.query(
    `INSERT INTO jobs.content_comparison_part(workspace_id,organization_id,comparison_id,
      operation_id,request,input_hash,actor,kind,source_id,state)
     SELECT workspace_id,organization_id,id,gen_random_uuid(),request,'hash',actor,'serp',
       gen_random_uuid(),'stored' FROM data.content_comparison WHERE id=$1`,
    [comparisonId],
  )
  await assert.rejects(service.create(owner, a, request), code('not_found'))
})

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

await test('team files recheck roles and websites even after the download has opened', async () => {
  await using t = await setup()
  const { org, editor, owner, a } = t.fixture
  const service = exportService(
    t.app,
    [
      'team.spending',
      'team.activity',
      'automation.runs',
      'reports.list',
      'backlinks.check',
      'ai_visibility.check',
    ].map((kind) =>
      exportSource({
        kind,
        level: 'organization',
        filter: z.strictObject({}),
        open: () => ({ columns, pages: [rows] }),
      }),
    ),
  ).organization
  const assign = async (role: 'admin' | 'member', targets: string[], billing: boolean) => {
    const scope = targets.length ? 'site' : 'all'
    const level = role === 'admin' ? 'manage' : 'read'
    await t.admin.query('SELECT app.assign_member($1,$2,$3)', [
      org,
      editor.subject,
      JSON.stringify({ role, level, scope, targets, billing }),
    ])
  }
  await assign('admin', [], true)
  const activity = await service.create(editor, org, { kind: 'team.activity' })
  const download = await service.open(editor, org, activity.id)
  await assert.rejects(service.open(owner, org, activity.id), code('not_found'))
  await assign('member', [], true)
  await assert.rejects(text(download.body), code('not_found'))
  await assert.rejects(service.open(editor, org, activity.id), code('not_found'))
  const files = []
  for (const kind of ['automation.runs', 'reports.list', 'backlinks.check', 'ai_visibility.check']) {
    const { id } = await service.create(editor, org, { kind })
    files.push({ id, download: await service.open(editor, org, id) })
  }
  const both = await service.create(editor, org, { kind: 'team.spending' })
  await assign('member', [a], true)
  await assert.rejects(service.open(editor, org, both.id), code('not_found'))
  for (const file of files) {
    await assert.rejects(text(file.download.body), code('not_found'))
    await assert.rejects(service.open(editor, org, file.id), code('not_found'))
  }
  const one = await service.create(editor, org, { kind: 'team.spending' })
  assert.ok(await text((await service.open(editor, org, one.id)).body))
  await assign('member', [a], false)
  await assert.rejects(service.open(editor, org, one.id), code('not_found'))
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
