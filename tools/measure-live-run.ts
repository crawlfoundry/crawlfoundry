import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { workerData } from 'node:worker_threads'
import { Client } from 'pg'
import { z } from 'zod'
import { errorRules, Problem } from '@crawlfoundry/contracts/errors'
import { Accepted, type Operation } from '@crawlfoundry/contracts/audit'
import { counters, distribution, round } from './stats.ts'
import type { Setup } from './measure-live.ts'
import { View, http, now } from './measure-live-client.ts'
import { visibility, publicationLog } from './measure-live-stats.ts'

const t = workerData as Setup
const { origin, a, b, accounts } = t
const base = origin + '/api/v1'
const tabs = accounts.flatMap((account) => [
  new View(account, origin, a, b),
  new View(account, origin, a, b),
])
await using resources = new AsyncDisposableStack()
const db = new Client({ connectionString: t.pg })
await db.connect()
resources.defer(() => db.end())
resources.defer(() => {
  for (const tab of tabs) tab.close()
})

const publications = await publicationLog(db, now)

function healthy() {
  for (const tab of tabs) if (tab.failure) throw tab.failure
}
async function until(label: string, done: () => boolean) {
  const deadline = now() + 60_000
  while (!done()) {
    healthy()
    if (now() > deadline) {
      const open = tabs.filter((tab) => tab.stream?.readyState === 1).length
      const ready = tabs.filter((tab) => tab.ready).length
      const pending = tabs.reduce((count, tab) => count + tab.pending, 0)
      throw new Error(
        `Timeout waiting for ${label} (${open} streams, ${ready} ready, ${pending} dashboard requests pending)`,
      )
    }
    await wait(10)
  }
  healthy()
}
function connected() {
  return tabs.every((tab) => tab.ready)
}
const headers = { origin, 'content-type': 'application/json' }
async function order(key: string) {
  const response = await http(base + '/workspaces/' + a + '/audits', {
    method: 'POST',
    headers: { ...headers, cookie: t.owner, 'Idempotency-Key': key },
    body: JSON.stringify({ mode: 'sample', pageLimit: 25 }),
  })
  if (response.status === errorRules.limit_reached.status) {
    assert.equal(Problem.parse(await response.json()).error, 'limit_reached')
    return null
  }
  assert.equal(response.status, 202)
  return Accepted.parse(await response.json())
}
const runs: Record<string, unknown>[] = []
async function measure(mode: 'identical' | 'individual' | 'lost' | 'fallback') {
  const started = now()
  const counts = tabs.map((tab) => tab.durations.length)
  const frames = tabs.reduce((total, t) => total + t.frames, 0)
  if (mode === 'lost') for (const tab of tabs) tab.lose = true
  // The final two distinct requests contend for a single remaining quota.
  const keys = mode === 'fallback' ? [randomUUID(), randomUUID()] : [randomUUID()]
  const responses = await Promise.all(keys.map(order))
  const jobs = responses.filter((r) => r !== null)
  assert.equal(jobs.length, 1)
  const job = jobs[0]
  assert.ok(job)
  await until('commit', () => publications.has(job.operationId))
  const publication = publications.get(job.operationId)
  assert.ok(publication)
  const expected = z
    .object({ audit: z.uuid(), revision: z.int() })
    .parse(
      (
        await db.query(
          'SELECT id AS audit,revision FROM data.audit WHERE operation_id=$1 AND workspace_id=$2',
          [job.operationId, a],
        )
      ).rows[0],
    )
  if (mode !== 'fallback')
    await until('completion frames', () => tabs.every((tab) => tab.signals.has(expected.revision)))
  if (mode === 'lost') {
    for (const tab of tabs) {
      assert.ok(!tab.observations.has(expected.audit))
      tab.lose = false
      tab.stream?.interrupt()
    }
  }
  const deadline = now() + 60_000
  while (tabs.some((tab) => !tab.observations.has(expected.audit)) && now() < deadline) {
    healthy()
    await wait(10)
  }
  healthy()
  const stats = visibility(
    publication,
    expected,
    tabs.map((tab) => tab.observations.get(expected.audit)),
  )
  const elapsedMs = now() - started
  const requests = tabs.flatMap((tab, i) => tab.durations.slice(counts[i]))
  const signals = tabs.flatMap((tab) => {
    const at = tab.signals.get(expected.revision)
    return at === undefined ? [] : [at - publication.before]
  })
  const report = {
    mode,
    ...stats,
    elapsedMs: round(elapsedMs),
    completionFrameUpperMs: signals.length ? distribution(signals) : null,
    dashboardHttpMs: requests.length ? distribution(requests) : null,
    dashboardP95Under300ms:
      requests.length > 0 && requests.filter((ms) => ms < 300).length >= requests.length * 0.95,
    dashboardRequestsPerSecond: round((requests.length * 1000) / elapsedMs),
    eventFrames: tabs.reduce((total, t) => total + t.frames, 0) - frames,
  }
  runs.push(report)
  console.error(JSON.stringify(report))
  assert.equal(stats.missed, 0, 'Missed live updates')
  await until('settled dashboard', () =>
    tabs.every(
      (tab) =>
        (mode === 'fallback' || tab.pending === 0) && tab.site?.latest?.auditId === expected.audit,
    ),
  )
  if (mode === 'identical' || mode === 'individual') assert.ok(connected())
  for (const tab of tabs) {
    const operation: Operation | undefined = tab.site?.operations.find(
      (op) => op.operationId === job.operationId,
    )
    assert.equal(operation?.status, 'completed')
    assert.equal(operation.auditId, expected.audit)
  }
  if (mode === 'fallback') {
    for (const tab of tabs) tab.stream?.connect()
    await until('stream reconnection', connected)
    assert.deepEqual(await Promise.all(keys.map(order)), responses)
  }
}

async function individual() {
  const original = tabs.map((tab) => tab.site?.accessRevision)
  for (const tab of tabs) {
    assert.equal(tab.data?.sites.length, 1)
    assert.equal(tab.site?.canStart, false)
  }
  const ids = accounts.map((actor) => actor.id)
  // Re-authorize the same signed-in users through customer or direct grants
  // with read/edit access, and an additional site for half the accounts.
  await db.query('BEGIN')
  await db.query('DELETE FROM app.assignment WHERE organization_id=$1 AND user_id=ANY($2)', [t.org, ids])
  await db.query(
    `UPDATE app.membership m SET
    scope=CASE WHEN n%2=1 THEN 'customer' ELSE 'site' END,
    level=CASE WHEN n%2=1 THEN 'edit' ELSE 'read' END
    FROM unnest($1::text[]) WITH ORDINALITY AS u(id,n) WHERE m.user_id=u.id AND m.organization_id=$2`,
    [ids, t.org],
  )
  await db.query(
    `INSERT INTO app.assignment(user_id,organization_id,target)
    SELECT id,$2::uuid,CASE WHEN n%2=1 THEN $3::uuid ELSE $4::uuid END
    FROM unnest($1::text[]) WITH ORDINALITY AS u(id,n)
    UNION ALL SELECT id,$2::uuid,CASE WHEN n%2=1 THEN $5::uuid ELSE $6::uuid END
    FROM unnest($1::text[]) WITH ORDINALITY AS u(id,n) WHERE (n-1)%4>=2`,
    [ids, t.org, t.customerA, a, t.customerB, b],
  )
  await db.query('COMMIT')
  await until(
    'individual permissions',
    () => connected() && tabs.every((tab, i) => tab.site && tab.site.accessRevision !== original[i]),
  )
  for (const [index, tab] of tabs.entries()) {
    const n = Math.floor(index / 2)
    assert.equal(tab.site?.canStart, n % 2 === 0)
    assert.equal(tab.data?.sites.length, n % 4 >= 2 ? 2 : 1)
    assert.equal(
      tab.data?.sites.some((site) => site.workspaceId === b),
      n % 4 >= 2,
    )
    if (index % 2 === 1) assert.equal(tab.site?.accessRevision, tabs[index - 1]?.site?.accessRevision)
  }
  assert.equal(new Set(tabs.map((tab) => tab.site?.accessRevision)).size, accounts.length)
}

async function revoke() {
  const first = tabs[0]
  assert.ok(first?.site?.latest && first.data)
  const pair = tabs.slice(0, 2)
  const previous = first.data.identity.session
  const site = first.site
  const audit = site.latest
  assert.ok(audit)
  const gate = Promise.withResolvers<void>()
  first.hold = gate.promise
  first.refresh()
  await until('delayed authorized response', () => first.held)
  const start = now()
  const removed = await db.query(
    'DELETE FROM app.assignment WHERE organization_id=$1 AND user_id=$2 AND target=$3',
    [t.org, first.account.id, t.customerA],
  )
  assert.equal(removed.rowCount, 1)
  const access = await http(base + '/workspaces/' + a + '/audits/' + audit.auditId, {
    headers: {
      cookie: first.account.cookie,
      'X-Crawl-Session': previous,
      'X-Crawl-Access': site.accessRevision,
    },
  })
  assert.equal(access.status, 404)
  assert.equal(Problem.parse(await access.json()).error, 'not_found')
  await until('lost customer grant', () => pair.every((tab) => tab.data?.sites.length === 0))
  const revokeMs = round(now() - start)
  for (const tab of pair) tab.denied = true
  gate.resolve()
  await until('late dashboard discarded', connected)
  assert.ok(pair.every((tab) => !tab.site))
  const logout = await http(base + '/logout', {
    method: 'POST',
    headers: { ...headers, cookie: first.account.cookie, 'X-Crawl-Session': previous },
  })
  assert.equal(logout.status, 200)
  await logout.arrayBuffer()
  await until('signed out', () => pair.every((tab) => tab.feed.getSnapshot().phase === 'login'))
  const login = await http(base + '/login', {
    method: 'POST',
    headers,
    body: JSON.stringify({ email: 'live0@demo.example', password: t.password }),
  })
  assert.equal(login.status, 200)
  await login.arrayBuffer()
  first.account.cookie = login.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
  for (const tab of pair) tab.restart()
  await until('new session', connected)
  assert.ok(pair.every((tab) => tab.data?.identity.session !== previous && !tab.site))
  assert.ok(tabs.slice(2).every((tab) => tab.site?.latest?.auditId === audit.auditId))
  return {
    revokeMs,
    deniedHttp: access.status,
    revokedViews: pair.length,
    lateResponseDiscarded: true,
    signedInAgain: true,
  }
}

const before = await counters(db)
for (const tab of tabs) tab.start()
await until('open views', connected)
assert.equal(new Set(tabs.map((tab) => tab.data?.identity.session)).size, accounts.length)
await measure('identical')
await individual()
await measure('individual')
await measure('lost')
await measure('fallback')
const withdrawal = await revoke()
const after = await counters(db)
const auditCount = await db.query(`SELECT count(*)::int AS runs,
  (SELECT count(*)::int FROM billing.journal WHERE entry='reserve') AS holds,
  (SELECT count(*)::int FROM billing.journal WHERE entry='capture') AS captures,
  (SELECT count(*)::int FROM data.audit) AS published FROM jobs.operation`)
assert.deepEqual(auditCount.rows[0], { runs: 4, holds: 4, captures: 4, published: 4 })
healthy()
console.log(
  JSON.stringify(
    {
      profile: t.profile,
      accounts: accounts.length,
      views: tabs.length,
      endpoint: 'HTTP + SSE to liveDashboard ready, before DOM paint',
      source: 'local sample audit, no external calls or cloud load',
      ...withdrawal,
      deadlocks: after.deadlocks - before.deadlocks,
      droppedFrames: tabs.reduce((n, tab) => n + tab.dropped, 0),
      totalDashboardReads: tabs.reduce((n, tab) => n + tab.durations.length, 0),
      budgetConflicts: 1,
      repeatedKeys: 2,
      ...auditCount.rows[0],
      phases: runs,
    },
    null,
    2,
  ),
)
