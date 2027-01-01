import { randomUUID } from 'node:crypto'
import { StudyJob } from '@crawlfoundry/contracts/competitor-study'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { Dashboard, JobPage } from '@crawlfoundry/contracts/audit'
import { startAudit, policy } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { openDatabase } from '@crawlfoundry/database'
import { local } from '../../tools/local.ts'
import { standard } from '../setup.ts'
import { login, expectProblem, readHeaders } from '../client.ts'

await test('the complete job history retains older blocks and cannot include inaccessible customer or tenant jobs', async () => {
  await using t = await local({ worker: false })
  const { a, b, c, owner, other, editor, apiKey, customerA } = t.fixture
  const root = t.origin + '/api/v1/dashboard'
  const admin = new Client({ connectionString: t.urls.migrate })
  await admin.connect()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => admin.end())
  const worker = await openDatabase({ url: t.urls.worker, role: 'worker', epoch: t.epoch, policy })
  cleanup.defer(() => worker.close())
  async function view(user: string) {
    const cookie = await login(t, user)
    const data = Dashboard.parse(await (await fetch(root, { headers: { cookie } })).json())
    assert.ok(data.view)
    const post = (body: object, patch: Record<string, string> = {}) =>
      fetch(root + '/jobs', {
        method: 'POST',
        headers: {
          cookie,
          origin: t.origin,
          'content-type': 'application/json',
          'X-Crawl-Session': data.identity.session,
          ...patch,
        },
        body: JSON.stringify({ view: data.view, history: false, ...body }),
      })
    const page = async (body: object) => {
      const response = await post(body)
      const raw = await response.text()
      assert.equal(response.status, 200, raw.slice(0, 200))
      assert.doesNotMatch(raw, /access_revision|internalTrace|cookie|owner@/)
      return JobPage.parse(JSON.parse(raw))
    }
    return { data, page, post }
  }
  const old = await view('owner')
  const oldest = await startAudit(t.db, editor, a, crypto.randomUUID(), standard)
  await admin.query("UPDATE app.membership SET level='read' WHERE user_id=$1", [editor.subject])
  const reject = () => {
    throw new Error('Forbidden dispatch')
  }
  await processAudit(worker, { run: reject, lookup: reject }, oldest.operationId)
  const hidden = await startAudit(t.db, owner, b, crypto.randomUUID(), standard)
  await admin.query('UPDATE app.workspace SET customer_id=$1 WHERE id=$2', [customerA, b])
  const foreign = await startAudit(t.db, other, c, crypto.randomUUID(), standard)
  const when = Date.now()
  for (let n = 0; n < 55; n++)
    await startAudit(t.db, owner, a, crypto.randomUUID(), standard, undefined, () => when)
  const active = await view('owner')
  await expectProblem(await old.post({}), 409)
  assert.equal(active.data.sites.find((s) => s.workspaceId === a)?.counts?.queued, 55)
  assert.equal(active.data.sites.find((s) => s.workspaceId === a)?.counts?.blocked, 1)
  await expectProblem(await active.post({ workspaceId: c }), 404)
  await expectProblem(await active.post({ cursor: 'next' }), 400)
  await expectProblem(await active.post({}, readHeaders(apiKey)), 403)
  await expectProblem(await active.post({}, { 'X-Crawl-Session': 'missing' }), 403)
  const page = await active.page({})
  assert.equal(page.total, 57)
  assert.equal(page.rows.at(0)?.operationId, oldest.operationId)
  assert.ok(page.next && !page.previous)
  await expectProblem(await active.post({ cursor: page.next, term: 'new filter' }), 409)
  await expectProblem(await active.post({ term: 'x\0y' }), 400)
  const second = await active.page({ cursor: page.next })
  assert.ok(second.previous && second.next)
  assert.deepEqual(await active.page({ cursor: second.previous }), page)
  const third = await active.page({ cursor: second.next })
  const ids = new Set([...page.rows, ...second.rows, ...third.rows].map((o) => o.operationId))
  assert.ok(!third.next && third.previous)
  assert.equal(ids.size, 57)
  assert.ok(ids.has(hidden.operationId) && !ids.has(foreign.operationId))
  assert.equal((await active.page({ status: 'blocked' })).total, 1)
  assert.equal((await active.page({ term: oldest.operationId })).total, 1)
  assert.equal((await active.page({ term: '%' })).total, 0)
  assert.equal((await active.page({ workspaceId: a, history: true })).rows[0]?.status, 'queued')
  const scoped = await view('editor')
  assert.equal((await scoped.page({ workspaceId: b })).total, 0)
  assert.equal((await scoped.page({})).total, 56)
})

await test('study deliveries carry only identity and generation', () => {
  const message = {
    v: 1,
    organizationId: randomUUID(),
    workspaceId: randomUUID(),
    runId: randomUUID(),
    generation: randomUUID(),
  }
  assert.deepEqual(StudyJob.parse(message), message)
  for (const extra of [
    { generation: null },
    { v: 2 },
    { url: 'https://garden.auditfixture/' },
    { grantId: randomUUID() },
    { text: 'text' },
  ]) {
    assert.equal(StudyJob.safeParse({ ...message, ...extra }).success, false)
  }
})
