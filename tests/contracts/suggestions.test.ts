import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Suggestions } from '@crawlfoundry/contracts/keywords'
import { randomUUID } from 'node:crypto'
import { openDatabase, suggestions } from '@crawlfoundry/database'
import { policy } from '@crawlfoundry/core'
import { autocomplete } from '@crawlfoundry/core/providers'
import { SuggestionJob } from '@crawlfoundry/contracts/keywords'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Client } from 'pg'
import { local } from '../../tools/local.ts'
import { featureClient, ok } from '../features.ts'
import { expectProblem } from '../client.ts'

async function queuedJob(db: Client) {
  for (let i = 0; i < 100; i++) {
    const row = await db.query<{ data: unknown }>(
      "SELECT data FROM pgboss.job WHERE name='suggestions-v1'",
    )
    if (row.rows[0]) return SuggestionJob.parse(row.rows[0].data)
    await new Promise((resolve) => setTimeout(resolve, 30))
  }
  throw new Error('Pending suggestion not queued')
}

await test(
  'autocomplete is scoped, ordered and delivered to a separate worker only on request',
  { timeout: 90000 },
  async (suite) => {
    const token = 'synthetic-key-for-the-disposable-gateway'
    const calls: string[] = []
    let unavailable = false
    let block: (() => Promise<void>) | undefined
    const server = createServer((req, res) => {
      const chunks: Buffer[] = []
      if (
        req.url !== '/v1/suggest' ||
        req.method !== 'POST' ||
        req.headers.authorization !== 'Bearer ' + token
      ) {
        res.writeHead(400).end()
        return
      }
      req.on('data', (value: Buffer) => chunks.push(value))
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8')
        calls.push(body)
        const send = () => {
          if (unavailable) res.writeHead(503).end()
          else
            res.end(
              JSON.stringify({
                ok: true,
                upstreamSource: 'http',
                suggestions: ['Rosen schneiden', 'rosen  schneiden', 'Rosen schneiden im März'],
              }),
            )
        }
        if (block) block().then(send, () => res.destroy())
        else send()
      })
    })
    await using stack = new AsyncDisposableStack()
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    stack.defer(() => {
      server.closeAllConnections()
      server.close()
    })
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const t = stack.use(
      await local({ autocomplete: { address: 'http://127.0.0.1:' + address.port, token } }),
    )
    const owner = await featureClient(t, 'owner'),
      nextSession = await featureClient(t, 'owner'),
      reader = await featureClient(t, 'reader'),
      other = await featureClient(t, 'other')
    const { a, b } = t.fixture
    const db = new Client({ connectionString: t.urls.migrate })
    await db.connect()
    stack.defer(() => db.end())
    const path = 'keywords/suggest'
    const input = { market: 'DE', language: 'de', phrase: 'Rosen schneiden', vertical: 'web' }
    await suite.test('no call for a reader, another tenant or arbitrary transport options', async () => {
      assert.deepEqual(await ok(await owner.call(path + 'ions')), { enabled: true })
      assert.deepEqual(await ok(await reader.call(path + 'ions')), { enabled: false })
      await expectProblem(await reader.call(path, input), 403)
      await expectProblem(await other.call(path, input, a), 404)
      await expectProblem(await owner.call(path, { ...input, address: 'https://other.example/' }), 400)
      await expectProblem(await owner.call(path, { ...input, direct: 'google-web' }), 400)
      assert.equal(calls.length, 0)
    })
    const expected = {
      source: 'autocomplete',
      suggestions: ['Rosen schneiden', 'Rosen schneiden im März'],
    }
    function checkResult(value: unknown) {
      const { cached, fetchedAt, ...rest } = Suggestions.parse(value)
      assert.deepEqual(rest, expected)
      assert.equal(typeof cached, 'boolean')
      assert.ok(fetchedAt && fetchedAt <= Date.now())
      return { cached, fetchedAt }
    }
    await suite.test(
      'concurrent requests are coalesced, bound to the workspace and exact market',
      async () => {
        const results = await Promise.all(
          Array.from({ length: 5 }, async (_, i) =>
            ok(await (i % 2 ? owner : nextSession).call(path, input)),
          ),
        )
        for (const result of results) checkResult(result)
        assert.equal(calls.length, 1)
        assert.deepEqual(JSON.parse(calls[0] ?? ''), {
          query: input.phrase,
          locale: 'de',
          country: 'de',
          vertical: 'web',
        })
        assert.ok(
          checkResult(await ok(await owner.call(path, { ...input, phrase: 'rosen  schneiden' }))).cached,
        )
        assert.equal(calls.length, 1)
        await ok(await owner.call(path, { ...input, market: 'AT' }))
        await ok(await owner.call(path, input, b))
        assert.equal(calls.length, 3)
        const rows = await db.query<{ input: unknown; output: unknown; state: string }>(
          'SELECT input,output,state FROM jobs.suggestion',
        )
        assert.equal(rows.rowCount, 3)
        assert.ok(rows.rows.every((row) => !row.input && row.state === 'done'))
        const queue = await db.query("SELECT data FROM pgboss.job WHERE name='suggestions-v1'")
        assert.doesNotMatch(JSON.stringify(queue.rows), /rosen|query|phrase|synthetic-key/i)
      },
    )
    await suite.test(
      'an unknown response is a failure, never an empty hit or automatic resend',
      async () => {
        unavailable = true
        await expectProblem(await owner.call(path, { ...input, vertical: 'news' }), 503)
        unavailable = false
        await expectProblem(await owner.call(path, { ...input, vertical: 'news' }), 503)
        assert.equal(calls.length, 4)
      },
    )
    await suite.test(
      'a response arriving after feature withdrawal is not stored or surfaced',
      async () => {
        const started = Promise.withResolvers<void>(),
          pause = Promise.withResolvers<void>()
        block = () => {
          started.resolve()
          return pause.promise
        }
        const delayed = owner.call(path, { ...input, vertical: 'youtube' })
        await started.promise
        try {
          await ok(
            await owner.call('settings/modules', {
              feature: 'keywords',
              level: 'organization',
              enabled: false,
              version: 0,
            }),
          )
          await expectProblem(await owner.call(path, input), 403)
          await ok(
            await owner.call('settings/modules', {
              feature: 'keywords',
              level: 'organization',
              enabled: true,
              version: 1,
            }),
          )
        } finally {
          pause.resolve()
          block = undefined
        }
        await expectProblem(await delayed, 503)
        assert.equal(checkResult(await ok(await owner.call(path, input))).cached, false)
        assert.equal(calls.length, 6)
        const result = await db.query("SELECT FROM jobs.suggestion WHERE state='done'")
        assert.equal(result.rowCount, 3)
      },
    )
    await suite.test(
      'an explicit update refreshes the cache without evading the per-user minute limit',
      async () => {
        assert.equal(
          checkResult(await ok(await owner.call(path, { ...input, fresh: true }))).cached,
          false,
        )
        assert.equal(checkResult(await ok(await nextSession.call(path, input))).cached, true)
        assert.equal(calls.length, 7)
        const usage = await db.query('SELECT FROM jobs.suggestion_usage')
        assert.equal(usage.rowCount, 7)
        await db.query(
          'INSERT INTO jobs.suggestion_usage SELECT gen_random_uuid(), organization_id,actor,created_at FROM (SELECT * FROM jobs.suggestion_usage LIMIT 1) a,generate_series(1,13)',
        )
        await expectProblem(await nextSession.call(path, { ...input, fresh: true }), 429)
        assert.equal(checkResult(await ok(await owner.call(path, input))).cached, true)
        assert.equal(calls.length, 7)
        await db.query('UPDATE jobs.suggestion_usage SET created_at=created_at-61000')
        const worker = await openDatabase({ url: t.urls.worker, role: 'worker', epoch: t.epoch, policy })
        try {
          await suggestions.expire(worker)
        } finally {
          await worker.close()
        }
        assert.equal((await db.query('SELECT FROM jobs.suggestion_usage')).rowCount, 0)
      },
    )
  },
)

await test(
  'direct web requests require matching confirmation and current write access before spending quota',
  { timeout: 45000 },
  async () => {
    const config = { direct: 'google-web' } as const
    // Keep the worker offline. Drive the real private queue with a simulated HTTPS transport.
    await using t = await local({ worker: false, autocomplete: config })
    const owner = await featureClient(t, 'owner')
    const reader = await featureClient(t, 'reader')
    const other = await featureClient(t, 'other')
    const path = 'keywords/suggest'
    const base = { market: 'DE', language: 'de', phrase: 'Garten', vertical: 'web' }
    const input = { ...base, ...config }
    const db = new Client({ connectionString: t.urls.migrate })
    await db.connect()
    const worker = await openDatabase({ url: t.urls.worker, role: 'worker', epoch: t.epoch, policy })
    try {
      assert.deepEqual(await ok(await owner.call(path + 'ions')), { enabled: true, ...config })
      assert.deepEqual(await ok(await reader.call(path + 'ions')), { enabled: false })
      await expectProblem(await owner.call(path, base), 400)
      await expectProblem(await owner.call(path, { ...input, vertical: 'images' }), 400)
      await expectProblem(await owner.call(path, { ...input, direct: 'another-service' }), 400)
      await expectProblem(await reader.call(path, input), 403)
      await expectProblem(await other.call(path, input, t.fixture.a), 404)
      assert.equal((await db.query('SELECT FROM jobs.suggestion_usage')).rowCount, 0)
      assert.equal((await db.query('SELECT FROM jobs.suggestion')).rowCount, 0)

      const response = owner.call(path, input)
      const job = await queuedJob(db)
      const query = await suggestions.claim(worker, job)
      assert.ok(query)
      assert.deepEqual(query, input)
      const client = autocomplete(config, async (request) => {
        assert.equal(await suggestions.authorize(worker, job), true)
        assert.equal(new URL(request.url).searchParams.get('q'), base.phrase)
        return JSON.stringify([base.phrase, ['Garten planen', 'GARTEN PLANEN']])
      })
      await suggestions.publish(worker, job, await client.suggest(query))
      const first = Suggestions.parse(await ok(await response))
      assert.equal(first.cached, false)
      assert.deepEqual(first.suggestions, ['Garten planen'])
      assert.deepEqual(await ok(await owner.call(path, input)), { ...first, cached: true })
      await expectProblem(await owner.call(path, base), 400)
      assert.equal((await db.query('SELECT FROM jobs.suggestion_usage')).rowCount, 1)
    } finally {
      await worker.close()
      await db.end()
    }
  },
)

await test(
  'a different gateway and a late worker cannot take an old query or save its result',
  { timeout: 45000 },
  async () => {
    const set = randomUUID()
    await using t = await local({
      worker: false,
      providers: { suggestionsEnabled: true, suggestionSet: set },
    })
    const owner = await featureClient(t, 'owner')
    const db = new Client({ connectionString: t.urls.migrate })
    await db.connect()
    const worker = await openDatabase({ url: t.urls.worker, role: 'worker', epoch: t.epoch, policy })
    try {
      const query = { market: 'DE', language: 'de', phrase: 'Garten', vertical: 'web' }
      const response = owner.call('keywords/suggest', query)
      const job = await queuedJob(db),
        rotated = { ...job, set: randomUUID() }
      assert.equal(job.set, set)
      assert.equal(await suggestions.claim(worker, rotated), null)
      await db.query('UPDATE jobs.suggestion SET expires_at=created_at+8500')
      assert.equal(await suggestions.claim(worker, job), null)
      await db.query('UPDATE jobs.suggestion SET expires_at=created_at+20000')
      assert.deepEqual(await suggestions.claim(worker, job), query)
      assert.equal(await suggestions.authorize(worker, rotated), false)
      assert.equal(await suggestions.authorize(worker, job), true)
      await suggestions.publish(worker, rotated, { source: 'autocomplete', suggestions: ['invalid'] })
      assert.equal(
        (await db.query("SELECT FROM jobs.suggestion WHERE state='running' AND NOT (input ? 'query')"))
          .rowCount,
        1,
      )
      await suggestions.publish(worker, job, null)
      await expectProblem(await response, 503)
    } finally {
      await worker.close()
      await db.end()
    }
  },
)
