import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { auditRunBudget } from '@crawlfoundry/contracts/audit'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { Opportunities, PageScore, type OpportunityInput } from '@crawlfoundry/contracts/agent/content'
import { WritingPlan } from '@crawlfoundry/contracts/agent/content-api'
import { processAudit } from '@crawlfoundry/core/worker'
import { samples } from '@crawlfoundry/worker/sample'
import {
  addBriefFact,
  addReading,
  briefTask,
  changeModule,
  contentOpportunities,
  contentPages,
  contentScore,
  createBrief,
  getOperation,
  importKeywords,
  listBriefs,
  saveProfile,
  startAudit,
  startSiteCrawl,
  writingPlan,
} from '@crawlfoundry/core'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { addStatement, listStatements } from '@crawlfoundry/core/website-knowledge'
import { work } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { agentServer, without } from '../agent.ts'
import { setup, type TestSystem } from '../setup.ts'
import { origin, report, searchSource } from './content-fixture.ts'

// Own pages, as other tests change those of the fixture. Long enough for a score, and every
// page says something else, so none is a duplicate.
const link = (path: string, words: string) => `<a href="${path}">${words}</a>`
const html = (title: string, body: string, path?: string) =>
  `<html lang="de"><head><meta name="viewport" content="width=device-width">${path ? `<link rel="canonical" href="${origin}${path}">` : ''}<title>${title}</title><meta name="description" content="${title} im Überblick"></head><body><h1>${title}</h1><p>${body}</p></body></html>`
const filler = (word: string) =>
  `</p><p>${`Die ${word} brauchen im Sommer Wasser und einen guten Platz im Garten. `.repeat(14)}`
function website(): Record<string, string> {
  const home = link('/', 'Start')
  const links = [
    link('/rosen-pflege', 'Pflege'),
    link('/rosen-sorten', 'Sorten'),
    link('/balkon', 'Balkon'),
    link('/alt', 'Alt'),
    link('/impressum', 'Impressum'),
  ]
  return {
    '/': html('Gartenbau Beispiel', links.join(' ') + filler('Beete')),
    '/rosen-pflege': html(
      'Rosen richtig pflegen',
      `So gelingt es. ${home}${filler('Rosen')}`,
      '/rosen-pflege',
    ),
    '/rosen-sorten': html(
      'Rosen Sorten für den Garten',
      `Viele Sorten. ${home}${filler('Sorten')}`,
      '/rosen-sorten',
    ),
    '/balkon': html('Balkon mit Rosen gestalten', `Ideen für kleine Flächen. ${home}`),
    '/impressum': html('Impressum', `Ideen für kleine Flächen. ${home}${filler('Angaben')}`),
  }
}
const reads =
  (site: Record<string, string>): FetchPage =>
  ({ path }) =>
    Promise.resolve({
      ...{ ok: true, path, redirects: 0, status: site[path] ? 200 : 404 },
      html: site[path] ?? '<title>Nicht gefunden</title><p>Leer</p>',
    })
// One audit of the website as it is now.
async function audit(t: TestSystem, site: Record<string, string>) {
  const { a, owner } = t.fixture
  const worker = await t.worker()
  try {
    const { operationId } = await startAudit(t.app, owner, a, randomUUID(), {
      mode: 'http',
      pageLimit: 25,
    })
    await processAudit(worker, samples(undefined, reads(site)), operationId)
    const { auditId } = await getOperation(t.app, owner, a, operationId)
    assert.ok(auditId)
    return { auditId, operationId }
  } finally {
    await worker.close()
  }
}
async function opened(t: TestSystem) {
  const worker = await t.worker()
  await authorizedHttps(t, t.admin, worker)
  await worker.close()
}
const page = async (t: TestSystem, path: string) => {
  const { items } = await contentPages(t.app, t.fixture.owner, t.fixture.a, {})
  const found = items.find((row) => row.path === path)
  assert.ok(found)
  return found.pageId
}
const saveKeywords = (t: TestSystem, phrases: string[]) =>
  importKeywords(t.app, t.fixture.owner, t.fixture.a, {
    ...{ entries: phrases.map((phrase) => ({ phrase, topic: null })) },
    ...{ market: 'DE', language: 'de', engine: 'google', device: 'desktop', location: null },
    ...{ tracked: true, maximumCents: 0, source: 'manual', list: null },
  })

await test('content from the audit to a new brief and the next measurement', async (suite) => {
  await using t = await setup()
  const { a, b, owner, other } = t.fixture
  const db = t.app
  const hands = { reader: owner, writer: owner }
  const site = website()
  await opened(t)
  const { auditId: first } = await audit(t, site)
  const path = '/rosen-pflege'
  const pageId = await page(t, path)

  await suite.test('no invented modification date or traffic and no private hash', async () => {
    const data = await contentScore(db, owner, a, pageId)
    assert.ok(data.features)
    assert.ok(data.features.terms.includes('rosen'))
    assert.equal(data.features.language, 'de')
    assert.equal('fingerprint' in data.features, false)
    assert.deepEqual([data.changedAt, data.unchangedSince], [null, data.at])
    assert.equal(data.parts.find((p) => p.part === 'freshness')?.reason, 'no_comparison')
    assert.equal(data.parts.find((p) => p.part === 'topics')?.reason, 'not_connected')
    assert.equal(data.change, null)
    const overview = await contentOpportunities(db, owner, a, {})
    assert.equal(overview.counts.near, null)
    assert.equal(overview.countReasons.near, 'not_connected')
    assert.equal(overview.countReasons.missing, 'not_measured')
    assert.deepEqual([overview.summary.clicks, overview.summary.potential], [null, null])
    await assert.rejects(contentScore(db, owner, b, pageId), { code: 'not_found' })
    await assert.rejects(contentScore(db, other, a, pageId), { code: 'not_found' })
    await assert.rejects(contentOpportunities(db, other, a, {}), { code: 'not_found' })
  })

  await suite.test('legal and very short pages have a reason and no score', async () => {
    const legal = await contentScore(db, owner, a, await page(t, '/impressum'))
    assert.deepEqual([legal.score, legal.unscored, legal.steps], [null, 'legal', []])
    const short = await contentScore(db, owner, a, await page(t, '/balkon'))
    assert.deepEqual([short.score, short.unscored], [null, 'short'])
    const { items, summary } = await contentOpportunities(db, owner, a, { scope: 'all' })
    assert.equal(items.find((row) => row.url?.endsWith('/impressum'))?.primary, null)
    assert.equal(summary.pages, items.filter((row) => row.url).length)
    assert.equal(summary.scored, summary.good + summary.fair + summary.weak)
    const score = items.filter((row) => row.score !== null).map((row) => Number(row.score))
    assert.equal(summary.scored, score.length)
    assert.equal(summary.score, Math.round(score.reduce((x, y) => x + y, 0) / score.length))
  })

  // The page about varieties loses clicks for a search the stronger page is shown for as well.
  const shared = structuredClone(report)
  const sorts = shared.groups.page?.[1]
  const pair = shared.queryPages?.[1]
  assert.ok(sorts?.previous && pair?.previous)
  sorts.previous.clicks = 20
  pair.previous.clicks = 4
  await searchSource(t, shared)
  const keyword = 'Lavendel schneiden'
  await saveKeywords(t, [keyword, 'Rosen pflegen', 'Rosenpflege'])

  await suite.test('a measured loss keeps the page score weight', async () => {
    const result = await contentOpportunities(db, owner, a, { reason: 'lost' })
    const loss = result.items.find((item) => item.pageId === pageId)
    assert.ok(loss)
    assert.equal(result.countReasons.lost, null)
    const detail = await contentScore(db, owner, a, pageId)
    assert.deepEqual([loss.measured, loss.score], [detail.measured, detail.score])
    assert.deepEqual(
      detail.parts.map((row) => [row.part, row.value]),
      Object.entries(loss.values),
    )
    assert.deepEqual([loss.position, loss.previousPosition], [6, 4])
  })

  await suite.test(
    'loss wins over overlap, estimated clicks use own data, counts precede paging',
    async () => {
      const result = await contentOpportunities(db, owner, a, { limit: 1, sort: 'clicks' })
      assert.equal(result.items.length, 1)
      assert.deepEqual([result.items[0]?.pageId, result.items[0]?.primary], [pageId, 'lost'])
      assert.deepEqual(
        result.items[0]?.clickHistory?.map((row) => row.clicks),
        [70, 40],
      )
      assert.equal(result.items[0]?.potential, null)
      assert.equal(result.counts.missing, 1)
      assert.ok(result.total > 1)
      assert.deepEqual([result.summary.clicks, result.summary.previousClicks], [60, 60])
      assert.deepEqual([result.summary.firstPage, result.summary.previousFirstPage], [2, 2])
      const gaps = await contentOpportunities(db, owner, a, { reason: 'missing' })
      assert.deepEqual(
        gaps.items.map((row) => row.keyword),
        [keyword],
      )
      assert.deepEqual([gaps.items[0]?.score, gaps.items[0]?.volume], [null, null])
      assert.deepEqual([gaps.counts, gaps.summary], [result.counts, result.summary])
      const next = await contentOpportunities(db, owner, a, { reason: 'overlap' })
      const sorts = next.items.find((row) => row.url?.endsWith('/rosen-sorten'))
      // 40 of 900 impressions on place 6 were clicked: 300 × 4.4 % = 13, less the 12 there are.
      assert.deepEqual([sorts?.potential, sorts?.basis?.impressions], [1, 900])
      assert.equal(next.potentials.overlap, 1)
    },
  )

  await suite.test('a confirmed fact appears in the plan and is stored once', async () => {
    const plan = () => writingPlan(db, owner, a, { keyword })
    const empty = await plan()
    assert.deepEqual(empty.missingFacts, [keyword])
    // Nothing stored speaks for an outline, so none is made up.
    assert.deepEqual([empty.outline, empty.outlineFrom, empty.pageOne], [[], null, null])
    const text = 'Wir schneiden Lavendel im Frühjahr.'
    const [fact, again] = await Promise.all([
      addBriefFact(db, hands, a, { keyword, text }),
      addBriefFact(db, hands, a, { keyword, text }),
    ])
    assert.deepEqual([fact, again], [{ id: fact.id, confirmed: true }, fact])
    const { rows } = await t.admin.query(
      "SELECT id FROM data.document WHERE workspace_id=$1 AND kind='note' AND title=$2",
      [a, keyword],
    )
    assert.equal(rows.length, 1)
    const ready = await plan()
    assert.ok(ready.goal.includes(keyword))
    assert.ok(ready.facts.some((f) => f.documentId === fact.id && f.text === text))
    assert.deepEqual(ready.missingFacts, [])
    const own = [{ heading: 'Wann schneiden', level: 2 as const }]
    const written = await writingPlan(db, owner, a, { keyword, outline: own })
    assert.deepEqual(
      [written.outline, written.outlineFrom],
      [own.map((row) => ({ ...row, covered: null })), 'own'],
    )
    await assert.rejects(addBriefFact(db, { reader: other, writer: other }, a, { keyword, text }), {
      code: 'not_found',
    })
  })

  await suite.test('stored questions become the outline and ask for facts', async () => {
    const questions = ['Wann schneidet man Lavendel?', 'Welche Erde braucht Lavendel?']
    const results = ['eins.example', 'zwei.example'].map((host, i) => ({
      ...{ absolute: i + 1, organic: i + 1, url: `https://${host}/`, title: null },
    }))
    await t.admin.query('ALTER TABLE data.keyword_reading DISABLE TRIGGER USER')
    await t.admin.query(
      `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,value,depth)
       SELECT workspace_id,id,'serp',$3,'manual',$4,10 FROM data.keyword WHERE workspace_id=$1 AND phrase=$2`,
      [a, keyword, Date.now(), { depth: 10, ended: true, results, questions, related: [] }],
    )
    await t.admin.query('ALTER TABLE data.keyword_reading ENABLE TRIGGER USER')
    const plan = await writingPlan(db, owner, a, { keyword })
    assert.equal(plan.outlineFrom, 'questions')
    assert.deepEqual(
      plan.outline.map((row) => row.heading),
      questions,
    )
    // The entered fact answers the first question in substance, nobody answered the second one.
    assert.deepEqual(plan.missingFacts, [questions[1]])
    const text = 'Lavendel braucht mageren Boden.'
    const saved = await addBriefFact(db, hands, a, { keyword, question: questions[1]!, text })
    const answered = await writingPlan(db, owner, a, { keyword })
    assert.deepEqual(answered.missingFacts, [])
    assert.equal(answered.facts.find((row) => row.documentId === saved.id)?.title, questions[1])
    // It stands with the other answers of the website, once, however often it is sent.
    assert.deepEqual(await addBriefFact(db, hands, a, { keyword, question: questions[1]!, text }), saved)
    const { items } = await listStatements(db, owner, a, { area: 'questions' })
    assert.deepEqual(
      items.filter((row) => row.text === text).map(({ id, title, state }) => [id, title, state]),
      [[saved.id, questions[1], 'confirmed']],
    )
  })

  await suite.test('the same brief opens only one task', async () => {
    const { briefId } = await createBrief(db, owner, a, { keyword })
    assert.equal((await writingPlan(db, owner, a, { keyword }, briefId)).sameBrief, briefId)
    assert.equal((await createBrief(db, owner, a, { keyword }, briefId)).briefId, briefId)
    await assert.rejects(createBrief(db, owner, a, { keyword, notes: 'Neu' }, briefId), {
      code: 'conflict',
    })
    const task = await briefTask(db, hands, a, briefId)
    assert.equal(task.status, 'created')
    assert.equal((await briefTask(db, hands, a, briefId)).packageId, task.packageId)
    await assert.rejects(briefTask(db, hands, b, briefId), { code: 'not_found' })
    await assert.rejects(briefTask(db, { reader: other, writer: other }, a, briefId), {
      code: 'not_found',
    })
  })

  await suite.test('planning pages over the newest versions per topic and address', async () => {
    const keyword = 'Heckenbogen'
    const save = (url: string) => createBrief(db, owner, a, { keyword, url })
    await save('/eins')
    await save('/eins')
    await save('/zwei')
    const all = await listBriefs(db, owner, a, { keyword })
    assert.equal(all.total, 3)
    const input = { keyword, latest: true, limit: 1 }
    const first = await listBriefs(db, owner, a, input)
    const second = await listBriefs(db, owner, a, { ...input, offset: 1 })
    assert.equal(first.total, 2)
    assert.notEqual(first.items[0]?.url, second.items[0]?.url)
    for (const row of [...first.items, ...second.items])
      assert.equal(row.briefId, all.items.find(({ url }) => url === row.url)?.briefId)
  })

  await suite.test('the app, REST and MCP agree', async () => {
    await using server = await agentServer(t)
    const api = await server.connect('api')
    const mcp = await server.connect('mcp')
    const root = '/api/v1/sites/' + a + '/content/'
    const cookie = { cookie: 'owner', origin: server.origin }
    const seen = await server.request('/api/v1/dashboard', { headers: cookie })
    const { identity, sites } = Dashboard.parse(await seen.json())
    const access = sites.find(({ workspaceId }) => workspaceId === a)?.accessRevision
    assert.ok(access)
    const app = async (method: string, route: string, body?: unknown) => {
      const response = await server.request('/api/v1/workspaces/' + a + '/content/' + route, {
        method,
        headers: {
          ...{ ...cookie, 'content-type': 'application/json' },
          ...{ 'X-Crawl-Session': identity.session, 'X-Crawl-Access': access },
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      })
      assert.equal(response.status, 200)
      return (await response.json()) as unknown
    }
    const same = async (
      schema: { parse: (value: unknown) => unknown },
      one: unknown,
      rest: Promise<{ status: number; body: Record<string, unknown> }>,
      tool: Promise<{ status: number; body: Record<string, unknown> }>,
    ) => {
      const answers = [await rest, await tool]
      for (const answer of answers) {
        assert.equal(answer.status, 200)
        assert.deepEqual(schema.parse(answer.body.data), schema.parse(one))
      }
    }
    await same(
      PageScore,
      await app('GET', 'scores/' + pageId),
      server.rest(api, 'GET', root + 'scores/' + pageId),
      server.call(mcp, 'content_inventory', { site: a, view: 'score', pageId }),
    )
    await same(
      Opportunities,
      await app('POST', 'opportunities', { scope: 'all', limit: 5 }),
      server.rest(api, 'GET', root + 'opportunities?scope=all&limit=5'),
      server.call(mcp, 'content_inventory', { site: a, view: 'opportunities', scope: 'all', limit: 5 }),
    )
    await same(
      WritingPlan,
      await app('POST', 'plan', { keyword }),
      server.rest(api, 'POST', root + 'plan', { keyword }),
      server.call(mcp, 'content_briefs', { site: a, view: 'plan', keyword }),
    )
  })

  await suite.test('programs propose facts, never confirm them and need every right', async () => {
    await using server = await agentServer(t)
    const mcp = await server.connect('mcp')
    const input = { site: a, action: 'fact', keyword, text: 'Lavendel mag Kalk.' }
    const proposed = await server.call(mcp, 'content_decide', input)
    assert.equal(proposed.status, 200)
    assert.partialDeepStrictEqual(proposed.body.data, { confirmed: false })
    const { missingFacts, facts } = await writingPlan(db, owner, a, { keyword })
    assert.deepEqual(missingFacts, [])
    assert.ok(!facts.some((row) => row.text === input.text))
    // A person who enters the same confirms the proposal instead of adding a second one.
    const { id } = await addBriefFact(db, hands, a, { keyword, text: input.text })
    assert.partialDeepStrictEqual(proposed.body.data, { id })
    const later = await server.call(mcp, 'content_decide', input)
    assert.partialDeepStrictEqual(later.body.data, { id, confirmed: true })
    const { briefId } = await createBrief(db, owner, a, { keyword: 'Hecke pflanzen' })
    const refused = async (
      rights: ReturnType<typeof without>,
      ...calls: [string, Record<string, unknown>][]
    ) => {
      const program = await server.connect('mcp', { rights })
      for (const [tool, args] of calls)
        assert.equal((await server.call(program, tool, { site: a, ...args })).status, 403, tool)
    }
    const fact: [string, Record<string, unknown>] = ['content_decide', { ...input }]
    const task: [string, Record<string, unknown>] = ['content_decide', { action: 'brief_task', briefId }]
    await refused(without('knowledge', 'write'), fact)
    await refused(without('actions', 'write'), task)
    await refused(without('content', 'write'), fact, task)
    const blind = without('content', 'read')
    await refused(
      blind,
      ['content_inventory', { view: 'score', pageId }],
      ['content_briefs', { view: 'plan', keyword }],
    )
    const elsewhere = await server.connect('mcp', { sites: [a] })
    const foreign = await server.call(elsewhere, 'content_inventory', { site: b, view: 'opportunities' })
    assert.equal(foreign.status, 404)
  })

  await suite.test(
    'only the latest profile survives, a changed text dates the content once',
    async () => {
      site[path] = site[path]!.replace('So gelingt es.', 'So gelingt es im Garten.')
      await audit(t, site)
      const second = await contentScore(db, owner, a, pageId)
      assert.equal(second.changedAt, second.at)
      // Freshness could not be measured before, so the two scores do not compare.
      assert.deepEqual([second.change, second.comparisonReason], [null, 'no_comparison'])
      assert.equal(second.history.length, 1)
      await audit(t, site)
      const third = await contentScore(db, owner, a, pageId)
      assert.equal(third.changedAt, second.at)
      assert.equal(third.change, 0)
      // The page somebody worked on comes first, and only this order names the day.
      const list = async (sort?: 'changed') =>
        (await contentOpportunities(db, owner, a, { scope: 'all', limit: 100, sort })).items
      const [latest, ...rest] = await list('changed')
      assert.deepEqual([latest?.pageId, latest?.changedAt], [pageId, second.at])
      assert.ok(rest.length > 1 && rest.every((row) => !row.changedAt))
      assert.ok((await list()).every((row) => !row.changedAt))
      const { rows } = await t.admin.query<{ content_profile: string | null; content_score: unknown }>(
        'SELECT content_profile,content_score FROM data.audit_page WHERE workspace_id=$1 AND audit_id=$2 AND url_id=$3',
        [a, first, pageId],
      )
      assert.equal(rows[0]?.content_profile, null)
      assert.ok(rows[0]?.content_score)
    },
  )

  await suite.test('a damaged profile leaves one page unknown and keeps the audit', async () => {
    const worker = await t.worker()
    const run = async (change: (profiles: (string | null)[]) => (string | null)[]) => {
      const { operationId } = await startAudit(db, owner, a, randomUUID(), {
        mode: 'http',
        pageLimit: 25,
      })
      const source = samples(undefined, reads(site))
      const { run: read } = source
      source.run = async (...args) => {
        const receipt = await read(...args)
        if (!receipt || !('metrics' in receipt) || !receipt.details) return receipt
        assert.equal(receipt.profiles?.length, receipt.details.pages.length)
        return { ...receipt, profiles: change([...receipt.profiles]) }
      }
      await processAudit(worker, source, operationId)
      return (await getOperation(db, owner, a, operationId)).auditId
    }
    try {
      const damaged = await run((rows) => rows.map((row, i) => (i ? row : '{"features":{}}')))
      const { rows } = await t.admin.query<{ known: boolean }>(
        'SELECT content_score IS NOT NULL AS known FROM data.audit_page WHERE audit_id=$1 AND status=200 ORDER BY ordinal',
        [damaged],
      )
      assert.deepEqual([rows[0]?.known, rows[1]?.known], [false, true])
      // Another number of pages means that the assignment is lost.
      assert.equal(await run(() => []), null)
    } finally {
      await worker.close()
    }
  })

  await suite.test('a closed area takes only its part along, a closed content area all', async () => {
    const { briefId } = await createBrief(db, owner, a, { keyword: 'Rasen säen' })
    const close = async (feature: 'keywords' | 'knowledge' | 'content', version: number) => {
      await changeModule(db, owner, a, { feature, level: 'organization', enabled: false, version })
    }
    const closed = { code: 'forbidden' }
    await close('keywords', 0)
    assert.equal((await contentOpportunities(db, owner, a, {})).countReasons.missing, 'no_right')
    assert.equal((await writingPlan(db, owner, a, { keyword })).pageOne, null)
    await close('knowledge', 1)
    assert.equal((await writingPlan(db, owner, a, { keyword })).missingFacts, null)
    await assert.rejects(addBriefFact(db, hands, a, { keyword, text: 'Neu.' }), closed)
    await close('content', 2)
    for (const call of [
      () => contentScore(db, owner, a, pageId),
      () => contentOpportunities(db, owner, a, {}),
      () => writingPlan(db, owner, a, { keyword }),
      () => createBrief(db, owner, a, { keyword }),
      () => addBriefFact(db, hands, a, { keyword, text: 'Neu.' }),
      () => briefTask(db, hands, a, briefId),
    ])
      await assert.rejects(call, closed)
  })
})

await test('planning sorts before paging and prefers the website market', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  await opened(t)
  await audit(t, website())
  const phrases = ['Bambuszaun', 'Schwimmteich']
  const { ids } = await saveKeywords(t, phrases)
  const other = await importKeywords(t.app, owner, a, {
    entries: [{ phrase: 'Bambuszaun', topic: null }],
    ...{ market: 'AT', language: 'de', engine: 'google', device: 'desktop', location: null },
    ...{ tracked: true, maximumCents: 0, source: 'manual', list: null },
  })
  for (const [i, id] of [...ids, ...other.ids].entries())
    await addReading(t.app, owner, a, {
      id,
      reading: {
        kind: 'metrics',
        source: 'manual',
        costCents: 0,
        observedAt: Date.now() - 1000,
        value: {
          volume: [500, 100, 800][i]!,
          difficulty: [40, 10, 5][i]!,
          competition: null,
          cpc: null,
          intent: null,
          trend: [],
        },
      },
    })
  const first = async (sort: 'volume' | 'difficulty', offset = 0) =>
    (await contentOpportunities(t.app, owner, a, { reason: 'missing', sort, limit: 1, offset })).items[0]
  assert.equal((await first('difficulty'))?.keyword, 'Schwimmteich')
  const popular = await first('volume')
  assert.equal(popular?.keywordId, ids[0])
  assert.equal(popular?.market?.market, 'DE')
  assert.equal(popular?.volume, 500)
  assert.deepEqual(await first('difficulty', 1), popular)
})

await test('all queries are checked, only the strongest five count toward the score', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  await opened(t)
  await audit(t, website())
  const path = '/rosen-pflege'
  const pageId = await page(t, path)
  const extra = ['rosen kaufen', 'rosen wasser', 'rosen garten', 'winterjasmin', 'im'].map(
    (name, i) => ({
      name,
      page: origin + path,
      clicks: i === 0 ? 21 : 4 - i,
      impressions: i < 3 ? 50 : 5,
      position: 5,
      previous: null,
    }),
  )
  await searchSource(t, { ...report, queryPages: [...(report.queryPages ?? []), ...extra] })
  const score = await contentScore(t.app, owner, a, pageId)
  assert.deepEqual(score.coverage.winterjasmin, ['winterjasmin'])
  assert.equal(score.coverage.im, undefined)
  assert.ok(!score.parts[0]?.evidence?.terms.includes('winterjasmin'))
  const list = await contentOpportunities(t.app, owner, a, { pageId })
  assert.equal(list.items[0]?.keyword, 'rosen kaufen')
})

await test('pages only Google knows are listed before and beside the audit', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const list = (input: OpportunityInput = {}) => contentOpportunities(t.app, owner, a, input)
  await searchSource(t)
  const names = ({ items }: Opportunities) => items.map(({ url }) => url?.replace(origin, ''))
  const early = await list({ scope: 'all', sort: 'clicks' })
  assert.deepEqual(names(early), ['/rosen-pflege', '/rosen-sorten', '/alt'])
  const [first] = early.items
  assert.ok(first)
  // Figures of Google, but nothing about the text and no reason to work on it.
  assert.deepEqual([first.pageId, first.score, first.primary, first.next], [null, null, null, null])
  assert.deepEqual([first.clicks, first.position, first.keyword], [40, 6, 'rosen pflegen'])
  assert.deepEqual(
    first.clickHistory?.map(({ clicks }) => clicks),
    [70, 40],
  )
  assert.deepEqual([early.auditAt, early.summary.pages, early.summary.scored], [null, 0, 0])
  assert.equal((await list()).total, 0)
  await opened(t)
  await audit(t, website())
  const pageId = await page(t, '/rosen-pflege')
  const all = await list({ scope: 'all', limit: 100 })
  assert.equal(all.items.filter((row) => row.url && !row.pageId).length, 0)
  // Google still shows /alt, but the audit got no page there. It stays in sight without a score.
  const gone = all.items.find(({ url }) => url === origin + '/alt')
  assert.ok(gone?.pageId)
  assert.deepEqual(
    [gone.score, gone.unscored, gone.reason, gone.clicks],
    [null, null, 'not_measured', 3],
  )
  assert.equal(all.summary.pages, all.items.filter((row) => row.url).length - 1)
  const { score, unscored, reason, steps } = await contentScore(t.app, owner, a, gone.pageId)
  assert.deepEqual([score, unscored, reason, steps], [null, null, 'not_measured', []])
  // One page is found by its id, whatever the scope says.
  assert.deepEqual(names(await list({ pageId })), ['/rosen-pflege'])
  assert.deepEqual(names(await list({ scope: 'all', path: '/', limit: 1 })), ['/'])
  assert.equal((await list({ scope: 'all', path: '/rosen' })).total, 0)
  assert.equal((await list({ pageId, search: 'balkon' })).total, 0)
})

// A site crawl that loses its process and is reclaimed only after its time was over.
await test('a part of the website is scored and leaves the whole run alone', async () => {
  await using t = await setup()
  const { a, editor, owner } = t.fixture
  const text = `<p>${filler('Beete')}</p><a href="/zwei">Zwei</a>`
  const answer: FetchPage = ({ path }) =>
    Promise.resolve({
      ...{ ok: true, path, redirects: 0, status: 200 },
      html: `<html lang="de"><title>Seite</title><main><h1>Seite</h1>${text}</main></html>`,
    })
  await t.admin.query("UPDATE app.workspace SET offline=true,domain='garten.auditfixture' WHERE id=$1", [
    a,
  ])
  const worker = await t.worker()
  try {
    await work.markSiteCrawl(worker, true)
    const crawl = async (fetch: FetchPage, signal?: AbortSignal, list = {}) => {
      const input = { pageLimit: 40, ...list }
      const { operationId } = await startSiteCrawl(t.app, editor, a, randomUUID(), input)
      await processAudit(worker, samples(undefined, fetch), operationId, Date.now, signal)
      return operationId
    }
    const whole = await crawl(answer)
    const shutdown = new AbortController()
    const lost = await crawl((input, ...more) => {
      if (input.path !== '/' && !input.device && !input.resource) shutdown.abort()
      return answer(input, ...more)
    }, shutdown.signal)
    await t.admin.query('UPDATE jobs.operation SET lease_until=0 WHERE id=$1', [lost])
    await t.admin.query('UPDATE jobs.intent SET next_check_at=1 WHERE operation_id=$1', [lost])
    const late = () => Date.now() + auditRunBudget({ pageLimit: 40 }) + 1000
    await processAudit(
      worker,
      samples(undefined, () => assert.fail('Nothing is fetched again')),
      lost,
      late,
    )
    const stored = async () => {
      const { rows } = await t.admin.query<{ id: string; scored: number; full: number }>(
        `SELECT a.operation_id AS id,count(p.content_score)::int AS scored,
          count(p.content_profile)::int AS full
         FROM data.audit a JOIN data.audit_page p ON p.audit_id=a.id AND p.workspace_id=a.workspace_id
         WHERE a.workspace_id=$1 GROUP BY a.id ORDER BY a.revision`,
        [a],
      )
      return rows
    }
    const pages = async () =>
      (await contentOpportunities(t.app, owner, a, { scope: 'all' })).summary.pages
    assert.deepEqual(await stored(), [
      { id: whole, scored: 2, full: 2 },
      { id: lost, scored: 1, full: 1 },
    ])
    assert.equal(await pages(), 2)
    // The same for a list of addresses. Only one part keeps its large profiles.
    const list = await crawl(answer, undefined, { crawl: 'list', urls: ['/zwei'] })
    assert.deepEqual(await stored(), [
      { id: whole, scored: 2, full: 2 },
      { id: lost, scored: 1, full: 0 },
      { id: list, scored: 1, full: 1 },
    ])
    assert.equal(await pages(), 2)
    const home = await page(t, '/')
    const score = await contentScore(t.app, owner, a, home)
    assert.equal(score.auditId, (await getOperation(t.app, owner, a, whole)).auditId)
    // The next whole run takes over.
    const next = await crawl(answer)
    assert.deepEqual(
      (await stored()).map(({ id, full }) => [id, full]),
      [whole, lost, list, next].map((id) => [id, id === next ? 2 : 0]),
    )
  } finally {
    await worker.close()
  }
})

await test('confirmed rules and a matching fact survive a hundred newer unrelated notes', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  const rule = 'Keine Lieferzeit versprechen. '.repeat(20).trim()
  await addStatement(t.app, owner, a, { id: DocumentId.parse(randomUUID()), area: 'taboos', text: rule })
  await addStatement(t.app, owner, a, {
    id: DocumentId.parse(randomUUID()),
    area: 'offer',
    text: 'Wir liefern Lavendel.',
  })
  await t.admin.query(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
       SELECT $1,gen_random_uuid(),'note','Notiz '||n,jsonb_build_object('kind','note','category','fact','chamber','client',
         'content','Beet Nummer '||n,'origin',NULL,'tags','[]'::jsonb,'reviewed',true),repeat('a',64),billing.now_ms(),billing.now_ms()
       FROM generate_series(1,101) n`,
    [a],
  )
  const plan = await writingPlan(t.app, owner, a, { keyword: 'Lavendel' })
  assert.equal(plan.facts[0]?.text, rule)
  assert.ok(plan.facts.some((f) => f.text === 'Wir liefern Lavendel.'))
})

await test('briefs keep the profile and share the remaining places between rules and matching facts', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  const profile = { brand: 'Garten', offer: 'Pflanzen', audience: 'Gärtner', tone: 'Direkt' }
  await saveProfile(t.app, owner, a, profile)
  await t.admin.query(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
       SELECT $1,gen_random_uuid(),'note','Notiz '||n,jsonb_build_object('kind','note',
         'category',CASE WHEN n<=110 THEN 'rule' ELSE 'fact' END,'chamber','client',
         'content',CASE WHEN n<=110 THEN repeat('Keine Zusage. ',75) ELSE 'Lavendel im Beet ' END||n,
         'origin',NULL,'tags','[]'::jsonb,'reviewed',true),repeat('a',64),billing.now_ms(),billing.now_ms()
       FROM generate_series(1,150) n`,
    [a],
  )
  const { facts } = await writingPlan(t.app, owner, a, { keyword: 'Lavendel' })
  assert.equal(facts.length, 30)
  assert.deepEqual(
    facts.slice(0, 4).map((f) => f.text),
    Object.values(profile),
  )
  assert.ok(facts.slice(4, 17).every((f) => f.category === 'rule' && !f.shortened))
  assert.ok(facts.slice(17).every((f) => f.category === 'fact' && f.text.includes('Lavendel')))
})
