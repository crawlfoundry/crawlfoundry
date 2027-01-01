// Long lists of links as a tool answers them without fields: short enough for the context of a
// model, and every field on request.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Cents } from '@crawlfoundry/contracts/access'
import { sample } from '@crawlfoundry/contracts/agent/backlinks'
import { sample as pool } from '@crawlfoundry/contracts/agent/competitors'
import { automationService, changeModule, getModules } from '@crawlfoundry/core'
import { competitorInsightService } from '@crawlfoundry/core/competitor-insights'
import { capabilities } from '@crawlfoundry/core/capabilities'
import { agentServer, toQuery } from '../agent.ts'
import { prepare } from '../capabilities/backlinks.ts'
import { prepare as prepareCompetitors } from '../capabilities/competitors.ts'
import { prepare as prepareKeywords } from '../capabilities/keywords.ts'
import { exampleRates } from '../keyword-orders.ts'
import { setup } from '../setup.ts'
import { buy, date, gap, keyword, linking, ranked } from './market-lists-fixture.ts'

const usualCharacters = 6000
const list = 'b0000000-0000-4000-8000-000000000001'
type Row = Record<string, unknown>
const many = Array.from({ length: 60 }, (_, i) => i + 1)
const host = (i: number) => `gartenmagazin-nummer-${i}.example`
const from = (i: number) =>
  `https://www.${host(i)}/ratgeber/terrasse/gartenmoebel-aus-holz-richtig-pflegen-${i}.html`
const to = (i: number) => `https://garten.example/moebel/gartenbank-aus-massivem-teakholz-${i}`

await test('a long list of links stays short until a tool asks for more', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, org, customerA, owner } = t.fixture
  await prepare({ admin: t.admin, app: t.app, owner, site: a, org, customer: customerA })
  const report = (type: string, rows: object[]) => ({
    ...{ delivery: 'purchase', total: rows.length },
    report: { type, rows },
  })
  await buy(
    ...([t, a, 'linkReport', 1] as const),
    linking(
      many.map((i) => ({
        ...{ domain: host(i), links: 90 - i, rank: 900 - i, first: date(40 + i) },
        ...{ nofollow: 1, spam: 4 },
      })),
    ),
    { id: list },
  )
  const links = many.map((i) => ({
    ...{ from: from(i), to: to(i), anchor: 'Gartenbank aus massivem Teakholz günstig kaufen' },
    ...{ follow: true, first: date(40 + i), lost: null },
    authority: { name: 'Page rank', value: 900 - i, max: 1000 },
  }))
  await buy(t, a, 'marketLinks', 1, { delivery: 'purchase', total: links.length, links })
  const before = { ...links[0], from: 'https://alt.example/', first: date(300) }
  await buy(t, a, 'marketLinks', 80, { delivery: 'purchase', total: 1, links: [before] })
  const anchors = many.map((i) => ({ anchor: `Gartenbank aus Teakholz ${i}`, links: 5, domains: 2 }))
  await buy(t, a, 'linkReport', 1, report('anchors', anchors))
  const pages = many.map((i) => ({ url: to(i), links: 6, domains: 3, rank: 300, status: 200 }))
  await buy(t, a, 'linkReport', 1, report('linkPages', pages))
  await t.admin.query(
    `INSERT INTO data.link_check_row(check_id,place,host,source,target,anchor,follow,state,reason,status,due_at,checked_at)
     SELECT $1,10+i,'www.gartenmagazin-nummer-'||i||'.example',
       'https://www.gartenmagazin-nummer-'||i||'.example/ratgeber/terrasse/gartenmoebel-aus-holz-richtig-pflegen-'||i,
       $2,'Gartenbank aus massivem Teakholz günstig kaufen',true,'present',NULL,200,$3,$3
     FROM generate_series(1,60) i`,
    [sample.verification, to(1), Date.now()],
  )
  const tool = capabilities.tools.find(({ name }) => name === 'backlinks_list')
  assert.ok(tool)
  const [mcp, api] = [await server.connect('mcp'), await server.connect('api')]
  const ask = async (view: string, input: Row) => {
    const { body } = await server.call(mcp, tool.name, { site: a, view, ...input })
    assert.ok(body.data, view + JSON.stringify(body))
    return { length: JSON.stringify(body).length, rows: (body.data as { items: Row[] }).items }
  }
  await suite.test(
    'the snapshot day bounds the profile, lists and file on both transports',
    async () => {
      const at = date(2)
      const rest = async (name: string, input: Row) => {
        const path = `/api/v1/sites/${a}/backlinks/${name}` + toQuery({ at, ...input })
        const { body } = await server.rest(api, 'GET', path)
        return body
      }
      const lost = { filter: 'lost' }
      const { rows } = await ask('domains', { at, ...lost })
      assert.deepEqual(
        rows.map((row) => row.domain),
        [sample.lost],
      )
      assert.partialDeepStrictEqual((await rest('domains', lost)).data, { day: at, items: rows })
      assert.equal((await ask('domains', { at, filter: 'new', span: '7d' })).rows.length, 0)
      assert.equal((await ask('domains', { at, filter: 'new', span: '3m' })).rows.length, 1)
      const file = { type: 'domains', format: 'json', ...lost }
      assert.partialDeepStrictEqual((await rest('export', file)).data, { rows: 1 })
      const saved = await server.call(mcp, 'backlinks_site_read', {
        site: a,
        view: 'export',
        at,
        ...file,
      })
      assert.partialDeepStrictEqual(saved.body.data, { rows: 1 })
      assert.partialDeepStrictEqual((await rest('overview', {})).data, {
        changes: { from: date(80), to: at, newDomains: 2, lostDomains: 1 },
      })
      assert.equal((await rest('domains', { allSources: true })).error, 'invalid_request')
    },
  )
  const questions: [view: string, input: Row, rows: number][] = [
    ['domains', {}, 20],
    ['links', {}, 15],
    ['anchors', {}, 20],
    ['pages', {}, 20],
    ['changes', { of: 'domains', period: '1m' }, 15],
    ['changes', { of: 'links', period: '1m' }, 15],
    ['sources', {}, 20],
    ['fetched', { id: list }, 10],
    ['verified', { id: sample.verification }, 20],
    ['checked', { check: sample.check }, 3],
  ]
  for (const [view, input, count] of questions)
    await suite.test(view + ' ' + JSON.stringify(input), async () => {
      const usual = await ask(view, input)
      assert.equal(usual.rows.length, count)
      assert.ok(usual.length < usualCharacters, `${usual.length} characters`)
      const use = tool.uses.get(view)
      assert.ok(use)
      const short = Object.keys(usual.rows[0] ?? {}).sort()
      // The same main fields over REST, and all of them on request.
      const { id, check, ...query } = input
      const path = use.rest.path.replace(/\{(id|check)\}/, String(id ?? check))
      const rest = async (more: Row) => {
        const asked = toQuery({ ...query, ...more })
        const { body } = await server.rest(api, 'GET', `/api/v1/sites/${a}${path}${asked}`)
        return Object.keys((body.data as { items: Row[] }).items[0] ?? {}).sort()
      }
      assert.deepEqual(await rest({}), short)
      const every = { fields: ['all'] }
      const whole = Object.keys((await ask(view, { ...input, ...every })).rows[0] ?? {}).sort()
      assert.deepEqual(await rest(every), whole)
      assert.equal(whole.length > short.length, !!use.brief)
    })
})

await test('topics, positions by keyword and a duel leave as files with their own filters', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, org, customerA, owner } = t.fixture
  for (const fill of [prepareKeywords, prepareCompetitors])
    await fill({ admin: t.admin, app: t.app, owner, site: a, org, customer: customerA })
  const program = await server.connect('api')
  const file = async (input: Row) => {
    const path = `/api/v1/sites/${a}/competitors/export` + toQuery({ format: 'json', ...input })
    const { body } = await server.rest(program, 'GET', path)
    const { rows } = (body.data ?? {}) as { rows?: number }
    return { rows, body }
  }
  const listed = async (path: string) => {
    const { body } = await server.rest(program, 'GET', `/api/v1/sites/${a}/competitors/${path}`)
    return (body.data as { items: Row[] }).items.length
  }
  assert.equal(
    (await file({ type: 'topics', groupBy: 'topic' })).rows,
    await listed('topics?groupBy=topic'),
  )
  assert.equal((await file({ type: 'keywords' })).rows, await listed('keywords'))
  const only = { type: 'keywords', relation: 'onlyUs', intent: 'commercial' }
  assert.equal((await file(only)).rows, await listed('keywords?relation=onlyUs&intent=commercial'))
  const duel = await file({ type: 'duel', domain: pool.rival })
  assert.equal(duel.rows, await listed(pool.rival + '/duel'))
  assert.ok(duel.rows)
  // A duel needs its domain, and a filter of another list is refused instead of ignored.
  const refusal = async (input: Row) => (await file(input)).body.error
  assert.equal(await refusal({ type: 'duel' }), 'invalid_request')
  assert.equal(await refusal({ type: 'market', relation: 'ahead' }), 'invalid_request')
  assert.equal(await refusal({ type: 'duel', domain: 'garten.example' }), 'invalid_request')
})

await test('one keyword has one set of figures, and saved lists count as saved data', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, owner } = t.fixture
  const rivals = ['radhaus.example', 'laube.example', 'gruenwerk.example']
  await competitorInsightService(t.app).change(owner, a, {
    domains: rivals.slice(0, 2),
    state: 'confirmed',
  })
  // The newer list knows no intent, the older one other figures.
  const compared = (rival: string, position: number, stats: object) => {
    const row = {
      ...{ phrase: 'gartenbank', position, url: `https://${rival}/gartenbank` },
      stats: { ...{ competition: null, cpc: null, trend: [] }, ...stats },
    }
    return { delivery: 'purchase', report: { type: 'gap', rival, rows: [row] } }
  }
  const [first = '', second = '', listed = ''] = rivals
  const newest = { volume: 880, difficulty: 34, intent: null }
  await buy(t, a, 'domainReport', 2, compared(first, 9, newest))
  const older = { volume: 1300, difficulty: 12, intent: 'commercial' }
  await buy(t, a, 'domainReport', 9, compared(second, 2, older))
  const words = ranked([
    keyword('laube', 3, 50, { host: listed }),
    keyword('beet', 8, 20, { host: listed }),
  ])
  await buy(t, a, 'domainSnapshot', 4, { ...words, domain: listed, traffic: 70 })
  const program = await server.connect('mcp')
  const ask = async (tool: string, input: Row) => {
    const { body, text } = await server.call(program, tool, { site: a, ...input })
    assert.ok(body.data, text)
    return body as { data: Row & { items: Row[]; note?: string }; missing: Row[] }
  }

  await suite.test('every view of the gaps names the newest figures', async () => {
    const figures = { volume: 880, difficulty: 34, intent: 'commercial' }
    const every = { fields: ['all'] }
    const { data: gaps } = await ask('competitors_get', { view: 'gaps', ...every })
    assert.partialDeepStrictEqual(gaps.intentCounts, { commercial: 1, unknown: 0 })
    const { data: single } = await ask('domains_keywords', { kind: 'gap', ...every })
    for (const { items, note } of [gaps, single]) {
      assert.equal(items.length, 1)
      assert.partialDeepStrictEqual(items[0], { phrase: 'gartenbank', ...figures })
      assert.match(note ?? '', /research_metrics/)
    }
    // The volume comes from the newer list.
    const { by, at } = (gaps.items[0]?.volumeMeasured ?? {}) as { by?: string; at?: string }
    assert.deepEqual([by, at?.slice(0, 10)], ['dataforseo', date(2)])
    // Nobody estimated visits, which is not the same as none.
    assert.equal(gaps.items[0]?.traffic, null)
  })
  await suite.test('a domain with nothing but a keyword list is compared', async () => {
    const { data, missing } = await ask('domains_compare', { domains: [listed, 'niemand.example'] })
    assert.deepEqual(data.unknown, ['niemand.example'])
    assert.partialDeepStrictEqual(data.items, [
      { domain: listed, day: date(4), traffic: 70, keywords: 2, links: null },
    ])
    // Links were never fetched for it, so the empty fields have a reason.
    assert.deepEqual(missing, [
      { fields: ['items'], reason: 'not_measured' },
      { fields: ['items.valueUsd'], reason: 'not_measured' },
      { fields: ['items.authority', 'items.linkingDomains', 'items.links'], reason: 'not_measured' },
    ])
  })
})

await test('exclusive gaps agree over REST and MCP and export the same selection', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a } = t.fixture
  const host = 'laube.example'
  await buy(t, a, 'domainSnapshot', 1, ranked([keyword('beet', 2, 20), keyword('rose', 1, 50)]))
  await buy(t, a, 'domainSnapshot', 1, ranked([keyword('beet', 1, 40, { host })], { domain: host }))
  const api = await server.connect('api')
  const mcp = await server.connect('mcp')
  const query = { kind: 'exclusive', rivals: [host], intents: ['commercial'], minRivals: 2 }
  const base = `/api/v1/sites/${a}`
  const rest = await server.rest(api, 'GET', base + '/keyword-gaps' + toQuery(query))
  const tool = await server.call(mcp, 'competitors_get', { site: a, view: 'gaps', ...query })
  for (const { body } of [rest, tool])
    assert.partialDeepStrictEqual(body.data, {
      unavailable: null,
      intentCounts: { commercial: 1, unknown: 0 },
      items: [{ phrase: 'rose', own: 1, rivals: [] }],
    })
  const file = toQuery({ type: 'keyword_gaps', format: 'json', ...query })
  const { body } = await server.rest(api, 'GET', base + '/competitors/export' + file)
  assert.partialDeepStrictEqual(body.data, { rows: 1 })
  const place = { market: 'DE', language: 'de', device: 'desktop' }
  for (const [extra, expected] of [
    [{ difficultyMin: 20, difficultyMax: 20 }, ['rose']],
    [{ difficultyMin: 21 }, []],
    [{ device: 'mobile' }, []],
    [{ location: 'Berlin' }, []],
  ] as const) {
    const input = { ...query, ...place, ...extra }
    const read = await server.rest(api, 'GET', base + '/keyword-gaps' + toQuery(input))
    const result = await server.call(mcp, 'competitors_get', { site: a, view: 'gaps', ...input })
    for (const reply of [read, result]) {
      assert.equal(reply.status, 200, reply.text)
      const { items } = reply.body.data as { items: Row[] }
      assert.deepEqual(
        items.map((item) => item.phrase),
        expected,
      )
    }
  }
  const inverted = await server.rest(
    api,
    'GET',
    base + '/keyword-gaps' + toQuery({ ...query, difficultyMin: 21, difficultyMax: 20 }),
  )
  assert.equal(inverted.body.error, 'invalid_request')
  const partial = 'hecke.example'
  await buy(
    t,
    a,
    'domainSnapshot',
    1,
    ranked([keyword('beet', 2, 10, { host: partial })], { domain: partial, partial: true, total: 7 }),
  )
  const filter = { ...query, rivals: [partial] }
  const gaps = await server.call(mcp, 'competitors_get', { site: a, view: 'gaps', ...filter })
  assert.partialDeepStrictEqual(gaps.body.data, { unavailable: 'partial_list', intentCounts: null })
  const denied = await server.call(mcp, 'exports_create', {
    site: a,
    view: 'file',
    kind: 'competitors.keyword_gaps',
    format: 'json',
    filter,
  })
  assert.partialDeepStrictEqual(denied.body, { error: 'conflict', reason: 'partial_list' })
  const refused = await server.rest(
    api,
    'GET',
    base + '/competitors/export' + toQuery({ type: 'keyword_gaps', format: 'json', ...filter }),
  )
  assert.partialDeepStrictEqual(refused.body, { error: 'conflict', reason: 'partial_list' })
})

await test('market answers distinguish missing evidence from zero', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, owner } = t.fixture
  const program = await server.connect('mcp')
  const ask = async (tool: string, input: Row = {}) => {
    const { body, text } = await server.call(program, tool, { site: a, ...input })
    assert.ok(body.data, text)
    return body as {
      data: Row & { items: Row[] }
      missing: { reason: string; fields: string[]; next?: string }[]
    }
  }

  await suite.test('both gap views explain how to start without competitors', async () => {
    for (const view of ['gaps', 'link_gaps']) {
      const { missing } = await ask('competitors_get', { view })
      const entry = missing.find(({ fields }) => fields.includes('items'))
      assert.equal(entry?.reason, 'not_measured')
      assert.match(entry?.next ?? '', /competitors_save/)
    }
  })

  const rows = [
    keyword('astern', 6, 170),
    keyword('tausend', 1, 1_000_000),
    keyword('garten example shop', 1, 50),
  ]
  await buy(t, a, 'domainSnapshot', 2, ranked(rows))
  await buy(t, a, 'domainReport', 2, {
    delivery: 'purchase',
    report: { type: 'totals', rows: [{ organic: { keywords: 3, traffic: 1_000_220 } }] },
  })

  await suite.test('unreported movements stay unknown in every domain view', async () => {
    for (const view of ['summary', 'overview', 'rankings']) {
      const { data, missing } = await ask('domains_get', { view })
      assert.deepEqual(data.movements, { new: null, up: null, same: null, down: null, lost: null })
      for (const key of ['new', 'up', 'same', 'down', 'lost']) {
        const entry = missing.find(({ fields }) => fields.includes('movements.' + key))
        assert.equal(entry?.reason, 'not_delivered')
      }
    }
  })

  await suite.test('a newer own position rules out an older gap', async () => {
    const rival = 'rad.example'
    await competitorInsightService(t.app).change(owner, a, { domains: [rival], state: 'confirmed' })
    const report = gap(rival, [
      ['astern', 3, 1400],
      ['beet', 2, 7000],
    ])
    await buy(t, a, 'domainReport', 4, report)
    const { data } = await ask('competitors_get', { view: 'gaps' })
    assert.deepEqual(
      data.items.map((row) => row.phrase),
      ['beet'],
    )
  })

  await suite.test('the brand share includes names recognized by the keyword filter', async () => {
    const { data } = await ask('domains_get', { view: 'opportunities' })
    assert.deepEqual(data.brand, { keywords: 1, share: Number((50 / 1_000_220).toPrecision(3)) })
  })

  await suite.test('saving spelling variants creates one keyword', async () => {
    const { data } = await ask('keywords_save', {
      action: 'add',
      market: 'DE',
      language: 'de',
      keywords: ['Hecke', 'hecke', ' Hecke '].map((phrase) => ({ phrase })),
    })
    assert.equal(data.added, 1)
    assert.ok(Array.isArray(data.ids) && data.ids.length === 1)
  })
})

await test('disabled backlinks leave the other areas available', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, owner } = t.fixture
  const { organizationVersion } = await getModules(t.app, owner, a)
  await changeModule(t.app, owner, a, {
    feature: 'backlinks',
    level: 'organization',
    enabled: false,
    version: organizationVersion,
  })
  const program = await server.connect('mcp')
  for (const tool of ['sites_overview', 'project_context', 'domains_get']) {
    const { body, text } = await server.call(program, tool, { site: a })
    assert.ok(body.data, text)
    if (tool === 'sites_overview') {
      const { areas } = body.data as { areas: Row[] }
      assert.equal(areas.find((row) => row.area === 'backlinks')?.missing, 'no_right')
    } else {
      assert.ok((body.missing as Row[]).some((entry) => entry.reason === 'no_right'))
    }
  }
})

await test('adding to a running schedule without a provider needs configuration', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, owner } = t.fixture
  const program = await server.connect('mcp')
  const track = (phrase: string) =>
    server.call(program, 'rankings_track', {
      site: a,
      action: 'add',
      market: 'DE',
      language: 'de',
      devices: ['desktop'],
      phrases: [phrase],
    })
  assert.equal((await track('rasen')).status, 200)
  const rates = exampleRates({ validUntil: Date.now() + 9 * 86400000 })
  const tomorrow = date(-1)
  await automationService(t.app, () => rates).createSchedule(owner, a, {
    name: 'Rankings',
    toolKind: 'tracking',
    scope: { kind: 'tracking', filter: 'all', depth: 10, protect: true },
    rhythm: {
      frequency: 'daily',
      timezone: 'UTC',
      startDate: tomorrow,
      endDate: tomorrow,
      timeOfDay: '08:00',
    },
    capPerRunCents: Cents.parse(100),
    capPerMonthCents: Cents.parse(500),
  })
  const { body } = await track('hochbeet')
  assert.equal(body.error, 'not_configured')
  assert.equal(body.retryAfter, undefined)
})
