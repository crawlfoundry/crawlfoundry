// Deterministic synthetic site for tools/measure-audit-history.ts. The first
// `core` pages are crawled through the real worker path. Larger stands are a
// labelled local projection: pages via narrow bulk inserts, links through the
// production storage function data.store_links. Never used by the product.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { Client } from 'pg'
import { z } from 'zod'
import type { Edge } from '@crawlfoundry/contracts/evidence'
import { policy } from '@crawlfoundry/core'
import { openDatabase } from '@crawlfoundry/database'
import { restore } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { disposablePostgres } from './postgres.ts'
import { round } from './stats.ts'
import { testDatabase } from './test-database.ts'

export const core = 25
const sections = ['/produkte/', '/magazin/', '/ratgeber/', '/marken/', '/service/', '/ueber-uns/']
const legal = ['/impressum/', '/datenschutz/', '/kontakt/']
const navigation = [1, 2, 3, 4, 5, 6]
const footer = [20, 21, 22]
const hub = (index: number) => 7 + (index % 13)

// Stable paths recur in every stand. About one page in 31 is renamed per stand.
export function pagePath(index: number, stand: number) {
  if (index === 0) return '/'
  if (index <= 6) return sections[index - 1] as string
  if (index <= 19) return '/produkte/kategorie-' + (index - 6) + '/'
  if (index <= 22) return legal[index - 20] as string
  if (index === 23) return '/magazin/archiv/'
  if (index === 24) return '/ratgeber/glossar/'
  const renamed = (index + 7 * stand) % 31 === 0 ? '-s' + stand : ''
  const kind = index % 10
  if (kind <= 5) return '/produkte/kategorie-' + ((index % 13) + 1) + '/artikel-' + index + renamed + '/'
  if (kind <= 7) return '/magazin/' + (2020 + (index % 6)) + '/beitrag-' + index + renamed + '/'
  if (kind === 8) return '/ratgeber/thema-' + (index % 40) + '/teil-' + index + renamed + '/'
  return '/produkte/kategorie-' + ((index % 13) + 1) + '/seite-' + index + renamed + '/'
}
export const broken = (index: number) => index >= core && index % 250 === 125

type Link = { to: number; placement: Edge['placement']; copies: number; flags: number; anchor: string }
const label = (to: number) => 'Bereich ' + to
// 6 shared navigation, 3 shared footer and 4 to 5 individual content links.
// Every fifth page repeats one link, every tenth marks one link nofollow.
export function links(index: number, total: number): Link[] {
  if (broken(index)) return []
  const shared = (placement: Link['placement'], targets: number[]) =>
    targets.map((to) => ({ to, placement, copies: 1, flags: 0, anchor: label(to) }))
  const span = total - core
  const content = [
    { to: hub(index), anchor: 'Kategorie' },
    { to: index > core ? index - 1 : 23, anchor: 'Zurück' },
    { to: index + 1 < total ? index + 1 : core, anchor: 'Weiter' },
    { to: core + ((index * 31) % span), anchor: 'Passend' },
    ...(index % 2 === 0 ? [{ to: core + ((index * 97 + 11) % span), anchor: 'Ebenfalls' }] : []),
  ]
  const seen = new Set<number>()
  const individual: Link[] = []
  for (const [position, link] of content.entries()) {
    if (link.to === index || seen.has(link.to)) continue
    seen.add(link.to)
    individual.push({
      ...link,
      placement: 'content',
      copies: position === 2 && index % 5 === 0 ? 2 : 1,
      flags: position === 3 && index % 10 === 3 ? 1 : 0,
    })
  }
  return [...shared('navigation', navigation), ...individual, ...shared('footer', footer)]
}

// Only links between crawled core pages appear in the HTML seen by the worker.
export function coreHtml(index: number) {
  const anchors = (targets: number[]) =>
    targets.map((to) => '<a href="' + pagePath(to, 0) + '">' + label(to) + '</a>').join('')
  const own =
    index === 0
      ? [...Array.from({ length: 13 }, (_, i) => 7 + i), 23, 24]
      : [...new Set([hub(index), (index % 24) + 1])].filter((to) => to !== index)
  return (
    '<html lang="de"><title>Seite ' +
    index +
    '</title><meta name="description" content="Beschreibung ' +
    index +
    '"><h1>Seite ' +
    index +
    '</h1><nav>' +
    anchors(navigation) +
    '</nav><main>' +
    anchors(own) +
    '</main><footer><nav>' +
    anchors(footer) +
    '</nav></footer></html>'
  )
}

export function standPaths(stand: number, total: number) {
  return Array.from({ length: total }, (_, index) => pagePath(index, stand))
}

// Expected incoming occurrences from projected sources. O(pages * links).
export function incoming(total: number) {
  const counts = new Int32Array(total)
  for (let index = core; index < total; index++)
    for (const link of links(index, total)) counts[link.to] = (counts[link.to] ?? 0) + link.copies
  return counts
}

const Row = z.object({ path: z.string(), ordinal: z.int(), normalization: z.int() })
export async function coreOrdinals(db: Client, workspaceId: string, auditId: string) {
  const { rows } = await db.query(
    `SELECT u.path,p.ordinal,a.normalization FROM data.audit_page p
     JOIN data.url_ref u ON u.workspace_id=p.workspace_id AND u.id=p.url_id
     JOIN data.audit a ON a.workspace_id=p.workspace_id AND a.id=p.audit_id
     WHERE p.workspace_id=$1 AND p.audit_id=$2`,
    [workspaceId, auditId],
  )
  const parsed = z.array(Row).length(core).parse(rows)
  const ordinals = new Map(parsed.map((row) => [row.path, row.ordinal]))
  const map = Array.from({ length: core }, (_, index) => {
    const ordinal = ordinals.get(pagePath(index, 0))
    assert.ok(ordinal !== undefined && ordinal < core, 'Core page was not crawled')
    return ordinal
  })
  return { map, normalization: z.int().parse(parsed[0]?.normalization) }
}

export type Projection = {
  workspaceId: string
  auditId: string
  stand: number
  total: number
  ordinal: (index: number) => number
  normalization: number
}

// Pages beyond the crawled core. Facts are copied from the crawled category page.
export async function insertPages(db: Client, p: Projection) {
  const indices = Array.from({ length: p.total - core }, (_, i) => core + i)
  const paths = indices.map((i) => pagePath(i, p.stand))
  await db.query('BEGIN')
  try {
    await db.query(
      `INSERT INTO data.url_ref(workspace_id,path,normalization)
       SELECT $1,path,$3 FROM unnest($2::text[]) path ON CONFLICT(workspace_id,normalization,path,host) DO NOTHING`,
      [p.workspaceId, paths, p.normalization],
    )
    const inserted = await db.query(
      `INSERT INTO data.audit_page(workspace_id,audit_id,url_id,ordinal,outgoing,status,facts,issues)
       SELECT $1,$2,u.id,x.ord,x.outgoing,x.status,CASE WHEN x.status=200 THEN t.facts END,
         CASE WHEN x.status=200 THEN '{}'::text[] ELSE ARRAY['http_error'] END
       FROM unnest($3::text[],$4::int[],$5::int[],$6::int[],$7::int[]) x(path,ord,status,outgoing,template)
       JOIN data.url_ref u ON u.workspace_id=$1 AND u.normalization=$8 AND u.host=0 AND u.path=x.path
       LEFT JOIN data.audit_page t ON t.workspace_id=$1 AND t.audit_id=$2 AND t.ordinal=x.template`,
      [
        p.workspaceId,
        p.auditId,
        paths,
        indices.map(p.ordinal),
        indices.map((i) => (broken(i) ? 404 : 200)),
        indices.map((i) => links(i, p.total).reduce((sum, link) => sum + link.copies, 0)),
        indices.map((i) => p.ordinal(hub(i))),
        p.normalization,
      ],
    )
    assert.equal(inserted.rowCount, indices.length)
    await db.query('COMMIT')
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  }
}

export function edges(p: Projection, from: number, to: number) {
  const result: Edge[] = []
  for (let index = from; index < to; index++)
    for (const link of links(index, p.total)) {
      const occurrence = { flags: link.flags, anchor: link.anchor, requested: null }
      result.push({
        from: p.ordinal(index),
        to: p.ordinal(link.to),
        placement: link.placement,
        occurrences: Array.from({ length: link.copies }, () => occurrence),
      })
    }
  return result
}

export async function storeLinks(db: Client, p: Projection, batch: Edge[]) {
  await db.query('BEGIN')
  try {
    await db.query('SELECT data.store_links($1,$2,$3::jsonb)', [
      p.workspaceId,
      p.auditId,
      JSON.stringify(batch),
    ])
    await db.query('COMMIT')
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  }
}

// Same incoming aggregation as data.persist_pages, then the run summary counts.
export async function finish(db: Client, p: Projection, warnings: string[]) {
  await db.query('BEGIN')
  try {
    await db.query(
      `WITH counts AS (SELECT dst,sum(amount)::int AS n FROM data.graph
         WHERE workspace_id=$1 AND audit_id=$2 GROUP BY dst)
       UPDATE data.audit_page p SET incoming=c.n FROM counts c
       WHERE p.workspace_id=$1 AND p.audit_id=$2 AND p.ordinal=c.dst AND p.incoming<>c.n`,
      [p.workspaceId, p.auditId],
    )
    const updated = await db.query(
      `UPDATE data.audit a SET pages_checked=x.pages,finding_count=x.findings,warning_count=x.warnings
       FROM (SELECT count(*)::int AS pages,coalesce(sum(cardinality(issues)),0)::int AS findings,
         (SELECT count(*) FROM data.audit_page q CROSS JOIN LATERAL unnest(q.issues) k(rule)
           WHERE q.workspace_id=$1 AND q.audit_id=$2 AND k.rule=ANY($3::text[]))::int AS warnings
         FROM data.audit_page WHERE workspace_id=$1 AND audit_id=$2) x
       WHERE a.workspace_id=$1 AND a.id=$2 AND x.pages=$4`,
      [p.workspaceId, p.auditId, warnings, p.total],
    )
    assert.equal(updated.rowCount, 1)
    // Only the original 25 pages were known at publication. Invalidate those
    // derived rows in this disposable projection before the worker backfills it.
    const key = [p.workspaceId, p.auditId]
    await db.query('DELETE FROM data.audit_link_page WHERE workspace_id=$1 AND audit_id=$2', key)
    await db.query('DELETE FROM data.audit_link_run WHERE workspace_id=$1 AND audit_id=$2', key)
    await db.query(
      'UPDATE data.audit SET stats=data.run_stats($1,$2) WHERE workspace_id=$1 AND id=$2',
      key,
    )
    await db.query('COMMIT')
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  }
}

const count = z.coerce.number().int().nonnegative()
// Exactly one `count(*) AS n` row of a lab query, parsed instead of trusted.
const Counted = z.tuple([z.object({ n: count })]).transform(([row]) => row.n)
export const counted = (rows: unknown) => Counted.parse(rows)

// Audit tables of the lab report. Fixed identifiers, never user input.
const contentTables = [
  'audit_page',
  'audit_edge',
  'edge_template',
  'edge_omission',
  'url_ref',
  'audit_link_page',
  'audit_link_run',
] as const
export const auditTables = ['audit', ...contentTables, 'evidence'] as const
type AuditTable = (typeof auditTables)[number]
const relations = (names: readonly AuditTable[]) => names.map((name) => 'data.' + name).join(',')

// A fresh lab database has no guaranteed autovacuum pass. Large inserts
// refresh the planner statistics explicitly so the timings reflect a
// maintained installation.
export async function analyze(db: Client, names: readonly AuditTable[] = auditTables) {
  await db.query('ANALYZE ' + relations(names))
}

const Relation = z.object({
  name: z.enum(auditTables),
  estimatedRows: z.coerce.number(),
  heap: count,
  indexes: count,
  indexCount: count,
  deadRows: count,
  seqScans: count,
  indexScans: count,
})
// Exact row counts next to the planner estimate, heap and index bytes and the
// cumulative scan statistics of every listed table.
export async function storage(db: Client, names: readonly AuditTable[] = auditTables) {
  const { rows } = await db.query(
    `SELECT c.relname AS name,c.reltuples AS "estimatedRows",pg_table_size(c.oid) AS heap,
      pg_indexes_size(c.oid) AS indexes,(SELECT count(*) FROM pg_index i WHERE i.indrelid=c.oid) AS "indexCount",
      coalesce(s.n_dead_tup,0) AS "deadRows",coalesce(s.seq_scan,0) AS "seqScans",coalesce(s.idx_scan,0) AS "indexScans"
     FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
     LEFT JOIN pg_stat_user_tables s ON s.relid=c.oid
     WHERE n.nspname='data' AND c.relkind='r' AND c.relname=ANY($1::text[])
     ORDER BY c.relname`,
    [names],
  )
  const result = []
  for (const table of z.array(Relation).length(names.length).parse(rows)) {
    const exact = await db.query('SELECT count(*) AS n FROM data.' + table.name)
    result.push({
      ...table,
      rows: counted(exact.rows),
      estimatedRows: Math.max(0, Math.round(table.estimatedRows)),
    })
  }
  return result
}

// Per stored row sha256 over its complete jsonb text (IDs, URLs, facts, status,
// edge extras). The fixed-length row hashes are sorted bytewise and hashed
// again. One linear aggregation per physical table, no graph expansion.
const rowDigest = (rows: string) =>
  `SELECT count(*) AS "rows",encode(sha256(coalesce(string_agg(h,''::bytea ORDER BY h),''::bytea)),'hex') AS digest
   FROM (SELECT sha256(convert_to(to_jsonb(x)::text,'UTF8')) AS h FROM ${rows}) r`
const standRows = {
  pages: 'data.audit_page x WHERE x.workspace_id=$1 AND x.audit_id=$2',
  edges: 'data.audit_edge x WHERE x.workspace_id=$1 AND x.audit_id=$2',
  templates: 'data.edge_template x WHERE x.workspace_id=$1 AND x.audit_id=$2',
  omissions: 'data.edge_omission x WHERE x.workspace_id=$1 AND x.audit_id=$2',
  metrics: 'data.audit_link_page x WHERE x.workspace_id=$1 AND x.audit_id=$2',
  listing: 'data.audit_link_run x WHERE x.workspace_id=$1 AND x.audit_id=$2',
  urls: `data.url_ref x WHERE x.workspace_id=$1 AND x.id IN
    (SELECT p.url_id FROM data.audit_page p WHERE p.workspace_id=$1 AND p.audit_id=$2)`,
}
const Part = z.object({ rows: count, digest: z.string().regex(/^[0-9a-f]{64}$/) })
const Fingerprint = z.object({
  pages: Part,
  edges: Part,
  templates: Part,
  omissions: Part,
  metrics: Part,
  listing: Part,
  urls: Part,
})

// Fingerprint of one stand. The restore phase compares it between the lab
// database and its restored local clone.
export async function digest(db: Client, workspaceId: string, auditId: string) {
  const parts: Record<string, unknown> = {}
  for (const [part, rows] of Object.entries(standRows))
    parts[part] = (await db.query(rowDigest(rows), [workspaceId, auditId])).rows[0]
  return Fingerprint.parse(parts)
}
const activeStatus = ['queued', 'running', 'acceptance_unknown']
const pendingDelivery = ['created', 'retry', 'active']
// Exact row counts of the complete lab database across all workspaces.
const tables = [...auditTables.map((name) => 'data.' + name), 'jobs.operation']

// Close at most once. A repeated call during cleanup waits for the first
// attempt and does not report its failure a second time.
function once(close: () => Promise<unknown>) {
  let first: Promise<void> | undefined
  return () => {
    if (first) return first.catch(() => undefined)
    first = close().then(() => undefined)
    return first
  }
}

async function snapshot(db: Client, workspaceId: string, auditIds: string[]) {
  const rows: Record<string, number> = {}
  for (const table of tables)
    rows[table] = counted((await db.query('SELECT count(*) AS n FROM ' + table)).rows)
  const stands = []
  for (const auditId of auditIds) stands.push({ auditId, ...(await digest(db, workspaceId, auditId)) })
  // Content tables only. Cumulative scan statistics start empty in a clone.
  const content = (await storage(db, contentTables)).map(({ name, rows, heap, indexes }) => ({
    name,
    rows,
    heap,
    indexes,
  }))
  const size = await db.query('SELECT pg_database_size(current_database()) AS n')
  return {
    rows,
    stands,
    content,
    contentBytes: content.reduce((sum, table) => sum + table.heap + table.indexes, 0),
    bytes: counted(size.rows),
  }
}

const Access = z.object({
  grants: count,
  memberships: count,
  sessions: count,
  activeOperations: count,
  pendingDeliveries: count,
  activeDeliveries: count,
})
async function access(db: Client) {
  const { rows } = await db.query(
    `SELECT (SELECT count(*) FROM app.access_grant WHERE NOT revoked) AS grants,
      (SELECT count(*) FROM app.membership WHERE active) AS memberships,
      (SELECT count(*) FROM auth.session) AS sessions,
      (SELECT count(*) FROM jobs.operation WHERE status::text=ANY($1::text[])) AS "activeOperations",
      (SELECT count(*) FROM pgboss.job WHERE state::text=ANY($2::text[])) AS "pendingDeliveries",
      (SELECT count(*) FROM pgboss.job j JOIN jobs.operation o ON o.id::text=j.id::text
        WHERE j.state::text=ANY($2::text[]) AND o.status::text=ANY($1::text[])) AS "activeDeliveries"`,
    [activeStatus, pendingDelivery],
  )
  return Access.parse(rows[0])
}

const Installation = z.tuple([
  z.object({ epoch: z.string(), paused: z.boolean(), operator: z.string().nullable() }),
])
async function installation(db: Client) {
  const { rows } = await db.query(
    `SELECT epoch::text AS epoch,paused,to_jsonb(i)->>'operator_id' AS operator FROM app.installation i`,
  )
  return Installation.parse(rows)[0]
}

// Short-lived migration session that always ends, also on failure.
async function connected<T>(url: string, run: (db: Client) => Promise<T>) {
  const db = new Client({ connectionString: url })
  try {
    await db.connect()
    return await run(db)
  } finally {
    await db.end()
  }
}

// A paused or rotated installation must refuse the runtime roles.
async function refused(url: string, epoch: string) {
  let opened: Awaited<ReturnType<typeof openDatabase>>
  try {
    opened = await openDatabase({ url, role: 'worker', epoch, policy, onError: () => undefined })
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'recovery_required'
  }
  await opened.close()
  return false
}

// Wait until no other client session uses the source. CREATE DATABASE ...
// TEMPLATE additionally waits a few seconds for the closing probe session.
const idle = (url: string) =>
  connected(url, async (probe) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const { rows } = await probe.query(
        `SELECT count(*) AS n FROM pg_stat_activity WHERE datname=current_database()
         AND pid<>pg_backend_pid() AND backend_type='client backend'`,
      )
      if (counted(rows) === 0) return
      await wait(50)
    }
    throw new Error('Lab sessions remain open')
  })

// Optional progress hook. Runs one named phase and returns its result.
export type Step = <T>(name: string, run: () => Promise<T>) => Promise<T>
const untraced: Step = (_name, run) => run()

// One-off lab stand on a disposable local cluster with a defined lifetime.
// Unlike tests/setup.ts every client closes at most once, so the final phase
// can release the database for a template clone and disposal stays clean on
// success and failure.
// `notice` receives only the error class and code of queue errors as they occur.
export async function lab(notice?: (message: string) => void) {
  const stack = new AsyncDisposableStack()
  const errors: Error[] = []
  const close = async () => {
    await stack.disposeAsync()
    if (errors.length > 0) throw new AggregateError(errors, 'Unexpected queue errors')
  }
  try {
    const pg = await disposablePostgres()
    stack.defer(() => pg.close())
    const { urls, epoch, name } = await testDatabase(pg)
    const fixture = await seed(urls.migrate, epoch)
    const options = {
      epoch,
      policy,
      onError: (error: Error) => {
        errors.push(error)
        const code = 'code' in error && typeof error.code === 'string' ? ' ' + error.code : ''
        notice?.('Warteschlangenfehler ' + errors.length + ': ' + error.name + code)
      },
    }
    const app = await openDatabase({ ...options, url: urls.app, role: 'app' })
    const closeApp = once(() => app.close())
    stack.defer(closeApp)
    const worker = await openDatabase({ ...options, url: urls.worker, role: 'worker' })
    const closeWorker = once(() => worker.close())
    stack.defer(closeWorker)
    // A blocked or runaway lab statement fails instead of stalling the trial.
    const admin = new Client({
      connectionString: urls.migrate,
      statement_timeout: 600000,
      lock_timeout: 60000,
    })
    const closeAdmin = once(() => admin.end())
    stack.defer(closeAdmin)
    await admin.connect()
    let released = false

    // Final phase. Closes every lab client, clones the database as a local
    // PostgreSQL template and applies the application restore to the clone
    // only. The lab clients are unusable afterwards.
    async function restoreCopy(workspaceId: string, auditIds: string[], step: Step = untraced) {
      assert.equal(released, false, 'Lab database was already released')
      released = true
      // The measured storage was captured earlier. Settling dead rows here
      // keeps a later autovacuum pass from truncating the source or the clone
      // between both snapshots, so their byte sizes stay comparable.
      await step('Restore: Inhaltstabellen bereinigen (VACUUM ANALYZE)', () =>
        admin.query('VACUUM (ANALYZE) ' + relations(contentTables)),
      )
      const before = await step('Restore: Ausgangsstand erfassen', async () => ({
        snapshot: await snapshot(admin, workspaceId, auditIds),
        access: await access(admin),
        installation: await installation(admin),
      }))
      assert.ok(before.access.grants > 0 && before.access.memberships > 0, 'Lab has no access to revoke')
      assert.deepEqual(before.installation, { ...before.installation, epoch, paused: false })

      let start = performance.now()
      await step('Restore: Laborverbindungen freigeben', async () => {
        const closed = await Promise.allSettled([closeWorker(), closeApp(), closeAdmin()])
        for (const result of closed)
          if (result.status === 'rejected')
            throw new Error('Lab client did not close', { cause: result.reason })
        await idle(urls.migrate)
      })
      const releaseMs = performance.now() - start

      start = performance.now()
      const copy = await step('Restore: lokale Kopie anlegen', () => pg.create(name))
      const cloneMs = performance.now() - start
      const target = new URL(copy.urls.migrate)
      assert.ok(
        target.hostname === '127.0.0.1' && target.pathname === '/' + copy.name && copy.name !== name,
        'Restore target is not the local clone',
      )

      start = performance.now()
      const restoredEpoch = await step('Restore: Wiederherstellung auf der Kopie', () =>
        restore(copy.urls.migrate, policy),
      )
      const restoreMs = performance.now() - start

      start = performance.now()
      const { after, runtime, source } = await step('Restore: Kopie und Quelle prüfen', async () => ({
        after: await connected(copy.urls.migrate, async (db) => {
          const events = await db.query(
            "SELECT count(*) AS n FROM app.system_event WHERE event='restore_paused' AND target=$1::uuid",
            [restoredEpoch],
          )
          return {
            snapshot: await snapshot(db, workspaceId, auditIds),
            access: await access(db),
            installation: await installation(db),
            events: counted(events.rows),
          }
        }),
        runtime: {
          restoredEpoch: await refused(copy.urls.worker, restoredEpoch),
          previousEpoch: await refused(copy.urls.worker, epoch),
        },
        source: await connected(urls.migrate, installation),
      }))
      const verifyMs = performance.now() - start

      assert.deepEqual(after.snapshot.rows, before.snapshot.rows, 'Restored row counts differ')
      assert.deepEqual(after.snapshot.stands, before.snapshot.stands, 'Restored stand digests differ')
      assert.deepEqual(
        after.snapshot.content,
        before.snapshot.content,
        'Restored content storage differs',
      )
      assert.notEqual(restoredEpoch, epoch)
      assert.deepEqual(after.installation, { epoch: restoredEpoch, paused: true, operator: null })
      assert.equal(after.events, 1)
      assert.deepEqual(
        { ...after.access, pendingDeliveries: 0 },
        {
          grants: 0,
          memberships: 0,
          sessions: 0,
          activeOperations: 0,
          pendingDeliveries: 0,
          activeDeliveries: 0,
        },
        'Restored clone keeps access or active work',
      )
      assert.deepEqual(
        runtime,
        { restoredEpoch: true, previousEpoch: true },
        'Restored clone accepted a runtime',
      )
      assert.deepEqual(source, before.installation, 'Restore changed the source database')

      return {
        method: 'local PostgreSQL template clone with application restore',
        verified: true,
        ms: {
          release: round(releaseMs),
          clone: round(cloneMs),
          restore: round(restoreMs),
          verify: round(verifyMs),
        },
        data: {
          rowsEqual: true,
          digestsEqual: true,
          storageEqual: true,
          rows: after.snapshot.rows,
          stands: after.snapshot.stands,
          content: after.snapshot.content,
          contentBytes: after.snapshot.contentBytes,
          bytesBefore: before.snapshot.bytes,
          bytesAfter: after.snapshot.bytes,
        },
        identity: {
          epochRotated: true,
          paused: true,
          operatorCleared: true,
          restoreEvents: after.events,
        },
        access: { before: before.access, after: after.access },
        runtimeRefused: runtime,
        sourceUnchanged: true,
      }
    }

    return { urls, epoch, fixture, app, worker, admin, restoreCopy, close, [Symbol.asyncDispose]: close }
  } catch (error) {
    await stack.disposeAsync()
    throw error
  }
}
