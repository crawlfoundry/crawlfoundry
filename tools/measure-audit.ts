// Exercise the real roles and storage path with deterministic HTML in place
// of the outbound socket. The Linux installation test measures actual HTTP.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import type { Client } from 'pg'
import { z } from 'zod'
import type { PackageId, AuditId } from '@crawlfoundry/contracts/access'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import {
  createPackage,
  dashboard,
  decidePackage,
  getAuditDetails,
  getAuditSummary,
  getOperation,
  getPackage,
  startAudit,
  workList,
} from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { samples } from '@crawlfoundry/worker/sample'
import { setup } from '../tests/setup.ts'
import { round, distribution, counters } from './stats.ts'

const days = 86400000
const integers = z.record(z.string(), z.coerce.number().int().nonnegative())
async function size(db: Client) {
  const result =
    await db.query(`SELECT relname AS name,pg_table_size(c.oid) AS heap,pg_indexes_size(c.oid) AS indexes
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='data' AND c.relkind='r' ORDER BY relname`)
  return z
    .array(z.object({ name: z.string(), heap: z.coerce.number(), indexes: z.coerce.number() }))
    .parse(result.rows)
}
async function instrument(db: Client) {
  await db.query(`
 CREATE SCHEMA meter;
 CREATE TABLE meter.peak(id serial, runs integer,pages integer,edges integer,refs integer,bytes bigint);
 CREATE FUNCTION meter.observe() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN
  INSERT INTO meter.peak(runs,pages,edges,refs,bytes)
  SELECT count(DISTINCT audit_id),count(*),(SELECT count(*) FROM data.audit_edge),
   (SELECT count(*) FROM data.edge_template),
   (SELECT sum(pg_total_relation_size(c.oid)) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
     WHERE n.nspname='data' AND c.relkind='r')
  FROM data.audit_page;
  RETURN NULL;
 END $$;
 CREATE TRIGGER before_trim AFTER INSERT ON data.audit_edge FOR EACH STATEMENT EXECUTE FUNCTION meter.observe()`)
}
const path = (index: number) => (index === 0 ? '/' : '/section/' + index + '/')
function page(index: number, size: number, day: number) {
  const dense = size === 25
  const links = (start: number, total: number) =>
    Array.from({ length: total }, (_, i) => {
      const destination = (start + i) % size
      return '<a href="' + path(destination) + '">Section ' + destination + '</a>'
    }).join('')
  return (
    '<html lang="en">' +
    (index === 1 && day < 3 ? '' : '<title>Page ' + index + '</title>') +
    '<meta name="description" content="Sample"><h1>Story</h1><nav>' +
    links(0, dense ? 20 : 4) +
    '</nav><main>' +
    links(index, dense ? 14 : 2) +
    '</main><footer><nav>' +
    links(dense ? 10 : 2, dense ? 15 : 3) +
    '</nav></footer>'
  )
}
async function measure(pages: 5 | 25) {
  await using t = await setup()
  const { a: workspaceId, editor } = t.fixture
  const db = t.admin
  const worker = await t.worker()
  const input = { mode: 'http', pageLimit: 25 } as const
  const startAt = Date.now() - 3 * days - 1000
  const linksPerPage = pages === 25 ? 49 : 9
  let requests = 0
  let bytes = 0
  try {
    await authorizedHttps(t, db, worker)
    await instrument(db)
    const before = await counters(db)
    const empty = await size(db)
    const elapsed: number[] = []
    const run = async (day: number, packageId?: PackageId) => {
      const html = new Map(Array.from({ length: pages }, (_, i) => [path(i), page(i, pages, day)]))
      const source = samples(undefined, ({ path }) => {
        const content = html.get(path)
        assert.ok(content)
        requests++
        bytes += Buffer.byteLength(content)
        return Promise.resolve({ ok: true, status: 200, html: content, path, redirects: 0 })
      })
      const clock = () => startAt + day * days
      const start = performance.now()
      const { operationId } = await startAudit(
        t.app,
        editor,
        workspaceId,
        randomUUID(),
        { ...input, ...(packageId ? { packageId } : {}) },
        undefined,
        clock,
      )
      await processAudit(worker, source, operationId, clock)
      const result = await getOperation(t.app, editor, workspaceId, operationId)
      assert.equal(result.status, 'completed')
      assert.ok(result.auditId)
      elapsed.push(round(performance.now() - start))
      const row = await getAuditDetails(t.app, editor, { workspaceId, auditId: result.auditId })
      assert.equal(row.summary.coverage, 'complete')
      assert.equal(row.pages.length, pages)
      assert.equal(row.summary.findingCount, day === 3 ? 0 : 1)
      assert.equal(
        row.pages.reduce((total, page) => total + page.outgoing, 0),
        pages * linksPerPage,
      )
      return row
    }
    const first = await run(0)
    const issue = first.pages.flatMap((p) => p.findings)[0]
    assert.equal(issue?.rule, 'title_missing')
    const task = await createPackage(t.app, editor, workspaceId, {
      auditId: first.summary.auditId,
      rule: issue.rule,
      urlId: issue.urlId,
    })
    const target = { workspaceId, packageId: task.packageId }
    await decidePackage(t.app, editor, target, { decision: 'applied' })
    await run(1, task.packageId)
    const recent = await run(2, task.packageId)
    const read = async (auditId: AuditId, n: number) => {
      const values: Record<string, number[]> = {}
      const actions = {
        dashboard: () => dashboard(t.app, editor),
        summary: () => getAuditSummary(t.app, editor, { workspaceId, auditId }),
        details: () => getAuditDetails(t.app, editor, { workspaceId, auditId }),
        board: () => workList(t.app, editor, workspaceId),
      }
      for (let i = 0; i < n; i++)
        for (const [key, load] of Object.entries(actions)) {
          const start = performance.now()
          await load()
          ;(values[key] ??= []).push(performance.now() - start)
        }
      return Object.fromEntries(Object.entries(values).map(([name, v]) => [name, distribution(v)]))
    }
    await read(recent.summary.auditId, 5)
    const [, interactive] = await Promise.all([
      run(3, task.packageId),
      read(recent.summary.auditId, 100),
    ])
    const current = await getPackage(t.app, editor, target)
    assert.deepEqual(current.before, task.before)
    assert.equal(current.state, 'fixed')
    await assert.rejects(
      getAuditDetails(t.app, editor, { workspaceId, auditId: first.summary.auditId }),
      { code: 'detail_expired' },
    )
    const rows = integers.parse(
      (
        await db.query(`SELECT
   (SELECT count(*) FROM data.audit_page) AS pages,
   (SELECT count(*) FROM data.url_ref) AS urls,
   (SELECT count(*) FROM data.audit) AS summaries,
   (SELECT count(*) FROM data.evidence) AS proofs,
   (SELECT count(*) FROM data.edge_template) AS refs,
   (SELECT sum(cardinality(issues)) FROM data.audit_page) AS findings,
   (SELECT count(*) FROM data.graph) AS logical,
   (SELECT count(*) FROM data.audit_edge) AS edges,
   (SELECT count(*) FROM pg_indexes WHERE schemaname='data') AS indexes`)
      ).rows[0],
    )
    assert.equal(rows.pages, pages * 3)
    assert.equal(rows.logical, linksPerPage * pages * 3)
    assert.equal(rows.refs, 2 * (pages - 1) * 3)
    assert.equal(rows.proofs, 4)
    assert.equal(requests, 4 * pages)
    const peak = integers.parse(
      (await db.query('SELECT runs,pages,edges,refs,bytes FROM meter.peak ORDER BY id DESC LIMIT 1'))
        .rows[0],
    )
    assert.equal(peak.pages, pages * 4)
    await wait(1100)
    const after = await counters(db)
    const tables = await size(db)
    const total = (items: typeof tables) => items.reduce((sum, t) => sum + t.heap + t.indexes, 0)
    const allocated = tables.filter((t) => ['audit_edge', 'edge_template'].includes(t.name))
    const edgeSize = z.coerce
      .number()
      .parse(
        (await db.query<{ avg: string }>('SELECT avg(pg_column_size(e)) AS avg FROM data.audit_edge e'))
          .rows[0]?.avg,
      )
    return {
      pagesPerRun: pages,
      linksPerPage,
      requests,
      inputBytes: bytes,
      admitToResultMs: elapsed,
      interactiveMs: interactive,
      retained: rows,
      beforeFourthCompaction: peak,
      bytes: {
        dataTablesAndIndexes: total(tables),
        initialAllocation: total(empty),
        graphAndIndexes: total(allocated),
        meanStoredEdgeRow: round(edgeSize),
        databaseGrowth: after.database - before.database,
        wal: after.wal - before.wal,
        temp: after.temp - before.temp,
      },
      tempFiles: after.spills - before.spills,
      deadlocks: after.deadlocks - before.deadlocks,
      tables,
    }
  } finally {
    await worker.close()
  }
}

const cases = []
for (const size of [5, 25] as const) cases.push(await measure(size))
console.log(
  JSON.stringify(
    {
      profile: 'local-synthetic-html',
      simulatedDays: 4,
      rendered: false,
      externalRequests: 0,
      resourceFiles: 0,
      peakProcessKiB: process.resourceUsage().maxRSS,
      cases,
    },
    null,
    2,
  ),
)
