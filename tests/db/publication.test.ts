import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { bind, listScopes, work } from '@crawlfoundry/database'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { approveTask, reviewTask, taskDetail } from '@crawlfoundry/core/tasks'
import { claimWork, createTask, submitResult } from '@crawlfoundry/core/task-work'
import { storeDocument, dashboard, startAudit, getOperation } from '@crawlfoundry/core'
import { complete, prepare, processAudit, reconcile } from '@crawlfoundry/core/worker'
import { euro, setup, standard } from '../setup.ts'

await test('two people approving a conflict without GitHub leave a single decision', async () => {
  await using t = await setup()
  const { a, owner, editor, org } = t.fixture
  await t.admin.query(
    "UPDATE app.membership SET level='manage' WHERE user_id=$1 AND organization_id=$2",
    [editor.subject, org],
  )
  await storeDocument(t.app, owner, a, {
    id: DocumentId.parse(randomUUID()),
    version: null,
    title: 'Team',
    maximumCents: 0,
    body: {
      kind: 'note',
      category: 'fact',
      chamber: 'client',
      reviewed: true,
      content: 'Unser Team hat 12 Gärtner.',
      origin: null,
      tags: [],
    },
  })
  const { packageId } = await createTask(t.app, editor, a, {
    from: 'free',
    task: { goal: 'Team', rationale: 'Show the team size' },
  })
  await claimWork(t.app, editor, a, packageId, { key: randomUUID() })
  const { proposalId, content } = await submitResult(t.app, editor, a, packageId, {
    kind: 'instruction',
    summary: 'Team size',
    key: randomUUID(),
    briefVersion: 1,
    body: {
      steps: ['Update the team page'],
      pages: [{ url: 'https://garten.example/team', after: 'Unser Team hat 15 Gärtner.' }],
    },
  })
  assert.equal(content.state, 'review')
  assert.equal(content.conflicts[0]?.fact.title, 'Team')
  const { briefVersion, revision, people: before } = await taskDetail(t.app, owner, a, packageId)
  assert.deepEqual(before, [])
  const choice = { proposalId, briefVersion, revision }
  const people = [owner, editor]
  const tickets = await Promise.all(
    people.map((person) => reviewTask(t.app, person, a, packageId, choice)),
  )
  for (const ticket of tickets) {
    assert.ok(ticket.key && ticket.expiresAt > Date.now())
    assert.deepEqual(ticket.content, content)
  }
  const input = (i: number) => ({
    target: 'result' as const,
    ...choice,
    key: tickets[i]!.key,
    expiresAt: tickets[i]!.expiresAt,
  })
  await assert.rejects(approveTask(t.app, owner, a, packageId, input(0)), { code: 'content_conflict' })
  await t.admin.query(
    `INSERT INTO data.task_step(workspace_id,package_id,seq,at,actor,kind,summary,brief_version)
     SELECT $1,$2,n,1,'system','worked','Progress',1 FROM generate_series(
       (SELECT coalesce(max(seq),0)+1 FROM data.task_step WHERE workspace_id=$1 AND package_id=$2),200
     ) n`,
    [a, packageId],
  )
  const results = await Promise.allSettled(
    people.map((person, i) => approveTask(t.app, person, a, packageId, { ...input(i), override: true })),
  )
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  const winner = results.findIndex((r) => r.status === 'fulfilled')
  const replay = await approveTask(t.app, people[winner]!, a, packageId, {
    ...input(winner),
    override: true,
  })
  assert.equal(replay.status, 'same')
  const receipt = await t.admin.query<{ actor: string; at: string; result: string }>(
    `SELECT actor,at,result FROM data.task_step
     WHERE workspace_id=$1 AND package_id=$2 AND summary='Content override'`,
    [a, packageId],
  )
  const history = (await taskDetail(t.app, owner, a, packageId)).steps
  assert.equal(history.at(-1)?.seq, 201)
  assert.equal(history.at(-1)?.summary, 'Content override')
  assert.equal(receipt.rowCount, 1)
  assert.equal(receipt.rows[0]?.actor, 'user:' + people[winner]!.subject)
  assert.ok(Number(receipt.rows[0]?.at) > 0)
  assert.equal(receipt.rows[0]?.result, proposalId + ':' + content.checksum)
  // Everybody who may read the task sees who made the exception, by name only.
  const { rows: names } = await t.admin.query<{ id: string; name: string }>(
    'SELECT id,name FROM auth."user" WHERE id=$1',
    [people[winner]!.subject],
  )
  for (const person of [owner, editor])
    assert.deepEqual((await taskDetail(t.app, person, a, packageId)).people, names)
})

await test('only the sealed result approval exists', async () => {
  await using t = await setup()
  const { rows } = await t.admin.query(
    `SELECT to_regprocedure('data.task_result(uuid,uuid,uuid,integer,integer,uuid,bigint)') IS NULL AS gone,
       to_regprocedure('data.task_result(uuid,uuid,uuid,integer,integer,uuid,bigint,jsonb)') IS NOT NULL AS ready`,
  )
  assert.deepEqual(rows, [{ gone: true, ready: true }])
})

const never = {
  run: () => assert.fail('stale access must not dispatch'),
  lookup: () => assert.fail('no new effect'),
}

await test('reassignment before dispatch blocks publication and releases the historical account', async () => {
  await using t = await setup({ price: 100 })
  const { a, editor, customerB, owner } = t.fixture
  const { operationId } = await startAudit(t.app, editor, a, randomUUID(), standard, euro)
  await t.admin.query('UPDATE app.workspace SET customer_id=$1 WHERE id=$2', [customerB, a])
  const worker = await t.worker()
  try {
    await processAudit(worker, never, operationId)
    assert.equal((await getOperation(t.app, owner, a, operationId)).status, 'blocked')
    assert.equal((await t.admin.query('SELECT 1 FROM billing.wallet WHERE reserved<>0')).rowCount, 0)
  } finally {
    await worker.close()
  }
})

await test('deleting and recreating the same membership cannot revive a previous authorization', async () => {
  await using t = await setup({ price: 100 })
  const { c, other, foreignOrg } = t.fixture
  const { operationId } = await startAudit(t.app, other, c, randomUUID(), standard, euro)
  const worker = await t.worker()
  try {
    const lease = await work.claim(worker, operationId, Date.now())
    assert.ok(lease)
    const step = await prepare(worker, lease, Date.now())
    assert.ok(step)
    const first = (await dashboard(t.app, other)).sites[0]
    assert.ok(first)
    await t.admin.query('DELETE FROM app.membership WHERE user_id=$1 AND organization_id=$2', [
      other.subject,
      foreignOrg,
    ])
    await t.admin.query(
      "INSERT INTO app.membership(user_id,organization_id,role,scope,level) VALUES($1,$2,'owner','all','edit')",
      [other.subject, foreignOrg],
    )
    await complete(worker, lease, Date.now(), {
      id: randomUUID(),
      effectId: step.effectId,
      charge: 80,
      metrics: { pagesChecked: 3, warningCount: 1, findingCount: 2, coverage: 'complete' },
    })
    assert.equal((await getOperation(t.app, other, c, operationId)).status, 'blocked')
    const current = (await dashboard(t.app, other)).sites[0]
    assert.ok(current && current.accessRevision !== first.accessRevision)
    assert.equal(current.latest, null)
    assert.equal(
      (await t.admin.query('SELECT FROM billing.wallet WHERE reserved<>0 OR balance<>1000')).rowCount,
      0,
    )
  } finally {
    await worker.close()
  }
})

await test('a customer cannot see the previous customer’s open or blocked operation', async () => {
  await using t = await setup()
  const { b, editor, owner, customerA } = t.fixture
  const { operationId } = await startAudit(t.app, owner, b, randomUUID(), standard)
  await t.admin.query('UPDATE app.workspace SET customer_id=$1 WHERE id=$2', [customerA, b])
  async function verify() {
    await assert.rejects(getOperation(t.app, editor, b, operationId), { code: 'not_found' })
    const selected = (await dashboard(t.app, editor)).sites.find((s) => s.workspaceId === b)
    assert.ok(selected)
    assert.equal(selected.operations.length, 0)
    await t.app.read(editor, async (tx) => {
      const [scope] = await listScopes(tx, b)
      assert.ok(scope)
      await bind(tx, scope, 'read')
      assert.equal((await tx.execute(sql`SELECT id FROM jobs.operation`)).rowCount, 0)
    })
  }
  await verify()
  const worker = await t.worker()
  try {
    await processAudit(worker, never, operationId)
    assert.equal((await getOperation(t.app, owner, b, operationId)).status, 'blocked')
    await verify()
  } finally {
    await worker.close()
  }
})

await test('revocation after sending retains the receipt and purchase cost but no result or customer charge', async () => {
  await using t = await setup({ price: 100 })
  const { a, editor, owner } = t.fixture
  const { operationId } = await startAudit(t.app, editor, a, randomUUID(), standard, euro)
  const worker = await t.worker()
  try {
    const lease = await work.claim(worker, operationId, Date.now())
    assert.ok(lease)
    const step = await prepare(worker, lease, Date.now())
    assert.ok(step)
    await t.admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [editor.subject])
    const receipt = {
      id: randomUUID(),
      effectId: step.effectId,
      charge: 80,
      metrics: { pagesChecked: 3, warningCount: 1, findingCount: 2, coverage: 'complete' },
    }
    await complete(worker, lease, Date.now(), receipt)
    assert.equal((await getOperation(t.app, owner, a, operationId)).status, 'blocked')
    assert.equal((await dashboard(t.app, owner)).sites[0]?.latest, null)
    assert.deepEqual((await t.admin.query('SELECT cost,receipt FROM jobs.intent')).rows, [
      { cost: 80, receipt: receipt.id },
    ])
    assert.equal(
      (await t.admin.query('SELECT 1 FROM billing.wallet WHERE reserved<>0 OR balance<>1000')).rowCount,
      0,
    )
  } finally {
    await worker.close()
  }
})

await test('standalone worker insert cannot publish an unfinished or forbidden result', async () => {
  await using t = await setup()
  const { a, editor, owner } = t.fixture
  const { operationId } = await startAudit(t.app, editor, a, randomUUID(), standard)
  const worker = await t.worker()
  try {
    const lease = await work.claim(worker, operationId, Date.now())
    assert.ok(lease)
    function insert() {
      if (!lease) throw new Error('Missing lease')
      return work.locked(worker, lease, async (tx, j) => {
        await tx.execute(sql`INSERT INTO data.audit(id,workspace_id,operation_id,domain,revision,checked_at,page_limit,pages_checked,
      finding_count,coverage,source,next_action) VALUES(${j.resultId},${j.workspaceId},${operationId},'garten.example',3,1,25,1,0,'complete','sample','repeat_audit')`)
      })
    }
    await assert.rejects(insert(), /unpublished|forbidden|constraint/i)
    assert.equal((await dashboard(t.app, owner)).sites[0]?.latest, null)
    await t.admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [editor.subject])
    await assert.rejects(insert(), { code: 'forbidden' })
    assert.equal((await t.admin.query('SELECT 1 FROM data.audit')).rowCount, 0)
  } finally {
    await worker.close()
  }
})

await test('a scoped writer cannot enumerate arbitrary request keys or create an unreserved job', async () => {
  await using t = await setup()
  const { a, b, owner } = t.fixture
  await startAudit(t.app, owner, b, randomUUID(), standard)
  await assert.rejects(
    t.app.write(owner, async (tx) => {
      const [scope] = await listScopes(tx, a)
      assert.ok(scope)
      await bind(tx, scope, 'start')
      await tx.execute(sql`SELECT * FROM jobs.request`)
    }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    t.app.write(owner, async (tx) => {
      const [scope] = await listScopes(tx, a)
      assert.ok(scope)
      await bind(tx, scope, 'start')
      await tx.execute(sql`INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,created_at,status,result_id,price_version,access_revision)
   VALUES(gen_random_uuid(),${scope.org},${a},${scope.customer},${scope.actor},'{}',1,'queued',gen_random_uuid(),1,${scope.stamp})`)
    }),
    /unreserved|forbidden|constraint/i,
  )
  assert.equal((await t.admin.query('SELECT 1 FROM jobs.operation')).rowCount, 1)
})

await test('a delivery lost before claim is recovered from the operation without dispatching a healthy queued request', async () => {
  await using t = await setup({ price: 100 })
  const { a, editor } = t.fixture
  const first = await startAudit(t.app, editor, a, randomUUID(), standard, euro)
  const second = await startAudit(t.app, editor, a, randomUUID(), standard, euro)
  const third = await startAudit(t.app, editor, a, randomUUID(), standard, euro)
  await t.admin.query('DELETE FROM pgboss.job WHERE id=$1', [first.operationId])
  await t.admin.query("UPDATE pgboss.job SET state='failed' WHERE id=$1", [second.operationId])
  const worker = await t.worker()
  const seen: string[] = []
  try {
    const provider = {
      run: (effectId: string) => {
        seen.push(effectId)
        return Promise.resolve({
          id: randomUUID(),
          effectId,
          charge: 80,
          metrics: { pagesChecked: 3, warningCount: 1, findingCount: 2, coverage: 'complete' as const },
        })
      },
      lookup: never.lookup,
    }
    await Promise.all([reconcile(worker, provider), reconcile(worker, provider)])
    assert.equal(seen.length, 2)
    assert.equal(new Set(seen).size, 2)
    for (const job of [first, second]) {
      assert.equal((await getOperation(t.app, editor, a, job.operationId)).status, 'completed')
      await processAudit(worker, never, job.operationId)
    }
    assert.equal((await getOperation(t.app, editor, a, third.operationId)).status, 'queued')
    assert.equal((await t.admin.query('SELECT FROM billing.wallet WHERE reserved=100')).rowCount, 1)
  } finally {
    await worker.close()
  }
})

await test('interrupted local sample releases its only slot without querying an external provider', async () => {
  await using t = await setup()
  const { a, editor } = t.fixture
  await t.admin.query("INSERT INTO billing.budget VALUES ($1,'workspace',$2,'jobs','parallel',1)", [
    randomUUID(),
    a,
  ])
  const worker = await t.worker()
  try {
    const now = Date.now()
    const run = () => startAudit(t.app, editor, a, randomUUID(), standard)
    const { operationId } = await run()
    const lease = await work.claim(worker, operationId, now)
    assert.ok(lease)
    assert.equal((await prepare(worker, lease, now))?.action, 'run')
    await assert.rejects(run(), { code: 'limit_reached' })
    await t.admin.query('UPDATE jobs.operation SET lease_until=0')
    await reconcile(worker, never, () => now + 10000)
    const job = await getOperation(t.app, editor, a, operationId)
    assert.equal(job.status, 'failed')
    assert.equal(job.reason, 'interrupted')
    assert.notEqual((await run()).operationId, operationId)
  } finally {
    await worker.close()
  }
})

await test('more than one recovery batch is drained before accepting new deliveries', async () => {
  // Simulate metered dispatches with unknown acceptance, not local sample reads.
  await using t = await setup({ price: 1 })
  const { a, editor } = t.fixture
  const worker = await t.worker()
  try {
    const now = Date.now()
    for (let i = 0; i < 51; i++) {
      const { operationId } = await startAudit(t.app, editor, a, randomUUID(), standard, euro)
      const lease = await work.claim(worker, operationId, now)
      assert.ok(lease)
      await prepare(worker, lease, now)
    }
    await t.admin.query('UPDATE jobs.operation SET lease_until=0')
    await reconcile(worker, never, () => now + 86400000)
    assert.equal(
      (await t.admin.query("SELECT 1 FROM jobs.operation WHERE status='unresolved'")).rowCount,
      51,
    )
  } finally {
    await worker.close()
  }
})
