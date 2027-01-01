// What a program may change in rankings, local rankings and AI visibility: only things of its own
// website, the same call twice only once, and every deletion can be taken back.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { Cents } from '@crawlfoundry/contracts/access'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { sample as ai } from '@crawlfoundry/contracts/agent/ai-visibility'
import { sample as local } from '@crawlfoundry/contracts/agent/local'
import { sample as rank } from '@crawlfoundry/contracts/agent/rankings'
import { questionsWithin, visibilityRunCents } from '@crawlfoundry/contracts/visibility'
import {
  automationService,
  changeQuestions,
  countAnswers,
  Fault,
  visibilityService,
} from '@crawlfoundry/core'
import { domainCheckService } from '@crawlfoundry/core/domain-checks'
import { listScopes, organizations } from '@crawlfoundry/database'
import { capabilities } from '@crawlfoundry/core/capabilities'
import { agentServer, everyRight, toQuery, type Program, type Reply } from '../agent.ts'
import * as aiVisibility from '../capabilities/ai-visibility.ts'
import * as locals from '../capabilities/local.ts'
import * as rankings from '../capabilities/rankings.ts'
import { setup } from '../setup.ts'
import { distantTime, simulatedSuppliers } from '../visibility-suppliers.ts'

const day = 86400000
const measured = ['rankings', 'local', 'ai_visibility'] as const
const data = ({ status, body, text }: Reply) => {
  assert.equal(status, 200, text)
  return body.data as Record<string, unknown>
}
const refused = ({ status, body: { error, watching } }: Reply) => ({ status, error, watching })

async function world(use: AsyncDisposableStack) {
  const t = use.use(await setup())
  const { a, org, owner, customerA } = t.fixture
  const server = use.use(await agentServer(t))
  const prepared = { admin: t.admin, app: t.app, owner, site: a, org, customer: customerA }
  for (const { prepare } of [rankings, locals, aiVisibility]) await prepare(prepared)
  const program = await server.connect('api')
  const site = `/api/v1/sites/${a}`
  const ask = (method: string, path: string, body?: unknown, who: Program = program) =>
    server.rest(who, method, path.startsWith('/api') ? path : site + path, body)
  return { t, server, prepared, site, ask }
}

await test('a program changes nothing of another website by naming its things', async () => {
  await using use = new AsyncDisposableStack()
  const { t, server } = await world(use)
  const { b, org, customerB } = t.fixture
  const other = await server.connect('api', { sites: [b], customer: customerB, rights: everyRight })
  const tables = ['data.keyword', 'data.keyword_reading', 'data.document', 'data.local_business']
  const state = async () => {
    const found = []
    for (const table of [...tables, 'jobs.area_schedule', 'app.saved_view', 'app.trash_entry'])
      found.push(
        (await t.admin.query(`SELECT md5(string_agg(x::text,'' ORDER BY x::text)) FROM ${table} x`))
          .rows,
      )
    return found
  }
  const before = await state()
  const named = capabilities.capabilities.filter(
    ({ area, right, rest }) =>
      measured.some((one) => one === area) && right !== 'read' && /Id\}|\{check\}/.test(rest.path),
  )
  assert.ok(named.length > 20)
  for (const { id, example, reach, rest } of named) {
    const base = reach === 'site' ? `/api/v1/sites/${b}` : `/api/v1/organizations/${org}`
    const path = base + rest.path.replaceAll(/\{(\w+)\}/g, (_, name: string) => String(example[name]))
    const body = Object.fromEntries(
      Object.entries(example).filter(([name]) => !rest.params.includes(name)),
    )
    const reply =
      rest.method === 'DELETE'
        ? await server.rest(other, rest.method, path + toQuery(body))
        : await server.rest(other, rest.method, path, body)
    assert.deepEqual([reply.status, reply.body.error], [404, 'not_found'], `${id} ${reply.text}`)
  }
  // Lists of IDs name what they left out.
  const prompts = data(
    await server.rest(other, 'POST', `/api/v1/sites/${b}/ai/prompts/bulk`, {
      ...{ promptIds: [ai.edited], topic: 'Fremd' },
    }),
  )
  assert.partialDeepStrictEqual(prompts, { changed: 0, refused: [{ reason: 'missing' }] })
  const keywords = await server.rest(other, 'POST', `/api/v1/sites/${b}/rankings/keywords/bulk`, {
    ...{ keywordIds: [rank.edited], change: { type: 'track', enabled: true } },
  })
  assert.notEqual(keywords.status, 200)
  assert.deepEqual(await state(), before)
})

await test('the same call twice counts once', async () => {
  await using use = new AsyncDisposableStack()
  const { ask } = await world(use)
  const twice = async (path: string, body: object) => {
    const first = data(await ask('POST', path, body))
    return [first, data(await ask('POST', path, body))] as const
  }
  const [question, same] = await twice('/ai/prompts', { text: 'Wer liefert Rollrasen?', tracked: false })
  assert.deepEqual([question.changed, same.changed], [true, false])
  assert.deepEqual(same.prompt, question.prompt)
  const [answer, again] = await twice('/ai/answers', {
    ...{ promptId: ai.edited, model: 'ChatGPT', text: 'Die Gärtnerei Beispiel.' },
  })
  assert.deepEqual(again, answer)
  const [business, known] = await twice('/local/businesses', {
    reference: '4711',
    name: 'Gärtnerei Ost',
  })
  assert.equal(known.id, business.id)
  const [watched, still] = await twice('/rankings/keywords', {
    phrases: ['laube'],
    market: 'DE',
    language: 'de',
  })
  assert.deepEqual([watched.changed, still.changed, still.ids], [1, 0, watched.ids])
  const reading = {
    ...{ keywordId: rank.edited, measuredAt: '2026-10-06T08:00:00.000Z', depth: 1 },
    entries: [{ absolute: 1, organic: 1, url: 'https://garten.example/', title: 'Garten' }],
  }
  const [one, two] = await twice('/rankings/readings', reading)
  assert.deepEqual(two, one)
})

await test('entered homepages keep their path on save and on reading older answers', async () => {
  await using use = new AsyncDisposableStack()
  const { t, ask } = await world(use)
  const { a } = t.fixture
  const citations = ['https://garten.example']
  const sources = ['https://beet.example']
  const saved = data(
    await ask('POST', '/ai/answers', {
      promptId: ai.edited,
      model: 'ChatGPT',
      text: 'Ein Garten.',
      citations,
      sources,
    }),
  )
  const stored = await t.admin.query(
    `SELECT body->'citations' AS citations,body->'sources' AS sources
     FROM data.document WHERE workspace_id=$1 AND id=$2`,
    [a, saved.id],
  )
  const pages = { citations: ['https://garten.example/'], sources: ['https://beet.example/'] }
  assert.deepEqual(stored.rows, [pages])

  const old = await t.admin.query<{ id: string }>(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
     SELECT workspace_id,gen_random_uuid(),kind,title,body || $3::jsonb,created_at,updated_at,repeat('c',64)
     FROM data.document WHERE workspace_id=$1 AND id=$2 RETURNING id`,
    [a, saved.id, JSON.stringify({ citations, sources })],
  )
  const id = old.rows[0]!.id
  assert.partialDeepStrictEqual(data(await ask('GET', `/ai/answers/${id}`)), pages)
  await countAnswers(t.app, new AbortController().signal)
  const counted = await t.admin.query(
    'SELECT page FROM data.visibility_citation WHERE workspace_id=$1 AND answer=$2 ORDER BY page',
    [a, id],
  )
  assert.deepEqual(counted.rows, [{ page: 'beet.example/' }, { page: 'garten.example/' }])
})

await test('what a program deletes, it can bring back', async () => {
  await using use = new AsyncDisposableStack()
  const { t, server, ask } = await world(use)
  const { a, org } = t.fixture
  const listed = (path: string, id: string) => async () =>
    JSON.stringify(data(await ask('GET', path))).includes(id)
  const opens = (path: string) => async () => {
    const reply = await ask('GET', path)
    assert.ok(reply.status === 200 || reply.status === 404, reply.text)
    return reply.status === 200
  }
  const check = `/api/v1/organizations/${org}/ai-checks/${ai.spareCheck}`
  const measuredAt = toQuery({ measuredAt: rank.readingAt })
  const things: [path: string, there: () => Promise<boolean>, query?: string][] = [
    [`/rankings/views/${rank.spareView}`, listed('/rankings/views', rank.spareView)],
    [
      `/rankings/readings/${rank.keyword}`,
      listed(`/rankings/keywords/${rank.keyword}/history?from=2026-09-25&to=2026-10-05`, '2026-10-01'),
      measuredAt,
    ],
    [`/local/grids/${local.spareGrid}`, opens(`/local/grids/${local.spareGrid}`)],
    [`/local/businesses/${local.spareBusiness}`, opens(`/local/businesses/${local.spareBusiness}`)],
    [`/local/measurements/${local.measurement}`, opens(`/local/measurements/${local.measurement}`)],
    [`/ai/prompts/${ai.prompt}`, opens(`/ai/prompts/${ai.prompt}`)],
    [`/ai/answers/${ai.answer}`, opens(`/ai/answers/${ai.answer}`)],
    [`/ai/competitors/${ai.spareCompetitor}`, listed('/ai/competitors', ai.spareCompetitor)],
    [check, opens(check)],
  ]
  // Without the right to delete nothing is deleted.
  const writer = await server.connect('api', {
    rights: Object.fromEntries(measured.map((area) => [area, ['read', 'write']])),
  })
  for (const [path, there, query = ''] of things) {
    assert.ok(await there(), path)
    assert.equal((await ask('DELETE', path + query, undefined, writer)).status, 403, path)
    const { restorableUntil, trashId } = data(await ask('DELETE', path + query))
    assert.ok(Date.parse(String(restorableUntil)) > Date.now() + 29 * day, path)
    assert.equal(await there(), false, path)
    // Sent twice, it is still the same entry.
    assert.equal(data(await ask('DELETE', path + query)).trashId, trashId, path)
    data(await ask('POST', `${path}/restore`, query ? { measuredAt: rank.readingAt } : {}))
    assert.ok(await there(), path)
    assert.equal(
      (await ask('POST', `${path}/restore`, query ? { measuredAt: rank.readingAt } : {})).status,
      404,
    )
  }
  // The answers of a question went and came with it.
  assert.ok(await opens(`/ai/answers/${ai.answer}`)())
  const { rows } = await t.admin.query('SELECT FROM app.trash_entry WHERE owner=$1 AND item=$2', [
    ...[a, ai.prompt],
  ])
  assert.equal(rows.length, 0)
})

await test('the app puts AI checks into the trash as well', async () => {
  await using use = new AsyncDisposableStack()
  const { t, prepared, ask } = await world(use)
  const { owner, org } = t.fixture
  const checks = domainCheckService(t.app, () => undefined)
  const info = await t.app.read(owner, (tx) => organizations.info(tx, org))
  assert.ok(info)
  const person = { ...owner, expectedAccess: info.accessRevision }
  await assert.rejects(checks.remove(person, org, ai.runningCheck), { code: 'conflict' })
  await checks.remove(person, org, ai.check)
  const path = `/api/v1/organizations/${org}/ai-checks/${ai.check}`
  assert.equal((await ask('GET', path)).status, 404)
  data(await ask('POST', `${path}/restore`, {}))
  assert.equal(data(await ask('GET', path)).check, ai.check)
  // One without a website belongs to the organization and takes the same way.
  await aiVisibility.aiCheck(prepared, { number: 78, home: false })
  await checks.remove(person, org, 78)
  await assert.rejects(checks.remove(person, org, 78), { code: 'not_found' })
  const { rows } = await t.admin.query("SELECT item FROM app.trash_entry WHERE item='78'")
  assert.equal(rows.length, 1)
})

await test('changing a running grid stops it until a person confirms the new price', async () => {
  await using use = new AsyncDisposableStack()
  const { t, ask } = await world(use)
  await t.admin.query(
    `UPDATE jobs.area_schedule SET state='active',next_at=$2::bigint,first_at=$2::bigint WHERE id=$1`,
    [local.editedGrid, Date.now() + day],
  )
  const path = `/local/grids/${local.editedGrid}`
  const { version, state } = data(await ask('GET', path))
  assert.equal(state, 'active')
  const changed = data(await ask('PATCH', path, { version, keywords: ['blumenladen'] }))
  assert.deepEqual([changed.stoppedSchedule, changed.state], [true, 'draft'])
  assert.equal((await ask('PATCH', path, { version, keywords: ['rosen'] })).status, 409)
})

await test('a grid and its run name the same cost, and only to a program that may buy', async () => {
  await using use = new AsyncDisposableStack()
  const { server, ask } = await world(use)
  const path = '/local/grids/' + local.grid
  // Without the right to buy a program sees that there is a cost field, but no amount.
  const reader = await server.connect('api', { rights: { local: ['read'], sites: ['read'] } })
  for (const [program, cost] of [
    [undefined, 3],
    [reader, null],
  ] as const) {
    type Rows = { chargedCents: number | null }[]
    const { items } = data(await ask('GET', '/runs?kinds=area', undefined, program))
    const { items: measured } = data(await ask('GET', path + '/runs', undefined, program))
    const { lastRun } = data(await ask('GET', path, undefined, program))
    const cents = [...(items as Rows), ...(measured as Rows), lastRun as Rows[number]]
    assert.deepEqual(new Set(cents.map(({ chargedCents }) => chargedCents)), new Set([cost]))
  }
})

await test('watching questions follows the running paid schedule', async (suite) => {
  await using use = new AsyncDisposableStack()
  const { t, server, prepared, ask } = await world(use)
  const { a, org, owner } = t.fixture
  await t.admin.query('UPDATE billing.wallet SET balance=5000 WHERE organization_id=$1', [org])
  const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
  assert.ok(scope)
  const service = visibilityService(t.app, simulatedSuppliers().config)
  const isoDay = (days: number) => new Date(Date.now() + days * day).toISOString().slice(0, 10)
  const [offer] = (await service.schedulePage(owner, a)).offers
  assert.ok(offer)
  const cap = visibilityRunCents([offer], 4).advised
  const schedule = await automationService(
    t.app,
    undefined,
    undefined,
    undefined,
    service.scheduleTerms,
  ).createSchedule({ ...owner, expectedAccess: scope.stamp }, a, {
    ...{ toolKind: 'visibility', name: 'KI täglich' },
    scope: { kind: 'visibility', prompts: 'tracked', providers: [offer.provider] },
    rhythm: {
      ...{ frequency: 'daily', timeOfDay: distantTime(), timezone: 'Europe/Berlin' },
      ...{ startDate: isoDay(0), endDate: isoDay(300) },
    },
    ...{ capPerRunCents: Cents.parse(cap), capPerMonthCents: Cents.parse(1000) },
  })
  assert.ok(schedule.scope.kind === 'visibility' && schedule.scope.agreed)
  const { lines } = schedule.scope.agreed
  const fits = questionsWithin(lines, cap)
  const writer = await server.connect('api', {
    rights: { sites: ['read'], ai_visibility: ['read', 'write', 'delete'] },
  })
  const by = { by: 'schedule', schedule: 'KI täglich' }
  const wanted = { text: 'Wer liefert Erde?' }
  await suite.test(
    'watching keyword questions needs the same purchase right and respects the cap',
    async () => {
      const writerWithKeywords = await server.connect('api', {
        rights: { sites: ['read'], keywords: ['read'], ai_visibility: ['read', 'write'] },
      })
      const { ids } = data(
        await ask('POST', '/keywords', {
          market: 'DE',
          language: 'de',
          keywords: Array.from({ length: fits }, (_, i) => ({ phrase: 'Wer liefert Pflanzen ' + i })),
        }),
      )
      const input = { keywordIds: ids, brand: 'GartenHaus' }
      const path = '/ai/prompts/from-keywords'
      assert.deepEqual(refused(await ask('POST', path, input, writerWithKeywords)), {
        status: 403,
        error: 'forbidden',
        watching: by,
      })
      assert.deepEqual(refused(await ask('POST', path, input)), {
        status: 409,
        error: 'limit_reached',
        watching: { ...by, room: fits - 2 },
      })
      assert.deepEqual(data(await ask('GET', '/ai/prompts?search=Pflanzen')).items, [])
    },
  )

  await suite.test('without the right to buy the set stays as it is', async () => {
    // The sample gave this question a topic, which counts as a version of its own.
    const { rows } = await t.admin.query<{ version: number }>(
      'SELECT version FROM data.document WHERE workspace_id=$1 AND id=$2',
      [a, ai.other],
    )
    const version = rows[0]?.version
    for (const reply of [
      await ask('POST', '/ai/prompts', wanted, writer),
      await ask('PATCH', `/ai/prompts/${ai.other}`, { version, tracked: false }, writer),
      await ask('POST', '/ai/prompts/bulk', { promptIds: [ai.edited], tracked: true }, writer),
      await ask('DELETE', `/ai/prompts/${ai.other}`, undefined, writer),
    ])
      assert.deepEqual(refused(reply), { status: 403, error: 'forbidden', watching: by })
    // Everything that costs nothing stays open.
    data(await ask('POST', '/ai/prompts', { ...wanted, tracked: false }, writer))
    data(await ask('POST', '/ai/prompts/bulk', { promptIds: [ai.other], topic: 'Erde' }, writer))
  })
  await suite.test('with it every answer names the cost and the limit holds', async () => {
    const added = data(await ask('POST', '/ai/prompts', { text: 'Wer liefert Kies?' }))
    assert.partialDeepStrictEqual(added, {
      ...{ watched: 3, changed: true },
      schedules: [{ name: 'KI täglich', questions: 3, limitCents: cap, payer: 'wallet' }],
    })
    const questions = Array.from({ length: fits }, (_, n) => ({ text: `Wer liefert Sand ${n}?` }))
    assert.deepEqual(refused(await ask('POST', '/ai/prompts/bulk', { questions })), {
      ...{ status: 409, error: 'limit_reached' },
      watching: { ...by, room: fits - 3 },
    })
    assert.deepEqual(data(await ask('GET', '/ai/prompts?search=Sand')).items, [])
  })
  await suite.test('a person learns the same in the app, and pausing makes room again', async () => {
    const add = (count: number) =>
      changeQuestions(t.app, owner, a, {
        action: 'add',
        questions: Array.from({ length: count }, (_, n) => ({
          ...{ id: DocumentId.parse(randomUUID()), text: `Wer liefert Splitt ${n}?` },
          ...{ brand: 'GartenHaus', market: 'DE' as const, language: 'de' as const, tracked: true },
        })),
      })
    const cost = (questions: number) => Math.min(cap, visibilityRunCents(lines, questions).whole)
    // Not one of them is stored when the schedule cannot ask all of them.
    await assert.rejects(add(fits), (error: unknown) => {
      assert.ok(error instanceof Fault)
      assert.deepEqual(
        [error.code, error.details.watching],
        ['limit_reached', { ...by, room: fits - 3 }],
      )
      return true
    })
    const added = await add(1)
    assert.partialDeepStrictEqual(added, {
      watched: 4,
      schedules: [{ name: 'KI täglich', questions: 4, limitCents: cap, payer: 'wallet' }],
    })
    assert.deepEqual(added.schedules[0]?.perRunCents, { before: cost(3), after: cost(4) })
    const paused = await changeQuestions(t.app, owner, a, {
      ...{ action: 'track', prompts: added.done, tracked: false },
    })
    assert.deepEqual(paused.schedules[0]?.perRunCents, { before: cost(4), after: cost(3) })
  })
  await suite.test('without it nobody rewords a question the schedule has not asked yet', async () => {
    const [kies] = data(await ask('GET', '/ai/prompts?search=Kies')).items as { id: string }[]
    assert.ok(kies)
    const path = `/ai/prompts/${kies.id}`
    for (const change of [{ text: 'Schreibe einen Roman über Kies' }, { brand: 'Kieswerk' }])
      assert.deepEqual(refused(await ask('PATCH', path, { version: 0, ...change }, writer)), {
        ...{ status: 403, error: 'forbidden', watching: by },
      })
    data(await ask('PATCH', path, { version: 0, text: 'Wer liefert feinen Kies?' }))
  })
  await suite.test('a question comes from a check only once', async () => {
    await aiVisibility.aiCheck(prepared, { number: 77 })
    const first = data(await ask('POST', '/ai/prompts', { fromCheck: 77, tracked: false }))
    const second = data(await ask('POST', '/ai/prompts', { fromCheck: 77, tracked: false }))
    assert.deepEqual(second.prompt, first.prompt)
    assert.equal(second.changed, false)
  })
})
