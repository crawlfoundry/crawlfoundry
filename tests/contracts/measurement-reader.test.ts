import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { Stored } from '@crawlfoundry/contracts/documents'
import { CitationsPage, VisibilityPeriod } from '@crawlfoundry/contracts/visibility-citations'
import {
  ContentSummary,
  SearchDays,
  VisibilitySummary,
  VisitorDays,
} from '@crawlfoundry/contracts/reader'
import { Issued, Readers } from '@crawlfoundry/contracts/settings'
import { PeriodResult } from '@crawlfoundry/contracts/sources'
import { local } from '../../tools/local.ts'
import { connect, expectProblem, legacy, modern, readHeaders } from '../client.ts'
import { featureClient, ok } from '../features.ts'
import { measurementFixture } from '../measurement-reader.ts'

await test('measurement readers deliver bounded saved data to REST and both client profiles', async (suite) => {
  const fixture = measurementFixture()
  await using handles = new AsyncDisposableStack()
  const t = handles.use(await local({ providers: fixture.providers, worker: false }))
  const { a, b, c, apiKey, grant } = t.fixture
  const pg = new Client({ connectionString: t.urls.migrate })
  await pg.connect()
  handles.defer(() => pg.end())
  const { owner, googleSearch, monitoring, searchSource, trafficSource } = await fixture.prepare(t)
  const editor = await featureClient(t, 'editor')
  const save = async (body: unknown) =>
    Stored.parse(
      await ok(
        await owner.call('documents/save', {
          id: randomUUID(),
          title: 'Private title',
          version: null,
          maximumCents: 0,
          body,
        }),
      ),
    )
  const question = await save({
    kind: 'prompt',
    text: 'Private prompt',
    market: 'DE',
    language: 'de',
    brand: 'Garten',
    tracked: true,
  })
  const now = Date.now() - 1000
  const answer = (observedAt: number, citations: string[]) =>
    save({
      kind: 'answer',
      prompt: question.id,
      model: 'Private model',
      observedAt,
      response: 'Private answer',
      citations,
      sources: ['https://garten.example/private'],
      followUps: [],
    })
  await answer(now - 9 * 86400000, ['https://garten.example/private'])
  await answer(now - 2, ['https://garten.example:443/private'])
  await answer(now - 1, ['https://notgarten.example/private'])
  await answer(now, ['https://shop.garten.example/private', 'https://garten.example/private'])
  await save({
    kind: 'review',
    url: 'https://garten.example/private',
    title: 'Private page',
    text: 'Private draft',
    purpose: 'Private intention',
    term: null,
  })
  const saved = PeriodResult.parse(
    await ok(
      await owner.call('sources/period', {
        feature: 'monitoring',
        key: monitoring,
        span: 480,
        refresh: true,
      }),
    ),
  )
  assert.ok(saved.series?.kind === 'traffic')
  const originalCalls = fixture.calls()
  const keys = 'settings/readers'
  const all = { googleSearch, monitoring, visibility: true, content: true }
  const request = (kind: 'api' | 'mcp', measurements: unknown, client: string) => ({
    requestId: randomUUID(),
    client,
    kind,
    measurements,
    domain: 'garten.example',
    scope: 'audit:read',
    confirmed: true,
  })
  const issue = async (kind: 'api' | 'mcp', measurements: unknown, client: string) => {
    const key = Issued.parse(await ok(await owner.call(keys, request(kind, measurements, client))))
    assert.equal(key.maximumCents, 0)
    return { token: key.token, identity: { client }, id: key.id }
  }
  const revoke = (id: string) => owner.call(keys + '/revoke', { id })
  const get = (path: string, key: Parameters<typeof readHeaders>[0], site = a) =>
    fetch(t.origin + '/api/v1/workspaces/' + site + '/measurements/' + path, {
      headers: readHeaders(key),
    })
  const search = 'search?span=7'
  const visitors = 'visitors?span=480'
  const visibility = 'visibility?span=7'
  const content = 'content?span=7'
  await suite.test('old grants, stale bindings and broader requests remain denied', async () => {
    for (const path of [search, visitors, visibility, content])
      await expectProblem(await get(path, apiKey), 403)
    for (const bad of [
      {},
      { googleSearch: true },
      { monitoring: 'wrong' },
      { content: false },
      { visibility: true, publish: true },
    ])
      await expectProblem(await owner.call(keys, request('api', bad, 'denied')), 400)
    const stale = request('api', { content: true, googleSearch: '0'.repeat(64) }, 'stale')
    await expectProblem(await owner.call(keys, stale), 403)
    assert.equal(
      (await pg.query('SELECT FROM app.access_grant WHERE request_id=$1', [stale.requestId])).rowCount,
      0,
    )
    const valid = request('api', all, 'denied')
    await expectProblem(await editor.call(keys, valid), 403)
    await expectProblem(await owner.call(keys, { ...valid, confirmed: false }), 400)
    await expectProblem(await owner.call(keys, valid, a, readHeaders(apiKey)), 403)
  })
  const api = await issue('api', all, 'measurement-reader')
  const narrow = await issue('api', { googleSearch }, 'search-only')
  const active = Readers.parse(await ok(await owner.call(keys)))
  assert.deepEqual(active.readers.find((r) => r.id === narrow.id)?.measurements, ['googleSearch'])
  assert.doesNotMatch(JSON.stringify(active), new RegExp(googleSearch + '|' + monitoring))
  const baseline = async () =>
    (
      await pg.query<{ jobs: string; money: string; revisions: string; documents: string }>(`SELECT
    (SELECT count(*) FROM jobs.operation) AS jobs, (SELECT count(*) FROM billing.journal) AS money,
    (SELECT sum(revision) FROM app.workspace) AS revisions, (SELECT count(*) FROM data.document) AS documents`)
    ).rows
  const before = await baseline()
  const days = SearchDays.parse(await ok(await get(search, api)))
  const visits = VisitorDays.parse(await ok(await get(visitors, api)))
  const evidence = VisibilitySummary.parse(await ok(await get(visibility, api)))
  const reviews = ContentSummary.parse(await ok(await get(content, api)))
  const clean = (data: unknown) =>
    assert.doesNotMatch(
      JSON.stringify(data),
      /private|fixture|not-public|rosen|queryPages|sitemap|byPage|sc-domain|fingerprint|token|actor|\/see|sealed/i,
    )
  await suite.test(
    'source calendars, genuine zeros, missing days and unique totals stay distinct',
    async () => {
      assert.equal(days.calendar, 'America/Los_Angeles')
      assert.equal(days.period.to, searchSource.snapshot?.current.period.to)
      assert.equal(days.expectedDays, 7)
      // The window ends yesterday. Search Console has not delivered its last two or
      // three days: they are listed without values and never counted.
      const open = days.days.filter((day) => day.values === null).length
      assert.ok(open === 2 || open === 3, String(open))
      assert.equal(days.observedDays, 7 - open)
      assert.equal(days.days[0]?.values, null)
      assert.equal(days.totalsBasis, 'complete_days')
      assert.equal(days.totals?.clicks, 19)
      assert.equal(days.totals?.ctr, (100 * 19) / 210)
      assert.equal(days.days[open + 1]?.values?.clicks, 0)
      assert.equal(days.days[open + 1]?.values?.position, null)
      assert.equal(days.nextCursor, null)
      assert.deepEqual(await ok(await get(search, narrow)), days)
      assert.deepEqual(await ok(await owner.call('measurements/search?span=7')), days)
      const missing = SearchDays.parse(await ok(await get('search?span=480', api)))
      assert.equal(missing.totals, null)
      assert.ok(missing.partial && missing.nextCursor)
      assert.equal(missing.days.at(-1)?.values, null)
      assert.equal(visits.source, 'saved_period')
      assert.deepEqual(visits.period, saved.series?.current.period)
      assert.equal(visits.totalsBasis, 'report')
      assert.equal(visits.totals?.visitors, 1)
      // The report ends yesterday: its last day is complete.
      assert.equal(visits.partialFinalDay, false)
      assert.equal(visits.days.length, 31)
      assert.ok(visits.nextCursor)
      const more = VisitorDays.parse(await ok(await get(visitors + '&cursor=' + visits.nextCursor, api)))
      assert.equal(
        Date.parse(visits.days.at(-1)?.date ?? '') - Date.parse(more.days[0]?.date ?? ''),
        86400000,
      )
      const shorter = VisitorDays.parse(await ok(await get('visitors?span=7', api)))
      assert.equal(shorter.totals?.visitors ?? null, null)
      for (const bad of [
        'search',
        'search?span=28',
        'search?span=7&span=30',
        search + '&refresh=true',
        search + '&query=private',
        visibility + '&cursor=' + visits.nextCursor,
        visitors + '&cursor=' + missing.nextCursor,
        'visitors?span=90&cursor=' + visits.nextCursor,
      ])
        await expectProblem(await get(bad, api), 400)
      for (const other of [b, c]) await expectProblem(await get(search, api, other), 404)
      for (const path of ['visibility-period?span=7', 'visibility-citations?span=7&view=domains']) {
        await ok(await get(path, api))
        await expectProblem(await get(path, narrow), 403)
        await expectProblem(await get(path, api, b), 404)
        await expectProblem(await get(path + '&owner=rival', api), 400)
      }
      for (const path of [visitors, visibility, content])
        await expectProblem(await get(path, narrow), 403)
      assert.equal(evidence.questions, 1)
      assert.equal(evidence.answers, 3)
      assert.equal(evidence.citationMatch, 'stored_host')
      assert.equal(evidence.citingWebsite, 1)
      assert.equal(evidence.lastObservedAt, now)
      assert.equal(reviews.reviews, 1)
      assert.equal(reviews.pages, 1)
      clean({ days, visits, reviews, evidence, missing, more, shorter })
      assert.deepEqual(await baseline(), before)
    },
  )
  for (const version of [legacy, modern] as const)
    await suite.test(version, async () => {
      const mcp = await issue('mcp', all, 'measure-' + version)
      const only = await issue('mcp', { visibility: true }, 'count-' + version)
      const initial = await baseline()
      const full = await connect(t, version, mcp)
      const restricted = await connect(t, version, only)
      const old = await connect(t, version, grant)
      const call = { name: 'search_days', arguments: { workspaceId: a, span: 7 } }
      try {
        const tools = (await full.listTools()).tools
        assert.ok(
          tools.every((tool) => tool.annotations?.readOnlyHint && !tool.annotations.openWorldHint),
        )
        const evidence = ['visibility_summary', 'visibility_period', 'visibility_citations']
        const names = ['search_days', 'visitor_days', ...evidence, 'content_summary']
        assert.deepEqual(
          tools
            .map((tool) => tool.name)
            .filter((name) => names.includes(name))
            .sort(),
          names.sort(),
        )
        assert.deepEqual(
          (await restricted.listTools()).tools
            .map((m) => m.name)
            .filter((name) => names.includes(name))
            .sort(),
          evidence.sort(),
        )
        assert.ok(!(await old.listTools()).tools.some((m) => names.includes(m.name)))
        await assert.rejects(old.callTool(call))
        await assert.rejects(restricted.callTool(call))
        await assert.rejects(full.callTool({ ...call, arguments: { ...call.arguments, refresh: true } }))
        assert.equal(
          (await full.callTool({ ...call, arguments: { ...call.arguments, workspaceId: b } })).isError,
          true,
        )
        const result = await full.callTool(call)
        assert.deepEqual(result.structuredContent, days)
        assert.deepEqual(result.content, [{ type: 'text', text: JSON.stringify(days) }])
        // These two name models and linked pages. Questions, answers and titles stay inside.
        const counted = ['visibility_period', 'visibility_citations']
        const quiet = (data: unknown) =>
          assert.doesNotMatch(
            JSON.stringify(data),
            /private (title|prompt|answer|draft|intention)|fixture|not-public|rosen|fingerprint|token|actor|sealed/i,
          )
        const read = async (name: string, span = 7, cursor?: string) => {
          const answer = await full.callTool({
            name,
            arguments: { workspaceId: a, span, ...(cursor && { cursor }) },
          })
          if (counted.includes(name)) quiet(answer)
          else clean(answer)
          return answer.structuredContent
        }
        const first = VisitorDays.parse(await read('visitor_days', 480))
        assert.ok(first.nextCursor)
        assert.deepEqual({ ...first, nextCursor: null }, { ...visits, nextCursor: null })
        assert.equal(
          VisitorDays.parse(await read('visitor_days', 480, first.nextCursor)).days.length,
          31,
        )
        await expectProblem(await get(visitors + '&cursor=' + first.nextCursor, api), 400)
        assert.equal(VisibilitySummary.parse(await read('visibility_summary')).answers, 3)
        const period = VisibilityPeriod.parse(await read('visibility_period'))
        // An agent never learns who the competitors are, and it reads that something is left out.
        assert.deepEqual([period.excluded, period.share.reason], ['restricted_answers', 'module'])
        assert.equal(period.share.brands.length, 1)
        const pages = CitationsPage.parse(await read('visibility_citations'))
        assert.deepEqual([pages.counts.rival, pages.offer], [0, []])
        assert.equal(ContentSummary.parse(await read('content_summary')).reviews, 1)
        await expectProblem(await get(search, mcp), 401)
        assert.deepEqual(await baseline(), initial)
        await ok(await revoke(mcp.id))
        await assert.rejects(full.callTool(call))
        await assert.rejects(connect(t, version, mcp))
      } finally {
        await Promise.all([old.close(), restricted.close(), full.close()])
      }
    })
  await suite.test('a source or permission change cannot move a grant to another account', async () => {
    const snapshot = searchSource.snapshot
    assert.ok(snapshot?.kind === 'search' && snapshot.current.days.length)
    // A day reported twice inside the delivered part is a gap, not a late delivery.
    const last = snapshot.current.days.at(-3)
    assert.ok(last)
    snapshot.current.days.splice(-2, 0, last)
    await pg.query('UPDATE data.measurement_source SET snapshot=$1 WHERE id=$2', [
      snapshot,
      searchSource.id,
    ])
    const gap = SearchDays.parse(await ok(await get(search, api)))
    assert.equal(gap.days[4]?.values, null)
    assert.equal(gap.totals, null)
    assert.ok(gap.partial)
    await pg.query("UPDATE data.measurement_source SET failure='access' WHERE id=$1", [searchSource.id])
    await expectProblem(await get(search, api), 403)
    await pg.query(
      'UPDATE data.measurement_source SET created_at=fetched_at+1,failure=NULL WHERE id=$1',
      [searchSource.id],
    )
    await expectProblem(await get(search, api), 403)
    await pg.query('DELETE FROM data.dashboard_period WHERE source=$1', [trafficSource.id])
    await pg.query('UPDATE data.measurement_source SET id=gen_random_uuid() WHERE id=$1', [
      trafficSource.id,
    ])
    await expectProblem(await get(visitors, api), 403)
    await expectProblem(await owner.call(keys, request('api', { monitoring }, 'old-traffic')), 403)
    assert.equal(ContentSummary.parse(await ok(await get(content, api))).reviews, 1)
    await ok(await revoke(api.id))
    await expectProblem(await get(content, api), 401)
    assert.equal(fixture.calls(), originalCalls)
  })
})
