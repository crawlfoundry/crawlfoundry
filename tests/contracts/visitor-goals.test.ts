import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { OAuthStart } from '@crawlfoundry/contracts/google'
import { shiftDay } from '@crawlfoundry/contracts/monitoring'
import { ConnectResult, PeriodResult } from '@crawlfoundry/contracts/sources'
import { GoalAnswer, GoalEvents, type GoalChange } from '@crawlfoundry/contracts/visitor-goals'
import { daily, openDatabase } from '@crawlfoundry/database'
import { policy } from '@crawlfoundry/core'
import { local } from '../../tools/local.ts'
import { expectProblem } from '../client.ts'
import { featureClient, ok } from '../features.ts'
import { googleFixture } from '../google.ts'
import { googleVisits } from '../google-visits.ts'

const last = '2026-11-17'

await test('goals come from the marks of the source and the choice of the website', async (suite) => {
  const google = googleFixture()
  google.state.visits = googleVisits({ last, days: 62, shop: { perHundred: 1.5, value: 60 } })
  await using handles = new AsyncDisposableStack()
  const site = handles.use(await local({ providers: google.providers, worker: false }))
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  handles.defer(() => pg.end())
  const owner = await featureClient(site, 'owner')
  const report = async (query = '', by = owner) =>
    GoalAnswer.parse(await ok(await by.call('goals?span=30' + query)))
  const events = async (by = owner) => GoalEvents.parse(await ok(await by.call('goals/events?span=30')))
  const save = (...goals: GoalChange[]) => owner.call('goals', { goals })
  let key = ''
  const refresh = async () =>
    PeriodResult.parse(
      await ok(
        await owner.call('sources/period', { feature: 'monitoring', key, span: 30, refresh: true }),
      ),
    )
  const reads = () => google.calls.filter((path) => path.endsWith('/keyEvents')).length

  await suite.test('without a source there is nothing to count', async () => {
    const answer = await report()
    assert.equal(answer.state, 'not_connected')
    assert.equal(answer.source, null)
    assert.deepEqual((await events()).events, [])
    await expectProblem(await save({ event: 'signup', counts: true }), 409, 'not_configured')
  })

  const start = OAuthStart.parse(
    await ok(await owner.call('google/begin', { provider: 'ga4', label: 'ga4', shared: false })),
  )
  const state = new URL(start.url).searchParams.get('state') ?? ''
  const auth = await owner.callback(new URLSearchParams({ state, code: 'fixture-ga4' }))
  const account = new URLSearchParams(auth.headers.get('location')?.split('?')[1]).get('google')
  const connected = ConnectResult.parse(
    await ok(
      await owner.call('sources/connect', {
        request: randomUUID(),
        input: { login: { provider: 'ga4', account }, target: '42' },
      }),
    ),
  )
  assert.ok(connected.ok && connected.state.source?.fetchedAt)
  const source = connected.state.source.id

  await suite.test(
    'the goals are read together with the period and stay out of its answer',
    async () => {
      const before = await report()
      assert.equal(before.state, 'not_measured')
      assert.equal(before.source?.canManage, true)
      key = before.source.key ?? ''
      const period = await refresh()
      assert.ok(period.series?.kind === 'traffic' && !('course' in period.series))
      const { state, outdated, report: found, readAt } = await report()
      assert.equal(state, 'ready')
      assert.equal(outdated, false)
      assert.equal(readAt, period.fetchedAt)
      assert.ok(found)
      assert.equal(found.totals.visits.value, period.series.current.values.visits)
      assert.deepEqual(found.goals.map((goal) => goal.event).sort(), [
        'anruf_klick',
        'kontakt_formular',
        'newsletter_anmeldung',
        'purchase',
      ])
      // A second look costs no second reading.
      const n = reads()
      await refresh()
      assert.equal(reads(), n)
    },
  )

  await suite.test('a channel and a section narrow every figure', async () => {
    const [from, to] = [shiftDay(last, -9), shiftDay(last, -4)]
    const part = (await report(`&from=${from}&to=${to}&channel=Email`)).report
    assert.ok(part)
    assert.deepEqual(part.section, { from, to })
    assert.equal(part.channel, 'Email')
    const { value } = part.totals.visits
    assert.ok(value && value < 200)
    // In weeks the part grows to the whole weeks it touches, the timeline shows no less.
    const weeks = (await report(`&from=${from}&to=${to}&channel=Email&interval=week`)).report
    assert.equal(weeks?.interval, 'week')
    assert.deepEqual(weeks.section, { from: '2026-11-02', to: '2026-11-15' })
    assert.ok((weeks.totals.visits.value ?? 0) > value)
    await expectProblem(await owner.call(`goals?span=30&from=${from}`), 400)
    await expectProblem(await owner.call(`goals?span=30&from=${to}&to=${from}`), 400)
    await expectProblem(await owner.call('goals?span=31'), 400)
  })

  await suite.test('another choice is read again at once, another name is not', async () => {
    const chosen = GoalEvents.parse(
      await ok(await save({ event: 'file_download', counts: true, label: 'Pflanzplan geladen' })),
    )
    const own = chosen.events.find((event) => event.event === 'file_download')
    assert.deepEqual(
      [own?.counts, own?.ownCounts, own?.marked, own?.label],
      [true, true, false, 'Pflanzplan geladen'],
    )
    const stale = await report()
    assert.equal(stale.outdated, true)
    // The figures of the former choice stay until the new reading.
    assert.ok(!stale.report?.goals.some((goal) => goal.event === 'file_download'))
    await refresh()
    const fresh = await report()
    assert.equal(fresh.outdated, false)
    const goal = fresh.report?.goals.find((row) => row.event === 'file_download')
    assert.equal(goal?.label, 'Pflanzplan geladen')
    assert.ok(goal.value)
    await ok(await save({ event: 'anruf_klick', label: 'Anruf' }))
    const renamed = await report()
    assert.equal(renamed.outdated, false)
    assert.ok(renamed.report?.goals.some((row) => row.label === 'Anruf'))
    // Null returns to what the source says.
    await ok(await save({ event: 'file_download', counts: null, label: null }))
    const { rows } = await pg.query<{ event: string }>('SELECT event FROM data.visitor_goal')
    assert.deepEqual(rows, [{ event: 'anruf_klick' }])
  })

  await suite.test('names are data and lists have an end', async () => {
    const event = '<b>Kauf</b> & mehr'
    await ok(await save({ event, counts: true, label: '__proto__' }))
    const row = (await events()).events.find((entry) => entry.event === event)
    assert.equal(row?.label, '__proto__')
    assert.equal(row.count, null)
    await ok(await save({ event, counts: null, label: null }))
    const many = (n: number, at: number): GoalChange[] =>
      Array.from({ length: n }, (_, i) => ({ event: `ziel_${String(at + i)}`, counts: true }))
    await ok(await save(...many(50, 0)))
    await expectProblem(await save(...many(1, 50)), 409, 'limit_reached')
    assert.equal((await events()).events.filter((entry) => entry.ownCounts).length, 50)
    await expectProblem(await save({ event: 'a\nb', counts: true }), 400)
    await expectProblem(await save(), 400)
    await ok(await save(...many(50, 0).map(({ event }) => ({ event, counts: null }))))
  })

  await suite.test('only who manages the website decides what counts', async () => {
    for (const role of ['reader', 'editor']) {
      const user = await featureClient(site, role)
      await expectProblem(await user.call('goals', { goals: [{ event: 'x', counts: true }] }), 403)
      const { state, source: seen } = await report('', user)
      assert.deepEqual([state, seen?.canManage], ['ready', false])
      assert.equal((await events(user)).canManage, false)
    }
    // Another website of the same people keeps its own choice.
    const other = GoalAnswer.parse(
      await ok(await owner.call('goals?span=30', undefined, site.fixture.b)),
    )
    assert.equal(other.state, 'not_connected')
  })

  await suite.test(
    'the daily reading keeps the goals fresh, a refused one keeps the visits',
    async () => {
      const worker = await openDatabase({
        url: site.urls.worker,
        role: 'worker',
        epoch: site.epoch,
        policy,
      })
      const controller = new AbortController()
      handles.defer(async () => {
        controller.abort()
        await worker.close()
      })
      const call = (body: object) =>
        owner.call('sources/schedule', { id: source, feature: 'monitoring', ...body })
      await ok(await call({ action: 'enable', version: null }))
      await ok(await save({ event: 'view_item', counts: true }))
      await pg.query('UPDATE data.measurement_source SET attempted_at=1 WHERE id=$1', [source])
      await pg.query('UPDATE data.daily_report SET next_at=1 WHERE source=$1', [source])
      await daily.dispatch(worker)
      const consuming = daily.consume(worker, controller.signal)
      for (let i = 0; i < 150 && (await report()).outdated; i++)
        await new Promise((resolve) => setTimeout(resolve, 150))
      controller.abort()
      await consuming
      const { outdated, report: found } = await report()
      assert.equal(outdated, false)
      assert.ok(found?.goals.some((goal) => goal.event === 'view_item'))

      // Google answers the visits, then refuses the finer questions.
      const { visits } = google.state
      assert.ok(visits)
      google.state.visits = {
        ...visits,
        answer: (question) => {
          if (question.dimensions?.length === 3) throw new Error('unexpected')
          return visits.answer(question)
        },
      }
      await ok(await save({ event: 'view_item', counts: null }))
      const period = await refresh()
      assert.ok(period.series)
      const refused = await report()
      assert.equal(refused.state, 'not_delivered')
      assert.equal(refused.report, null)
      // It is not asked again with every look.
      const n = reads()
      await refresh()
      assert.equal(reads(), n)
      await pg.query('UPDATE data.visitor_course SET read_at=read_at-901000')
      await pg.query('UPDATE data.dashboard_period SET fetched_at=fetched_at-901000,attempted_at=1')
      await pg.query('UPDATE data.measurement_source SET fetched_at=fetched_at-901000,created_at=1')
      google.state.visits = visits
      await refresh()
      assert.equal((await report()).state, 'ready')
    },
  )
})
