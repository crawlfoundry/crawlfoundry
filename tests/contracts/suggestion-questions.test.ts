import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { Client } from 'pg'
import { Suggestions } from '@crawlfoundry/contracts/keywords'
import { local } from '../../tools/local.ts'
import { featureClient, ok } from '../features.ts'
import { expectProblem } from '../client.ts'

async function billingRows(db: Client) {
  const tables = await db.query<{ name: string }>(
    "SELECT quote_ident(table_schema)||'.'||quote_ident(table_name) AS name FROM information_schema.tables WHERE table_schema='billing' AND table_type='BASE TABLE' ORDER BY 1",
  )
  const counts: Record<string, number> = {}
  for (const { name } of tables.rows)
    counts[name] =
      (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM ' + name)).rows[0]?.n ?? -1
  return counts
}

await test(
  'question variants use the scoped autocomplete path, its cache and limits without a purchase',
  { timeout: 90000 },
  async (suite) => {
    const token = 'synthetic-key-for-the-disposable-gateway'
    const calls: { query: string; locale: string; country: string }[] = []
    const server = createServer((req, res) => {
      const chunks: Buffer[] = []
      if (req.url !== '/v1/suggest' || req.headers.authorization !== 'Bearer ' + token) {
        res.writeHead(400).end()
        return
      }
      req.on('data', (value: Buffer) => chunks.push(value))
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as (typeof calls)[number]
        calls.push(body)
        res.end(
          JSON.stringify({
            ok: true,
            upstreamSource: 'http',
            // An unrelated completion without the question word must be dropped.
            suggestions: [body.query + ' im Herbst', body.query + '  im herbst', 'Rosen kaufen'],
          }),
        )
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
      reader = await featureClient(t, 'reader'),
      other = await featureClient(t, 'other')
    const { a, b } = t.fixture
    const db = new Client({ connectionString: t.urls.migrate })
    await db.connect()
    stack.defer(() => db.end())
    const path = 'keywords/suggest-questions'
    const input = { market: 'DE', language: 'de', phrase: 'Rosen schneiden', vertical: 'web' }
    const before = await billingRows(db)

    await suite.test('another tenant and a reader see no questions and cause no request', async () => {
      await expectProblem(await other.call(path, input, a), 404)
      await expectProblem(await reader.call(path, input), 403)
      assert.equal(calls.length, 0)
      assert.equal((await db.query('SELECT FROM jobs.suggestion')).rowCount, 0)
    })

    await suite.test('six German question variants, filtered and cached per workspace', async () => {
      const result = Suggestions.parse(await ok(await owner.call(path, input)))
      const words = ['wie', 'was', 'warum', 'welche', 'wann', 'wo']
      assert.deepEqual(
        calls.map((call) => call.query).sort(),
        words.map((word) => word + ' Rosen schneiden').sort(),
      )
      assert.ok(calls.every((call) => call.locale === 'de' && call.country === 'de'))
      assert.deepEqual(
        result.suggestions,
        words.map((word) => word + ' Rosen schneiden im Herbst'),
      )
      assert.equal(result.cached, false)
      assert.equal((await db.query('SELECT FROM jobs.suggestion_usage')).rowCount, 6)

      const again = Suggestions.parse(await ok(await owner.call(path, input)))
      assert.equal(again.cached, true)
      assert.deepEqual(again.suggestions, result.suggestions)
      assert.equal(calls.length, 6)
      // A single variant shares the plain autocomplete cache.
      const single = Suggestions.parse(
        await ok(await owner.call('keywords/suggest', { ...input, phrase: 'wie rosen schneiden' })),
      )
      assert.equal(single.cached, true)
      assert.equal(calls.length, 6)
    })

    await suite.test(
      'a phrase that already asks needs one request, English uses English words',
      async () => {
        await ok(await owner.call(path, { ...input, phrase: 'Warum Rosen schneiden' }, b))
        assert.equal(calls.length, 7)
        await ok(await owner.call(path, { ...input, language: 'en', phrase: 'prune roses' }, b))
        assert.deepEqual(
          calls
            .slice(7)
            .map((call) => call.query)
            .sort(),
          ['how', 'what', 'why', 'which', 'when', 'where'].map((word) => word + ' prune roses').sort(),
        )
      },
    )

    await suite.test('the per-user minute limit refuses all variants without queuing any', async () => {
      await db.query(
        'INSERT INTO jobs.suggestion_usage SELECT gen_random_uuid(), organization_id,actor,created_at FROM (SELECT * FROM jobs.suggestion_usage LIMIT 1) a,generate_series(1,2)',
      )
      const usage = (await db.query('SELECT FROM jobs.suggestion_usage')).rowCount
      const jobs = (await db.query('SELECT FROM jobs.suggestion')).rowCount
      assert.equal(usage, 15)
      await expectProblem(await owner.call(path, { ...input, phrase: 'Tulpen pflanzen' }), 429)
      assert.equal((await db.query('SELECT FROM jobs.suggestion_usage')).rowCount, usage)
      assert.equal((await db.query('SELECT FROM jobs.suggestion')).rowCount, jobs)
      assert.equal(calls.length, 13)
    })

    await suite.test('no purchase, wallet or ledger entry', async () => {
      assert.deepEqual(await billingRows(db), before)
    })
  },
)
