// Topics of AI questions: how much each one counts, how often people search for it, where work pays
// off, and taking a change back.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  changeQuestions,
  clearTopic,
  importKeywords,
  markTopics,
  moveTopics,
  readTopics,
  readVoiceCourse,
  renameTopic,
  undoTopics,
} from '@crawlfoundry/core'
import { keywordOrders } from '@crawlfoundry/database'
import { agentServer } from '../agent.ts'
import { setup, type TestSystem } from '../setup.ts'
import { boughtKeyword } from './bought-fixture.ts'
import { visibilityRows } from './visibility-rows.ts'

const day = 86_400_000
const period = { days: 30 }
const both = { response: 'GartenHaus und Grünwerk.' }
const own = { response: 'Nur GartenHaus.' }
const rival = { response: 'Nur Grünwerk.' }

type Word = {
  phrase: string
  topic: string | null
  volume?: number
  device?: 'desktop' | 'mobile'
  market?: 'DE' | 'AT'
}
async function keywords(t: TestSystem, site: WorkspaceId, words: Word[]) {
  for (const { phrase, topic, volume, device = 'desktop', market = 'DE' } of words) {
    const { ids } = await importKeywords(t.app, t.fixture.owner, site, {
      ...{ entries: [{ phrase, topic }], tracked: false, maximumCents: 0, source: 'manual' },
      ...{ list: null, market, language: 'de', engine: 'google', device, location: null },
    })
    if (volume === undefined) continue
    const value = {
      ...{ volume, difficulty: null, competition: null, cpc: null, intent: null, trend: [] },
    }
    await t.admin.query(
      `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,value)
       VALUES($1,$2,'metrics',$3,'manual',$4)`,
      [site, ids[0], Date.now() - day, value],
    )
  }
}

async function world() {
  const t = await setup()
  const { a, owner } = t.fixture
  const rows = visibilityRows(t)
  await rows.competitor(a, 'gruenwerk.example', 'Grünwerk')
  const beds = await rows.question(a, 'Wer bietet Hochbeete an?')
  const kits = await rows.question(a, 'Welcher Bausatz taugt etwas?')
  const pots = await rows.question(a, 'Wo gibt es Pflanzkübel?')
  const loose = await rows.question(a, 'Was kostet ein Gärtner?')
  const unwatched = await rows.question(a, 'Wie tief ist ein Beet?', false)
  const assign = (prompts: (typeof beds)[], topic: string | null) =>
    changeQuestions(t.app, owner, a, { action: 'topic', prompts, topic })
  await assign([beds, kits, unwatched], 'Beete')
  await assign([pots], 'Töpfe')
  return { t, rows, assign, ids: { beds, kits, pots, loose, unwatched } }
}

await test('weight and searches of a topic stay two figures and name where work pays off', async (suite) => {
  const { rows, ids, ...open } = await world()
  await using t = open.t
  const { a, b, owner, reader, other } = t.fixture
  const now = Date.now()
  // Beds: eight answers, the brand in two. Pots: two answers, both name it.
  for (const [n, text] of [own, both, rival, rival].entries()) {
    await rows.answer(a, ids.beds, 'openai', now - (n + 2) * day, text)
    await rows.answer(a, ids.kits, 'openai', now - (n + 2) * day, rival)
  }
  await rows.answer(a, ids.pots, 'openai', now - 2 * day, own)
  await rows.answer(a, ids.pots, 'openai', now - 3 * day, own)
  await rows.count()
  const read = (actor = owner, site = a) => readTopics(t.app, actor, site, { period, interval: 'month' })
  const of = async (topic: string | null) =>
    (await read()).topics.find((row) => row.topic === topic) ?? assert.fail()

  await suite.test('unknown searches are null, never zero', async () => {
    const found = await read()
    assert.equal(found.demand, 'open')
    // Without a competitor of the unnamed answers nothing changes: 4 own of 11 mentions.
    assert.equal(found.share, 36)
    assert.deepEqual(
      found.topics.map((row) => [row.topic, row.questions, row.answers, row.weight, row.share]),
      [
        ['Beete', 2, 8, 80, 22],
        ['Töpfe', 1, 2, 20, 100],
        [null, 1, 0, null, null],
      ],
    )
    assert.deepEqual((await of('Beete')).demand, { searches: null, keywords: 0, measured: 0 })
    assert.deepEqual((await of('Beete')).stakes, ['answers'])
    assert.deepEqual((await of('Töpfe')).stakes, [])
    // Every stored question counts for a change of the topic, also those nobody watches.
    assert.deepEqual(found.names, [
      { topic: 'Beete', questions: 3, important: false },
      { topic: 'Töpfe', questions: 1, important: false },
    ])
  })

  await suite.test('searches come from the keywords with the same topic, each word once', async () => {
    await keywords(t, a, [
      { phrase: 'hochbeet', topic: 'beete', volume: 900 },
      { phrase: 'hochbeet', topic: 'beete', volume: 900, device: 'mobile' },
      { phrase: 'hochbeet bausatz', topic: 'Beete' },
      // Asked in Germany only.
      { phrase: 'hochbeet', topic: 'Beete', volume: 5000, market: 'AT' },
      { phrase: 'pflanzkübel', topic: 'Kübel', volume: 7000 },
      // Worded like a question without a topic.
      { phrase: 'was kostet ein gärtner', topic: null, volume: 40 },
      { phrase: 'blumentopf', topic: 'Töpfe', volume: 0 },
    ])
    assert.deepEqual((await of('Beete')).demand, { searches: 900, keywords: 2, measured: 1 })
    assert.deepEqual((await of('Töpfe')).demand, { searches: 0, keywords: 1, measured: 1 })
    assert.deepEqual((await of(null)).demand, { searches: 40, keywords: 1, measured: 1 })
    const beds = await of('Beete')
    assert.deepEqual([beds.weight, beds.stakes], [80, ['answers', 'searches']])
    // Nothing was ordered for it.
    const orders = await t.admin.query('SELECT FROM jobs.keyword_order')
    assert.equal(orders.rowCount, 0)
  })

  await suite.test('the course and the change of a topic equal its view of its own', async () => {
    for (let n = 0; n < 2; n++)
      for (const prompt of [ids.beds, ids.kits])
        await rows.answer(a, prompt, 'openai', now - (32 + n) * day, both)
    await rows.count()
    const beds = await of('Beete')
    const course = await readVoiceCourse(t.app, owner, a, { period, interval: 'month', topic: 'Beete' })
    assert.deepEqual(
      beds.points.map((point) => [point.from, point.answers, point.share]),
      course.points.map((point) => [point.from, point.answers, point.brands[0]?.share]),
    )
    assert.equal(beds.change, course.share.change)
    // Before every answer named both: 50 percent. Now 1/2 of the first and none of the second question.
    assert.deepEqual(course.moves, [
      { domain: 'garten.example', points: -28 },
      { domain: 'gruenwerk.example', points: 28 },
    ])
    assert.equal((await of('Töpfe')).change, null)
  })

  await suite.test('without the keyword database its figures are closed, the rest stays', async () => {
    await t.admin.query("UPDATE app.organization SET disabled_modules='{keywords}'")
    const found = await read()
    assert.equal(found.demand, 'closed')
    assert.deepEqual(found.topics[0]?.demand, { searches: null, keywords: 0, measured: 0 })
    assert.deepEqual([found.topics[0]?.weight, found.topics[0]?.stakes], [80, ['answers']])
    await t.admin.query("UPDATE app.organization SET disabled_modules='{}'")
    assert.equal((await read(reader)).topics.length, 3)
    await assert.rejects(read(other))
    assert.deepEqual((await read(owner, b)).topics, [])
  })

  await suite.test('a program needs the right for keywords to see their searches', async () => {
    await using server = await agentServer(t)
    const get = async (rights: Parameters<typeof server.connect>[1], at = server) => {
      const program = await at.connect('api', rights)
      const { status, body, text } = await at.rest(
        program,
        'GET',
        `/api/v1/sites/${a}/ai/topics?period=1m&interval=month`,
      )
      assert.equal(status, 200, text)
      return body as {
        missing: { fields: string[]; reason: string; next?: string }[]
        data: { items: Record<string, unknown>[] }
      }
    }
    const narrow = await get({ rights: { sites: ['read'], ai_visibility: ['read'] } })
    assert.deepEqual(narrow.missing, [{ fields: ['items.searchesPerMonth'], reason: 'no_right' }])
    const [first] = narrow.data.items
    assert.deepEqual(
      [first?.topic, first?.weightPercent, first?.searchesPerMonth, first?.worthWorkFor],
      ['Beete', 80, null, ['answers']],
    )
    assert.ok(Array.isArray(first?.points))
    const wide = await get({
      rights: { sites: ['read'], ai_visibility: ['read'], keywords: ['read'] },
    })
    assert.deepEqual(wide.missing, [])
    assert.deepEqual(
      wide.data.items.map((row) => [row.searchesPerMonth, row.keywords, row.keywordsWithVolume]),
      [
        [900, 2, 1],
        [0, 1, 1],
        [40, 1, 1],
      ],
    )
    // A bought volume without an agreement stays in the app, and the answer says so.
    const account = await boughtKeyword(t, a, 'https://garten.example/rosen')
    await t.admin.query("UPDATE data.keyword SET topic='Beete' WHERE normalized='rosen'")
    const db = keywordOrders.withProfile(t.app, account, 'selfhost')
    const [bought] = (await readTopics(db, owner, a, { period })).topics
    assert.deepEqual(bought?.demand, { searches: 1300, keywords: 3, measured: 2 })
    await using holder = await agentServer(t, { db })
    const shared = await get(
      { rights: { sites: ['read'], ai_visibility: ['read'], keywords: ['read'] } },
      holder,
    )
    const [gap, ...more] = shared.missing
    assert.deepEqual([gap?.fields, gap?.reason, more], [['items.searchesPerMonth'], 'not_shared', []])
    assert.match(gap?.next ?? '', /settings, Operator, Providers/)
    assert.equal(shared.data.items[0]?.searchesPerMonth, 900)
  })
})

await test('a change of topics can be taken back without undoing what others decided', async (suite) => {
  const { assign, ids, ...open } = await world()
  await using t = open.t
  const { a, b, owner, reader } = t.fixture
  const names = async () =>
    (await readTopics(t.app, owner, a, { period })).names.map((row) => [row.topic, row.questions])

  await suite.test('joined topics part again, only a question moved since then stays', async () => {
    const { merged, questions, undo } = await renameTopic(t.app, owner, a, {
      from: 'beete',
      to: 'töpfe',
    })
    assert.deepEqual([merged, questions], [true, 3])
    assert.deepEqual(await names(), [['Töpfe', 4]])
    assert.ok(undo)
    await assign([ids.kits], 'Bausätze')
    await assert.rejects(undoTopics(t.app, reader, a, undo))
    assert.equal((await undoTopics(t.app, owner, b, undo)).questions, 0)
    assert.equal((await undoTopics(t.app, owner, a, undo)).questions, 2)
    assert.deepEqual(await names(), [
      ['Bausätze', 1],
      ['Beete', 2],
      ['Töpfe', 1],
    ])
    // A second time there is nothing left to take back.
    assert.equal((await undoTopics(t.app, owner, a, undo)).questions, 0)
  })

  await suite.test('several topics become one, or lose their questions, in one step', async () => {
    const before = await names()
    const joined = await moveTopics(t.app, owner, a, {
      topics: ['beete', 'Bausätze', 'Fort'],
      to: 'Töpfe',
    })
    assert.deepEqual([joined.merged, joined.questions], [true, 3])
    assert.deepEqual(await names(), [['Töpfe', 4]])
    assert.ok(joined.undo)
    await undoTopics(t.app, owner, a, joined.undo)
    assert.deepEqual(await names(), before)
    // The kept topic itself does not move.
    const kept = await moveTopics(t.app, owner, a, { topics: ['Beete', 'Töpfe'], to: 'Beete' })
    assert.deepEqual([kept.questions, kept.undo?.back.map((row) => row.topic)], [1, ['Töpfe']])
    const off = await moveTopics(t.app, owner, a, { topics: ['Beete', 'Bausätze'], to: null })
    assert.deepEqual([off.questions, off.merged, await names()], [4, false, []])
    assert.ok(off.undo && kept.undo)
    await undoTopics(t.app, owner, a, off.undo)
    await undoTopics(t.app, owner, a, kept.undo)
    assert.deepEqual(await names(), before)
    // Only another spelling of the same name.
    const spelled = await moveTopics(t.app, owner, a, { topics: ['Töpfe'], to: 'TÖPFE' })
    assert.deepEqual([spelled.merged, (await names()).at(-1)], [false, ['TÖPFE', 1]])
    assert.ok(spelled.undo)
    await undoTopics(t.app, owner, a, spelled.undo)
    assert.deepEqual(await names(), before)
    await assert.rejects(moveTopics(t.app, reader, a, { topics: ['Beete'], to: 'Töpfe' }))
    await assert.rejects(moveTopics(t.app, owner, b, { topics: ['Beete'], to: 'Töpfe' }))
  })

  await suite.test('a removed topic and assigned questions come back', async () => {
    const cleared = await clearTopic(t.app, owner, a, { topic: 'BEETE' })
    assert.equal(cleared.questions, 2)
    assert.ok(cleared.undo)
    await undoTopics(t.app, owner, a, cleared.undo)
    const before = await names()
    const { undo } = await assign([ids.beds, ids.pots, ids.loose], 'Alles')
    assert.ok(undo)
    assert.equal((await undoTopics(t.app, owner, a, undo)).questions, 3)
    assert.deepEqual(await names(), before)
    // Nothing moved, so there is nothing to take back.
    assert.equal((await assign([ids.pots], 'töpfe')).undo, undefined)
  })
})

await test('a mark sorts and filters topics and never changes a figure', async (suite) => {
  const { rows, assign, ids, ...open } = await world()
  await using t = open.t
  const { a, b, owner, reader, other } = t.fixture
  const now = Date.now()
  for (const [prompt, text] of [
    [ids.beds, rival],
    [ids.kits, both],
    [ids.pots, own],
  ] as const)
    await rows.answer(a, prompt, 'openai', now - 2 * day, text)
  await rows.count()
  const read = () => readTopics(t.app, owner, a, { period })
  const marked = async () => (await read()).names.flatMap((row) => (row.important ? [row.topic] : []))
  const mark = (topics: string[], important = true, actor = owner, site = a) =>
    markTopics(t.app, actor, site, { topics, important })

  await suite.test('it changes nothing but itself, and only for this website', async () => {
    const before = await read()
    assert.deepEqual(await marked(), [])
    const first = await mark(['beete', 'Fort'])
    assert.deepEqual([first.changed, first.missing], [['Beete'], ['Fort']])
    const after = await read()
    assert.deepEqual(
      after.topics.map((row) => [row.topic, row.important]),
      [
        ['Beete', true],
        ['Töpfe', false],
        [null, false],
      ],
    )
    const plain = <T extends { important: boolean }>(list: T[]) =>
      list.map((row) => ({ ...row, important: false }))
    assert.deepEqual({ ...after, topics: plain(after.topics), names: plain(after.names) }, before)
    // Nothing left to change, so nothing to take back.
    assert.deepEqual((await mark(['BEETE'])).changed, [])
    for (const [actor, site] of [
      [reader, a],
      [other, a],
      [owner, b],
    ] as const) {
      await assert.rejects(mark(['Beete'], false, actor, site))
      await assert.rejects(mark(['Töpfe'], true, actor, site))
    }
    await assert.rejects(mark(['Fort']))
    assert.deepEqual(await marked(), ['Beete'])
    assert.deepEqual((await mark(['Beete', 'Töpfe'], false)).changed, ['Beete'])
    assert.deepEqual(await marked(), [])
    await mark(['Beete'])
  })

  await suite.test('it moves along with a new name and comes back with the old one', async () => {
    const renamed = await renameTopic(t.app, owner, a, { from: 'Beete', to: 'Kräuter' })
    assert.deepEqual(await marked(), ['Kräuter'])
    assert.ok(renamed.undo)
    await undoTopics(t.app, owner, a, renamed.undo)
    assert.deepEqual(await marked(), ['Beete'])
    // The name nobody uses any more kept no mark for the next topic.
    const next = await renameTopic(t.app, owner, a, { from: 'Töpfe', to: 'Kräuter' })
    assert.deepEqual(await marked(), ['Beete'])
    assert.ok(next.undo)
    await undoTopics(t.app, owner, a, next.undo)
    await renameTopic(t.app, owner, a, { from: 'Beete', to: 'BEETE' })
    assert.deepEqual(await marked(), ['BEETE'])
    await renameTopic(t.app, owner, a, { from: 'BEETE', to: 'Beete' })
  })

  await suite.test('joined topics are important if one of them was, in either direction', async () => {
    for (const to of ['Töpfe', 'Beete', 'Garten']) {
      const { undo } = await moveTopics(t.app, owner, a, { topics: ['Beete', 'Töpfe'], to })
      assert.deepEqual(await marked(), [to])
      assert.ok(undo)
      await assert.rejects(undoTopics(t.app, reader, a, undo))
      await undoTopics(t.app, owner, a, undo)
      assert.deepEqual(await marked(), ['Beete'])
    }
    await mark(['Beete'], false)
    const { undo } = await moveTopics(t.app, owner, a, { topics: ['Beete', 'Töpfe'], to: 'Beete' })
    assert.deepEqual(await marked(), [])
    assert.ok(undo)
    await undoTopics(t.app, owner, a, undo)
    await mark(['Beete'])
  })

  await suite.test('a removed topic takes its mark along, assigning questions leaves it', async () => {
    const { undo } = await clearTopic(t.app, owner, a, { topic: 'Beete' })
    await assign([ids.beds], 'Beete')
    assert.deepEqual(await marked(), [])
    await assign([ids.beds], null)
    assert.ok(undo)
    await undoTopics(t.app, owner, a, undo)
    assert.deepEqual(await marked(), ['Beete'])
    const moved = await assign([ids.beds, ids.kits, ids.unwatched], 'Töpfe')
    assert.deepEqual(await marked(), [])
    assert.ok(moved.undo)
    await undoTopics(t.app, owner, a, moved.undo)
    assert.deepEqual(await marked(), ['Beete'])
  })

  await suite.test('a program filters by it and needs the right to write to change it', async () => {
    await using server = await agentServer(t)
    const path = `/api/v1/sites/${a}/ai/topics`
    const program = (...more: 'write'[]) =>
      server.connect('api', { rights: { sites: ['read'], ai_visibility: ['read', ...more] } })
    const topicsOf = async (query: string) => {
      const { status, body, text } = await server.rest(await program(), 'GET', path + query)
      assert.equal(status, 200, text)
      const { data } = body as { data: { items: { topic: string | null; important: boolean }[] } }
      return data.items.map((row) => [row.topic, row.important])
    }
    assert.deepEqual(await topicsOf('?important=true'), [['Beete', true]])
    assert.deepEqual(await topicsOf('?important=false'), [
      ['Töpfe', false],
      [null, false],
    ])
    const change = { topics: ['töpfe', 'Beete', 'Fort'], important: true }
    assert.equal((await server.rest(await program(), 'PATCH', path, change)).status, 403)
    const { status, body, text } = await server.rest(await program('write'), 'PATCH', path, change)
    assert.equal(status, 200, text)
    assert.deepEqual((body as { data: unknown }).data, {
      ...{ important: true, changed: ['Töpfe'], missing: ['Fort'] },
    })
    assert.deepEqual(await marked(), ['Beete', 'Töpfe'])
  })
})
