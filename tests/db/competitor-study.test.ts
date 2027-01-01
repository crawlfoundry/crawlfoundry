import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { StudyJob, StudyScope } from '@crawlfoundry/contracts/competitor-study'
import type { FetchPage, Fetched } from '@crawlfoundry/contracts/fetch'
import { changeDataWork, dataWorkList } from '@crawlfoundry/core'
import { competitorPoolService } from '@crawlfoundry/core/competitors'
import { maintainStudies, processStudy, studyService } from '@crawlfoundry/core/competitor-study'
import { createTask } from '@crawlfoundry/core/task-work'
import { studyWork } from '@crawlfoundry/database'
import { checkedSite } from '../capabilities/competitors.ts'
import { setup } from '../setup.ts'
import { buy, date, market } from './market-lists-fixture.ts'

// Whole runs of the deep analysis of one competitor on saved lists, with a played website. The
// permits, the pace and the delivery are the real ones.
const host = 'radhaus.auditfixture'
const origin = 'https://' + host
const path = (n: number) => '/blog/rosen/rosen-' + n
type Row = { url: string; organic: { keywords: number; traffic: number } }
const row = (n: number, traffic: number): Row => ({
  url: origin + path(n),
  organic: { keywords: 10, traffic },
})
const listed = (count: number) => Array.from({ length: count }, (_, n) => row(n, 1000 - n))
const answer = (html: string, at: string): Fetched => ({
  ok: true,
  path: at,
  status: 200,
  html,
  redirects: 0,
})
const article = (n: number) =>
  `<main><h1>Rosen ${n}</h1><p>So pflegst du deine Rosen im Garten.</p></main>`

async function studied(stack: AsyncDisposableStack, count: number, ago = 3) {
  const t = stack.use(await setup())
  const worker = stack.adopt(await t.worker(), (db) => db.close())
  const { owner, a, org } = t.fixture
  await competitorPoolService(t.app).change(owner, a, {
    ...{ domain: host, state: 'confirmed', label: null },
  })
  const list = (rows: Row[], days: number) =>
    buy(t, a, 'domainReport', days, {
      ...{ domain: host, delivery: 'purchase', report: { type: 'pages', rows } },
    })
  await list(listed(count), ago)
  const scope = StudyScope.parse({ host, market, period: { from: date(30), to: date(0) }, filter: {} })
  const service = studyService(t.app)
  const start = () => service.start(owner, a, { scope, requestId: randomUUID() })
  const message = async (runId: string) => {
    const { rows } = await t.admin.query<{ generation: string }>(
      'SELECT generation FROM jobs.competitor_study WHERE id=$1',
      [runId],
    )
    return StudyJob.parse({
      ...{ v: 1, organizationId: org, workspaceId: a, runId },
      generation: rows[0]?.generation,
    })
  }
  // What the website answers for a page, and what it was asked for.
  const site = {
    asked: [] as string[],
    robots: '' as string | Fetched,
    page: (at: string): Fetched | Promise<Fetched> => answer(article(Number(at.split('-').at(-1))), at),
  }
  const fetch: FetchPage = async (job, _signal, permit) => {
    const kind = job.resource === 'robots' || job.resource === 'sitemap' ? job.resource : 'page'
    assert.equal(job.origin, origin)
    if (!(await permit?.({ kind: 'dns', host })) || !(await permit?.({ kind, host })))
      return { ok: false, reason: 'denied' }
    // The pace of one request a second is measured once below.
    await t.admin.query('UPDATE jobs.competitor_study SET last_sent=last_sent-1000 WHERE host=$1', [
      host,
    ])
    site.asked.push(kind === 'page' ? job.path : kind)
    if (kind === 'page') return site.page(job.path)
    return kind === 'robots' && typeof site.robots !== 'string' ? site.robots : answer('', job.path)
  }
  const signal = new AbortController().signal
  const pass = async (id: string, by = fetch) => processStudy(worker, await message(id), by, signal)
  const head = async (id: string) => (await service.detail(owner, a, { id })).run
  const finish = async (id: string) => {
    for (let i = 0; i < 50; i++) {
      const run = await head(id)
      if (run.finishedAt !== null) return run
      await pass(id)
    }
    return assert.fail('The study did not end')
  }
  // Lets the lease of a lost worker run out.
  const lose = (id: string) =>
    t.admin.query('UPDATE jobs.competitor_study SET lease_until=1 WHERE id=$1', [id])
  const only = () => site.asked.filter((entry) => entry.startsWith('/'))
  return {
    ...{ ...t, worker, owner, a, org, scope, service, site, fetch, signal },
    ...{ list, start, message, pass, head, finish, lose, only },
  }
}

await test('a study reads in portions, and neither a double nor a lost delivery asks twice', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await studied(stack, 12)
  const plan = await t.service.plan(t.owner, t.a, t.scope)
  assert.partialDeepStrictEqual(plan, { planned: 12, reused: 0, active: null })
  assert.deepEqual(plan.missing, ['keywords', 'linkPages', 'gap'])
  const { id } = await t.start()
  const first = await t.message(id)
  await Promise.all([
    processStudy(t.worker, first, t.fetch, t.signal),
    processStudy(t.worker, first, t.fetch, t.signal),
  ])
  assert.deepEqual([t.site.asked.slice(0, 2), t.only().length], [['robots', 'sitemap'], 5])
  assert.partialDeepStrictEqual(await t.head(id), { state: 'queued', planned: 12, read: 5, skipped: 0 })
  await processStudy(t.worker, first, t.fetch, t.signal)
  assert.equal(t.only().length, 5)

  // The worker ends after the website got the request. Nobody knows whether it answered.
  const page = t.site.page
  let left = 2
  t.site.page = (at) => {
    if (--left) return page(at)
    throw new Error('Worker lost')
  }
  await assert.rejects(t.pass(id), /Worker lost/)
  t.site.page = page
  const lost = await t.message(id)
  assert.equal((await t.head(id)).state, 'reading')
  await maintainStudies(t.worker)
  assert.equal((await t.message(id)).generation, lost.generation, 'a held lease stays')
  await t.lose(id)
  await maintainStudies(t.worker)
  assert.equal(await studyWork.step(t.worker, lost, 'pulse'), null)
  const run = await t.finish(id)
  assert.partialDeepStrictEqual(run, { state: 'partial', reason: 'interrupted', read: 11, skipped: 1 })
  assert.deepEqual([t.only().length, new Set(t.only()).size], [12, 12])
  assert.equal(t.site.asked.filter((entry) => entry === 'robots').length, 1)
  const { result } = await t.service.detail(t.owner, t.a, { id })
  assert.ok(result)
  assert.partialDeepStrictEqual(result.coverage, { listed: 12, read: 11 })
  assert.ok(result.coverage.gaps.includes('pages_not_read'))

  // Everything read within seven days is reused. Only robots.txt and the sitemap are asked again.
  assert.equal((await t.service.plan(t.owner, t.a, t.scope)).reused, 11)
  const again = await t.finish((await t.start()).id)
  assert.partialDeepStrictEqual(again, { state: 'completed', reason: null, read: 12, skipped: 0 })
  assert.equal(t.only().length, 13)
})

await test('studies are numbered per website, and two starts at once make one study', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await studied(stack, 12)
  const [one, two] = await Promise.all([t.start(), t.start()])
  assert.equal(one.id, two.id)
  await t.finish(one.id)
  // A busy neighbour: its runs must not show in the numbers of this website.
  await t.admin.query(
    `INSERT INTO jobs.competitor_study SELECT (jsonb_populate_record(x,jsonb_build_object('id',gen_random_uuid(),
      'request_id',gen_random_uuid(),'workspace_id',s.id,'organization_id',s.organization_id,
      'customer_id',s.customer_id,'number',4000))).* FROM jobs.competitor_study x, app.workspace s
      WHERE x.id=$1 AND s.id=$2`,
    [one.id, t.fixture.b],
  )
  const next = await t.start()
  assert.deepEqual([one.number, next.number], [1, 2])
})

await test('a lease that ends before any request costs no page and leaves no reason', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await studied(stack, 6)
  const { id } = await t.start()
  assert.ok(await studyWork.step(t.worker, await t.message(id), 'claim'))
  await t.lose(id)
  await maintainStudies(t.worker)
  assert.partialDeepStrictEqual(await t.finish(id), { state: 'completed', reason: null, read: 6 })
  // Three lost leases end the run instead of trying forever.
  const stuck = await t.start()
  for (let i = 0; i < 3; i++) {
    assert.ok(await studyWork.step(t.worker, await t.message(stuck.id), 'claim'))
    await t.lose(stuck.id)
    await maintainStudies(t.worker)
  }
  assert.partialDeepStrictEqual(await t.head(stuck.id), { state: 'failed', reason: 'interrupted' })
})

await test('a refusal of the website keeps what was read and stops every further request', async () => {
  for (const [refusal, reason] of [
    [{ ok: false, reason: 'robots' }, 'robots'],
    [{ ok: false, reason: 'throttled', retryAfter: 60000, status: 429 }, 'throttled'],
    [{ ok: true, path: path(0), status: 403, html: '', redirects: 0 }, 'robots'],
    [answer('<meta name="robots" content="noai"><h1>Rosen</h1>', path(0)), 'robots'],
  ] as const) {
    await using stack = new AsyncDisposableStack()
    const t = await studied(stack, 12)
    const page = t.site.page
    t.site.page = (at) => (t.only().length === 7 ? refusal : page(at))
    const { id } = await t.start()
    const run = await t.finish(id)
    assert.partialDeepStrictEqual(run, { state: 'partial', reason, read: 6, skipped: 6 })
    assert.equal(t.only().length, 7)
    assert.equal((await t.service.detail(t.owner, t.a, { id })).result?.coverage.read, 6)
  }
})

await test('only a missing fetch service reaches the operator, a website out of reach does not', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await studied(stack, 6)
  const issues = async () => {
    await maintainStudies(t.worker)
    const { rows } = await t.admin.query<{ target: string }>(
      "SELECT target FROM app.organization_event WHERE action='operatorIssue' AND after='study'",
    )
    return rows.map(({ target }) => target)
  }
  t.site.robots = { ok: false, reason: 'unreachable' }
  const away = await t.finish((await t.start()).id)
  assert.partialDeepStrictEqual(away, { state: 'partial', reason: 'robots', read: 0, skipped: 6 })
  assert.deepEqual(await issues(), [])
  const { id } = await t.start()
  await t.pass(id, () => Promise.resolve({ ok: false, reason: 'unreachable' }))
  assert.partialDeepStrictEqual(await t.head(id), { state: 'partial', reason: 'gateway_off' })
  assert.deepEqual(await issues(), ['gateway_off'])
  assert.deepEqual(await issues(), ['gateway_off'])
  assert.deepEqual(t.only(), [])
})

await test('a cancelled study sends nothing more and stores no late answer', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await studied(stack, 12)
  const { reader, b } = t.fixture
  const { id } = await t.start()
  await assert.rejects(t.service.cancel(reader, t.a, { id }), { code: 'forbidden' })
  await assert.rejects(t.service.cancel(t.owner, b, { id }), { code: 'not_found' })
  const page = t.site.page
  t.site.page = async (at) => {
    if (t.only().length === 3) await t.service.cancel(t.owner, t.a, { id })
    return page(at)
  }
  await t.pass(id)
  assert.equal(t.only().length, 3)
  assert.partialDeepStrictEqual(await t.head(id), { state: 'cancelled', read: 2 })
  await t.pass(id)
  await maintainStudies(t.worker)
  assert.equal(t.only().length, 3)
  const { result, run } = await t.service.detail(t.owner, t.a, { id })
  assert.deepEqual([result, run.state], [null, 'cancelled'])
  assert.equal((await t.service.cancel(t.owner, t.a, { id })).state, 'cancelled')
})

await test('one host gets one request a second, also from two websites', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await studied(stack, 6)
  const job = await t.message((await t.start()).id)
  assert.ok(await studyWork.step(t.worker, job, 'claim'))
  const ask = (kind: string, more: object = {}) =>
    studyWork.step(t.worker, job, 'permit', { host, kind, ...more })
  assert.equal(await ask('dns'), 0)
  assert.equal(await ask('robots'), 0)
  const wait = Number(await ask('robots'))
  assert.ok(wait > 0 && wait <= 1000)
  await t.admin.query('UPDATE jobs.competitor_study SET last_sent=NULL')
  // A page has to belong to the sample, and nothing but the host of the study is allowed.
  assert.equal(await ask('page', { slot: 1 }), null)
  assert.equal(await ask('asset'), null)
  assert.equal(
    await studyWork.step(t.worker, job, 'permit', { host: 'other.example', kind: 'dns' }),
    null,
  )
})

await test('new winners come from a newer list of the same kind, without a request or a second run', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await studied(stack, 12)
  const { reader, b } = t.fixture
  await assert.rejects(t.service.watch(reader, t.a, { scope: t.scope, enabled: true }), {
    code: 'forbidden',
  })
  await assert.rejects(t.service.watch(t.owner, b, { scope: t.scope, enabled: true }), {
    code: 'not_found',
  })
  const { id } = await t.start()
  await t.finish(id)
  await t.service.watch(t.owner, t.a, { scope: t.scope, enabled: true })
  const asked = t.site.asked.length
  const runs = async () => (await t.service.list(t.owner, t.a, { host, page: 1 })).items
  const due = () => t.admin.query('UPDATE data.competitor_study_watch SET due_at=0')
  await maintainStudies(t.worker)
  assert.equal((await runs()).length, 1, 'the same list is no news')

  // The weakest page now leads, everything else is as before.
  await t.list([row(11, 5000), ...listed(11)], 1)
  await due()
  await Promise.all([maintainStudies(t.worker), maintainStudies(t.worker)])
  const [next, ...rest] = await runs()
  assert.ok(next)
  assert.equal(rest.length, 1)
  await t.pass(next.id, () => assert.fail('A repetition must not ask the website'))
  const { run, result } = await t.service.detail(t.owner, t.a, { id: next.id })
  assert.partialDeepStrictEqual(run, { state: 'completed', reason: null, read: 12 })
  assert.equal(result?.previousId, id)
  assert.deepEqual(
    result.newWinners.map((key) => key.split('/').at(-1)),
    ['rosen-11'],
  )
  assert.equal(t.site.asked.length, asked)
  const rows = await t.service.rows(t.owner, t.a, {
    ...{ id: next.id, page: 1, sort: 'change', descending: true },
  })
  assert.partialDeepStrictEqual(rows.items[0], { path: path(11), course: 'rising', previous: 989 })

  const { items } = await t.service.notices(t.owner, t.a, {})
  assert.partialDeepStrictEqual(items, [{ id: next.id, host, count: 1, day: date(1) }])
  assert.deepEqual((await t.service.notices(reader, t.a, {})).items, [])
  await t.service.seen(t.owner, t.a, { id: next.id })
  assert.deepEqual((await t.service.notices(t.owner, t.a, {})).items, [])
  await due()
  await maintainStudies(t.worker)
  assert.equal((await runs()).length, 2)

  // A changed access ends the subscription instead of using the old rights.
  await t.list([row(11, 6000), ...listed(11)], 0)
  await t.admin.query("UPDATE data.competitor_study_watch SET stamp='obsolete',due_at=0")
  await maintainStudies(t.worker)
  assert.equal((await runs()).length, 2)
  assert.equal((await t.service.watchState(t.owner, t.a, t.scope)).enabled, false)
})

await test('the notice of new winners outlives the day it was turned on', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await studied(stack, 12)
  const { service, owner, a } = t
  // The page always asks for a period that ends on the current day.
  const yesterday = StudyScope.parse({ ...t.scope, period: { from: date(31), to: date(1) } })
  const enabled = async (scope: StudyScope) => (await service.watchState(owner, a, scope)).enabled
  const watches = async () =>
    (await t.admin.query('SELECT enabled FROM data.competitor_study_watch')).rows.length
  const { id } = await service.start(owner, a, { scope: yesterday, requestId: randomUUID() })
  await t.finish(id)
  await service.watch(owner, a, { scope: yesterday, enabled: true })
  assert.deepEqual([await enabled(yesterday), await enabled(t.scope)], [true, true])
  // Turned on again on the next day, it stays one notice.
  await service.watch(owner, a, { scope: t.scope, enabled: true })
  assert.equal(await watches(), 1)
  // Another market or device is another selection.
  for (const other of [{ market: 'AT' }, { device: 'mobile' }] as const)
    assert.equal(
      await enabled(StudyScope.parse({ ...t.scope, market: { ...t.scope.market, ...other } })),
      false,
    )

  await t.list([row(11, 5000), ...listed(11)], 0)
  await t.admin.query('UPDATE data.competitor_study_watch SET due_at=0')
  await maintainStudies(t.worker)
  const [next] = (await service.list(owner, a, { host, page: 1 })).items
  assert.ok(next && next.id !== id)
  await t.pass(next.id, () => assert.fail('A repetition must not ask the website'))
  const { run } = await service.detail(owner, a, { id: next.id })
  assert.deepEqual(run.scope.period, { from: date(30), to: date(0) })
  const count = async () => (await service.notices(owner, a, {})).items.length
  assert.equal(await count(), 1)
  await service.seen(owner, a, { id: next.id })
  assert.equal(await count(), 0)

  await service.watch(owner, a, { scope: yesterday, enabled: false })
  assert.deepEqual([await enabled(t.scope), await watches()], [false, 0])
})

await test('studies have a daily limit, keep twenty runs of a host and leave after ninety days', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await studied(stack, 6)
  const { id } = await t.start()
  await t.finish(id)
  const copy = (count: number, created: number) =>
    t.admin.query(
      `INSERT INTO jobs.competitor_study SELECT (jsonb_populate_record(s,jsonb_build_object('id',gen_random_uuid(),
         'request_id',gen_random_uuid(),'number',m.top+n,'created_at',s.created_at-$3::bigint,
         'deadline',s.deadline-$3::bigint,'finished_at',s.finished_at-$3::bigint,'expires_at',s.expires_at-$3::bigint))).*
       FROM jobs.competitor_study s,generate_series(1,$2::integer) n,
        (SELECT max(number) top FROM jobs.competitor_study) m WHERE s.id=$1`,
      [id, count, created],
    )
  const kept = async () =>
    (await t.admin.query<{ n: number }>('SELECT count(*)::int AS n FROM jobs.competitor_study')).rows[0]
      ?.n
  await copy(9, 0)
  await assert.rejects(t.start(), { code: 'limit_reached' })
  await copy(14, 2 * 86400000)
  await maintainStudies(t.worker)
  assert.equal(await kept(), 20)
  await t.admin.query('UPDATE jobs.competitor_study SET expires_at=created_at WHERE id=$1', [id])
  await maintainStudies(t.worker)
  const { rows } = await t.admin.query<{ pages: number; results: number }>(
    `SELECT (SELECT count(*)::int FROM data.competitor_study_page) pages,
      (SELECT count(*)::int FROM data.competitor_study_result) results`,
  )
  assert.deepEqual(rows[0], { pages: 0, results: 0 })
  await assert.rejects(t.service.detail(t.owner, t.a, { id }), { code: 'not_found' })
})

await test('an adopted strategy is measured on the next check of the own page', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await studied(stack, 36)
  const { owner, a } = t
  t.site.page = (at) => {
    const n = Number(at.split('-').at(-1))
    return answer(
      article(n).replace('</main>', '<img src="/a.png">'.repeat(n < 12 ? 4 : 0) + '</main>'),
      at,
    )
  }
  const images = (count: number) =>
    t.admin.query(
      `UPDATE data.audit_page p SET facts=jsonb_set(jsonb_set(p.facts,'{technical}',coalesce(p.facts->'technical','{}')),
         '{technical,images}',$2::jsonb) FROM data.audit x WHERE x.id=p.audit_id AND x.workspace_id=$1
         AND x.checked_at=(SELECT max(checked_at) FROM data.audit WHERE workspace_id=$1)`,
      [a, count],
    )
  await checkedSite({ ...t, site: a }, t.worker)
  await images(0)
  const { id } = await t.start()
  await t.finish(id)
  const idea = await t.service.target(owner, a, { id, idea: 'feature:images', page: '/' })
  assert.partialDeepStrictEqual(idea, { subject: 'images', target: 'https://garten.example/' })
  assert.ok(idea.ref)
  const { packageId } = await createTask(t.app, owner, a, { from: 'suggestion', ref: idea.ref })
  // The task names the area it came from and says in words what to do.
  const { rows } = await t.admin.query<{ origin: string; brief: string }>(
    `SELECT data.task_origin($1,$2)->>'kind' origin,
       (SELECT string_agg(b.body::text,'') FROM data.work_brief b WHERE b.package_id=$2) brief`,
    [a, packageId],
  )
  assert.equal(rows[0]?.origin, 'competitors')
  assert.match(rows[0]?.brief ?? '', /"(Beiträge mit Bildern erklären|Explain articles with images)"/)
  const task = async () => {
    const { packages, revision } = await dataWorkList(t.app, owner, a)
    const found = packages.find((entry) => entry.packageId === packageId)
    return { ...(found ?? assert.fail()), revision }
  }
  const change = async (action: 'applied' | 'measure') =>
    changeDataWork(
      t.app,
      owner,
      { workspaceId: a, packageId },
      { action, revision: (await task()).revision },
    )
  assert.equal((await change('applied')).state, 'waiting')
  await assert.rejects(change('measure'), { code: 'conflict' })
  await checkedSite({ ...t, site: a }, t.worker)
  await images(3)
  const measured = await change('measure')
  assert.equal(measured.state, 'improved')
  assert.equal(measured.after?.state, 'retained')
})
