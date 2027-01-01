import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sample } from '@crawlfoundry/contracts/agent/keywords'
import { randomUUID } from 'node:crypto'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import { visibilityRows } from './visibility-rows.ts'
import {
  changeQuestions,
  importKeywords,
  keyword,
  readMeasuredQuestions,
  saveQuestions,
  watchKeywords,
  modifyKeywords,
  trashService,
} from '@crawlfoundry/core'
import { agentServer, type Reply } from '../agent.ts'
import { prepare } from '../capabilities/keywords.ts'
import { setup } from '../setup.ts'

// What programs change in the keyword database, and what they never do: watching a keyword makes
// a paid schedule measure it, so the right to write does not reach it.
const data = <T = Record<string, unknown>>(reply: Reply) => {
  assert.equal(reply.status, 200, reply.text)
  return reply.body.data as T
}
const refused = ({ status, body }: Reply) => [status, body.error]
const invalid = [400, 'invalid_request']

async function ready(t: Awaited<ReturnType<typeof setup>>) {
  const { a, org, customerA, owner } = t.fixture
  await prepare({ admin: t.admin, app: t.app, owner, site: a, org, customer: customerA })
  const watched = async () => {
    const { rows } = await t.admin.query<{ phrase: string }>(
      'SELECT phrase FROM data.keyword WHERE workspace_id=$1 AND tracked ORDER BY phrase',
      [a],
    )
    return rows.map(({ phrase }) => phrase)
  }
  return { a, owner, watched }
}

await test('the right to write never decides what is watched', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, owner, watched } = await ready(t)
  const program = await server.connect('mcp')
  const save = (args: object) => server.call(program, 'keywords_save', args)
  // One of them is not watched, so both directions would show.
  await modifyKeywords(t.app, owner, a, {
    kind: 'bulk',
    input: {
      selection: { kind: 'ids', ids: [sample.keyword as never] },
      change: { type: 'track', enabled: false },
    },
  })
  const before = await watched()
  assert.ok(before.length > 1 && !before.includes('laufschuhe damen'))

  const add = { action: 'add', market: 'DE', language: 'de', keywords: [{ phrase: 'neue schuhe' }] }
  assert.deepEqual(refused(await save({ ...add, track: true })), invalid)
  for (const enabled of [true, false]) {
    const change = { type: 'track', enabled }
    const ids = [sample.keyword, sample.planned]
    assert.deepEqual(refused(await save({ action: 'bulk', keywordIds: ids, change })), invalid)
    const one = { action: 'change', keywordId: sample.keyword, version: 1, change }
    assert.deepEqual(refused(await save(one)), invalid)
  }
  // Added twice it is stored once, and a watched keyword that is added again stays watched.
  const first = data<{ ids: string[]; changed: number }>(await save(add))
  assert.partialDeepStrictEqual(first, { changed: 1, added: 1, known: 0 })
  const again = { ids: first.ids, changed: 0, refused: [], added: 0, known: 1 }
  assert.deepEqual(data(await save(add)), again)
  data(await save({ ...add, keywords: [{ phrase: before[0] }] }))
  // The link opens the list the keywords went into.
  const listed = await save({ ...add, list: 'Früh & spät' })
  assert.match(String(listed.body.link), /\/keywords\/library\?keywordlist=Fr%C3%BCh%20%26%20sp%C3%A4t$/)
  assert.deepEqual(await watched(), before)

  // A person deleted a watched keyword. Brought back by a program it is not measured again.
  const trash = trashService(t.app)
  await trash.put(owner, a, { kind: 'keywords.keyword', items: [sample.planned] })
  const api = await server.connect('api')
  const path = `/api/v1/sites/${a}/keywords/${sample.planned}`
  data(await server.rest(api, 'POST', path + '/restore', {}))
  assert.deepEqual(
    await watched(),
    before.filter((phrase) => phrase !== 'laufschuhe herren'),
  )
  // In the app the watching comes back with it.
  const [entry] = await trash.put(owner, a, { kind: 'keywords.keyword', items: [sample.measured] })
  assert.ok(entry && !(await watched()).includes('wanderschuhe'))
  await trash.restore(owner, a, { ids: [entry.id] })
  assert.ok((await watched()).includes('wanderschuhe'))
})

await test('notes, phrases, the trash and overviews', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a } = await ready(t)
  const mcp = await server.connect('mcp')
  const api = await server.connect('api')
  const site = `/api/v1/sites/${a}`
  const call = (name: string, args: object = {}) => server.call(mcp, name, args)
  const rest = (method: string, path: string, body?: object) =>
    server.rest(api, method, site + path, body)

  type Details = { keyword: { id: string; version: number }; note: string | null }
  const details = async () =>
    data<Details>(await call('keywords_list', { view: 'details', keywordId: ' Laufschuhe  DAMEN' }))
  const { keyword, note } = await details()
  assert.deepEqual([keyword.id, note], [sample.keyword, null])
  const change = { type: 'plan', note: 'Erst Ratgeber schreiben.', priority: 'high' }
  data(
    await call('keywords_save', {
      action: 'change',
      keywordId: keyword.id,
      version: keyword.version,
      change,
    }),
  )
  assert.equal((await details()).note, change.note)
  assert.deepEqual(
    refused(await call('keywords_list', { view: 'details', keywordId: 'gibt es nicht' })),
    [404, 'not_found'],
  )
  assert.deepEqual(refused(await call('keywords_list', { sort: 'score' })), invalid)
  data(await call('keywords_list', { view: 'chances', sort: 'score' }))

  const count = async () => {
    const list = await call('keywords_list')
    const { areas } = data<{ areas: { area: string; figures: { name: string; value: number }[] }[] }>(
      await call('sites_overview'),
    )
    const figures = areas.find(({ area }) => area === 'keywords')?.figures
    const context = JSON.stringify(data(await call('project_context')))
    return {
      total: (list.body.page as { total: number }).total,
      overview: figures?.find(({ name }) => name === 'keywords')?.value,
      context: context.includes('laufschuhe damen'),
    }
  }
  // Something of the keyword has to stand in the context, otherwise its absence proves nothing.
  data(
    await call('keywords_save', {
      action: 'bulk',
      keywordIds: [sample.keyword],
      change: { type: 'status', status: 'in_progress' },
    }),
  )
  const before = await count()
  const path = '/keywords/' + sample.keyword
  const gone = data<{ trashId: string }>(await rest('DELETE', path))
  // Asked again after a lost answer, it is the same entry of the trash.
  assert.equal(data<{ trashId: string }>(await rest('DELETE', path)).trashId, gone.trashId)
  assert.deepEqual(refused(await rest('GET', path)), [404, 'not_found'])
  assert.deepEqual(await count(), {
    total: before.total - 1,
    overview: before.overview! - 1,
    context: false,
  })
  data(await rest('POST', path + '/restore', {}))
  assert.deepEqual(refused(await rest('POST', path + '/restore', {})), [404, 'not_found'])
  assert.deepEqual(await count(), before)
  assert.equal((await details()).note, change.note)

  const names = async () =>
    data<{ items: { name: string }[] }>(await call('keyword_groups_list')).items.map(({ name }) => name)
  assert.ok(!(await names()).includes('Frühere Liste'))
  data(await rest('POST', `/keywords/lists/${sample.deletedList}/restore`, {}))
  data(await rest('DELETE', `/keywords/lists/${sample.spareList}`))
  const now = await names()
  assert.ok(now.includes('Frühere Liste') && !now.includes('Alte Liste'))
})
await test('years of daily positions stay short for a tool', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a } = await ready(t)
  const span = { from: '2024-12-01', to: '2026-12-01', interval: 'day' }
  await t.admin.query(
    `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,value,depth)
     SELECT $1,$2,'serp',(extract(epoch FROM day)*1000)::bigint,'manual','{"depth":10,"results":[]}',10
     FROM generate_series('2024-12-02'::timestamptz,'2026-11-30','1 day') day`,
    [a, sample.keyword],
  )
  const ask = { view: 'history', keywordId: sample.keyword }
  const count = (reply: Reply) => data<{ positions: unknown[] }>(reply).positions.length
  const mcp = await server.connect('mcp')
  const long = await server.call(mcp, 'keywords_list', { ...ask, ...span })
  assert.equal((long.body.period as { interval: string }).interval, 'week')
  assert.ok(count(long) > 100 && long.text.length < 60000)
  const half = await server.call(mcp, 'keywords_list', { ...ask, ...span, from: '2026-06-01' })
  assert.ok(count(half) > 180 && half.text.length < 60000)
  // A script gets every day.
  const api = await server.connect('api')
  const path = `/api/v1/sites/${a}/keywords/${sample.keyword}/history?`
  const all = await server.rest(api, 'GET', path + new URLSearchParams(span).toString())
  assert.equal(count(all), 729)
})

await test('missing and untrusted name only what the answer holds', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  await ready(t)
  const mcp = await server.connect('mcp')
  const list = async (args: object) => {
    const { status, body } = await server.call(mcp, 'keywords_list', args)
    const { data, missing, untrusted } = body as {
      data: { items: Record<string, unknown>[] }
      missing: { fields: string[] }[]
      untrusted: string[]
    }
    assert.equal(status, 200)
    const names = [...missing.flatMap(({ fields }) => fields), ...untrusted]
    return { items: data.items, missing, untrusted, names }
  }
  const all = await list({})
  assert.ok(all.missing.length && all.untrusted.includes('items.phrase'))
  // Chosen columns: nothing is said about the others.
  for (const fields of [['id'], ['id', 'phrase'], ['id', 'volume'], ['id', 'position']]) {
    const { items, names } = await list({ fields })
    assert.ok(items.every((row) => Object.keys(row).every((name) => fields.includes(name))))
    const columns = names.map((name) => name.split('.')[1] ?? '')
    assert.deepEqual(
      columns.filter((name) => !fields.includes(name)),
      [],
      fields.join(),
    )
  }
  assert.deepEqual((await list({ fields: ['id'] })).names, [])
  assert.deepEqual((await list({ fields: ['id', 'phrase'] })).untrusted, ['items.phrase'])
  // What was chosen and is unknown is still explained.
  assert.ok((await list({ fields: ['id', 'volume'] })).missing.length)
  // No rows, no text of others.
  const none = await list({ filter: { search: 'gibt es nicht' } })
  assert.deepEqual([none.items, none.untrusted], [[], []])
})

await test('search stands beside filter, and a tag is made on the way', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  await ready(t)
  const mcp = await server.connect('mcp')
  const call = (name: string, args: object = {}) => server.call(mcp, name, args)
  const total = async (args: object) => {
    const reply = await call('keywords_list', args)
    assert.equal(reply.status, 200, reply.text)
    return (reply.body.page as { total: number }).total
  }
  for (const args of [{ search: 'laufschuhe' }, { filter: { search: 'laufschuhe' } }])
    assert.equal(await total(args), 2)
  assert.equal(await total({ search: 'damen', filter: { topic: 'Laufschuhe' } }), 1)
  const summary = await call('keywords_list', { view: 'summary', search: 'laufschuhe' })
  assert.equal(data<{ total: number }>(summary).total, 2)
  for (const input of [
    ...['chances', 'opportunities', 'overlaps'].map((view) => ({ view })),
    { view: 'spread', field: 'volume' },
    { view: 'matrix', axis: 'intent' },
    { view: 'groups', by: 'topic' },
  ])
    data(await call('keywords_list', { ...input, search: 'laufschuhe' }))
  const both = await call('keywords_list', { search: 'a', filter: { search: 'b' } })
  assert.deepEqual(refused(both), invalid)

  // keyword_groups_save makes a tag no keyword has, keywords_save makes one and gives it out.
  const tags = async () =>
    data<{ items: { name: string; count: number }[] }>(
      await call('keyword_groups_list', { view: 'tags' }),
    ).items
  data(await call('keyword_groups_save', { action: 'tag_add', name: 'leer' }))
  const change = { type: 'tag', tag: 'sommer' }
  data(await call('keywords_save', { action: 'bulk', keywordIds: [sample.keyword], change }))
  const counts = new Map((await tags()).map(({ name, count }) => [name, count]))
  assert.deepEqual([counts.get('leer'), counts.get('sommer')], [0, 1])
})

await test('a filter that cannot be read names the field to correct', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  await ready(t)
  const program = await server.connect('mcp')
  const list = (args: object) => server.call(program, 'keywords_list', args)
  // Figures of a town need the town, and a town needs its country and language.
  const town = { place: 1003854 }
  const required = (...names: string[]) =>
    names.map((name) => ({ path: `filter.${name}`, issue: 'required' }))
  for (const [args, fields] of [
    [{ view: 'spread', field: 'local' }, required('place')],
    [{ view: 'spread', field: 'local', search: 'laufschuhe' }, required('place')],
    [{ view: 'rows', sort: '-localVolume' }, required('place')],
    [{ view: 'rows', sort: 'localCpc' }, required('place')],
    [{ view: 'rows', filter: { localMin: 10 } }, required('place')],
    [{ view: 'rows', filter: town }, required('market', 'language')],
    [{ view: 'rows', filter: { ...town, market: 'DE' } }, required('language')],
    [
      { view: 'summary', filter: { volumeMin: 9, volumeMax: 1 } },
      [{ path: 'filter.volumeMax', issue: 'custom' }],
    ],
  ] as const) {
    const { status, body } = await list(args)
    assert.deepEqual([status, body.error, body.fields], [...invalid, fields], JSON.stringify(args))
  }
  const filter = { ...town, market: 'DE', language: 'de' }
  for (const args of [
    { view: 'spread', field: 'local', filter },
    { view: 'rows', sort: '-localVolume', filter },
  ])
    data(await list(args))
})

await test('own keywords and figures that cannot be stored name the entry', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  await ready(t)
  const program = await server.connect('api')
  const base = `/api/v1/sites/${t.fixture.a}/keywords`
  const measuredAt = new Date(Date.now() - 86_400_000).toISOString()
  const month = (month: string) => ({ month, volume: 10 })
  const trend = [month('2026-02-01'), month('2026-01-01')]
  const place = { market: 'DE', language: 'de' }
  const one = `${base}/${sample.keyword}/readings`
  const url = 'https://garten.example/rosen'
  const entries = [{ absolute: 1, organic: 2, url, title: null }]
  for (const [path, body, field] of [
    [
      base,
      { ...place, keywords: [{ phrase: 'tulpen', metrics: { measuredAt } }] },
      'keywords.0.metrics',
    ],
    [one, { metrics: { measuredAt } }, 'metrics'],
    [one, { metrics: { measuredAt, trend } }, 'metrics'],
    [one, { results: { measuredAt, depth: 10, entries } }, 'results'],
  ] as const) {
    const { status, body: answer } = await server.rest(program, 'POST', path, body)
    assert.deepEqual([status, answer.error], invalid, JSON.stringify(body))
    const issue = field === 'results' ? 'incomplete_positions' : 'custom'
    assert.deepEqual(answer.fields, [{ path: field, issue }])
  }
  // Two spellings of one keyword are one keyword, the first stays.
  const twice = [{ phrase: 'Rosen gießen' }, { phrase: 'rosen  gießen' }]
  const once = data<{ ids: string[]; added: number }>(
    await server.rest(program, 'POST', base, { ...place, keywords: twice }),
  )
  assert.deepEqual([once.ids.length, once.added], [1, 1])
  const metrics = { measuredAt, trend: trend.toReversed() }
  data(await server.rest(program, 'POST', one, { metrics }))

  // Two keywords may hold the largest volume, and a list adds them up.
  const volume = 10_000_000_000
  const keywords = ['wetter', 'youtube'].map((phrase) => ({ phrase, metrics: { measuredAt, volume } }))
  data(await server.rest(program, 'POST', base, { ...place, keywords }))
  const conditions = [{ field: 'volume', operator: 'gte', value: volume }]
  const rules = { match: 'all', conditions }
  const sum = data<{ count: number; volume: number }>(
    await server.rest(program, 'POST', base + '/lists/preview', { rules }),
  )
  assert.deepEqual([sum.count, sum.volume], [2, 2 * volume])
})

await test('questions link across both areas, within the same market, without buying', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, b, owner, reader, other } = t.fixture
  const rows = visibilityRows(t)
  const promptId = await rows.question(a, 'Was kosten Rosen?')
  const paused = await rows.question(a, 'Womit düngen?', false)
  const foreign = await rows.question(b, 'Was kosten Rosen?')
  const long = DocumentId.parse(randomUUID())
  const twin = DocumentId.parse(randomUUID())
  const body = { brand: 'GartenHaus', market: 'DE', language: 'de', tracked: true } as const
  await changeQuestions(t.app, owner, a, {
    action: 'add',
    questions: [
      { ...body, id: long, text: 'Wie ' + 'a'.repeat(177) },
      { ...body, id: twin, text: 'WAS KOSTEN ROSEN？', brand: 'Rosenhandel' },
    ],
  })
  const mcp = await server.connect('mcp')
  const api = await server.connect('api')
  const base = '/api/v1/sites/' + a
  const list = 'Fragen'
  const save = { action: 'from_questions', promptIds: [promptId, twin, long, paused, foreign], list }
  const batch = data(await server.call(mcp, 'keywords_save', save))
  assert.deepEqual(batch, {
    saved: 1,
    refused: [
      { promptId: twin, reason: 'duplicate' },
      { promptId: long, reason: 'too_long' },
      { promptId: paused, reason: 'not_watched' },
      { promptId: foreign, reason: 'missing' },
    ],
  })
  const single = { promptIds: [promptId], list }
  const both = await Promise.all([
    saveQuestions(t.app, owner, a, single),
    saveQuestions(t.app, owner, a, single),
  ])
  assert.ok(both.every((part) => part.saved === 1 && !part.refused.length))
  assert.deepEqual(data(await server.rest(api, 'POST', base + '/keywords/from-questions', single)), {
    saved: 1,
    refused: [],
  })
  const found = data<{ items: { id: string; phrase: string }[] }>(
    await server.call(mcp, 'keywords_list', { view: 'rows', filter: { question: true } }),
  )
  assert.deepEqual(
    found.items.map((row) => row.phrase),
    ['Was kosten Rosen'],
  )
  const id = KeywordId.parse(found.items[0]?.id)
  const details = await keyword(t.app, reader, a, id)
  assert.equal(details.entry.tracked, false)
  assert.equal(details.entry.metrics, null)
  assert.ok(details.question && [promptId, twin].includes(details.question.id))
  const linked = { id, lists: [list] }
  const measured = await readMeasuredQuestions(t.app, reader, a, { prompts: [promptId], track: true })
  assert.deepEqual(measured.rows[0]?.keyword, linked)
  const prompt = { view: 'prompt', promptId }
  assert.deepEqual(data(await server.call(mcp, 'ai_prompts_list', prompt)).keyword, linked)
  const get = { view: 'details', keywordId: id }
  assert.deepEqual(
    data(await server.rest(api, 'GET', base + '/keywords/' + id)).question,
    details.question,
  )
  assert.deepEqual(data(await server.rest(api, 'GET', base + '/ai/prompts/' + promptId)).keyword, linked)
  assert.deepEqual(data(await server.call(mcp, 'keywords_list', get)).question, details.question)
  const saveToAi = { action: 'from_keywords', keywordIds: [id], brand: body.brand }
  const known = data(await server.call(mcp, 'ai_visibility_save', saveToAi))
  assert.partialDeepStrictEqual(known, { done: [], watched: 3, schedules: [] })
  assert.equal((known.same as string[]).length, 1)
  for (const ids of [[], Array<string>(201).fill(id)]) {
    assert.deepEqual(
      refused(await server.call(mcp, 'keywords_save', { ...save, promptIds: ids })),
      invalid,
    )
    assert.deepEqual(
      refused(await server.call(mcp, 'ai_visibility_save', { ...saveToAi, keywordIds: ids })),
      invalid,
    )
  }
  const keywordsOnly = await server.connect('mcp', {
    rights: { sites: ['read'], keywords: ['read', 'write'] },
  })
  const aiOnly = await server.connect('mcp', {
    rights: { sites: ['read'], ai_visibility: ['read', 'write'] },
  })
  assert.equal(data(await server.call(keywordsOnly, 'keywords_list', get)).question, undefined)
  assert.equal(data(await server.call(aiOnly, 'ai_prompts_list', prompt)).keyword, undefined)
  assert.deepEqual(refused(await server.call(keywordsOnly, 'keywords_save', save)), [403, 'forbidden'])
  assert.deepEqual(refused(await server.call(aiOnly, 'ai_visibility_save', saveToAi)), [
    403,
    'forbidden',
  ])
  await assert.rejects(saveQuestions(t.app, reader, a, single), /forbidden/)
  await assert.rejects(saveQuestions(t.app, other, a, single), /not_found/)
  await assert.rejects(watchKeywords(t.app, reader, a, { keywordIds: [id] }), /forbidden/)
  assert.deepEqual((await watchKeywords(t.app, owner, b, { keywordIds: [id] })).refused, [
    { keywordId: id, reason: 'missing' },
  ])
  const add = async (market: 'DE' | 'AT', language: 'de' | 'en', phrases: string[]) =>
    (
      await importKeywords(t.app, owner, a, {
        market,
        language,
        engine: 'google',
        device: 'mobile',
        location: null,
        source: 'manual',
        list: null,
        tracked: false,
        maximumCents: 0,
        entries: phrases.map((phrase) => ({ phrase, topic: null })),
      })
    ).ids
  for (const wrong of [
    await add('AT', 'de', ['Was kosten Rosen']),
    await add('DE', 'en', ['Was kosten Rosen']),
  ]) {
    assert.equal((await keyword(t.app, reader, a, wrong[0]!)).question, undefined)
  }
  const [fresh, plain, old] = await add('DE', 'de', ['Lohnt sich Solar', 'Solaranlage', 'WOMIT DÜNGEN'])
  assert.ok(fresh && old && plain)
  const watch = { keywordIds: [fresh, plain, old], brand: body.brand }
  const result = data<{ done: string[] }>(
    await server.rest(api, 'POST', base + '/ai/prompts/from-keywords', watch),
  )
  assert.partialDeepStrictEqual(result, {
    watched: 5,
    refused: [{ keywordId: plain, reason: 'not_question' }],
    schedules: [],
  })
  assert.ok(result.done.includes(paused))
  const again = await watchKeywords(t.app, owner, a, watch)
  assert.deepEqual(again.done, [])
  assert.deepEqual(new Set(again.same), new Set(result.done))
  await changeQuestions(t.app, owner, a, { action: 'track', prompts: [promptId, twin], tracked: false })
  assert.equal((await keyword(t.app, reader, a, id)).question, undefined)
  await t.admin.query("UPDATE app.organization SET disabled_modules=ARRAY['keywords'] WHERE id=$1", [
    t.fixture.org,
  ])
  assert.equal(
    (await readMeasuredQuestions(t.app, reader, a, { prompts: [promptId], track: true })).rows[0]
      ?.keyword,
    undefined,
  )
  await assert.rejects(watchKeywords(t.app, owner, a, watch), /forbidden/)
  await t.admin.query("UPDATE app.organization SET disabled_modules=ARRAY['visibility'] WHERE id=$1", [
    t.fixture.org,
  ])
  assert.equal((await keyword(t.app, reader, a, fresh)).question, undefined)
  await assert.rejects(saveQuestions(t.app, owner, a, single), /forbidden/)
  assert.equal(
    (await t.admin.query('SELECT id FROM jobs.visibility_batch WHERE workspace_id=$1', [a])).rowCount,
    0,
  )
})
