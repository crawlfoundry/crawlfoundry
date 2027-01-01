import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { agentServer, without, type Reply } from '../agent.ts'
import { buying, hosted } from '../purchases.ts'
import { setup } from '../setup.ts'

function invalid(reply: Reply, path: string, issue: string) {
  assert.equal(reply.status, 400, reply.text)
  assert.partialDeepStrictEqual(reply.body, { error: 'invalid_request', fields: [{ path, issue }] })
}

await test('writing through a connection and correcting tool inputs', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  const program = await server.connect('mcp')
  const call = (name: string, input: object) => server.call(program, name, input)

  await suite.test('comparison rights precede validation and previews reject a price', async () => {
    const api = await server.connect('api')
    const base = '/api/v1/sites/' + t.fixture.a + '/content/comparisons'
    const id = crypto.randomUUID()
    const comparison = { action: 'own', id, url: 'https://garten.example/haus' }
    const priced = { comparison, maximumCents: 0 }
    for (const reply of [
      await server.rest(api, 'POST', base + '/preview', priced),
      await call('content_comparison_preview', priced),
    ])
      invalid(reply, 'maximumCents', 'unrecognized_keys')
    for (const reply of [
      await server.rest(api, 'GET', base + '/1'),
      await call('content_comparison', { number: 1 }),
      await call('content_comparison_preview', { comparison: { ...comparison, maximumCents: 1 } }),
      await call('content_comparison_preview', { comparison: { ...comparison, sources: [] } }),
    ])
      assert.equal(reply.status, 400, reply.text)
    const read = await server.connect('mcp', { rights: without('content', 'buy') })
    const denied = await server.call(read, 'content_comparison_preview', priced)
    assert.equal(denied.status, 403, denied.text)
    const foreign = '/api/v1/sites/' + t.fixture.c + '/content/comparisons'
    const restricted = await server.connect('api', { rights: without('content', 'buy') })
    assert.equal((await server.rest(restricted, 'POST', foreign + '/preview', priced)).status, 403)
    assert.equal((await server.rest(api, 'POST', foreign + '/preview', priced)).status, 400)
    assert.equal((await server.rest(api, 'POST', foreign + '/preview', { comparison })).status, 404)
    const writer = await server.connect('mcp', { rights: without('actions', 'write') })
    const task = await server.call(writer, 'content_comparison_task', { id, topic: 'price' })
    assert.equal(task.status, 403, task.text)
  })

  await suite.test('5. domain and gap saves reject tracked on both transports', async () => {
    const api = await server.connect('api')
    const post = (path: string, body: object) =>
      server.rest(api, 'POST', '/api/v1/sites/' + t.fixture.a + path, body)
    const input = { phrases: ['rasen säen'], tracked: true }
    const gap = { ...input, change: 'save' }
    for (const reply of [
      await call('domains_save', { action: 'keywords', domain: 'garten.example', ...input }),
      await call('competitors_save', { action: 'gap_keywords', ...gap }),
      await post('/domains/garten.example/keywords/bulk', input),
      await post('/keyword-gaps/bulk', gap),
    ])
      invalid(reply, 'tracked', 'unrecognized_keys')
  })

  await suite.test('10. the first spelling survives across import batches', async () => {
    const repeated = await call('rankings_track', {
      action: 'add',
      market: 'DE',
      language: 'de',
      phrases: ['Wanderschuhe Damen', ...Array<string>(200).fill('wanderschuhe  damen')],
      tags: ['shop', 'shop'],
    })
    assert.equal(repeated.status, 200, repeated.text)
    assert.equal((repeated.body.data as { ids: string[] }).ids.length, 1)
    const rows = await call('keywords_list', { view: 'rows', fields: ['phrase', 'tags'] })
    assert.partialDeepStrictEqual(rows.body.data, {
      items: [{ phrase: 'Wanderschuhe Damen', tags: ['shop'] }],
    })
  })

  await suite.test('13. occupied list, tag and view names are duplicates', async () => {
    const state = { volumeMin: 100, difficultyMax: 30, order: 'volume', desc: true, columns: 'standard' }
    for (const action of ['list_add', 'tag_add', 'view_add']) {
      const input = { action, name: 'Garten', ...(action === 'view_add' && { state }) }
      assert.equal((await call('keyword_groups_save', input)).status, 200)
      const again = await call('keyword_groups_save', input)
      assert.deepEqual([again.status, again.body.error], [409, 'duplicate'])
    }
  })

  await suite.test('20. a rejected brief address names url', async () => {
    for (const url of ['ftp://garten.example/', 'https://garten.example:8080/'])
      invalid(
        await call('content_briefs', { view: 'preview', keyword: 'rosen pflegen', url }),
        'url',
        'invalid_value',
      )
  })

  await suite.test('21. research filter issues use public paths', async () => {
    const ask = (filter: object) => call('research_get', { view: 'keywords', run: 1, filter })
    for (const key of ['words', 'volume', 'difficulty', 'cpc'])
      invalid(await ask({ [key + 'Min']: 1, [key + 'Max']: 0 }), 'filter.' + key + 'Min', 'custom')
    invalid(await ask({ questionWords: ['  '] }), 'filter.questionWords', 'too_small')
  })

  await suite.test('23. suggestions and compact routing respect access', async () => {
    const typo = await call('rankings_summary', {})
    assert.equal(typo.body.code, -32602)
    assert.match(JSON.stringify(typo.body.data), /"rankings_get"/)
    const compact = program.address + '?tools=compact'
    const found = await server.call(program, 'tools_find', { search: 'project_context' }, compact)
    const [first] = found.body.tools as { name: string; callWith: string }[]
    assert.deepEqual([first?.name, first?.callWith], ['project_context', 'project_context'])
    const wrong = await server.call(program, 'tools_read', { name: 'keywords_save' }, compact)
    invalid(wrong, 'name', 'other_tool')
    assert.equal(wrong.body.callWith, 'tools_change')
    const reader = await server.connect('mcp', { rights: without('rankings', 'read') })
    const hidden = await server.call(reader, 'rankings_summary', {})
    assert.equal(hidden.body.code, -32602)
    assert.doesNotMatch(hidden.text, /"rankings_get"/)
  })

  await suite.test('24. unknown notifications have no JSON-RPC response', async () => {
    for (const method of ['notifications/cancelled', 'notifications/roots/list_changed']) {
      const response = await server.request(program.address, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + program.token,
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
          'mcp-protocol-version': '2025-11-25',
        },
        body: JSON.stringify({ jsonrpc: '2.0', method }),
      })
      assert.equal(response.status, 202)
      assert.equal(await response.text(), '')
      assert.partialDeepStrictEqual((await server.rpc(program, method)).body, {
        error: { code: -32601 },
      })
    }
  })

  await suite.test('25. a matching fingerprint cannot validate a bad position', async () => {
    function cursor(id: string, site: string | null, after: string) {
      const mark = createHash('sha256')
        .update(JSON.stringify([id, site, {}]))
        .digest('base64url')
        .slice(0, 12)
      return Buffer.from(JSON.stringify([mark, after])).toString('base64url')
    }
    const events = (after: string) =>
      call('updates_list', { view: 'events', cursor: cursor('sites.events', null, after) })
    assert.equal((await events('1.')).status, 200)
    invalid(await events('foreign'), 'cursor', 'invalid_value')
    const runs = (after: string) =>
      call('research_get', { view: 'list', cursor: cursor('research.list', t.fixture.a, after) })
    assert.equal((await runs('0')).status, 200)
    invalid(await runs('999999999'), 'cursor', 'invalid_value')
  })
})

await test('12. the 31st open keyword quote asks the caller to wait', async () => {
  await using resources = new AsyncDisposableStack()
  const { installation } = await hosted(resources)
  const t = await buying(resources, installation)
  const program = await t.server.connect('mcp')
  await t.agree(program)
  await t.add(['rosen'])
  const preview = () => t.server.call(program, 'rankings_preview', {})
  for (let i = 0; i < 30; i++) assert.equal((await preview()).status, 200)
  const limited = await preview()
  assert.equal(limited.status, 429)
  assert.partialDeepStrictEqual(limited.body, { error: 'rate_limited', retry: 'later', retryAfter: 60 })
})
