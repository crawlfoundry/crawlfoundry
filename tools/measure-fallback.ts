// Worker entry point for "node tools/measure-live.ts smoke|full fallback".
// Only the disposable cluster, owner session and paired test sessions provided
// by measure-live.ts are used. The production dashboard chooses every interval.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { workerData } from 'node:worker_threads'
import { Client } from 'pg'
import { z } from 'zod'
import { Accepted } from '@crawlfoundry/contracts/audit'
import { counters, distribution, round } from './stats.ts'
import type { Setup } from './measure-live.ts'
import { View, http, now } from './measure-live-client.ts'
import { publicationLog } from './measure-live-stats.ts'

const t = workerData as Setup
const { origin, a, b, accounts, seconds, budget } = t
assert.equal(new URL(origin).hostname, '127.0.0.1')
type Reading = { start: number; finish: number }
class MeasuredView extends View {
  readonly requests: Reading[] = []
  override async dashboard(init?: RequestInit) {
    const sample = { start: now(), finish: 0 }
    this.requests.push(sample)
    const result = await super.dashboard(init)
    sample.finish = now()
    assert.equal(result.status, 200)
    return result
  }
}
const tabs = accounts.flatMap((account, index) => {
  // View checks every incoming snapshot, including transient results.
  const allowed = index % 2 ? b : a
  return [new MeasuredView(account, origin, a, allowed), new MeasuredView(account, origin, a, allowed)]
})
await using handles = new AsyncDisposableStack()
const db = new Client({ connectionString: t.pg })
await db.connect()
handles.defer(() => db.end())
handles.defer(() => {
  for (const tab of tabs) tab.close()
})
const commits = await publicationLog(db, now)
// Every account reads the same audit. Only even-numbered accounts also see
// the second workspace that gets a concurrent write at the same cadence.
await db.query(
  `INSERT INTO app.assignment(user_id,organization_id,target)
 SELECT id,$2,$3 FROM unnest($1::text[]) WITH ORDINALITY AS u(id,n) WHERE n%2=0`,
  [accounts.map((account) => account.id), t.org, b],
)

function healthy() {
  for (const tab of tabs) if (tab.failure) throw tab.failure
}
async function until(label: string, done: () => boolean) {
  const deadline = now() + 60000
  while (!done()) {
    healthy()
    if (now() > deadline) throw new Error('Timeout waiting for ' + label)
    await wait(15)
  }
  healthy()
}
function checkScopes() {
  assert.equal(new Set(tabs.map((tab) => tab.data?.identity.session)).size, accounts.length)
  for (const [index, tab] of tabs.entries()) {
    const second = Math.floor(index / 2) % 2 === 1
    assert.ok(tab.site)
    assert.equal(tab.data?.sites.length, second ? 2 : 1)
    assert.equal(
      tab.data?.sites.some((site) => site.workspaceId === b),
      second,
    )
    if (index % 2) assert.ok(tab.data?.identity.session === tabs[index - 1]?.data?.identity.session)
  }
}
async function write(site: string, key: string) {
  const start = now()
  const response = await http(origin + '/api/v1/workspaces/' + site + '/audits', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
    headers: { origin, cookie: t.owner, 'content-type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify({ mode: 'sample', pageLimit: 25 }),
  })
  assert.equal(response.status, 202)
  const { operationId } = Accepted.parse(await response.json())
  return { site, key, operationId, start, ms: now() - start }
}
const pauseUntil = async (deadline: number) => {
  while (now() < deadline) await wait(Math.max(1, deadline - now()))
}
for (const tab of tabs) tab.start()
await until('paired open views', () => tabs.every((tab) => tab.ready))
checkScopes()
const before = await counters(db)
// Stagger disconnections over one interval, then exclude the immediate
// reconnect checks from the sustained polling rate and latency distribution.
const interrupted = now()
for (const [i, tab] of tabs.entries()) {
  await pauseUntil(interrupted + (4000 * i) / tabs.length)
  assert.ok(tab.stream)
  tab.stream.interrupt()
}
await pauseUntil(interrupted + 5000)
healthy()
const frameCount = () => tabs.reduce((n, tab) => n + tab.frames, 0)
const frames = frameCount()
const start = now(),
  end = start + seconds * 1000
const inWindow = (ms: number) => ms >= start && ms < end
const interval = (seconds * 1000) / (budget / 2)
// Open-loop arrivals: two independent HTTP submissions every 500 ms. A
// single real queue worker publishes the synthetic three-page sample audits.
const jobs = (
  await Promise.all(
    Array.from({ length: budget / 2 }, async (_, index) => {
      await pauseUntil(start + index * interval)
      return Promise.all([write(a, randomUUID()), write(b, randomUUID())])
    }),
  )
).flat()
await pauseUntil(end)
const windows = tabs.map((tab) => tab.requests.filter((read) => inWindow(read.start)))
const requests = windows.flat()
assert.equal(new Set(jobs.map((job) => job.operationId)).size, budget)
await until(
  'all in-window responses and publications',
  () => requests.every((read) => read.finish > 0) && commits.size === budget,
)
assert.equal(frameCount(), frames, 'Unexpected SSE delivery during fallback')
assert.ok(tabs.every((tab) => tab.stream?.readyState === 0))
assert.ok(
  windows.every((reads) => reads.length > 0),
  'A view did not poll during the measurement',
)
checkScopes()
const publications = jobs.map(({ operationId }) => {
  const commit = commits.get(operationId)
  assert.ok(commit)
  return commit
})
const overlap = publications.filter(({ before, notified }) => inWindow(before) && inWindow(notified))
assert.ok(overlap.length > 0, 'No publication overlapped fallback reads')
const durations = requests.map((read) => read.finish - read.start)
const rate = requests.length / seconds
const histogram = Array.from({ length: seconds }, (_, i) => {
  const from = start + i * 1000
  const within = (time: number) => time >= from && time < from + 1000
  const times = requests.filter((read) => within(read.start)).map((read) => read.finish - read.start)
  return {
    second: i + 1,
    reads: times.length,
    p95: times.length ? distribution(times).p95 : null,
    orders: jobs.filter((job) => within(job.start)).length,
    commitNotifications: overlap.filter((item) => within(item.notified)).length,
  }
})
const facts = z
  .array(z.object({ id: z.uuid(), site: z.uuid(), audit: z.uuid(), revision: z.int() }))
  .parse(
    (
      await db.query(`SELECT j.id,j.workspace_id AS site,a.id AS audit,a.revision AS revision
 FROM jobs.operation j JOIN data.audit a ON j.result_id=a.id AND j.workspace_id=a.workspace_id AND a.operation_id=j.id
 JOIN jobs.intent t ON t.operation_id=j.id AND t.resolved_at IS NOT NULL AND t.receipt IS NOT NULL AND t.attempts=1
 JOIN billing.journal x ON x.operation_id=j.id AND x.entry='capture' AND x.amount=0
 WHERE j.status='completed' AND j.generation=1 AND a.warning_count=1 AND a.finding_count=2
 ORDER BY a.revision DESC`)
    ).rows,
  )
assert.equal(facts.length, budget)
for (const job of jobs)
  assert.ok(facts.some((row) => row.site === job.site && row.id === job.operationId))
const current = (tab: MeasuredView) =>
  tab.data?.sites.every((site) => {
    const latest = facts.find((item) => item.site === site.workspaceId)
    return latest && site.latest?.auditId === latest.audit && site.latest.revision === latest.revision
  })
const stale = tabs.filter((tab) => !current(tab)).length
const reconnect = now()
for (const tab of tabs) tab.stream?.connect()
await until('reconnected current snapshots', () => tabs.every((tab) => tab.ready && current(tab)))
const reconnectMs = now() - reconnect
checkScopes()
// Repeat both keys from the last burst after all captures. A raw operation,
// receipt or booking count alone would miss cross-workspace substitutions.
for (const job of jobs.slice(-2)) {
  const replay = await write(job.site, job.key)
  assert.equal(replay.operationId, job.operationId)
}
const totals = z
  .object({
    operations: z.literal(budget),
    audits: z.literal(budget),
    holds: z.literal(budget),
    captures: z.literal(budget),
  })
  .parse(
    (
      await db.query(`SELECT count(*)::int AS operations,
 (SELECT count(*)::int FROM data.audit) AS audits,
 (SELECT count(*)::int FROM billing.journal WHERE entry='reserve') AS holds,
 (SELECT count(*)::int FROM billing.journal WHERE entry='capture') AS captures
 FROM jobs.operation`)
    ).rows[0],
  )
const after = await counters(db)
assert.equal(after.deadlocks, before.deadlocks)
healthy()
console.log(
  JSON.stringify(
    {
      profile: t.profile,
      accounts: accounts.length,
      views: tabs.length,
      seconds,
      endpoint: 'GET /api/v1/dashboard through response body, real 3–5 s controller timers',
      source: 'local sample audit, HTTP admission, one queue worker, no external calls or cloud load',
      outage: 'HTTP event streams disconnected, no Valkey process or agent workloads',
      transitionReads: tabs
        .flatMap((tab) => tab.requests)
        .filter((read) => read.start >= interrupted && read.start < start).length,
      requestsPerSecond: round(rate),
      fullRateInTarget: t.profile === 'full' ? rate >= 60 && rate <= 100 : null,
      secondsInTarget:
        t.profile === 'full'
          ? histogram.filter((row) => row.reads >= 60 && row.reads <= 100).length
          : null,
      secondsWithReadsAndWrites: histogram.filter(
        (row) => row.reads && row.orders && row.commitNotifications,
      ).length,
      requestsPerView: distribution(windows.map((reads) => reads.length)),
      dashboardHttpMs: distribution(durations),
      dashboardP95Under300ms: durations.filter((ms) => ms < 300).length >= durations.length * 0.95,
      admissionMs: distribution(jobs.map((job) => job.ms)),
      ordersInWindow: jobs.filter((job) => inWindow(job.start)).length,
      publicationsFullyInWindow: overlap.length,
      completionAfterWindowMs: round(Math.max(0, ...publications.map((p) => p.notified - end))),
      staleBeforeReconnect: stale,
      reconnectMs: round(reconnectMs),
      currentAfterReconnect: tabs.length,
      replayedKeys: 2,
      ...totals,
      deadlocks: after.deadlocks - before.deadlocks,
      walBytes: after.wal - before.wal,
      perSecond: histogram,
    },
    null,
    2,
  ),
)
