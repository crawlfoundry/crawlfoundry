import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { getOperation, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { httpsGateway } from '@crawlfoundry/worker/gateway'
import { serveBridge } from '@crawlfoundry/worker/bridge'
import { localFetch } from '@crawlfoundry/worker/fetch-client'
import { samples } from '@crawlfoundry/worker/sample'
import { setup } from '../setup.ts'

await test('the worker revalidates the operator before the page and each redirect through the isolated socket', async () => {
  await using t = await setup()
  const { a, editor, owner } = t.fixture
  const worker = await t.worker()
  const ip = '93.184.216.34'
  const input = { mode: 'http', pageLimit: 1 } as const
  const socket =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\cf-' + randomUUID()
      : resolve('.agent-work/staging/' + randomUUID() + '.sock')
  try {
    const profile = await authorizedHttps(t, t.admin, worker)
    const calls: string[] = []
    let revokeAt = '/robots.txt'
    await using controller = await serveBridge(
      socket,
      httpsGateway(profile, {
        isolated: () => undefined,
        resolve: () => Promise.resolve([ip]),
        send: async (url, _ip, robots) => {
          calls.push(url.pathname)
          if (url.pathname === revokeAt)
            await t.admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [
              editor.subject,
            ])
          if (robots) return { status: 404, body: '' }
          if (url.pathname === '/') return { status: 301, location: '/next', body: '' }
          return { status: 200, body: '<title>Should never appear</title>' }
        },
      }),
    )
    assert.ok(controller.listening)
    const client = samples(undefined, localFetch(socket))
    for (const trigger of ['/robots.txt', '/']) {
      revokeAt = trigger
      await t.admin.query('UPDATE app.membership SET active=true WHERE user_id=$1', [editor.subject])
      calls.length = 0
      const { operationId } = await startAudit(t.app, editor, a, randomUUID(), input)
      await processAudit(worker, client, operationId)
      assert.deepEqual(calls, trigger === '/' ? ['/robots.txt', '/'] : ['/robots.txt'])
      const job = await getOperation(t.app, owner, a, operationId)
      assert.equal(job.reason, 'access_changed')
      assert.equal(job.auditId, null)
    }
    const hanging = await startAudit(t.app, owner, a, randomUUID(), input)
    const shutdown = new AbortController()
    let started = false
    await processAudit(
      worker,
      {
        run: () => {
          started = true
          shutdown.abort()
          return new Promise<never>(() => {})
        },
        lookup: () => Promise.resolve(null),
      },
      hanging.operationId,
      Date.now,
      shutdown.signal,
    )
    assert.ok(started)
    assert.equal((await getOperation(t.app, owner, a, hanging.operationId)).reason, 'interrupted')
    assert.equal((await t.admin.query('SELECT FROM billing.hold WHERE NOT settled')).rowCount, 0)
  } finally {
    await worker.close()
  }
})
