import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from 'pg'
import { z } from 'zod'
import { ImpactView, TaskImpact } from '@crawlfoundry/contracts/agents'
import { SearchWorkPackage, WorkTeam } from '@crawlfoundry/contracts/evidence'
import { OAuthStart } from '@crawlfoundry/contracts/google'
import { shiftDay } from '@crawlfoundry/contracts/monitoring'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import type { Transport } from '@crawlfoundry/core/providers'
import { local } from '../../tools/local.ts'
import { expectProblem } from '../client.ts'
import { featureClient, ok } from '../features.ts'
import { googleFixture } from '../google.ts'

const day = 86_400_000
const Query = z.object({
  startDate: z.string(),
  endDate: z.string(),
  dataState: z.string().optional(),
  scope: z.string().optional(),
  dimensions: z.array(z.string()),
  dimensionFilterGroups: z
    .array(z.object({ filters: z.array(z.object({ operator: z.string(), expression: z.string() })) }))
    .default([]),
})

// The real server with its own background timer. Only the clock and Google are fixed.
await test('from "done" to the result after 28 days without another click', async (suite) => {
  const { providers, property, url } = googleFixture()
  // The report of the loss is from autumn. Around Christmas no comparison counts as a loss.
  let clock = Date.parse('2026-11-18T16:00:00Z')
  // Days Google has delivered and the clicks of the page and the website per day.
  const google = { through: '9999-12-31', live: '9999-12-31', reads: 0, connected: false }
  const fixture = providers.externalSend
  assert.ok(fixture)
  const send: Transport = async (request, ...rest) => {
    const body = request.url.endsWith('/searchAnalytics/query')
      ? Query.parse(JSON.parse(request.body ?? '{}'))
      : undefined
    const filter = body?.dimensionFilterGroups[0]?.filters[0]
    // Connecting reads the usual report first, later only the measurement asks.
    if (!google.connected || filter?.operator !== 'includingRegex' || body?.dataState !== 'final')
      return fixture(request, ...rest)
    google.reads++
    const page =
      new RegExp(filter.expression).test(url) && !new RegExp(filter.expression).test(url + '/x')
    const { startDate, endDate, dimensions } = body
    if (dimensions[0] === 'query') {
      const later = startDate > google.live
      return JSON.stringify({
        rows: [
          { keys: ['rosen pflegen'], clicks: 9, impressions: 90, position: 4 },
          ...(later ? [{ keys: ['rosen schneiden'], clicks: 5, impressions: 50, position: 7.25 }] : []),
        ],
      })
    }
    const rows = []
    for (let date = startDate; date <= endDate && date <= google.through; date = shiftDay(date, 1)) {
      const after = date > google.live
      if (body.scope === 'generativeAi') {
        assert.ok(page)
        assert.deepEqual(dimensions, ['date'])
        rows.push({ keys: [date], clicks: after ? 2 : 1, impressions: after ? 12 : 8 })
        continue
      }
      const clicks = page ? (after ? 6 : 4) : after ? 55 : 50
      rows.push({ keys: [date], clicks, impressions: clicks * 10, position: after ? 5 : 8 })
    }
    return JSON.stringify({ rows })
  }
  await using handles = new AsyncDisposableStack()
  const t = handles.use(
    await local({ providers: { ...providers, externalSend: send, now: () => clock }, worker: false }),
  )
  const owner = await featureClient(t, 'owner')
  const editor = await featureClient(t, 'editor')
  const reader = await featureClient(t, 'reader')
  const { a, b } = t.fixture

  const auth = OAuthStart.parse(
    await ok(await owner.call('google/begin', { provider: 'gsc', label: 'Search', shared: false })),
  )
  const state = new URL(auth.url).searchParams.get('state')
  assert.ok(state)
  const next = await owner.callback(new URLSearchParams({ state, code: 'fixture-gsc' }))
  const account = new URLSearchParams(next.headers.get('location')?.split('?')[1]).get('google')
  assert.ok(account)
  const connected = ConnectResult.parse(
    await ok(
      await owner.call('sources/connect', {
        request: randomUUID(),
        input: { login: { provider: 'gsc', account }, target: property },
      }),
    ),
  )
  assert.ok(connected.ok && connected.state.source?.snapshot?.kind === 'search')
  google.connected = true
  const { snapshot, fetchedAt, id } = connected.state.source
  // The page lost clicks, only then Search Console offers it as a task.
  const row = snapshot.groups.page?.[0]
  assert.ok(row?.previous)
  row.previous.clicks = 27
  const pg = new Client({ connectionString: t.urls.migrate })
  await pg.connect()
  try {
    await pg.query('UPDATE data.measurement_source SET snapshot=$1 WHERE id=$2', [snapshot, id])
  } finally {
    await pg.end()
  }
  const key = (await owner.dashboard()).sites.find((x) => x.workspaceId === a)?.indicators?.search
    ?.history?.key
  assert.ok(key)
  // A search opportunity becomes a task, gets approved and is marked as done.
  const created = SearchWorkPackage.parse(
    await ok(
      await owner.call('work-packages/search', {
        key,
        span: 30,
        period: snapshot.current.period,
        selection: { group: 'page', index: 0, snapshotAt: fetchedAt },
      }),
    ),
  )
  const path = 'work-packages/' + created.packageId
  const impact = 'tasks/' + created.packageId + '/impact'
  // The daily report of the website runs beside the measurement. A read that meets
  // its write answers "State changed, reload", which every client follows.
  const load = async (path: string, who = owner) => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const reply = await who.call(path)
      if (reply.status !== 409) return ok(reply)
      await delay(200)
    }
    return ok(await who.call(path))
  }
  await suite.test('website impact returns the delivered periods and totals', async () => {
    const view = ImpactView.parse(await load('impact'))
    assert.ok(snapshot.previous)
    const delivered = (s: typeof snapshot.current) => ({
      from: s.availableFrom ?? s.period.from,
      to: s.availableTo ?? s.period.to,
    })
    assert.deepEqual(view.period, delivered(snapshot.current))
    assert.deepEqual(view.previousPeriod, delivered(snapshot.previous))
    assert.equal(view.search?.clicks.current, snapshot.current.values.clicks)
    assert.equal(view.search?.clicks.previous, snapshot.previous.values.clicks)
  })
  const read = async () => TaskImpact.parse(await load(impact))
  const until = async (seen: (value: TaskImpact) => boolean) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const value = await read()
      if (seen(value)) return value.measurement
      await delay(200)
    }
    return assert.fail('Unexpected measurement ' + JSON.stringify(await read()))
  }
  const put = (json: unknown, site = a, who = owner) => who.call(impact, json, site, {}, 'PUT')
  assert.deepEqual(await read(), {
    packageId: created.packageId,
    suggested: [url],
    connection: 'ready',
    measurement: null,
  })
  await expectProblem(await put({ action: 'end' }), 409)
  const team = WorkTeam.parse(await ok(await owner.call('work-team')))
  const member = team.members.find((m) => m.name === t.fixture.editor.name)?.id
  const assigned = SearchWorkPackage.parse(
    await ok(
      await owner.call(path + '/decision', { action: 'assign', member, revision: created.revision }),
    ),
  )
  const approved = SearchWorkPackage.parse(
    await ok(await owner.call(path + '/decision', { action: 'approve', revision: assigned.revision })),
  )
  const today = (at: number) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(at)
  google.live = today(Date.now())
  google.through = shiftDay(google.live, -3)
  const done = { decision: 'applied', revision: approved.revision }
  await ok(await editor.call(path + '/decision', done))
  clock = Date.now()

  let liveAt = 0
  let dueAt = 0
  await suite.test('the click alone stores the 28 days before', async () => {
    const m = await until((x) => x.measurement?.before !== null && x.measurement !== null)
    assert.ok(m)
    ;({ liveAt, dueAt } = m)
    assert.deepEqual([m.state, m.source, m.pages], ['measuring', 'manual', [url]])
    assert.deepEqual(m.windows.before, {
      from: shiftDay(google.live, -30),
      to: shiftDay(google.live, -3),
    })
    assert.deepEqual([m.days, m.before?.clicks, m.after], [{ before: 28, after: 0 }, 112, null])
    // The same click again is accepted and starts nothing new.
    await ok(await editor.call(path + '/decision', done))
    assert.deepEqual((await read()).measurement, m)
  })

  await suite.test('interim values are marked by their days, a late day is no zero', async () => {
    clock = liveAt + 14 * day
    google.through = shiftDay(google.live, 11)
    const interim = await until((x) => x.measurement?.days.after === 11)
    assert.deepEqual([interim?.state, interim?.after?.clicks, interim?.terms], ['measuring', 66, null])
    // On the due date Google is one day behind.
    clock = dueAt
    google.through = shiftDay(google.live, 27)
    const late = await until((x) => x.measurement?.days.after === 27)
    assert.deepEqual([late?.state, late?.after?.clicks], ['measuring', 27 * 6])
    const view = ImpactView.parse(await load('impact'))
    assert.deepEqual([view.fixes, view.terms], [{ live: 1, measuring: 1 }, []])
  })

  await suite.test('the last day completes the result with its context', async () => {
    clock = dueAt + day
    google.through = shiftDay(google.live, 29)
    const m = await until((x) => x.measurement?.state === 'done')
    assert.deepEqual(m?.before, {
      clicks: 112,
      impressions: 1120,
      ctr: 0.1,
      position: 8,
      searchAi: { clicks: 28, impressions: 224 },
    })
    assert.deepEqual(m?.after, {
      clicks: 168,
      impressions: 1680,
      ctr: 0.1,
      position: 5,
      searchAi: { clicks: 56, impressions: 336 },
    })
    assert.deepEqual(m?.context, {
      site: { before: 1400, after: 1540 },
      lastYear: { before: 112, after: 112 },
      others: [],
    })
    assert.deepEqual(m?.terms, [{ term: 'rosen schneiden', position: 7.3, clicks: 5, pageOne: true }])
    const view = ImpactView.parse(await load('impact', reader))
    assert.deepEqual(view.measurements[0], m)
    // A result is final. Nothing is read again.
    const { reads } = google
    clock += 10 * day
    await delay(6000)
    assert.equal(google.reads, reads)
  })

  await suite.test('other websites, readers and malformed pages are refused', async () => {
    await expectProblem(await owner.call(impact, undefined, b), 404)
    await expectProblem(await put({ action: 'end' }, b), 404)
    await expectProblem(await put({ action: 'end' }, a, reader), 403)
    await expectProblem(await put({ action: 'pages', pages: [] }), 400)
    await expectProblem(await put({ action: 'end' }), 409)
  })
})
