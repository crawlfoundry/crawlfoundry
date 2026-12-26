import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { z } from 'zod'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { digest, storeDocument } from '@crawlfoundry/core'
import { errorLabel, missingSource, read } from '../../apps/web/src/api-response.ts'
import { resolveScope } from '../../packages/core/src/access.ts'
import { agentServer, type AgentServer, type Reply } from '../agent.ts'
import { buying } from '../purchases.ts'
import { autocomplete } from '../research-purchases.ts'
import { setup } from '../setup.ts'

const refused = ({ status, body }: Reply) => [status, body.error, body.retry]
const missing = [409, 'not_configured', 'no']

// Every new installation starts without an account for market data. Waiting changes nothing.
await test('without a source programs and the app hear who has to set it up', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = resources.use(await setup())
  const { app, admin, fixture } = t
  const worker = resources.adopt(await t.worker(), (db) => db.close())
  const shop = await buying(resources, {
    ...{ app, worker, admin, fixture },
    options: { discovery: { autocomplete } },
    source: () => assert.fail('Nothing can be ordered here'),
  })
  const { server } = shop
  const api = await server.connect('api')
  const mcp = await server.connect('mcp')
  const ids = await shop.add(['gartenhaus', 'gartenhaus kaufen'])
  const started = await server.call(mcp, 'research_start', {
    ...{ action: 'start', seeds: ['Gartenhaus'], market: 'DE', language: 'de' },
  })
  assert.equal(started.status, 200, started.text)

  await suite.test('programs over REST and MCP', async () => {
    const keywords = ['/keywords/data/preview', 'keyword_data_preview', {}] as const
    const { id } = await storeDocument(app, fixture.owner, fixture.a, {
      ...{ id: DocumentId.parse(randomUUID()), version: null, maximumCents: 0, title: 'Beete' },
      body: {
        ...{ kind: 'prompt', text: 'Wer liefert Beete?', brand: 'GartenHaus', tracked: true },
        ...{ market: 'DE', language: 'de' },
      },
    })
    const spot = { center: { lat: 53.55, lon: 9.99 }, location: 'Hamburg' }
    const grid = ['/local/measurements/preview', 'local_preview', { action: 'grid' }] as const
    const saved = ['/ai/runs/preview', 'ai_preview', { action: 'questions' }] as const
    const single = ['/ai/checks/preview', 'ai_preview', { action: 'check' }] as const
    const links = ['/domain-checks/previews', 'backlinks_preview', { action: 'check' }] as const
    const asked = { assistants: ['chatgpt'], market: 'DE', language: 'de' }
    const research = [
      '/research-runs/1/orders/preview',
      'research_preview',
      { action: 'research', run: 1 },
    ] as const
    for (const [[path, tool, place], body] of [
      [keywords, { keywordIds: ids }],
      [keywords, { keywordIds: ids, data: 'positions' }],
      [research, { data: 'related' }],
      [research, { data: 'competitor', domain: 'rival.example' }],
      [research, { data: 'ai_searches' }],
      [grid, { ...spot, keywords: ['gartenhaus'] }],
      [saved, { promptIds: [id], providers: ['chatgpt_app'] }],
      [single, { question: 'Wer liefert Rosen?', brand: 'GartenHaus', ...asked }],
      [links, { domain: 'rival.example', parts: ['link_figures'] }],
    ] as const) {
      const wish = tool + ' ' + JSON.stringify(body)
      assert.deepEqual(refused(await shop.send(api, path, body)), missing, wish)
      const reply = await server.call(mcp, tool, { ...body, ...place })
      assert.deepEqual(refused(reply), missing, wish)
      assert.match(reply.text, /operator of this installation has to set up/)
      assert.doesNotMatch(reply.text, /Retry after/)
    }
  })

  const { owner, a } = fixture
  assert.equal(owner.kind, 'session')
  const session = digest(owner.kind === 'session' ? owner.sessionId : '')
  const { stamp } = await app.read(owner, (tx) => resolveScope(tx, a, 'read'))
  // The answer goes through the code of the app that decides between hint and error.
  const ask = async (from: AgentServer, path: string, body: object) => {
    const answer = from.request(`/api/v1/workspaces/${a}${path}`, {
      method: 'POST',
      headers: {
        ...{ cookie: 'owner', origin: from.origin, 'content-type': 'application/json' },
        ...{ 'x-crawl-session': session, 'x-crawl-access': stamp },
      },
      body: JSON.stringify(body),
    })
    return read(answer, z.unknown()).then(
      () => 'answered',
      (error: unknown) => (missingSource(error) ? errorLabel(error) : error),
    )
  }
  await suite.test('the app opens its hint and never asks to try again', async () => {
    const run = '/keyword-discovery/runs/1'
    const day = new Date().toISOString().slice(0, 10)
    const place = { market: 'DE', engine: 'google', language: 'de', location: null, device: 'desktop' }
    const selection = { domain: 'rival.example', from: day, to: day, page: 1, market: place }
    const metrics = { kind: 'metrics', depth: null, fresh: false }
    for (const [path, body] of [
      ['/keywords/quotes', { ...metrics, targets: ids.map((id) => ({ id, version: 1 })) }],
      ['/keywords/quotes/batch', { ...metrics, selection: { kind: 'ids', ids } }],
      ['/rankings/measure/price', { count: 50 }],
      [run + '/preview', { kind: 'related', modes: ['related'] }],
      [run + '/quotes', { kind: 'competitor', domain: 'rival.example' }],
      [run + '/price', { kind: 'competitor' }],
      [
        '/documents/quote-market',
        { selection: { ...selection, kind: 'domainSnapshot' }, refresh: false },
      ],
    ] as const)
      assert.equal(await ask(server, path, body), 'notConfigured', path)
    // Suggestions while typing have a source of their own.
    await using silent = await agentServer(t)
    const typed = { phrase: 'gartenhaus', market: 'DE', language: 'de' }
    assert.equal(await ask(silent, '/keyword-discovery/suggest', typed), 'notConfigured')
  })
})
