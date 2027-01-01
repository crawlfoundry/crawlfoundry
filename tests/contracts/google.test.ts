import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID, createHash } from 'node:crypto'
import { Client } from 'pg'
import {
  GoogleChoices,
  AccountList,
  OAuthStart,
  InspectionResult,
  SitemapResult,
  InspectionHistory,
  type GoogleProvider,
} from '@crawlfoundry/contracts/google'
import {
  ConnectResult,
  Candidates,
  SourceState,
  PeriodResult,
  UpdateReceipt,
  type PeriodRequest,
} from '@crawlfoundry/contracts/sources'
import { local } from '../../tools/local.ts'
import { Connections } from '@crawlfoundry/contracts/connections'
import { googleFixture } from '../google.ts'
import { featureClient, ok } from '../features.ts'
import { expectProblem } from '../client.ts'

await test('one Google prompt grants only selected sources and returns both property lists', async () => {
  const { providers, scope, state, property } = googleFixture()
  await using t = await local({ providers, worker: false })
  const owner = await featureClient(t, 'owner')
  const other = await featureClient(t, 'other')
  const reader = await featureClient(t, 'reader')
  const second = await featureClient(t, 'owner')
  const draft = { providers: ['gsc', 'ga4'], label: 'Studio', shared: false }
  const start = async (code = 'fixture-both') => {
    const reply = OAuthStart.parse(await ok(await owner.call('google/begin', draft)))
    assert.deepEqual(reply.providers, draft.providers)
    const params = new URL(reply.url).searchParams
    assert.equal(params.get('scope'), scope.gsc + ' ' + scope.ga4)
    assert.equal(params.get('include_granted_scopes'), 'false')
    return new URLSearchParams({ state: params.get('state') ?? '', code })
  }
  const choices = async () =>
    GoogleChoices.parse(await ok(await owner.call('google/choices', { fresh: true })))
  for (const providers of [[], ['gsc', 'gsc'], ['gsc', 'drive']])
    await expectProblem(await owner.call('google/begin', { ...draft, providers }), 400)
  await expectProblem(await owner.call('google/begin', { ...draft, provider: 'gsc' }), 400)
  await expectProblem(await other.call('google/begin', draft, t.fixture.a), 404)
  await expectProblem(await other.call('google/choices', { fresh: true }, t.fixture.a), 404)
  await expectProblem(await reader.call('google/choices', { fresh: true }), 403)
  const superseded = await start()
  await ok(await owner.call('google/begin', { provider: 'ga4', label: 'Studio', shared: false }))
  await expectProblem(await owner.callback(superseded), 403)
  for (const grant of ['', scope.gsc + ' https://www.googleapis.com/auth/drive']) {
    state.jointScope = grant
    const response = await owner.callback(await start())
    assert.match(response.headers.get('location') ?? '', /google=failed&reason=missing_scope$/)
  }
  delete state.jointScope
  for (const provider of ['gsc', 'ga4'] as const) {
    const list = AccountList.parse(await ok(await owner.call('google/' + provider)))
    assert.deepEqual(list.accounts, [])
  }
  const partial = await start('fixture-ga4')
  await expectProblem(await second.callback(partial), 403)
  const response = await owner.callback(partial)
  assert.equal(response.status, 303)
  assert.equal(
    response.headers.get('location'),
    '/o/studio-nord/w/garten-example/overview/visitors?google=partial&missing=gsc',
  )
  await expectProblem(await owner.callback(partial), 403)
  const one = await choices()
  assert.ok('found' in one.gsc && 'found' in one.ga4)
  assert.deepEqual(one.gsc.found.accounts, [])
  assert.equal(one.ga4.suggestion?.target, '42')
  // A directory alone and several Analytics properties stay a choice of the person. A change of the
  // website while Google answers is no reason to refuse the lists.
  state.accounts = { teil: { sites: ['https://garten.example/shop/'] } }
  const single = { provider: 'gsc', label: 'Teil', shared: false }
  const { url } = OAuthStart.parse(await ok(await owner.call('google/begin', single)))
  const answer = { state: new URL(url).searchParams.get('state') ?? '', code: 'fixture-gsc-teil' }
  assert.equal((await owner.callback(new URLSearchParams(answer))).status, 303)
  const account = one.ga4.found.accounts[0]?.id
  const renamed = { provider: 'ga4', account, label: 'Umbenannt', shared: false }
  state.analytics = ['42', '43']
  state.hold = async () => {
    delete state.hold
    await ok(await owner.call('google/change', renamed))
  }
  const open = await choices()
  assert.ok('found' in open.gsc && 'found' in open.ga4)
  assert.deepEqual(
    open.gsc.found.matches.map((match) => match.reach),
    ['part'],
  )
  assert.equal(open.ga4.found.matches.length, 2)
  assert.deepEqual([open.gsc.suggestion, open.ga4.suggestion], [null, null])
  assert.equal(open.ga4.found.accounts[0]?.label, 'Umbenannt')
  delete state.analytics
  const query = await start()
  const both = await owner.callback(query)
  assert.match(both.headers.get('location') ?? '', /overview\/search\?google=[a-f0-9-]{36}$/)
  await expectProblem(await owner.callback(query), 403)
  const results = await choices()
  assert.ok('found' in results.gsc && 'found' in results.ga4)
  assert.equal(results.gsc.suggestion?.target, property)
  assert.equal(results.ga4.suggestion?.target, '42')
  assert.doesNotMatch(JSON.stringify(results), /private-|fixture-|sealed|grantHash|pairId/)
  state.analyticsDown = true
  const failure = await choices()
  assert.ok('found' in failure.gsc)
  assert.equal(failure.gsc.suggestion?.target, property)
  assert.deepEqual(failure.ga4, { ok: false, issue: 'unavailable' })
})

await test('Google authorization is single-use, scoped and separate from the website property', async (suite) => {
  const { providers, calls, property, scope, state, url, map, filters } = googleFixture()
  await using handles = new AsyncDisposableStack()
  const t = handles.use(await local({ providers, worker: false }))
  const owner = await featureClient(t, 'owner'),
    other = await featureClient(t, 'other'),
    reader = await featureClient(t, 'reader'),
    editor = await featureClient(t, 'editor'),
    second = await featureClient(t, 'owner')
  const pg = new Client({ connectionString: t.urls.migrate })
  await pg.connect()
  handles.defer(() => pg.end())
  const { a, b, c } = t.fixture
  const callback = t.origin + '/api/v1/google/callback'
  const draft = { provider: 'gsc', label: 'Gartenkonto', shared: false }
  const all = async (provider: GoogleProvider = 'gsc', site = a) =>
    AccountList.parse(await ok(await owner.call('google/' + provider, undefined, site)))
  const start = async (provider: GoogleProvider = 'gsc', shared = false) => {
    const raw = OAuthStart.parse(
      await ok(await owner.call('google/begin', { ...draft, provider, shared })),
    )
    const args = new URL(raw.url).searchParams
    assert.equal(args.get('scope'), scope[provider])
    assert.equal(args.get('access_type'), 'offline')
    assert.equal(args.get('redirect_uri'), callback)
    assert.equal(args.get('code_challenge_method'), 'S256')
    assert.ok(!raw.url.includes('fixture-client'))
    const state = args.get('state')
    assert.match(state ?? '', /^[a-zA-Z0-9_-]{43}$/)
    return { args, query: new URLSearchParams({ state: state ?? '', code: 'fixture-' + provider }) }
  }
  const finish = async (query: URLSearchParams) => {
    const response = await owner.callback(query)
    assert.equal(response.status, 303)
    const redirect = response.headers.get('location') ?? ''
    // The readable overview address of site a (ADR 0010), never its UUID.
    assert.match(
      redirect,
      /^\/o\/studio-nord\/w\/garten-example\/overview\/(?:search|visitors)\?google=/,
    )
    assert.ok(!redirect.includes(a))
    assert.doesNotMatch(redirect, /state|code|private|fixture/)
    return new URLSearchParams(redirect.split('?')[1]).get('google')
  }
  const age = () =>
    pg.query('UPDATE data.measurement_source SET attempted_at=1 WHERE workspace_id=$1', [a])
  const request = (login: unknown, target = property) => ({
    request: randomUUID(),
    input: { login, target },
  })
  await suite.test('denials, CSRF, expiration and replacement precede all network calls', async () => {
    for (const user of [reader, editor]) {
      await expectProblem(await user.call('google/gsc'), 403)
      await expectProblem(await user.call('google/begin', draft), 403)
    }
    await expectProblem(await other.call('google/begin', draft, a), 404)
    await expectProblem(
      await owner.call('google/begin', { ...draft, redirect: 'https://other.example' }),
      400,
    )
    const { query } = await start()
    await expectProblem(await second.callback(query), 403)
    const doubled = new URLSearchParams(query)
    doubled.append('code', 'duplicate')
    await expectProblem(await owner.callback(doubled), 400)
    const old = await pg.query<{ digest: string }>('SELECT digest FROM app.google_request')
    assert.equal(
      old.rows[0]?.digest,
      createHash('sha256')
        .update(query.get('state') ?? '')
        .digest('hex'),
    )
    await pg.query('UPDATE app.google_request SET expires_at=1')
    await expectProblem(await owner.callback(query), 403)
    const pending = await start()
    const cancel = await start()
    await expectProblem(await owner.callback(pending.query), 403)
    cancel.query.delete('code')
    cancel.query.set('error', 'access_denied')
    assert.equal(await finish(cancel.query), 'cancelled')
    await expectProblem(await owner.callback(cancel.query), 403)
    assert.equal(calls.length, 0)
  })
  await suite.test('each Google cancellation returns to its own workspace view', async () => {
    for (const [provider, view] of [
      ['gsc', 'search'],
      ['ga4', 'visitors'],
    ] as const) {
      const { query } = await start(provider)
      query.delete('code')
      query.set('error', 'access_denied')
      const response = await owner.callback(query)
      assert.equal(
        response.headers.get('location'),
        '/o/studio-nord/w/garten-example/overview/' + view + '?google=cancelled',
      )
    }
  })
  await suite.test('only known failure reasons return in the workspace address', async () => {
    for (const [error, reason] of [
      ['invalid_client', 'invalid_client'],
      ['redirect_uri_mismatch', 'redirect_mismatch'],
      ['private-answer', 'unavailable'],
    ] as const) {
      const { query } = await start()
      query.delete('code')
      query.set('error', error)
      query.set('error_description', 'private-answer')
      const response = await owner.callback(query)
      assert.equal(response.status, 303)
      assert.equal(
        response.headers.get('location'),
        '/o/studio-nord/w/garten-example/overview/search?google=failed&reason=' + reason,
      )
    }
  })
  await suite.test('refuses different scopes, no refresh grant and replay', async () => {
    for (const key of ['badScope', 'noRefresh'] as const) {
      const { query } = await start()
      state[key] = true
      assert.equal(await finish(query), 'failed')
      state[key] = false
      await expectProblem(await owner.callback(query), 403)
    }
    assert.equal((await all()).accounts.length, 0)
  })
  const { args, query } = await start()
  const id = await finish(query)
  assert.ok(id)
  assert.equal(state.challenge, args.get('code_challenge'))
  assert.equal(state.redirect, callback)
  const account = { account: id, provider: 'gsc' }
  await suite.test(
    'one account is reusable only by its principal in this organization and only for this purpose',
    async () => {
      assert.equal((await all('gsc', b)).accounts[0]?.id, id)
      assert.equal((await all('ga4')).accounts.length, 0)
      assert.equal(
        AccountList.parse(await ok(await other.call('google/gsc', undefined, c))).accounts.length,
        0,
      )
      const row = await pg.query<{ sealed: string }>('SELECT sealed FROM app.google_account')
      assert.ok(row.rows[0]?.sealed && !row.rows[0].sealed.includes('private-gsc'))
      const before = calls.length
      await expectProblem(await owner.callback(query), 403)
      assert.equal(
        ((await ok(await other.call('sources/sites', account, c))) as { ok: boolean }).ok,
        false,
      )
      assert.equal(
        (
          (await ok(await owner.call('sources/sites', { ...account, provider: 'ga4' }))) as {
            ok: boolean
          }
        ).ok,
        false,
      )
      assert.equal(calls.length, before)
      const sites = Candidates.parse(await ok(await owner.call('sources/sites', account)))
      assert.ok(sites.ok)
      assert.deepEqual(
        sites.items.map((x) => x.id),
        [property, 'https://garten.example/'],
      )
      assert.deepEqual(await ok(await owner.call('sources/connect', request(account), b)), {
        ok: false,
        issue: 'mismatch',
      })
      assert.deepEqual(
        await ok(await owner.call('sources/connect', request(account, 'sc-domain:other.example'))),
        { ok: false, issue: 'mismatch' },
      )
    },
  )
  const first = request(account)
  const connected = ConnectResult.parse(await ok(await owner.call('sources/connect', first)))
  assert.ok(connected.ok && connected.state.source)
  const source = connected.state.source
  const inspect = { source: source.id, language: 'de', paths: [url] }
  const binding = { id: source.id, feature: 'googleSearch' }
  const refresh = { ...binding, automatic: false }
  await suite.test(
    'typed reports and inspection are isolated from the account secret and other properties',
    async () => {
      assert.equal(source.failure, null)
      assert.ok(source.snapshot?.kind === 'search')
      assert.equal(source.snapshot.current.values.clicks, 19)
      const ai = source.snapshot.searchAi
      assert.ok(ai?.status === 'ready')
      assert.equal(ai.pages[0]?.name, url)
      assert.ok(ai.current.values.clicks > 0 && ai.current.values.clicks < 19)
      await expectProblem(await other.call('sources/googleSearch', undefined, a), 404)
      assert.equal(source.snapshot.sitemaps?.[0]?.path, map)
      assert.equal(source.snapshot.groups.query?.[0]?.name, 'rosen pflegen')
      assert.equal(source.snapshot.queryPages?.length, 1)
      assert.equal(source.snapshot.queryPages[0]?.name, 'rosen pflegen')
      assert.equal(source.snapshot.queryPages[0]?.page, url)
      assert.equal(source.snapshot.queryPages[0]?.previous?.clicks, 19)
      assert.equal((await all()).accounts[0]?.inUse, true)
      const shared = SourceState.parse(await ok(await reader.call('sources/googleSearch')))
      assert.equal(shared.canRefresh, false)
      assert.ok(shared.source?.snapshot?.kind === 'search')
      assert.deepEqual(shared.source.snapshot.searchAi, ai)
      const management = async (client: typeof owner) =>
        (await client.dashboard()).sites.find((row) => row.workspaceId === a)?.indicators?.search
          ?.management
      assert.deepEqual(await management(owner), {
        provider: 'gsc',
        restored: false,
        permitted: true,
        failure: null,
        receivedAt: null,
      })
      for (const client of [reader, editor, other]) assert.equal(await management(client), undefined)
      assert.doesNotMatch(JSON.stringify(shared), /private-|fixture-|other.example/)
      await expectProblem(await owner.call('google/forget', account), 409)
      await expectProblem(await reader.call('google/inspect', inspect), 403)
      await expectProblem(await owner.call('google/inspect', inspect, b), 403)
      await expectProblem(await owner.call('google/inspect', { ...inspect, paths: [url, url] }), 400)
      const invalid = InspectionResult.parse(
        await ok(await owner.call('google/inspect', { ...inspect, paths: ['https://other.example/'] })),
      )
      assert.equal(invalid.ok, false)
      const result = InspectionResult.parse(await ok(await owner.call('google/inspect', inspect)))
      assert.ok(result.ok)
      assert.equal(result.items[0]?.coverage, 'Gecrawlt und indexiert')
      assert.deepEqual(result.items[0]?.referring, [])
      const maps = { source: source.id }
      await expectProblem(await reader.call('google/sitemaps', maps), 403)
      await expectProblem(await owner.call('google/sitemaps', maps, b), 403)
      const list = SitemapResult.parse(await ok(await owner.call('google/sitemaps', maps)))
      assert.ok(list.result.ok)
      assert.equal(list.result.items[0]?.path, map)
      assert.equal(list.source, source.id)
    },
  )
  const historyRequest = { source: source.id }
  const indexHistory = async () =>
    InspectionHistory.parse(await ok(await owner.call('google/history', historyRequest)))
  await suite.test(
    'inspection history is opt-in, holds two actual observations and rechecks provider access',
    async () => {
      const before = calls.length
      assert.deepEqual((await indexHistory()).items, [])
      for (const user of [reader, editor])
        await expectProblem(await user.call('google/history', historyRequest), 403)
      await expectProblem(await owner.call('google/history', historyRequest, b), 403)
      await expectProblem(await owner.call('google/history', { ...historyRequest, account: id }), 400)
      const check = { ...inspect, remember: true }
      for (const invalid of ['https://other.example/x', url + '?s=private', url + '/account/secret']) {
        const response = InspectionResult.parse(
          await ok(await owner.call('google/inspect', { ...check, paths: [invalid] })),
        )
        assert.equal(response.ok, false)
      }
      assert.equal(calls.length, before)
      assert.deepEqual((await indexHistory()).items, [])
      for (const verdict of ['PASS', 'FAIL', 'NEUTRAL']) {
        state.inspectionVerdict = verdict
        const response = InspectionResult.parse(await ok(await owner.call('google/inspect', check)))
        assert.ok(response.ok)
      }
      delete state.inspectionVerdict
      const complete = await indexHistory()
      assert.equal(complete.items.length, 1)
      const latest = complete.items[0]
      assert.equal(latest?.url, url)
      assert.equal(latest?.previous?.verdict, 'FAIL')
      assert.equal(latest?.current.verdict, 'NEUTRAL')
      assert.ok(latest?.previousAt && latest.previousAt < latest.checkedAt)
      assert.doesNotMatch(
        JSON.stringify(complete),
        /referring|sitemaps|coverage|private-|fixture-|Gecrawlt/,
      )
      state.down = true
      try {
        const reply = InspectionResult.parse(await ok(await owner.call('google/inspect', check)))
        assert.equal(reply.ok, false)
        const retained = (await indexHistory()).items[0]
        assert.equal(retained?.failure, 'access')
        assert.deepEqual(retained?.current, latest.current)
        assert.equal(retained?.checkedAt, latest.checkedAt)
      } finally {
        state.down = false
      }
      const stored = await pg.query(
        'SELECT current,previous FROM data.inspection_history WHERE source=$1',
        [source.id],
      )
      assert.equal(stored.rowCount, 1)
      assert.doesNotMatch(
        JSON.stringify(stored.rows),
        /referring|sitemaps|coverage|private-|fixture-|Gecrawlt/,
      )
    },
  )
  await suite.test(
    'inspection overlap is ordered by request and a partial batch cannot mark unrelated URLs failed',
    async () => {
      const check = { ...inspect, remember: true }
      const root = InspectionResult.parse(
        await ok(await owner.call('google/inspect', { ...inspect, paths: ['https://garten.example'] })),
      )
      assert.ok(root.ok && root.items[0]?.url === 'https://garten.example/')
      const call = () => owner.call('google/inspect', check)
      const pause = async () => {
        const entered = Promise.withResolvers<void>()
        const resume = Promise.withResolvers<void>()
        state.beforeInspection = () => {
          entered.resolve()
          return resume.promise
        }
        const reply = call()
        await Promise.race([entered.promise, reply.then(() => assert.fail('expected a Google request'))])
        delete state.beforeInspection
        return { reply, resume }
      }
      const first = await pause()
      const second = await pause()
      state.inspectionVerdict = 'PASS'
      first.resume.resolve()
      await ok(await first.reply)
      state.inspectionVerdict = 'FAIL'
      second.resume.resolve()
      await ok(await second.reply)
      const latest = (await indexHistory()).items[0]
      assert.equal(latest?.previous?.verdict, 'PASS')
      assert.equal(latest?.current.verdict, 'FAIL')
      const late = await pause()
      state.inspectionVerdict = 'NEUTRAL'
      await ok(await call())
      delete state.inspectionVerdict
      late.resume.resolve()
      await expectProblem(await late.reply, 409)
      const before = (await indexHistory()).items
      assert.equal(before[0]?.current.verdict, 'NEUTRAL')
      let passes = 0
      state.beforeInspection = () =>
        ++passes === 2 ? Promise.reject(new Error('one inspection failed')) : Promise.resolve()
      try {
        const result = InspectionResult.parse(
          await ok(
            await owner.call('google/inspect', { ...check, paths: [url, url + '/rot', url + '/gelb'] }),
          ),
        )
        assert.equal(result.ok, false)
        assert.deepEqual((await indexHistory()).items, before)
      } finally {
        delete state.beforeInspection
      }
    },
  )
  await suite.test(
    'dashboard periods use final host-filtered totals and leave unavailable comparisons blank',
    async () => {
      const history = (await owner.dashboard()).sites.find((s) => s.workspaceId === a)?.indicators
        ?.search?.history
      assert.ok(history?.canRefresh)
      for (const span of [30, 180, 365, 480] as const) {
        const load: PeriodRequest = { feature: 'googleSearch', key: history.key, span, refresh: true }
        const path = 'sources/period'
        const result = PeriodResult.parse(await ok(await owner.call(path, load)))
        assert.equal(result.issue, null)
        assert.ok(result.series?.kind === 'search')
        assert.equal(result.series.current.values.clicks, 19)
        assert.equal(result.series.current.days.length, 1)
        assert.equal(result.series.previous === null, span >= 365)
        const before = calls.length
        assert.deepEqual(await ok(await reader.call(path, { ...load, refresh: false })), result)
        assert.equal(calls.length, before)
      }
    },
  )
  await suite.test(
    'a query, exact page and measured pair are three distinct private drill-downs',
    async () => {
      const history = (await owner.dashboard()).sites.find((s) => s.workspaceId === a)?.indicators
        ?.search?.history
      assert.ok(history && source.fetchedAt)
      const path = 'sources/period'
      const selection = { group: 'queryPage', index: 0, snapshotAt: source.fetchedAt }
      const request = { feature: 'googleSearch', key: history.key, span: 180, selection, refresh: true }
      const before = calls.length
      await expectProblem(await reader.call(path, request), 403)
      await expectProblem(
        await owner.call(path, { ...request, selection: { ...selection, index: 1 } }),
        409,
      )
      await expectProblem(
        await owner.call(path, {
          ...request,
          selection: { ...selection, snapshotAt: source.fetchedAt - 1 },
        }),
        409,
      )
      await expectProblem(
        await owner.call(path, {
          ...request,
          selection: { ...selection, page: 'https://other.example/' },
        }),
        400,
      )
      await expectProblem(await owner.call(path, { ...request, feature: 'monitoring' }), 400)
      await expectProblem(await owner.call(path, request, b), 409)
      assert.equal(calls.length, before)
      for (const group of ['query', 'page', 'queryPage']) {
        const input = { ...request, selection: { ...selection, group } }
        const stored = { ...input, refresh: false }
        assert.equal(PeriodResult.parse(await ok(await reader.call(path, stored))).series, null)
        const size = filters.length
        const result = PeriodResult.parse(await ok(await owner.call(path, input)))
        assert.equal(result.issue, null)
        assert.ok(result.series?.kind === 'search')
        assert.equal(result.series.current.values.clicks, 7)
        assert.deepEqual(result.selection, input.selection)
        assert.doesNotMatch(JSON.stringify(result), /rosen|private|garten.example/)
        assert.equal(filters.length - size, 4)
        for (const row of filters.slice(size)) {
          assert.deepEqual(row, [
            { dimension: 'page', operator: 'includingRegex', expression: '^https?://garten\\.example/' },
            ...(group === 'query' ? [] : [{ dimension: 'page', operator: 'equals', expression: url }]),
            ...(group === 'page'
              ? []
              : [{ dimension: 'query', operator: 'equals', expression: 'rosen pflegen' }]),
          ])
        }
        const after = calls.length
        assert.deepEqual(await ok(await owner.call(path, input)), result)
        assert.deepEqual(await ok(await reader.call(path, stored)), result)
        assert.equal(calls.length, after)
      }
      const result = PeriodResult.parse(
        await ok(
          await reader.call(path, {
            feature: 'googleSearch',
            span: 180,
            key: history.key,
            refresh: false,
          }),
        ),
      )
      assert.ok(result.series?.kind === 'search')
      assert.equal(result.series.current.values.clicks, 19)
      assert.deepEqual(
        (await owner.dashboard()).sites.find((s) => s.workspaceId === a)?.indicators?.search?.history,
        history,
      )
    },
  )
  await suite.test(
    'details resolve inside the requested stored period and expire on replacement',
    async () => {
      const history = (await owner.dashboard()).sites.find((s) => s.workspaceId === a)?.indicators
        ?.search?.history
      const saved = history?.saved.find((r) => r.span === 180)
      assert.ok(history && saved && source.fetchedAt)
      const selection = { group: 'queryPage', index: 0, snapshotAt: source.fetchedAt, saved }
      const input = { feature: 'googleSearch', span: 180, key: history.key, selection, refresh: true }
      const path = 'sources/period'
      const before = calls.length
      await expectProblem(await owner.call(path, input, b), 409)
      await expectProblem(await reader.call(path, input), 403)
      await expectProblem(await owner.call(path, { ...input, span: 7 }), 400)
      await expectProblem(
        await owner.call(path, { ...input, selection: { ...selection, index: 99 } }),
        409,
      )
      await expectProblem(
        await owner.call(path, {
          ...input,
          selection: { ...selection, saved: { ...saved, at: saved.at + 1 } },
        }),
        409,
      )
      // A 180-day legacy result may still carry a valid source key. Its
      // row IDs cannot authorise a detail request for six calendar months.
      const parent = await pg.query<{ series: object }>(
        "SELECT series FROM data.dashboard_period WHERE source=$1 AND selection='{}' AND span=180",
        [source.id],
      )
      for (const field of ['from', 'to']) {
        await pg.query(
          "UPDATE data.dashboard_period SET series=jsonb_set($2::jsonb,ARRAY['current','period',$3]::text[],to_jsonb('2026-01-05'::text)) WHERE source=$1 AND selection='{}' AND span=180",
          [source.id, parent.rows[0]!.series, field],
        )
        await expectProblem(await owner.call(path, input), 409)
      }
      await pg.query(
        "UPDATE data.dashboard_period SET series=$2 WHERE source=$1 AND selection='{}' AND span=180",
        [source.id, parent.rows[0]!.series],
      )
      assert.equal(calls.length, before)
      const result = PeriodResult.parse(await ok(await owner.call(path, input)))
      assert.equal(result.series?.kind, 'search')
      assert.deepEqual(result.selection, selection)
      const fromCache = { ...input, refresh: false }
      assert.deepEqual(await ok(await reader.call(path, fromCache)), result)
      const after = calls.length
      const bump = await pg.query(
        "UPDATE data.dashboard_period SET fetched_at=fetched_at+1 WHERE source=$1 AND selection='{}' AND span=180",
        [source.id],
      )
      assert.equal(bump.rowCount, 1)
      await expectProblem(await reader.call(path, fromCache), 409)
      await expectProblem(await owner.call(path, input), 409)
      assert.equal(calls.length, after)
      assert.equal(
        (
          await pg.query("SELECT FROM data.dashboard_period WHERE source=$1 AND selection ? 'saved'", [
            source.id,
          ])
        ).rowCount,
        0,
      )
    },
  )
  await suite.test(
    'revoked permission and missing search rows do not turn into zero clicks',
    async () => {
      for (const key of ['down', 'empty'] as const) {
        await age()
        state[key] = true
        const old = SourceState.parse(await ok(await owner.call('sources/refresh', refresh)))
        assert.equal(old.source?.failure, key === 'down' ? 'access' : 'empty')
        assert.deepEqual(old.source?.snapshot, source.snapshot)
        state[key] = false
      }
      const before = calls.length
      await ok(await owner.call('sources/connect', first))
      assert.equal(calls.length, before)
      const original = (await owner.dashboard()).sites.find((s) => s.workspaceId === a)?.indicators
        ?.search
      assert.ok(original?.history && original.fetchedAt)
      const pending = {
        feature: 'googleSearch',
        key: original.history.key,
        fetchedAt: original.fetchedAt,
      }
      const newer = { provider: 'gsc', account: await finish((await start()).query) }
      const replace = (target: string) => ({
        request: randomUUID(),
        input: { login: newer, target, replace: source.id },
      })
      await expectProblem(await owner.call('sources/connect', replace('https://garten.example/')), 409)
      state.empty = true
      const entered = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      state.beforeSearch = () => {
        entered.resolve()
        return resume.promise
      }
      const inspected = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      state.beforeInspection = () => {
        inspected.resolve()
        return release.promise
      }
      const stale = owner.call('google/inspect', { ...inspect, remember: true })
      await Promise.race([inspected.promise, stale.then(() => assert.fail('no inspection in flight'))])
      const changing = owner.call('sources/connect', replace(property))
      try {
        await Promise.race([
          entered.promise,
          changing.then(() => assert.fail('the replacement did not fetch a report')),
        ])
        const saved = (await owner.dashboard()).sites.find((s) => s.workspaceId === a)?.indicators
          ?.search
        assert.equal(saved?.stale, true)
        assert.equal(saved?.fetchedAt, source.fetchedAt)
        assert.equal(saved?.management?.permitted, true)
        const live = SourceState.parse(await ok(await owner.call('sources/googleSearch'))).source
        assert.ok(live?.fetchedAt && live.createdAt > live.fetchedAt)
      } finally {
        delete state.beforeSearch
        delete state.beforeInspection
        resume.resolve()
        release.resolve()
      }
      await expectProblem(await stale, 403)
      const linked = ConnectResult.parse(await ok(await changing))
      state.empty = false
      assert.ok(linked.ok && linked.state.source)
      assert.notEqual(linked.state.source.id, source.id)
      await expectProblem(await owner.call('google/history', historyRequest), 403)
      assert.equal((await pg.query('SELECT FROM data.inspection_history')).rowCount, 0)
      assert.deepEqual(
        (await owner.dashboard()).sites.find((s) => s.workspaceId === a)?.indicators?.search?.history
          ?.saved,
        [],
      )
      assert.equal(linked.state.source.failure, 'empty')
      assert.deepEqual(linked.state.source.snapshot, source.snapshot)
      assert.equal(linked.state.source.fetchedAt, source.fetchedAt)
      await expectProblem(await owner.call('sources/connect', first), 409)
      await expectProblem(await owner.call('sources/disconnect', binding), 409)
      await age()
      const beforeUpdate = calls.length
      await expectProblem(await owner.call('sources/update', pending), 409)
      assert.equal(calls.length, beforeUpdate)
      const replacement = (await owner.dashboard()).sites.find((s) => s.workspaceId === a)?.indicators
        ?.search
      assert.ok(replacement?.history && replacement.fetchedAt)
      const current = { ...pending, key: replacement.history.key, fetchedAt: replacement.fetchedAt }
      assert.notEqual(current.key, pending.key)
      assert.equal(replacement.history.previousAccount, true)
      // The retained report belongs to the previous account. A fresh grant
      // can retry the native sync, but must never send an old query to Google.
      const stalePeriod = { feature: 'googleSearch', span: 7, key: current.key }
      for (const refresh of [false, true]) {
        await expectProblem(await owner.call('sources/period', { ...stalePeriod, refresh }), 409)
        await expectProblem(
          await owner.call('sources/period', {
            ...stalePeriod,
            refresh,
            selection: { snapshotAt: current.fetchedAt, group: 'query', index: 0 },
          }),
          409,
        )
      }
      assert.equal(calls.length, beforeUpdate)
      const receipt = UpdateReceipt.parse(await ok(await owner.call('sources/update', current)))
      assert.equal(receipt.state, 'updated')
      assert.ok(receipt.fetchedAt > current.fetchedAt)
      assert.equal(receipt.key, current.key)
      await age()
      const issued = Promise.withResolvers<void>(),
        pauseToken = Promise.withResolvers<void>()
      state.hold = () => {
        issued.resolve()
        return pauseToken.promise
      }
      const startAt = calls.length
      const renewing = owner.call('sources/update', { ...current, fetchedAt: receipt.fetchedAt })
      try {
        await Promise.race([
          issued.promise,
          renewing.then(() => assert.fail('the report did not request an access token')),
        ])
        await age()
      } finally {
        delete state.hold
        pauseToken.resolve()
      }
      await expectProblem(await renewing, 409)
      assert.deepEqual(calls.slice(startAt), ['/token'])
      await ok(await owner.call('sources/disconnect', { ...binding, id: linked.state.source.id }))
      await ok(await owner.call('google/forget', newer))
      await ok(await owner.call('google/forget', account))
      assert.equal((await all()).accounts.length, 0)
      await expectProblem(await owner.call('google/inspect', inspect), 403)
    },
  )
  await suite.test(
    'the Analytics consent is a separate choice and reads only linked web streams',
    async () => {
      const ga = await finish((await start('ga4')).query)
      const login = { provider: 'ga4', account: ga }
      assert.equal((await all('ga4')).accounts[0]?.id, ga)
      const attached = ConnectResult.parse(
        await ok(await owner.call('sources/connect', request(login, '42'))),
      )
      assert.ok(attached.ok && attached.state.source)
      assert.equal(attached.state.source.failure, null)
      assert.equal(attached.state.source.snapshot?.kind, 'traffic')
      const history = (await owner.dashboard()).sites.find((s) => s.workspaceId === a)?.indicators
        ?.traffic?.history
      assert.ok(history?.canRefresh)
      const before = calls.length
      const result = PeriodResult.parse(
        await ok(
          await owner.call('sources/period', {
            feature: 'monitoring',
            key: history.key,
            span: 480,
            refresh: true,
          }),
        ),
      )
      assert.equal(result.issue, null)
      assert.ok(result.series?.kind === 'traffic')
      assert.equal(result.series.current.values.visitors, 16)
      assert.equal(result.series.current.days.length, 480)
      assert.equal(result.series.current.days[0]?.visitors, null)
      // One batch for the totals, one for the visits from AI services, two for the ten rankings
      // and two for goals, purchases and searches. Three more read goals by day, channel and
      // first page.
      assert.equal(result.series.ai?.value, 0)
      assert.equal(calls.slice(before).filter((path) => path.endsWith(':batchRunReports')).length, 9)
      assert.equal(calls.slice(before).filter((path) => path.endsWith(':runRealtimeReport')).length, 0)
    },
  )
  await suite.test('a manager loses their old grant on downgrade even if they return', async () => {
    const setLevel = (level: string) =>
      pg.query('UPDATE app.membership SET level=$1 WHERE user_id=$2', [level, t.fixture.editor.subject])
    await setLevel('manage')
    const manager = await featureClient(t, 'editor')
    const controls = async () =>
      (await manager.dashboard()).sites.find((s) => s.workspaceId === a)?.indicators
    assert.deepEqual((await controls())?.traffic?.management, {
      provider: 'ga4',
      restored: false,
      permitted: false,
      failure: null,
      receivedAt: null,
    })
    const begin = OAuthStart.parse(
      await ok(await manager.call('google/begin', { ...draft, shared: true })),
    )
    const token = new URL(begin.url).searchParams.get('state')
    const response = await manager.callback(
      new URLSearchParams({ state: token ?? '', code: 'fixture-gsc' }),
    )
    assert.equal(response.status, 303)
    const item = (await all()).accounts[0]
    assert.ok(item?.shared && !item.own)
    const connected = ConnectResult.parse(
      await ok(await owner.call('sources/connect', request({ provider: 'gsc', account: item.id }))),
    )
    assert.ok(connected.ok && connected.state.source)
    assert.equal((await controls())?.search?.management?.permitted, true)
    const selected = connected.state.source.id
    await pg.query(
      'UPDATE data.measurement_source SET lease=gen_random_uuid(),attempted_at=$1 WHERE id=$2',
      [Date.now(), selected],
    )
    await setLevel('read')
    assert.equal((await controls())?.search?.management, undefined)
    assert.equal(
      (
        await pg.query<{ lease: string | null }>(
          'SELECT lease FROM data.measurement_source WHERE id=$1',
          [selected],
        )
      ).rows[0]?.lease,
      null,
    )
    await setLevel('manage')
    assert.equal((await controls())?.search?.management?.permitted, false)
    assert.equal((await all()).accounts.length, 0)
    await age()
    const before = calls.length
    await expectProblem(
      await owner.call('sources/refresh', { id: selected, feature: 'googleSearch', automatic: false }),
      403,
    )
    assert.equal(calls.length, before)
    const stored = SourceState.parse(await ok(await owner.call('sources/googleSearch')))
    assert.equal(stored.source?.snapshot?.kind, 'search')
    assert.ok(stored.source?.snapshot?.kind === 'search')
    assert.equal(stored.source.snapshot.searchAi?.status, 'ready')
    assert.equal(stored.canRefresh, false)
    await ok(await owner.call('sources/disconnect', { id: selected, feature: 'googleSearch' }))
    const removed = SourceState.parse(await ok(await owner.call('sources/googleSearch')))
    assert.equal(removed.source, null)
  })
  await suite.test('a later consent replaces an exchange still in flight', async () => {
    const hold = Promise.withResolvers<void>(),
      ready = Promise.withResolvers<void>()
    state.hold = () => {
      ready.resolve()
      return hold.promise
    }
    const pending = owner.callback((await start('gsc', true)).query)
    await ready.promise
    try {
      await start()
    } finally {
      hold.resolve()
      delete state.hold
    }
    await expectProblem(await pending, 403)
    assert.equal((await all()).accounts.length, 0)
  })
  await suite.test(
    'disabling analytics stops use but preserves an authorized removal path',
    async () => {
      const path = 'settings/connections'
      const off = { level: 'organization', feature: 'monitoring', version: 0, enabled: false }
      await ok(await owner.call('settings/modules', off))
      const before = calls.length
      await expectProblem(await owner.call('sources/monitoring'), 403)
      await expectProblem(await editor.call(path), 403)
      const current = Connections.parse(await ok(await owner.call(path)))
      assert.equal(current.ga4.length, 1)
      const item = current.sites.find((s) => s.provider === 'ga4')
      assert.ok(item)
      assert.doesNotMatch(JSON.stringify(current), /fixture-access|private-ga4|snapshot|sealed/)
      const remove = { kind: 'website', id: item.id, feature: 'monitoring' }
      const forget = { kind: 'account', provider: 'ga4', account: current.ga4[0]?.id }
      await expectProblem(await owner.call(path + '/remove', forget), 409)
      await expectProblem(await reader.call(path + '/remove', remove), 403)
      await expectProblem(await owner.call(path + '/remove', remove, b), 409)
      await ok(await owner.call(path + '/remove', remove))
      const final = Connections.parse(await ok(await owner.call(path + '/remove', forget)))
      assert.equal(final.ga4.length, 0)
      assert.equal(final.sites.length, 0)
      await ok(await owner.call('settings/modules', { ...off, version: 1, enabled: true }))
      assert.equal(calls.length, before)
    },
  )
  await suite.test('a grant that returns after module withdrawal cannot be stored', async () => {
    const hold = Promise.withResolvers<void>(),
      ready = Promise.withResolvers<void>()
    state.hold = () => {
      ready.resolve()
      return hold.promise
    }
    const completing = owner.callback((await start()).query)
    await ready.promise
    try {
      await ok(
        await owner.call('settings/modules', {
          level: 'organization',
          feature: 'googleSearch',
          enabled: false,
          version: 2,
        }),
      )
      await ok(
        await owner.call('settings/modules', {
          level: 'organization',
          feature: 'googleSearch',
          version: 3,
          enabled: true,
        }),
      )
    } finally {
      hold.resolve()
    }
    await expectProblem(await completing, 403)
    assert.equal((await pg.query("SELECT FROM app.google_account WHERE provider='gsc'")).rowCount, 0)
  })
})
