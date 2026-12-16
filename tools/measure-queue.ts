// The burst is completely due before the first worker connects. The optional
// day mode adds 50,000 requests over wall-clock time, without changing PG time.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { Client } from 'pg'
import { z } from 'zod'
import { Accepted, Dashboard } from '@crawlfoundry/contracts/audit'
import { Problem } from '@crawlfoundry/contracts/access'
import { local, startWorker } from './local.ts'
import { login } from '../tests/client.ts'
import { distribution, counters, round } from './stats.ts'

const profile = z.enum(['burst', 'smoke', 'accelerated', 'day']).parse(process.argv[2] ?? 'burst')
const burst = profile === 'smoke' ? 16 : 1000
const paced = profile === 'day'
const extra = paced || profile === 'accelerated' ? 50000 : 0
const total = burst + extra
const day = 86400000
await using t = await local({ worker: false })
await using resources = new AsyncDisposableStack()
const admin = new Client({ connectionString: t.urls.migrate })
await admin.connect()
resources.defer(() => admin.end())
const { a, b, c, org } = t.fixture
const budget = randomUUID()
await admin.query("INSERT INTO billing.budget VALUES ($1,'organization',$2,'jobs','lifetime',$3)", [
  budget,
  org,
  total,
])
let cookie = await login(t, 'owner')
const base = t.origin + '/api/v1'
const admissions: number[] = [],
  interactive: number[] = []
const ids = new Set<string>()
let repeats = 0
async function enqueue(index: number, expectDenial = false) {
  const workspace = index % 2 === 0 ? a : b
  const url = base + '/workspaces/' + workspace + '/audits'
  const key = randomUUID()
  const send = () =>
    fetch(url, {
      method: 'POST',
      headers: { cookie, origin: t.origin, 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify({ mode: 'sample', pageLimit: 25 }),
    })
  const before = performance.now()
  const result = await send()
  if (expectDenial) {
    assert.equal(Problem.parse(await result.json()).error, 'limit_reached')
    assert.ok(result.status >= 400)
    return
  }
  assert.equal(result.status, 202)
  const job = Accepted.parse(await result.json())
  assert.ok(job.statusPath.includes('/' + workspace + '/'))
  assert.ok(!ids.has(job.operationId))
  ids.add(job.operationId)
  admissions.push(performance.now() - before)
  if (index % 100 === 0) {
    assert.deepEqual(Accepted.parse(await (await send()).json()), job)
    repeats++
  }
}
async function submit(start: number, n: number) {
  let next = start
  await Promise.all(
    Array.from({ length: Math.min(n, 12) }, async () => {
      while (next < start + n) await enqueue(next++)
    }),
  )
}
async function read() {
  const start = performance.now()
  const result = await fetch(base + '/dashboard', { headers: { cookie } })
  assert.equal(result.status, 200)
  const dashboard = Dashboard.parse(await result.json())
  assert.equal(dashboard.sites.length, 2)
  for (const site of dashboard.sites) {
    assert.notEqual(site.workspaceId, c)
    if (site.latest) {
      assert.equal(site.latest.workspaceId, site.workspaceId)
      assert.equal(site.latest.warningCount, 1)
      assert.equal(site.latest.findingCount, 2)
      assert.equal(site.latest.pagesChecked, 3)
    }
    for (const job of site.operations) assert.equal(job.workspaceId, site.workspaceId)
  }
  interactive.push(performance.now() - start)
}
const meter = z.object({
  queued: z.int(),
  active: z.int(),
  done: z.int(),
  bad: z.int(),
  held: z.int(),
  used: z.int(),
})
async function inspect() {
  const row = meter.parse(
    (
      await admin.query(
        `SELECT
  count(*) FILTER(WHERE status='queued')::int AS queued,
  count(*) FILTER(WHERE status='running')::int AS active,
  count(*) FILTER(WHERE status='completed')::int AS done,
  count(*) FILTER(WHERE status NOT IN('queued','running','completed'))::int AS bad,
  (SELECT reserved FROM billing.counter WHERE budget=$1) AS held,
  (SELECT consumed FROM billing.counter WHERE budget=$1) AS used
  FROM jobs.operation`,
        [budget],
      )
    ).rows[0],
  )
  assert.equal(row.bad, 0)
  assert.equal(row.held, row.queued + row.active)
  assert.equal(row.used, row.done)
  assert.ok(row.used + row.held <= total)
  assert.ok(row.active <= 1)
  return row
}
async function drain(target: number) {
  const deadline = Date.now() + 1_200_000
  for (;;) {
    await read()
    const row = await inspect()
    if (row.done === target) return
    if (Date.now() > deadline) throw new Error('Pending work after drain deadline')
    await wait(profile === 'smoke' ? 50 : 150)
  }
}
const before = await counters(admin)
const start = performance.now()
await submit(0, burst)
assert.equal((await inspect()).queued, burst)
const due = await admin.query(
  "SELECT FROM pgboss.job WHERE name='audit-v1' AND state='created' AND start_after<=now()",
)
assert.equal(due.rowCount, burst)
if (!extra) await enqueue(burst, true)
const enqueued = performance.now()
resources.defer(await startWorker(t.urls.worker, t.epoch))
const connected = performance.now()
await drain(burst)
const drained = performance.now()
let refreshed = Date.now()
const restStart = Date.now()
for (let offset = 0; offset < extra;) {
  if (Date.now() - refreshed > 3600000) {
    cookie = await login(t, 'owner')
    refreshed = Date.now()
  }
  const n = paced ? 1 : Math.min(500, extra - offset)
  if (paced) await wait(Math.max(0, restStart + ((offset + 1) * day) / extra - Date.now()))
  await submit(burst + offset, n)
  offset += n
  if (!paced) await drain(burst + offset)
  if (offset % 1000 === 0) {
    await read()
    const row = await inspect()
    console.error(
      'Additional jobs',
      offset,
      'pending',
      row.held,
      'elapsed seconds',
      round((Date.now() - restStart) / 1000),
    )
  }
}
if (extra) {
  await drain(total)
  await enqueue(total, true)
}
const end = performance.now()
assert.equal(ids.size, total)
await wait(1100)
const after = await counters(admin)
const facts = z
  .array(
    z.object({
      id: z.uuid(),
      site: z.uuid(),
      wait: z.coerce.number().nonnegative(),
      finished: z.coerce.number().nonnegative(),
    }),
  )
  .parse(
    (
      await admin.query(`
 SELECT j.id,j.workspace_id AS site,j.started_at-j.created_at AS wait,t.resolved_at-j.created_at AS finished
 FROM jobs.operation j JOIN data.audit a ON j.result_id=a.id AND j.workspace_id=a.workspace_id AND a.operation_id=j.id
 JOIN jobs.intent t ON t.operation_id=j.id AND t.resolved_at IS NOT NULL AND t.receipt IS NOT NULL AND t.attempts=1
 JOIN billing.journal x ON x.operation_id=j.id AND x.entry='capture' AND x.amount=0
 WHERE j.status='completed' AND j.generation=1 AND a.warning_count=1 AND a.finding_count=2`)
    ).rows,
  )
assert.equal(facts.length, total)
for (const job of facts) assert.ok(ids.delete(job.id))
assert.equal(ids.size, 0)
const sites = [a, b].map((site) => {
  const rows = facts.filter((f) => f.site === site)
  assert.equal(rows.length, total / 2)
  return {
    completed: rows.length,
    startDelayMs: distribution(rows.map((r) => r.wait)),
    toReceiptMs: distribution(rows.map((r) => r.finished)),
  }
})
const pending = await admin.query("SELECT FROM pgboss.job WHERE name='audit-v1' AND state<>'completed'")
assert.equal(pending.rowCount, 0)
assert.equal(after.deadlocks, before.deadlocks)
const reads = distribution(interactive)
console.log(
  JSON.stringify(
    {
      profile,
      externalRequests: 0,
      workers: 1,
      simultaneouslyDue: burst,
      additional: extra,
      replays: repeats,
      durationSeconds: round((end - start) / 1000),
      additionalSeconds: extra ? round((end - drained) / 1000) : 0,
      burstAdmissionMs: round(enqueued - start),
      workerStartupMs: round(connected - enqueued),
      burstDrainMs: round(drained - connected),
      postMs: distribution(admissions),
      dashboardMs: reads,
      sites,
      completed: total,
      lost: 0,
      overLimit: 0,
      deadlocks: 0,
      walBytes: after.wal - before.wal,
      temporaryBytes: after.temp - before.temp,
      databaseGrowth: after.database - before.database,
    },
    null,
    2,
  ),
)
assert.ok(reads.p95 < 300, 'Interactive dashboard p95 needs investigation')
