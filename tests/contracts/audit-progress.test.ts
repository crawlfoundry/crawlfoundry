import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { OperationId } from '@crawlfoundry/contracts/access'
import { Accepted, PublicStatus, type PublicAudit } from '@crawlfoundry/contracts/audit'
import type { CrawlData } from '@crawlfoundry/contracts/evidence'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { complete, prepare, processAudit, type AuditSource } from '@crawlfoundry/core/worker'
import { work } from '@crawlfoundry/database'
import { samples } from '@crawlfoundry/worker/sample'
import { ok } from '../features.ts'
import { publicGoogle, publicSite } from '../public-https.ts'
import { local } from '../../tools/local.ts'

// A synthetic public site. Listed paths wait until the run is stopped.
function site(hang: ReadonlySet<string>) {
  const requests: string[] = []
  // The rule set 12 http probe of the homepage is no page request, nor is the rule
  // set 13 desktop sample of a page.
  const fetch: FetchPage = ({ path, resource, device }, signal) => {
    if (resource !== 'probe' && !device) requests.push(path)
    if (hang.has(path))
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true })
      })
    return Promise.resolve({
      ok: true,
      path,
      status: 200,
      redirects: 0,
      html:
        '<html lang="en"><title>Garten ' +
        path +
        '</title><h1>Garten</h1>' +
        (path === '/' ? '<a href="/detail">Details</a>' : '<a href="/">Home</a>'),
    })
  }
  return { fetch, requests }
}
const never: AuditSource = {
  run: () => assert.fail('no new run'),
  lookup: () => assert.fail('no lookup'),
}

await test('a verified interim report survives only a lost process of the same confirmed public audit', async (suite) => {
  await using handles = new AsyncDisposableStack()
  const google = publicGoogle()
  const t = handles.use(await local({ providers: google.providers, worker: false }))
  const { pg, owner, worker, approve, revoke, connect, pulse } = await publicSite(handles, t, google)
  await connect()
  const profile = await approve()
  await pulse(profile)
  const path = 'sources/public-https'
  const accepted = async (pageLimit = 2) => {
    const approval = PublicStatus.parse(await ok(await owner.call(path))).approval
    assert.ok(approval)
    const body: PublicAudit = {
      approvalId: approval.approvalId,
      version: approval.version,
      origin: google.origin,
      confirmed: true,
      pageLimit,
    }
    const response = await owner.call(path + '/start', body, t.fixture.a, {
      'Idempotency-Key': randomUUID(),
    })
    const data: unknown = await response.json()
    assert.equal(response.status, 202, JSON.stringify(data))
    return Accepted.parse(data).operationId
  }
  const state = async (op: string) =>
    (
      await pg.query<{ status: string; reason: string | null }>(
        'SELECT status,reason FROM jobs.operation WHERE id=$1',
        [op],
      )
    ).rows[0]
  const report = async (op: string) =>
    (
      await pg.query<{ interrupted: boolean; coverage: string; pages_checked: number }>(
        'SELECT interrupted,coverage,pages_checked FROM data.audit WHERE operation_id=$1',
        [op],
      )
    ).rows
  // Runs until the first interim report is stored or the start page is reached, then loses the process.
  const lost = async (op: OperationId, hang: ReadonlySet<string>) => {
    const lease = await work.claim(worker, op, Date.now())
    assert.ok(lease)
    const step = await prepare(worker, lease, Date.now())
    assert.ok(step?.action === 'run' && step.resumable)
    const { fetch, requests } = site(hang)
    const stopped = new AbortController()
    const kept: CrawlData[] = []
    const running = samples(undefined, fetch).run(
      step.effectId,
      step.input,
      stopped.signal,
      step.target,
      () => work.renew(worker, lease),
      async (details) => {
        const saved = await work.saveProgress(worker, lease, step.effectId, details)
        if (saved) kept.push(details)
        return saved
      },
    )
    const end = Date.now() + 5000
    while (requests.length < (hang.has('/') ? 1 : 2)) {
      assert.ok(Date.now() < end, 'The run must reach the waiting page')
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    stopped.abort()
    await assert.rejects(running)
    await pg.query('UPDATE jobs.operation SET lease_until=0 WHERE id=$1', [op])
    return { lease, step, kept, requests }
  }

  await suite.test(
    'process loss publishes the stored pages once as interrupted and partial',
    async () => {
      const op = await accepted()
      const { lease, step, kept, requests } = await lost(op, new Set(['/detail']))
      assert.equal(kept.length, 1)
      const sent = [...requests]
      await processAudit(worker, never, op)
      assert.deepEqual(requests, sent)
      assert.deepEqual(await state(op), { status: 'completed', reason: null })
      assert.deepEqual(await report(op), [{ interrupted: true, coverage: 'partial', pages_checked: 1 }])
      const [details] = kept
      assert.ok(details)
      assert.equal(
        await work.saveProgress(worker, lease, step.effectId, details).catch(() => false),
        false,
      )
      await assert.rejects(
        complete(worker, lease, Date.now(), {
          id: randomUUID(),
          effectId: step.effectId,
          charge: 0,
          details,
          metrics: { pagesChecked: 1, coverage: 'complete', findingCount: 0, warningCount: 0 },
        }),
      )
      await processAudit(worker, never, op)
      assert.equal((await report(op)).length, 1)
    },
  )

  await suite.test('without a stored report the run fails as before', async () => {
    const op = await accepted()
    const { kept } = await lost(op, new Set(['/']))
    assert.equal(kept.length, 0)
    await processAudit(worker, never, op)
    assert.deepEqual(await state(op), { status: 'failed', reason: 'interrupted' })
    assert.deepEqual(await report(op), [])
  })

  await suite.test('a user cancellation discards the stored report', async () => {
    const op = await accepted()
    await lost(op, new Set(['/detail']))
    await ok(await owner.call('operations/' + op + '/cancel', { confirmed: true }))
    await processAudit(worker, never, op)
    assert.equal((await state(op))?.status, 'cancelled')
    assert.deepEqual(await report(op), [])
  })

  await suite.test('an expired owner check discards the stored report', async () => {
    const op = await accepted()
    await lost(op, new Set(['/detail']))
    await pg.query(
      'UPDATE jobs.operation SET owner_verified_at=owner_verified_at-180001-jobs.run_budget(input) WHERE id=$1',
      [op],
    )
    await processAudit(worker, never, op)
    assert.notEqual((await state(op))?.status, 'completed')
    assert.deepEqual(await report(op), [])
  })

  // Shuts the worker down right after its first confirmed interim report.
  const shutDown = async (op: OperationId, meanwhile?: () => Promise<void>) => {
    const { fetch, requests } = site(new Set(['/detail']))
    const source = samples(undefined, fetch)
    const shutdown = new AbortController()
    const watched: AuditSource = {
      run: (effectId, input, signal, target, canFetch, save) =>
        source.run(
          effectId,
          input,
          signal,
          target,
          canFetch,
          save &&
            (async (details) => {
              const kept = await save(details)
              if (kept) {
                await meanwhile?.()
                shutdown.abort()
              }
              return kept
            }),
        ),
      lookup: () => assert.fail('no lookup'),
    }
    await processAudit(worker, watched, op, Date.now, shutdown.signal)
    return requests
  }

  await suite.test(
    'a controlled shutdown publishes the stored report without another request',
    async () => {
      const op = await accepted()
      assert.deepEqual(await shutDown(op), ['/'])
      assert.deepEqual(await state(op), { status: 'completed', reason: null })
      assert.deepEqual(await report(op), [{ interrupted: true, coverage: 'partial', pages_checked: 1 }])
      // The finished run neither repeats nor publishes again.
      await processAudit(worker, never, op)
      assert.equal((await report(op)).length, 1)
    },
  )

  await suite.test('a cancellation before a controlled shutdown publishes nothing', async () => {
    const op = await accepted()
    const requests = await shutDown(op, async () => {
      await ok(await owner.call('operations/' + op + '/cancel', { confirmed: true }))
    })
    assert.deepEqual(requests, ['/'])
    assert.equal((await state(op))?.status, 'cancelled')
    assert.deepEqual(await report(op), [])
  })

  await suite.test('a normal run stays complete and not interrupted', async () => {
    const op = await accepted()
    const { fetch, requests } = site(new Set())
    await processAudit(worker, samples(undefined, fetch), op)
    assert.deepEqual(requests, ['/', '/detail'])
    assert.deepEqual(await report(op), [{ interrupted: false, coverage: 'complete', pages_checked: 2 }])
  })

  await suite.test('a revocation discards the stored report', async () => {
    const op = await accepted()
    await lost(op, new Set(['/detail']))
    await revoke(profile.approvalId)
    await processAudit(worker, never, op)
    assert.notEqual((await state(op))?.status, 'completed')
    assert.deepEqual(await report(op), [])
    assert.equal((await pg.query('SELECT FROM billing.hold WHERE NOT settled')).rowCount, 0)
  })
})
