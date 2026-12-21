// The burst is completely due before the first worker connects. The optional
// day mode adds 50,000 requests over wall-clock time, without changing PG time.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { Client } from 'pg'
import { z } from 'zod'
import { Accepted, Dashboard } from '@crawlfoundry/contracts/audit'
import { errorRules, Problem } from '@crawlfoundry/contracts/errors'
import { auditJobs } from '@crawlfoundry/worker/run'
import { local, startWorker } from './local.ts'
import { login } from '../tests/client.ts'
import { distribution, counters, queueDashboard, round, type DashboardRead } from './stats.ts'
import { completedSamples, expectedSample } from './measure-sample.ts'

const profile = z.enum(['burst', 'smoke', 'accelerated', 'day']).parse(process.argv[2] ?? 'burst')
const burst = profile === 'smoke' ? 16 : 1000
const paced = profile === 'day'
const extra = paced || profile === 'accelerated' ? 50000 : 0
const total = burst + extra
const slots = auditJobs(process.env.CF_AUDIT_JOBS)
let peakActive = 0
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
  interactive: DashboardRead[] = []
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
    assert.equal(result.status, errorRules.limit_reached.status)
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
      assert.partialDeepStrictEqual(site.latest, expectedSample)
    }
    for (const job of site.operations) assert.equal(job.workspaceId, site.workspaceId)
  }
  const ms = performance.now() - start
  // No new admissions between this read and inspect. A remaining reservation
  // proves work was pending throughout the read, even if other jobs finished.
  const row = await inspect()
  interactive.push({ ms, held: row.held })
  return row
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
  assert.ok(row.active <= slots)
  peakActive = Math.max(peakActive, row.active)
  return row
}
async function drain(target: number) {
  const deadline = Date.now() + 1_200_000
  for (;;) {
    const row = await read()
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
    const row = await read()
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
const facts = await completedSamples(admin)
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
const reads = queueDashboard(interactive)
console.log(
  JSON.stringify(
    {
      profile,
      externalRequests: 0,
      workers: 1,
      slots,
      peakActive,
      simultaneouslyDue: burst,
      additional: extra,
      replays: repeats,
      durationSeconds: round((end - start) / 1000),
      additionalSeconds: extra ? round((end - drained) / 1000) : 0,
      burstAdmissionMs: round(enqueued - start),
      workerStartupMs: round(connected - enqueued),
      burstDrainMs: round(drained - connected),
      postMs: distribution(admissions),
      ...reads,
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
assert.ok(reads.dashboardMs.p95 < 300, 'Interactive dashboard p95 needs investigation')
