import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { presetRights } from '@crawlfoundry/contracts/agent/connections'
import { digest } from '@crawlfoundry/core'
import { agentServer, everyRight, without, type Channel, type Reply } from '../agent.ts'
import { setup } from '../setup.ts'
import { fanout, overview, world } from './keyword-discovery-fixture.ts'

// Keyword research through connections: what a program may start, keep and delete, and what of
// the bought data stays in the app until the agreement names its way.
type Row = Record<string, unknown> & { phrase: string }
const channels = ['api', 'mcp'] satisfies Channel[]
const data = <T = Record<string, unknown>>(reply: Reply) => {
  assert.equal(reply.status, 200, reply.text)
  return reply.body.data as T
}
const items = (reply: Reply) => data<{ items: Row[] }>(reply).items
const reasons = (reply: Reply) =>
  (reply.body.missing as { fields: string[]; reason: string }[]).map(({ reason }) => reason)
const refused = ({ status, body }: Reply) => [status, body.error]

await test('a program starts, keeps, exports and deletes a research', async () => {
  await using t = await setup()
  await using w = await world(t)
  await using server = await agentServer(t, { discovery: { autocomplete: { direct: 'google-web' } } })
  const mcp = await server.connect('mcp')
  const call = (name: string, args: object, program = mcp) => server.call(program, name, args)
  const seeds = { seeds: ['Kaffeemaschine'], market: 'DE', language: 'de' }

  const first = data<{ run: number; id: string; state: string }>(
    await call('research_start', { action: 'start', ...seeds, name: 'Kaffee' }),
  )
  assert.equal(first.state, 'collecting')
  // Asked again after a lost answer, it is the same research and not a second one.
  const again = data<{ run: number }>(await call('research_start', { action: 'start', ...seeds }))
  assert.equal(again.run, first.run)
  await w.drain()
  const { run } = first
  const ready = data(await call('research_get', { view: 'summary', run }))
  assert.deepEqual([ready.state, ready.name], ['ready', 'Kaffee'])
  const found = await call('research_get', { view: 'keywords', run, sort: 'phrase', limit: 100 })
  const named = items(found).map(({ phrase }) => phrase.toLowerCase())
  assert.ok(named.includes('kaffeemaschine test'), named.join())
  assert.ok(reasons(found).includes('not_measured'))
  const topics = await call('research_get', { view: 'topics', run, fields: ['volume'] })
  assert.equal(topics.status, 200, topics.text)
  const gaps = topics.body.missing as { fields: string[]; reason: string }[]
  assert.deepEqual(gaps.find((gap) => gap.reason === 'not_measured')?.fields, ['items.volume'])
  assert.deepEqual(refused(await call('research_get', { view: 'keywords', run, sort: 'name' })), [
    400,
    'invalid_request',
  ])
  // Figures of a town need the town.
  for (const sort of ['-local', 'localCpc']) {
    const nowhere = await call('research_get', { view: 'keywords', run, sort })
    assert.deepEqual(refused(nowhere), [400, 'invalid_request'])
    assert.deepEqual(nowhere.body.fields, [{ path: 'filter.place', issue: 'required' }])
  }

  const phrases = ['kaffeemaschine test', 'kaffeemaschine 2026']
  const noKeywords = await server.connect('mcp', { rights: without('keywords', 'write') })
  assert.deepEqual(refused(await call('research_save', { action: 'save', run, phrases }, noKeywords)), [
    403,
    'forbidden',
  ])
  const wrong = await call('research_save', { action: 'save', run, phrases, filter: {} })
  assert.deepEqual(refused(wrong), [400, 'invalid_request'])
  const kept = data(await call('research_save', { action: 'save', run, phrases, list: 'Kaffee' }))
  assert.deepEqual([kept.added, kept.existing], [2, 0])
  assert.deepEqual(
    data(await call('research_save', { action: 'save', run, phrases, list: 'Kaffee' })).added,
    0,
  )
  const { rows } = await t.admin.query<{ n: number; tracked: boolean }>(
    `SELECT count(*)::int AS n,bool_or(tracked) AS tracked FROM data.keyword WHERE workspace_id=$1 AND normalized LIKE 'kaffeemaschine%'`,
    [t.fixture.a],
  )
  assert.deepEqual(rows, [{ n: 2, tracked: false }])
  const fresh = await call('research_get', {
    view: 'keywords',
    run,
    filter: { saved: false },
    limit: 100,
  })
  assert.ok(items(fresh).every(({ phrase }) => !phrases.includes(phrase.toLowerCase())))

  const api = await server.connect('api')
  const base = `/api/v1/sites/${t.fixture.a}/research-runs/${run}`
  const file = data<{ rows: number }>(await server.rest(api, 'GET', base + '/export?format=csv'))
  assert.equal(file.rows, (found.body.page as { total: number }).total)
  const gone = data<{ id: string }>(await server.rest(api, 'DELETE', base))
  assert.equal(gone.id, first.id)
  assert.deepEqual(refused(await server.rest(api, 'GET', base)), [404, 'not_found'])
  assert.deepEqual(refused(await server.rest(api, 'DELETE', base)), [404, 'not_found'])
  assert.equal(items(await call('research_get', {})).length, 0)
  data(await server.rest(api, 'POST', base + '/restore', {}))
  assert.deepEqual(refused(await server.rest(api, 'POST', base + '/restore', {})), [404, 'not_found'])
  assert.equal(data(await call('research_get', { view: 'summary', run })).name, 'Kaffee')
})

await test('ideas need no more than the right to read and store nothing', async () => {
  await using t = await setup()
  const asked: string[] = []
  await using server = await agentServer(t, {
    discovery: {
      autocomplete: { direct: 'google-web' },
      send: {
        autocomplete: async ({ url }) => {
          const q = new URL(url).searchParams.get('q') ?? ''
          asked.push(q)
          await t.admin.query('UPDATE app.autocomplete_pace SET next_at=0')
          return JSON.stringify([q, [q + ' kaufen', 'wie ' + q]])
        },
      },
    },
  })
  const reader = await server.connect('mcp', { rights: presetRights('view') })
  const query = { search: 'gartenhaus', market: 'DE', language: 'de' }
  const { phrases } = data<{ phrases: string[] }>(await server.call(reader, 'research_ideas', query))
  assert.deepEqual(phrases, ['gartenhaus kaufen', 'wie gartenhaus'])
  const before = asked.length
  await server.call(reader, 'research_ideas', query)
  assert.equal(asked.length, before, 'the second answer comes from the cache')
  const questions = await server.call(reader, 'research_ideas', { view: 'questions', ...query })
  assert.ok(data<{ phrases: string[] }>(questions).phrases.length > 0)
  const sources = { view: 'question_sources', ai: true }
  const empty = { googleQuestions: false, aiMarkets: [] }
  const offline = { ...empty, aiUnavailable: 'unavailable' }
  const path = `/api/v1/sites/${t.fixture.a}/research/question-sources`
  const api = await server.connect('api')
  assert.deepEqual(data(await server.rest(api, 'GET', path + '?ai=true')), offline)
  assert.deepEqual(data(await server.call(reader, 'research_ideas', sources)), offline)
  assert.equal((await server.rest(api, 'GET', path + '?ai=')).status, 400)
  assert.equal((await server.call(reader, 'research_ideas', { ...sources, ai: '' })).status, 400)
  const limited = await server.connect('mcp', { rights: without('ai_visibility', 'read') })
  assert.deepEqual(data(await server.call(limited, 'research_ideas', { view: sources.view })), empty)
  assert.deepEqual(refused(await server.call(limited, 'research_ideas', sources)), [403, 'forbidden'])
  const noResearch = await server.connect('api', { rights: without('research', 'read') })
  assert.deepEqual(refused(await server.rest(noResearch, 'GET', path)), [403, 'forbidden'])
  const foreign = { ...sources, site: t.fixture.b }
  assert.equal((await server.call(reader, 'research_ideas', foreign)).status, 404)
  const { rows } = await t.admin.query('SELECT FROM data.discovery_run')
  assert.equal(rows.length, 0)
  const start = { action: 'start', seeds: ['zaun'], market: 'DE', language: 'de' }
  assert.deepEqual(refused(await server.call(reader, 'research_start', start)), [403, 'forbidden'])
  const rights = Object.fromEntries(
    Object.entries(everyRight).filter(([area]) => area !== 'search_console'),
  )
  const blind = await server.connect('mcp', { rights })
  assert.deepEqual(reasons(await server.call(blind, 'research_ideas', { view: 'starts' })), ['no_right'])
})

await test('a free idea never discloses a restricted competitor placement or link figures', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const phrase = 'Kaffeemaschine Test'
  const domain = 'other.example'
  const url = 'https://other.example/kaffee'
  await using w = await world(t, {
    domainRows: 100,
    dataforseo: (request, reply) => {
      if (!request.url.includes('ranked_keywords')) return Promise.resolve(reply())
      const raw = JSON.parse(overview(request, [phrase])) as {
        tasks: { result: { items: { keyword_data: object }[] }[] }[]
      }
      const item = raw.tasks[0]!.result[0]!.items[0]!
      Object.assign(item, { ranked_serp_element: { serp_item: { rank_group: 3, url } } })
      Object.assign(item.keyword_data, { avg_backlinks_info: { backlinks: 44, referring_domains: 9 } })
      return Promise.resolve(JSON.stringify(raw))
    },
  })
  await w.start()
  const quote = await w.discovery.quote(owner, a, 1, { kind: 'competitor', domain, limit: 30 })
  await w.confirm(owner, a, 1, quote)
  await w.drain()
  const row = (await w.discovery.candidates(owner, a, 1, { exact: phrase })).rows[0]
  assert.deepEqual(row?.metrics?.serpLinks, { links: 44, domains: 9 })
  assert.partialDeepStrictEqual(
    row?.provenance.find((p) => p.source === 'competitor'),
    {
      position: 3,
      page: url,
    },
  )
  await using server = await agentServer(t)
  for (const channel of channels) {
    const program = await server.connect(channel)
    const result =
      channel === 'mcp'
        ? await server.call(program, 'research_get', { view: 'keyword', run: 1, phrase })
        : await server.rest(
            program,
            'GET',
            '/api/v1/sites/' + a + '/research-runs/1/keywords/' + encodeURIComponent(phrase),
          )
    const { keyword, origins } = data<{ keyword: Row; origins: Row[] }>(result)
    assert.equal(keyword.serpLinks, undefined)
    assert.ok(origins.length && origins.every((origin) => origin.source !== 'competitor'))
    assert.ok(!result.text.includes(url))
  }
})

await test('bought research reaches a program only on a way the agreement names', async (suite) => {
  await using t = await setup()
  const { a, owner, org } = t.fixture
  await using w = await world(t, {
    // The purchase finds two keywords no free source knows.
    dataforseo: (request, reply) =>
      Promise.resolve(
        request.url.includes('keyword_ideas')
          ? overview(request, ['siebträger', 'milchschäumer'])
          : reply(),
      ),
  })
  await using server = await agentServer(t)
  await w.start()
  // Bought: figures for what was found, more keywords and the searches of an AI model.
  for (const order of [
    { kind: 'metrics' as const },
    { kind: 'related' as const, modes: ['ideas' as const] },
    fanout,
  ]) {
    const quote = await w.discovery.quote(owner, a, 1, order)
    await w.confirm(owner, a, 1, quote)
    await w.drain()
  }
  const all = await w.discovery.candidates(owner, a, 1, { pageSize: 200 })
  const bought = all.rows.filter(({ sources }) => sources.every((source) => source === 'related'))
  assert.equal(bought.length, 2)
  const measured = all.rows.find(
    ({ metrics, sources }) => metrics?.volume && !sources.includes('related'),
  )
  assert.ok(measured && all.rows.some(({ sources }) => sources.includes('fanout')))
  // The app keeps one keyword with the bought figures.
  await w.discovery.save(owner, a, 1, { keys: [measured.key], list: null, tracked: false })
  const { rows } = await t.admin.query<{ account: string; epoch: string }>(
    `SELECT DISTINCT d.account_hash AS account,i.epoch FROM billing.discovery_live d,app.installation i WHERE d.account_hash IS NOT NULL`,
  )
  const [source] = rows
  assert.ok(source && rows.length === 1)
  const permit = async (channel: string, recipient: string, product = 'keywordDiscovery') => {
    const id = randomUUID()
    await t.admin.query(
      `INSERT INTO billing.supplier_contract
       (id,epoch,mode,organization_id,workspace_id,supplier,account_hash,channel,product,recipient,reference,evidence_hash,expires_at)
       VALUES ($1,$2,'selfhost',$3,$4,'dataforseo',$5,$6,$7,$8,'test-approval',$9,$10)`,
      [
        id,
        source.epoch,
        org,
        a,
        source.account,
        channel,
        product,
        recipient,
        digest(id),
        Date.now() + 600000,
      ],
    )
    return () => t.admin.query('UPDATE billing.supplier_contract SET revoked_at=1 WHERE id=$1', [id])
  }

  for (const channel of channels)
    await suite.test(channel, async () => {
      const program = await server.connect(channel)
      const site = `/api/v1/sites/${a}`
      const ask = (tool: string, args: object, method: string, path: string, body?: object) =>
        channel === 'mcp'
          ? server.call(program, tool, args)
          : server.rest(program, method, site + path, body)
      const seen = async () => {
        const list = await ask(
          ...(['research_get', { view: 'keywords', run: 1, limit: 100 }] as const),
          ...(['GET', '/research-runs/1/keywords?limit=200'] as const),
        )
        const figures = { market: 'DE', language: 'de', phrases: [measured.phrase] }
        const lookup = await ask('research_metrics', figures, 'POST', '/keyword-metrics/lookup', figures)
        const saved = await ask(
          ...(['keywords_list', { view: 'details', keywordId: measured.phrase }] as const),
          ...(['GET', '/keywords/' + encodeURIComponent(measured.phrase)] as const),
        )
        const searches = await ask(
          ...(['research_get', { view: 'fanouts', run: 1 }] as const),
          ...(['GET', '/research-runs/1/fanouts'] as const),
        )
        const found = items(list)
        return {
          keywords: found.length,
          volumes: found.filter(({ volume }) => volume !== null).length,
          reasons: reasons(list),
          lookup: lookup.status === 200 ? items(lookup)[0]?.volume : lookup.body.error,
          saved: data<{ keyword: Row }>(saved).keyword.volume,
          searches: items(searches).length > 0,
        }
      }
      const volumes = all.rows.filter(({ metrics }) => metrics?.volume).length
      const volume = measured.metrics?.volume
      const closed = {
        keywords: all.total - bought.length,
        volumes: 0,
        reasons: ['not_shared', 'not_shared'],
        lookup: 'not_shared',
        saved: null,
        searches: true,
      }
      const others = [
        await permit('app', a),
        await permit(channel === 'api' ? 'mcp' : 'api', program.connection.id),
        await permit(channel, program.connection.id, 'keywordMetrics'),
        await permit(channel, randomUUID()),
      ]
      assert.deepEqual(await seen(), closed)
      const revoke = await permit(channel, program.connection.id)
      const open = await seen()
      assert.deepEqual(
        { ...open, reasons: open.reasons.includes('not_shared') },
        { keywords: all.total, volumes, reasons: false, lookup: volume, saved: volume, searches: true },
      )
      for (const end of [revoke, ...others]) await end()
      assert.deepEqual(await seen(), closed)
      // Reading through a program leaves the page of the app as it was.
      const after = await w.discovery.candidates(owner, a, 1, { pageSize: 200 })
      assert.deepEqual(
        [after.total, after.rows.filter(({ metrics }) => metrics?.volume).length],
        [all.total, volumes],
      )
    })
})
