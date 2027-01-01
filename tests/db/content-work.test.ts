// What the pages of the content area do beside showing scores: the clicks of one page, its next
// steps as a task, pages somebody leaves alone, saved briefs and an outline with its evidence.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import {
  ContentBrief,
  ContentBriefs,
  ContentComparison,
  PageClicks,
  type StepAction,
} from '@crawlfoundry/contracts/agent/content'
import { Results } from '@crawlfoundry/contracts/keywords'
import type { PeriodSeries } from '@crawlfoundry/contracts/monitoring'
import { TaskCreated } from '@crawlfoundry/contracts/task-work'
import {
  contentOpportunities,
  contentPages,
  contentScore,
  createBrief,
  decideContent,
  listBriefs,
  offerMeasurement,
  pageClicks,
  prepareBrief,
  ProviderError,
  readBrief,
  stepTask,
  websiteSources,
  writingPlan,
} from '@crawlfoundry/core'
import { listTasks } from '@crawlfoundry/core/task-work'
import { dashboardWindows } from '../../packages/core/src/providers/periods.ts'
import { seal, sourceContext } from '../../packages/core/src/sources.ts'
import { agentServer, without } from '../agent.ts'
import { setup, type TestSystem } from '../setup.ts'
import { gardenAudit, origin, pages, searchSource } from './content-fixture.ts'

const long = `</p><p>${'Die Rosen brauchen im Sommer Wasser und einen guten Platz im Garten. '.repeat(16)}`
const website = {
  ...pages,
  '/rosen-pflege': `<html lang="de"><head><title>Rosen richtig pflegen</title><link rel="canonical" href="${origin}/rosen-pflege"></head><body><h1>Rosen richtig pflegen</h1><p>So gelingt es.${long}</p></body></html>`,
}
const pageOf = async (t: TestSystem, path: string) => {
  const { items } = await contentPages(t.app, t.fixture.owner, t.fixture.a, {})
  const found = items.find((row) => row.path === path)
  assert.ok(found, path)
  return found.pageId
}
// The connection of the fixture with a login that opens, and a Google that answers from here.
async function google(t: TestSystem, answer: (page: string) => PeriodSeries) {
  const { a, org } = t.fixture
  const key = randomBytes(32)
  const { rows } = await t.admin.query<{
    id: string
    customer: string
    domain: string
    account: string
  }>(
    `SELECT m.id,m.customer_id AS customer,w.domain,b.account FROM data.measurement_source m
     JOIN app.workspace w ON w.id=m.workspace_id JOIN data.google_binding b ON b.source=m.id WHERE w.id=$1`,
    [a],
  )
  const [source] = rows
  assert.ok(source)
  const { id, customer, domain, account } = source
  const context = sourceContext(
    { org, site: a, customer, domain },
    ...([id, 'gsc', 'sc-domain:garten.example'] as const),
  )
  await t.admin.query('UPDATE data.measurement_source SET sealed=$2 WHERE id=$1', [
    id,
    seal(key, { provider: 'gsc', account }, context),
  ])
  const asked: string[] = []
  const sources = websiteSources(t.app, {
    ...{ origin: 'http://127.0.0.1:3100', key, providers: ['gsc'] },
    authorize: () => Promise.resolve('token'),
    candidates: () => assert.fail('no search for properties'),
    read: () => assert.fail('no report of the website'),
    period: (_input, _through, _at, _span, _authorize, match) => {
      assert.ok(match?.page)
      asked.push(match.page)
      return new Promise((done) => {
        done(answer(match.page!))
      })
    },
  })
  return { asked, sources }
}

await test('the work on pages and briefs', async (suite) => {
  await using t = await setup()
  const { a, b, owner, other, reader } = t.fixture
  const db = t.app
  const hands = { reader: owner, writer: owner }
  const seer = { reader: owner, searcher: owner, loader: owner }
  await gardenAudit(t, website)
  const pageId = await pageOf(t, '/rosen-pflege')
  const quiet = await pageOf(t, '/balkon')
  const sorts = await pageOf(t, '/rosen-sorten')
  const none = { current: null, previous: null, weeks: [], readAt: null, stale: false, issue: null }

  const unread = { period: () => assert.fail('nothing to read') }
  await suite.test('without a connection the clicks have a reason and no zero', async () => {
    assert.deepEqual(await pageClicks(db, unread, seer, a, { pageId }), {
      ...{ pageId, url: origin + '/rosen-pflege' },
      ...{ ...none, missing: 'not_connected' },
    })
    await assert.rejects(pageClicks(db, unread, seer, b, { pageId }), { code: 'not_found' })
    const strange = { reader: other, searcher: other, loader: other }
    await assert.rejects(pageClicks(db, unread, strange, a, { pageId }), { code: 'not_found' })
  })

  await searchSource(t)
  await using server = await agentServer(t)
  const { asked, sources } = await google(t, (page) => {
    if (page.endsWith('/rosen-sorten')) throw new ProviderError('unavailable')
    const { current, previous } = dashboardWindows('2026-11-28', 90)
    const day = (date: string, clicks: number) => ({ date, clicks, impressions: 100, position: 5 })
    return {
      kind: 'search',
      current: {
        period: current,
        availableTo: '2026-11-26',
        values: { clicks: 30, impressions: 300, position: 5 },
        days: [day('2026-11-16', 12), day('2026-11-22', 8), day('2026-11-23', 10)],
      },
      previous: { period: previous, values: { clicks: 50, impressions: 400, position: 4 }, days: [] },
    }
  })
  // Finding properties and watching pages have no part in this.
  offerMeasurement(db, { sources } as Parameters<typeof offerMeasurement>[1])

  await suite.test('a missing period is read once, only by whoever may', async () => {
    assert.equal((await pageClicks(db, sources, seer, a, { pageId })).missing, 'not_measured')
    assert.deepEqual(asked, [])
    const viewer = { reader, searcher: reader, loader: reader }
    assert.equal((await pageClicks(db, sources, viewer, a, { pageId })).missing, 'not_measured')
    await assert.rejects(pageClicks(db, sources, viewer, a, { pageId, load: true }), {
      code: 'forbidden',
    })
    const loaded = await pageClicks(db, sources, seer, a, { pageId, load: true })
    assert.deepEqual(asked, [origin + '/rosen-pflege'])
    assert.equal(loaded.missing, null)
    // The days Google has not finished yet are no part of the period.
    assert.deepEqual(loaded.current, {
      ...{ from: '2026-08-31', to: '2026-11-26' },
      ...{ clicks: 30, impressions: 300, position: 5 },
    })
    assert.equal(loaded.previous?.clicks, 50)
    // A Monday starts a week. A delivered week without a row had no click.
    assert.deepEqual(loaded.weeks.slice(-3), [
      { from: '2026-11-09', to: '2026-11-15', days: 7, clicks: 0 },
      { from: '2026-11-16', to: '2026-11-22', days: 7, clicks: 20 },
      { from: '2026-11-23', to: '2026-11-26', days: 4, clicks: 10 },
    ])
    assert.deepEqual(await pageClicks(db, sources, seer, a, { pageId, load: true }), loaded)
    assert.deepEqual(await pageClicks(db, sources, viewer, a, { pageId }), loaded)
    assert.equal(asked.length, 1)
    // The same row the Google report keeps for a chosen page.
    const { rows } = await t.admin.query<{ group: string }>(
      "SELECT selection->>'group' AS group FROM data.dashboard_period WHERE span=90",
    )
    assert.deepEqual(rows, [{ group: 'page' }])
  })

  await suite.test('a page Google does not name and a failed read say so', async () => {
    const unnamed = await pageClicks(db, sources, seer, a, { pageId: quiet, load: true })
    assert.deepEqual([unnamed.missing, unnamed.current], ['nothing_found', null])
    const failed = await pageClicks(db, sources, seer, a, { pageId: sorts, load: true })
    assert.deepEqual([failed.missing, failed.issue], ['not_measured', 'unavailable'])
    assert.equal(asked.length, 2)
  })

  const actions = (await contentScore(db, owner, a, pageId)).steps.map((step) => step.action)
  await suite.test('chosen steps of a page are one task', async () => {
    assert.ok(actions.length > 1, actions.join())
    const some = actions.slice(0, 1)
    const task = await stepTask(db, hands, a, { pageId, actions: some })
    assert.equal(task.status, 'created')
    assert.deepEqual(await stepTask(db, hands, a, { pageId, actions: some }), {
      ...task,
      status: 'same',
    })
    const all = await stepTask(db, hands, a, { pageId })
    assert.equal(all.status, 'created')
    assert.notEqual(all.packageId, task.packageId)
    const reversed = { pageId, actions: [...actions].reverse() }
    assert.deepEqual(await stepTask(db, hands, a, reversed), { ...all, status: 'same' })
    const { items } = await listTasks(db, owner, a, {})
    const named = items.find(({ packageId }) => packageId === all.packageId)
    assert.match(named?.goal ?? '', /^(?:Seite verbessern|Improve page): \/rosen-pflege/)
  })

  await suite.test('a step the page does not have is refused', async () => {
    const spare = (['cite', 'match_intent', 'fix_headings'] satisfies StepAction[]).find(
      (action) => !actions.includes(action),
    )
    assert.ok(spare)
    await assert.rejects(stepTask(db, hands, a, { pageId, actions: [spare] }), {
      code: 'invalid_request',
    })
    // Too short for a score, so it has no steps either.
    await assert.rejects(stepTask(db, hands, a, { pageId: quiet }), {
      code: 'conflict',
      details: { reason: 'no_open_steps' },
    })
    await assert.rejects(stepTask(db, hands, b, { pageId }), { code: 'not_found' })
    // Whoever may not open tasks learns that first, whatever the page is like.
    for (const page of [pageId, quiet])
      await assert.rejects(stepTask(db, { reader, writer: reader }, a, { pageId: page }), {
        code: 'forbidden',
      })
  })

  await suite.test('a page somebody leaves alone is no opportunity until it is open again', async () => {
    const find = async (scope: 'worth' | 'all') => {
      const { items, counts } = await contentOpportunities(db, owner, a, { scope })
      const one = await contentOpportunities(db, owner, a, { pageId, reason: 'missing' })
      assert.deepEqual([one.total, one.items[0]?.pageId, one.counts], [1, pageId, counts])
      return { row: items.find((row) => row.pageId === pageId), counts }
    }
    const before = await find('worth')
    assert.deepEqual([before.row?.primary, before.row?.left], ['lost', false])
    const choose = (decision: 'leave' | 'open', until?: string) =>
      decideContent(db, owner, a, {
        ...{ target: 'page', ids: [pageId], decision },
        ...(until && { until }),
      })
    await choose('leave')
    assert.equal((await find('worth')).row, undefined)
    const left = await find('all')
    assert.deepEqual([left.row?.primary, left.row?.left], [null, true])
    assert.equal(left.counts.lost, before.counts.lost! - 1)
    await choose('open')
    assert.deepEqual(await find('worth'), before)
    // A day that is over ends the decision by itself.
    await choose('leave', new Date().toISOString().slice(0, 10))
    await t.admin.query("UPDATE data.content_decision SET until='2026-01-01' WHERE workspace_id=$1", [a])
    assert.deepEqual(await find('worth'), before)
  })

  await suite.test('an outline names its evidence only where a comparison has it', async () => {
    const keyword = 'Rosen düngen'
    const outline = ['Rosen im Frühjahr düngen', 'Kaffeesatz verwenden', 'Rosen richtig düngen'].map(
      (heading) => ({ heading, level: 2 as const }),
    )
    const counts = async () =>
      (await writingPlan(db, owner, a, { keyword, outline })).outline.map(({ covered }) => covered)
    assert.deepEqual(await counts(), [null, null, null])
    const at = Date.now()
    const normalized = keyword.toLowerCase()
    const empty = { depth: 3, results: [] }
    assert.equal(Results.safeParse(empty).success, false)
    const { rows } = await t.admin.query<{ id: string }>(
      `INSERT INTO data.serp_lookup(workspace_id,order_id,kind,phrase,normalized,market,language,device,
         measured_at,asked,depth,value,created_at)
       VALUES($1,$6,'page',$2,$3,'DE','de','desktop',$4,10,3,$5,$4) RETURNING id`,
      [a, keyword, normalized, at, empty, randomUUID()],
    )
    const { body } = await prepareBrief(db, owner, a, { keyword })
    assert.deepEqual(body.results?.items, [])
    assert.equal(body.results?.lookupId, rows[0]?.id)
    assert.equal(body.results?.at, at)
    const benchmark = randomUUID()
    await t.admin.query(
      `INSERT INTO data.serp_benchmark(id,workspace_id,epoch,actor,lookup_id,phrase,market,language,device,location,
         measured_at,own_url,state,created_at,finished_at)
       VALUES($1,$2,$3,$4,$5,$6,'DE','de','desktop','',$7,$8,'complete',$7,$7)`,
      [
        ...[benchmark, a, t.epoch, owner.kind === 'session' ? owner.subject : '', rows[0]?.id],
        ...[keyword, at, origin + '/rosen-pflege'],
      ],
    )
    const profile = (headings: string[], terms: string[]) => ({
      ...{ title: 'Rosen düngen', words: 900, headings: headings.length },
      ...{ internalLinks: 3, externalLinks: 1, topical: terms.length, terms },
      outline: headings.map((text) => ({ level: 2, text })),
    })
    const facts = [
      profile(['Im Frühjahr düngen'], ['rosen', 'dünger']),
      profile(['Wann düngen'], ['rosen', 'frühjahr', 'kaffeesatz']),
      profile(['Womit düngen'], ['rosen', 'kompost']),
    ]
    for (const [i, value] of facts.entries())
      await t.admin.query(
        `INSERT INTO data.serp_benchmark_page(benchmark_id,place,position,host,url,state,facts,due_at,checked_at)
         VALUES($1,$2,$2,$3,$4,'read',$5,$6,$6)`,
        [benchmark, i + 1, `rival${i}.example`, `https://rival${i}.example/`, value, at],
      )
    // Nobody uses the words of the last heading, which proves nothing.
    assert.deepEqual(await counts(), [2, 1, null])
  })

  await suite.test('the app, REST and MCP follow the same rules', async () => {
    const api = await server.connect('api')
    const mcp = await server.connect('mcp')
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
      return { status: response.status, body: (await response.json()) as unknown }
    }
    const root = '/api/v1/sites/' + a + '/content/'
    const draft = { text: 'Rosen pflegen. '.repeat(5000), keyword: 'Rosen' }
    const checked = await app('POST', 'check-text', draft)
    assert.equal(checked.status, 200)
    const result = ContentComparison.parse(checked.body)
    assert.deepEqual(result.paragraphs, [draft.text.trim()])
    assert.equal(result.address, null)
    assert.equal(result.workspaceId, a)
    assert.equal((await app('POST', 'check-text', { url: 'https://garten.example/' })).status, 400)
    const foreign = await app('POST', 'check-address', { url: 'https://andere.auditfixture/' })
    assert.equal(foreign.status, 400)
    assert.partialDeepStrictEqual(foreign.body, {
      error: 'invalid_request',
      fields: [{ path: 'url', issue: 'other_website' }],
    })
    for (const body of [
      { url: 'https://127.0.0.1/' },
      { url: 'https://garten.auditfixture/', purpose: 'x' },
    ])
      assert.equal((await app('POST', 'check-address', body)).status, 400)
    const same = PageClicks.parse((await app('POST', 'clicks', { pageId })).body)
    assert.equal(same.current?.clicks, 30)
    const view = { site: a, view: 'clicks', pageId }
    for (const answer of [
      await server.rest(api, 'POST', root + 'clicks', { pageId }),
      await server.call(mcp, 'content_inventory', view),
    ])
      assert.deepEqual(PageClicks.parse(answer.body.data), same)

    const closed = await server.connect('mcp', { rights: without('search_console', 'read') })
    const blind = await server.call(closed, 'content_inventory', view)
    assert.equal(PageClicks.parse(blind.body.data).missing, 'no_right')
    const still = await server.connect('mcp', { rights: without('search_console', 'run') })
    const refused = await server.call(still, 'content_inventory', { ...view, load: true })
    assert.deepEqual(
      [refused.status, refused.body.fields],
      [400, [{ path: 'load', issue: 'needs_search_console_run' }]],
    )
    assert.equal((await server.call(still, 'content_inventory', view)).status, 200)

    const steps = { pageId, actions: actions.slice(0, 1) }
    const task = TaskCreated.parse((await app('POST', 'step-tasks', steps)).body)
    assert.equal(task.status, 'same')
    for (const answer of [
      await server.rest(api, 'POST', root + 'step-tasks', steps),
      await server.call(mcp, 'content_decide', { site: a, action: 'step_task', ...steps }),
    ])
      assert.deepEqual(TaskCreated.parse(answer.body.data), task)
    const idle = await server.connect('mcp', { rights: without('actions', 'write') })
    const denied = await server.call(idle, 'content_decide', { site: a, action: 'step_task', ...steps })
    assert.equal(denied.status, 403)

    const { briefId } = await createBrief(db, owner, a, { keyword: 'Hecke pflanzen' })
    const listed = ContentBriefs.parse((await app('POST', 'briefs/list', {})).body)
    assert.deepEqual(listed, await listBriefs(db, owner, a, {}))
    assert.ok(listed.items.some((row) => row.briefId === briefId))
    const read = ContentBrief.parse((await app('GET', 'briefs/' + briefId)).body)
    assert.equal(read.body.keyword, 'Hecke pflanzen')
    const second = await createBrief(db, owner, a, { keyword: 'Hecke pflanzen', notes: 'Im Herbst' })
    assert.equal((await app('DELETE', 'briefs/' + briefId + '?topic=one')).status, 400)
    assert.equal((await app('GET', 'briefs/' + briefId + '?topic=all')).status, 400)
    assert.equal((await app('DELETE', 'briefs/' + briefId)).status, 200)
    await assert.rejects(readBrief(db, owner, a, briefId), { code: 'not_found' })
    assert.equal((await app('GET', 'briefs/' + second.briefId)).status, 200)
    // It lies in the trash like one a program deleted and comes back from there.
    const back = await server.rest(api, 'POST', root + 'briefs/' + briefId + '/restore', {})
    assert.equal(back.status, 200)
    assert.equal((await app('GET', 'briefs/' + briefId)).status, 200)
    assert.equal((await app('DELETE', 'briefs/' + briefId + '?topic=all')).status, 200)
    for (const id of [briefId, second.briefId])
      await assert.rejects(readBrief(db, owner, a, id), { code: 'not_found' })
    assert.equal((await app('DELETE', 'briefs/' + randomUUID())).status, 404)
  })
})
