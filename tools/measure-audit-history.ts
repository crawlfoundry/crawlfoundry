// Site Audit history load trial on a fresh local disposable cluster with the
// real migrations. Every stand starts as a real worker crawl of 25 synthetic
// core pages, including production compaction. The stand is then extended to
// the requested size as a labelled local projection (bulk page inserts, links
// through data.store_links). The final phase clones the lab database as a
// local PostgreSQL template and applies the real application restore to the
// clone only. The output is never a product run.
// Link counts: linksPerStand, occurrencesPerStand and distinctLinksPerPage
// describe only the projected sources (src >= core). totalLinksPerStand counts
// every logical edge of a stand including template expansion and the crawled
// core, totalOccurrencesPerStand their occurrences. crawled* is the difference.
// reads.linksAll is the unfocused link explorer: groups per source, target,
// placement and label, which equal the logical edges when all copies of an
// edge share one label.
// Usage: node tools/measure-audit-history.ts [--large] [--trace]
// --trace writes phase progress to stderr. The JSON result on stdout is unchanged.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { Client } from 'pg'
import { z } from 'zod'
import type { AuditId } from '@crawlfoundry/contracts/access'
import { AuditInsightQuery, type PageInsight } from '@crawlfoundry/contracts/audit-insights'
import { Rule, ruleSeverity, type Edge } from '@crawlfoundry/contracts/evidence'
import {
  createPackage,
  dashboard,
  getAuditSummary,
  getAuditDetails,
  getAuditInsights,
  getOperation,
  startAudit,
  workList,
} from '@crawlfoundry/core'
import { fillLinkMetrics, processAudit } from '@crawlfoundry/core/worker'
import { installation, listScopes } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { samples } from '@crawlfoundry/worker/sample'
import { counters, distribution, round } from './stats.ts'
import {
  analyze,
  broken,
  core,
  coreHtml,
  coreOrdinals,
  counted,
  digest,
  edges,
  finish,
  incoming,
  insertPages,
  lab,
  links,
  pagePath,
  standPaths,
  storage,
  storeLinks,
  type Projection,
  type Step,
} from './audit-history-fixture.ts'

const args = z
  .array(z.enum(['--large', '--trace']))
  .refine((flags) => new Set(flags).size === flags.length)
  .safeParse(process.argv.slice(2))
if (!args.success) throw new Error('Usage: node tools/measure-audit-history.ts [--large] [--trace]')
const large = args.data.includes('--large')
const traced = args.data.includes('--trace')

// Progress on stderr only: time since start, phase duration and Node CPU.
// PostgreSQL runs in its own process, so a long phase with little Node CPU
// points at the database.
const began = performance.now()
const seconds = (ms: number) => (ms / 1000).toFixed(2) + ' s'
const note = (message: string) => {
  if (traced)
    process.stderr.write('[trace] +' + seconds(performance.now() - began) + '  ' + message + '\n')
}
const step: Step = async (name, run) => {
  if (!traced) return run()
  note('Beginn ' + name)
  const start = performance.now()
  const cpu = process.cpuUsage()
  let outcome = 'Ende   '
  try {
    return await run()
  } catch (error) {
    outcome = 'Fehler '
    throw error
  } finally {
    const used = process.cpuUsage(cpu)
    note(
      outcome +
        name +
        ' | Dauer ' +
        seconds(performance.now() - start) +
        ' | Node-CPU ' +
        seconds((used.user + used.system) / 1000),
    )
  }
}
const total = large ? 10000 : 400
const stands = 5
const fullStands = 3
const batchPages = large ? 1000 : 100
const repeats = large ? 10 : 3
const days = 86400000
const warnings = Rule.options.filter((rule) => ruleSeverity(rule) === 'warning')
// PostgreSQL casts sums to int and rejects an overflow. No string coercion.
const exact = z.int().nonnegative()

let expectedLinks = 0
let expectedOccurrences = 0
// Projected occurrences per label for the label breakdown of the link explorer.
const expectedLabels = new Map<string, number>()
let fewest = Infinity
let most = 0
for (let index = core; index < total; index++) {
  const own = links(index, total)
  expectedLinks += own.length
  expectedOccurrences += own.reduce((sum, link) => sum + link.copies, 0)
  for (const link of own)
    expectedLabels.set(link.anchor, (expectedLabels.get(link.anchor) ?? 0) + link.copies)
  if (!broken(index)) {
    fewest = Math.min(fewest, own.length)
    most = Math.max(most, own.length)
  }
}
const expectedIncoming = incoming(total)

await using t = await step('Labor starten (Cluster, Migrationen, Testdaten)', () => lab(note))
const { a: workspaceId, editor, reader } = t.fixture
const db = t.admin
const worker = t.worker
// Approved once. Each stand only renews the worker heartbeat of this approval,
// because readiness lapses after 45 s and a projected stand takes longer.
const profile = await step('Lokale Erfassung freigeben', () => authorizedHttps(t, db, worker))

const html = new Map(Array.from({ length: core }, (_, i) => [pagePath(i, 0), coreHtml(i)]))
let requests = 0
const source = samples(undefined, ({ path }) => {
  const content = html.get(path)
  assert.ok(content, 'Crawler requested a path outside the synthetic core')
  requests++
  return Promise.resolve({ ok: true, status: 200, html: content, path, redirects: 0 })
})

const one = async (text: string, values: unknown[]) => counted((await db.query(text, values)).rows)
const pagesOf = (auditId?: string) =>
  auditId
    ? one('SELECT count(*) AS n FROM data.audit_page WHERE workspace_id=$1 AND audit_id=$2', [
        workspaceId,
        auditId,
      ])
    : one('SELECT count(*) AS n FROM data.audit_page WHERE workspace_id=$1', [workspaceId])
const urlRefs = () => one('SELECT count(*) AS n FROM data.url_ref WHERE workspace_id=$1', [workspaceId])
async function edgeState(auditId: string) {
  return {
    edges: await one('SELECT count(*) AS n FROM data.audit_edge WHERE workspace_id=$1 AND audit_id=$2', [
      workspaceId,
      auditId,
    ]),
    templates: await one(
      'SELECT count(*) AS n FROM data.edge_template WHERE workspace_id=$1 AND audit_id=$2',
      [workspaceId, auditId],
    ),
  }
}
const Pid = z.tuple([z.object({ pid: z.int().positive() })])
const Stored = z.tuple([
  z.object({ links: exact, occurrences: exact, allLinks: exact, allOccurrences: exact }),
])

// Terminate a link batch inside its transaction, prove the rollback and let
// the caller store the identical batch again.
async function interrupt(p: Projection, batch: Edge[]) {
  const before = await edgeState(p.auditId)
  const victim = new Client({ connectionString: t.urls.migrate })
  victim.on('error', () => undefined)
  await victim.connect()
  try {
    const [{ pid }] = Pid.parse((await victim.query('SELECT pg_backend_pid() AS pid')).rows)
    await victim.query('BEGIN')
    await victim.query('SELECT data.store_links($1,$2,$3::jsonb)', [
      p.workspaceId,
      p.auditId,
      JSON.stringify(batch.slice(0, Math.ceil(batch.length / 2))),
    ])
    const inside = await victim.query(
      'SELECT count(*) AS n FROM data.audit_edge WHERE workspace_id=$1 AND audit_id=$2',
      [p.workspaceId, p.auditId],
    )
    const partial = counted(inside.rows) - before.edges
    assert.ok(partial > 0)
    const killed = await db.query('SELECT pg_terminate_backend($1) AS ok', [pid])
    assert.deepEqual(killed.rows, [{ ok: true }])
    for (let i = 0; i < 100; i++) {
      if (!(await db.query('SELECT FROM pg_stat_activity WHERE pid=$1', [pid])).rowCount) break
      await wait(50)
    }
    assert.equal((await db.query('SELECT FROM pg_stat_activity WHERE pid=$1', [pid])).rowCount, 0)
    await assert.rejects(victim.query('COMMIT'))
    const after = await edgeState(p.auditId)
    assert.deepEqual(after, before, 'Interrupted batch left rows behind')
    return {
      batchEdges: batch.length,
      uncommittedEdges: partial,
      residualEdges: 0,
      residualTemplates: 0,
    }
  } finally {
    await victim.end().catch(() => undefined)
  }
}

const before = await counters(db)
const initialUrls = await urlRefs()
const startAt = Date.now() - (stands - 1) * days - 60000
const history: { stand: number; auditId: AuditId }[] = []
const timings = []
const batches = Math.ceil((total - core) / batchPages)
let interruption: Awaited<ReturnType<typeof interrupt>> | undefined
let wholeStand: { links: number; occurrences: number } | undefined
for (let stand = 0; stand < stands; stand++) {
  const label = 'Stand ' + (stand + 1) + '/' + stands + ': '
  const clock = () => startAt + stand * days
  const retainedBefore = await pagesOf()
  // Outside the timed crawl. Admission requires a heartbeat younger than 45 s.
  await step(label + 'Worker-Bereitschaft melden', () => installation.heartbeat(worker, true, profile))
  let start = performance.now()
  const auditId = await step(label + 'Erfassung (Crawl, Kompaktierung, Aufbewahrung)', async () => {
    const job = await startAudit(
      t.app,
      editor,
      workspaceId,
      randomUUID(),
      { mode: 'http', pageLimit: core },
      undefined,
      clock,
    )
    await processAudit(worker, source, job.operationId, clock)
    const operation = await getOperation(t.app, editor, workspaceId, job.operationId)
    assert.equal(operation.status, 'completed')
    assert.ok(operation.auditId)
    return operation.auditId
  })
  const crawlMs = performance.now() - start
  const { trimmedPages, map, normalization } = await step(label + 'Erfassung prüfen', async () => {
    const crawled = await getAuditDetails(t.app, editor, { workspaceId, auditId })
    assert.equal(crawled.summary.coverage, 'complete')
    assert.equal(crawled.pages.length, core)
    return {
      trimmedPages: retainedBefore + core - (await pagesOf()),
      ...(await coreOrdinals(db, workspaceId, auditId)),
    }
  })
  const p: Projection = {
    workspaceId,
    auditId,
    stand,
    total,
    normalization,
    ordinal: (index) => (index < core ? (map[index] as number) : index),
  }
  start = performance.now()
  await step(label + 'Seiten projizieren', () => insertPages(db, p))
  const pagesMs = performance.now() - start
  // Planner statistics are refreshed outside the timed phases.
  start = performance.now()
  await step(label + 'Statistiken Seiten (ANALYZE)', () => analyze(db, ['url_ref', 'audit_page']))
  let analyzeMs = performance.now() - start
  start = performance.now()
  for (let from = core, block = 1; from < total; from += batchPages, block++) {
    const batch = edges(p, from, Math.min(total, from + batchPages))
    if (stand === stands - 1 && !interruption)
      interruption = await step(label + 'Abbruchprobe Linkblock ' + block, () => interrupt(p, batch))
    await step(label + 'Linkblock ' + block + '/' + batches, () => storeLinks(db, p, batch))
  }
  const linksMs = performance.now() - start
  start = performance.now()
  await step(label + 'Statistiken Links (ANALYZE)', () => analyze(db, ['audit_edge', 'edge_template']))
  analyzeMs += performance.now() - start
  start = performance.now()
  await step(label + 'Aggregation (eingehende Links, Zähler)', () => finish(db, p, warnings))
  const countsMs = performance.now() - start
  start = performance.now()
  await step(label + 'Linkkennzahlen des projizierten Stands speichern', async () => {
    assert.equal(await fillLinkMetrics(worker), 1)
  })
  const linkMetricsMs = performance.now() - start
  start = performance.now()
  await step(label + 'Statistiken Zähler (ANALYZE)', () =>
    analyze(db, ['audit', 'audit_page', 'audit_link_page', 'audit_link_run']),
  )
  analyzeMs += performance.now() - start

  const physical = await step(label + 'Stand prüfen', async () => {
    assert.equal(await pagesOf(auditId), total)
    // One pass over the whole stand. The projection keeps its previous filter.
    const stored = await db.query(
      `SELECT (count(*) FILTER (WHERE src>=$3))::int AS links,
         coalesce(sum(amount) FILTER (WHERE src>=$3),0)::int AS occurrences,
         count(*)::int AS "allLinks",coalesce(sum(amount),0)::int AS "allOccurrences"
       FROM data.graph WHERE workspace_id=$1 AND audit_id=$2`,
      [workspaceId, auditId, core],
    )
    const [totals] = Stored.parse(stored.rows)
    assert.equal(totals.links, expectedLinks)
    assert.equal(totals.occurrences, expectedOccurrences)
    const crawledLinks = totals.allLinks - totals.links
    assert.ok(crawledLinks > 0, 'Crawled core stored no links')
    assert.ok(totals.allOccurrences - totals.occurrences >= crawledLinks)
    return {
      ...(await edgeState(auditId)),
      whole: { links: totals.allLinks, occurrences: totals.allOccurrences },
    }
  })
  // Same crawl and projection in every stand, so the same logical edges and occurrences.
  assert.deepEqual(physical.whole, wholeStand ?? physical.whole, label + 'link totals differ')
  wholeStand = physical.whole
  history.push({ stand, auditId })
  timings.push({
    stand,
    crawlAndCompactMs: round(crawlMs),
    trimmedPages,
    projectPagesMs: round(pagesMs),
    projectLinksMs: round(linksMs),
    countsMs: round(countsMs),
    linkMetricsMs: round(linkMetricsMs),
    analyzeMs: round(analyzeMs),
    storedEdgeRows: physical.edges,
    templateRows: physical.templates,
  })
}
assert.ok(interruption)
const standTotals = wholeStand
assert.ok(standTotals)
const crawledOccurrences = standTotals.occurrences - expectedOccurrences

// The newest three runs keep individual links. All five retain pages and metrics.
const current = history.at(-1)
const previous = history.at(-2)
assert.ok(current && previous)
const reduced = history.slice(0, -fullStands)
const live = new Set(history.flatMap((run) => standPaths(run.stand, total)))
const actualUrls = await step('Bereinigung prüfen', async () => {
  for (const run of history) {
    const key = [workspaceId, run.auditId]
    assert.equal(await pagesOf(run.auditId), total)
    assert.equal(
      await one(
        'SELECT count(*) AS n FROM data.audit_link_page WHERE workspace_id=$1 AND audit_id=$2',
        key,
      ),
      total,
    )
    const result = await db.query(
      'SELECT links_removed_at IS NOT NULL AS reduced FROM data.audit_link_run WHERE workspace_id=$1 AND audit_id=$2',
      key,
    )
    assert.deepEqual(result.rows, [{ reduced: reduced.includes(run) }])
    if (reduced.includes(run)) assert.deepEqual(await edgeState(run.auditId), { edges: 0, templates: 0 })
  }
  const urls = await urlRefs()
  assert.equal(urls, initialUrls + live.size, 'Unexpected URL references after retention')
  return urls
})

// Late URL slice and linked data through the current readers.
const [scope] = await step('Leser: Zugriffsbereich laden', () =>
  t.app.read(reader, (tx) => listScopes(tx, workspaceId)),
)
assert.ok(scope)
const actor = { ...reader, expectedAccess: scope.stamp }
const target = { workspaceId, auditId: current.auditId }
const ask = async (name: string, query: unknown) => {
  try {
    return await getAuditInsights(t.app, actor, target, AuditInsightQuery.parse(query))
  } catch (cause) {
    throw new Error('Reader ' + name + ' failed', { cause })
  }
}
const indexOf = new Map(standPaths(current.stand, total).map((path, index) => [path, index]))
const firstWindow = await step('Leser: erste Inventarseite', () =>
  ask('inventory', { part: 'inventory' }),
)
assert.ok(firstWindow.part === 'inventory' && firstWindow.rows.length > 0)
assert.equal(firstWindow.total, total)
const lastPage = Math.ceil(total / firstWindow.rows.length)
let focus: PageInsight | undefined
let lateRows = 0
for (let page = lastPage; page > 0 && !focus; page--) {
  const window = await step(
    'Leser: Inventarseite ' + page + '/' + lastPage + ' nach Fokusseite durchsuchen',
    () => ask('inventory', { part: 'inventory', page: String(page) }),
  )
  assert.ok(window.part === 'inventory')
  if (page === lastPage) lateRows = window.rows.length
  for (const row of window.rows)
    assert.ok(indexOf.has(row.path), 'Reader returned a path of another stand')
  focus = window.rows.findLast((row) => {
    const index = indexOf.get(row.path)
    return index !== undefined && index >= core && !broken(index)
  })
}
assert.ok(focus)
const focusIndex = indexOf.get(focus.path) as number
assert.equal(focus.incoming, expectedIncoming[focusIndex])
assert.equal(
  focus.outgoing,
  links(focusIndex, total).reduce((sum, link) => sum + link.copies, 0),
)
const urlId = focus.urlId
// Match measure-audit.ts on the projected data, including a nonempty work list.
// The local sequential samples do not certify concurrent production traffic.
const details = await getAuditDetails(t.app, editor, target)
const finding = details.pages.flatMap((p) => p.findings)[0]
assert.ok(finding)
const task = await createPackage(t.app, editor, workspaceId, {
  auditId: target.auditId,
  urlId: finding.urlId,
  rule: finding.rule,
})
const actions = {
  overview: () => ask('overview', { part: 'overview' }),
  inventoryLate: () => ask('inventoryLate', { part: 'inventory', page: String(lastPage) }),
  page: () => ask('page', { part: 'page', focus: urlId }),
  linksIn: () => ask('linksIn', { part: 'links', focus: urlId, side: 'in' }),
  linksOut: () => ask('linksOut', { part: 'links', focus: urlId, side: 'out' }),
  linkChanges: () => ask('linkChanges', { part: 'linkChanges', before: previous.auditId }),
  directories: () => ask('directories', { part: 'directories' }),
  depth: () => ask('depth', { part: 'depth' }),
  linksAll: () => ask('linksAll', { part: 'links' }),
  dashboard: async () =>
    assert.ok((await dashboard(t.app, editor)).sites.some((s) => s.latest?.auditId === target.auditId)),
  summary: async () => assert.equal((await getAuditSummary(t.app, editor, target)).pagesChecked, total),
  details: async () => assert.deepEqual(await getAuditDetails(t.app, editor, target), details),
  board: async () =>
    assert.ok(
      (await workList(t.app, editor, workspaceId)).packages.some((p) => p.packageId === task.packageId),
    ),
}
const samplesMs: Record<string, number[]> = {}
const last: Record<string, Awaited<ReturnType<typeof ask>>> = {}
for (let i = 0; i < repeats; i++)
  for (const [name, load] of Object.entries(actions))
    await step('Leser Durchlauf ' + (i + 1) + '/' + repeats + ': ' + name, async () => {
      const start = performance.now()
      const result = await load()
      if (result) last[name] = result
      ;(samplesMs[name] ??= []).push(performance.now() - start)
    })
const detail = last.page
assert.ok(detail?.part === 'page' && detail.page.path === focus.path)
const into = last.linksIn
const out = last.linksOut
const changes = last.linkChanges
const depth = last.depth
assert.ok(into?.part === 'links' && into.total > 0)
assert.ok(out?.part === 'links' && out.total > 0)
assert.ok(changes?.part === 'linkChanges' && depth?.part === 'depth')
assert.ok(changes.total > 0, 'Expected evidence of renamed pages between stands')
assert.equal(depth.distribution?.checked, total, 'Depth analysis did not cover the stand')
// Unfocused link explorer against the SQL totals of the whole stand.
const all = last.linksAll
assert.ok(all?.part === 'links' && all.focus === null)
assert.equal(all.occurrences, standTotals.occurrences, 'Explorer occurrences differ from SQL')
if (all.distribution) assert.equal(all.distribution.all, standTotals.occurrences)
// Every logical edge forms at least one label group, every group at least one occurrence.
assert.ok(all.total >= standTotals.links && all.total <= standTotals.occurrences)
// Projected copies share one label, so only the crawled core may add groups.
assert.ok(all.total - expectedLinks <= crawledOccurrences)
const labels = all.anchors
assert.ok(labels, 'Explorer returned no label breakdown')
assert.ok(labels.distinct >= expectedLabels.size)
const topTotal = labels.top.reduce((sum, row) => sum + row.occurrences, 0)
assert.ok(topTotal + labels.unlabelled + (labels.empty ?? 0) <= all.occurrences)
// Projected labels are stored verbatim. Only crawled core occurrences may add to them.
assert.ok(labels.unlabelled + (labels.empty ?? 0) <= crawledOccurrences)
for (const row of labels.top) {
  const projected = expectedLabels.get(row.text) ?? 0
  assert.ok(row.occurrences >= projected && row.occurrences - projected <= crawledOccurrences, row.text)
}
// The top list is complete: no omitted projected label may outrank its last row.
const shown = new Set(labels.top.map((row) => row.text))
const floor = labels.top.at(-1)?.occurrences ?? 0
assert.equal(labels.top.length, Math.min(10, labels.distinct))
for (const [text, projected] of expectedLabels)
  if (!shown.has(text)) assert.ok(projected <= floor, 'Label missing from top list: ' + text)

const { after, tables, retainedPages, fingerprint } = await step(
  'Statistik und Speicher erfassen',
  async () => {
    // Lets the cumulative database statistics catch up.
    await wait(1100)
    const after = await counters(db)
    // Current estimates after cleanup and reads. Exact row counts are reported separately.
    await analyze(db)
    return {
      after,
      tables: await storage(db),
      retainedPages: await pagesOf(),
      fingerprint: await digest(db, workspaceId, current.auditId),
    }
  },
)
const auditBytes = tables.reduce((sum, table) => sum + table.heap + table.indexes, 0)
// Last phase. Releases every lab client and proves the restore on a local clone.
const restored = await t.restoreCopy(
  workspaceId,
  history.map((run) => run.auditId),
  step,
)

console.log(
  JSON.stringify({
    profile: large ? 'large' : 'small',
    labProjection: true,
    productRun: false,
    externalRequests: 0,
    crawlRequests: requests,
    stands,
    pagesPerStand: total,
    crawledPagesPerStand: core,
    distinctLinksPerPage: { min: fewest, max: most },
    linksPerStand: expectedLinks,
    occurrencesPerStand: expectedOccurrences,
    totalLinksPerStand: standTotals.links,
    totalOccurrencesPerStand: standTotals.occurrences,
    crawledLinksPerStand: standTotals.links - expectedLinks,
    crawledOccurrencesPerStand: crawledOccurrences,
    timings,
    interruption,
    reads: {
      lateSlice: { page: lastPage, rows: lateRows, focusOrdinal: focusIndex },
      linksIn: into.total,
      linksOut: out.total,
      linksAll: { groups: all.total, occurrences: all.occurrences, distinctLabels: labels.distinct },
      linkChanges: changes.total,
      depthChecked: depth.distribution?.checked ?? null,
      ms: Object.fromEntries(Object.entries(samplesMs).map(([name, v]) => [name, distribution(v)])),
    },
    cleanup: {
      retainedStands: history.map((run) => run.stand),
      reducedStands: reduced.map((run) => run.stand),
      expiredStands: [],
      retainedPages,
      urlRefs: actualUrls,
      orphanUrlRefs: actualUrls - initialUrls - live.size,
    },
    storage: {
      auditTablesAndIndexes: auditBytes,
      bytesPerRetainedPage: retainedPages ? round(auditBytes / retainedPages) : null,
      tables,
    },
    database: {
      growth: after.database - before.database,
      wal: after.wal - before.wal,
      temp: after.temp - before.temp,
      tempFiles: after.spills - before.spills,
      deadlocks: after.deadlocks - before.deadlocks,
    },
    restore: { ...restored, currentAuditId: current.auditId, currentDigest: fingerprint },
    peakProcessKiB: process.resourceUsage().maxRSS,
  }),
)
// Explicit and traceable. The later `await using` disposal is then a no-op.
await step('Labor schließen (Cluster stoppen, Verzeichnis entfernen)', () => t.close())
