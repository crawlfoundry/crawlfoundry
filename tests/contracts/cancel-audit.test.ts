import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Dashboard, Operation } from '@crawlfoundry/contracts/audit'
import { startAudit } from '@crawlfoundry/core'
import { local } from '../../tools/local.ts'
import { expectProblem, login, readHeaders } from '../client.ts'
import { standard } from '../setup.ts'

await test('only an explicit browser request of the initiator or a manager can cancel the named audit', async () => {
  await using t = await local({ worker: false })
  const { a, editor, apiKey } = t.fixture
  const { operationId } = await startAudit(t.db, editor, a, randomUUID(), standard)
  const root = t.origin + '/api/v1'
  const path = root + '/workspaces/' + a + '/operations/' + operationId
  const headers = async (profile: string) => {
    const cookie = await login(t, profile)
    const dashboard = Dashboard.parse(
      await (await fetch(root + '/dashboard', { headers: { cookie } })).json(),
    )
    const site = dashboard.sites.find((site) => site.workspaceId === a)
    assert.ok(site && site.operations[0]?.operationId === operationId)
    // The initiator or a manager of the organization (paid_cancel.sql).
    assert.equal(site.operations[0].canCancel, profile !== 'reader')
    return {
      cookie,
      'X-Crawl-Session': dashboard.identity.session,
      'X-Crawl-Access': site.accessRevision,
    }
  }
  const active = await headers('editor')
  const post = (body: object, extra: Record<string, string> = {}, suffix = '') =>
    fetch(path + '/cancel' + suffix, {
      method: 'POST',
      headers: { origin: t.origin, 'content-type': 'application/json', ...active, ...extra },
      body: JSON.stringify(body),
    })
  const confirmed = { confirmed: true }
  for (const invalid of [{}, { confirmed: false }, { ...confirmed, actor: editor.subject }])
    await expectProblem(await post(invalid), 400)
  await expectProblem(await post(confirmed, {}, '?all=1'), 400)
  for (const denied of [
    { origin: 'https://other.example' },
    { 'X-Crawl-Session': '' },
    { 'X-Crawl-Access': '' },
    { 'X-Crawl-Access': 'stale' },
    readHeaders(apiKey),
    await headers('reader'),
  ])
    await expectProblem(await post(confirmed, denied), 403)
  const read = async (response: Response) => {
    const raw = await response.text()
    assert.equal(response.status, 200, raw.slice(0, 200))
    assert.doesNotMatch(raw, /actor|access_revision|cancel_requested_at|internalTrace|generation|price/i)
    return Operation.parse(JSON.parse(raw))
  }
  assert.equal((await read(await fetch(path, { headers: active }))).status, 'queued')
  const cancelled = await read(await post(confirmed))
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.cancelRequested, true)
  assert.equal(cancelled.canCancel, false)
  assert.deepEqual(await read(await post(confirmed)), cancelled)
  assert.deepEqual(await read(await fetch(path, { headers: active })), cancelled)
})
