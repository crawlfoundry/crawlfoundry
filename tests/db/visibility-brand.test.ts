// Spellings of the own brand and of competitors, topics and many questions at once.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { SaveDocument } from '@crawlfoundry/contracts/documents'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { promptLimit } from '@crawlfoundry/contracts/visibility'
import {
  changeQuestions,
  clearTopic,
  nameRival,
  readAnswerDetail,
  readBrandReport,
  readOwnBrand,
  readTopics,
  readVisibilitySummary,
  renameTopic,
  saveOwnBrand,
  storeDocument,
  trashService,
  visibility,
} from '@crawlfoundry/core'
import { setup } from '../setup.ts'
import { visibilityRows } from './visibility-rows.ts'

const period = { days: 30 }
const id = () => DocumentId.parse(randomUUID())
const question = (text: string, change = {}) => ({
  id: id(),
  text,
  brand: 'GartenHaus',
  market: 'DE' as const,
  language: 'de' as const,
  tracked: true,
  ...change,
})

await test('spellings count stored answers again and leave open work alone', async (suite) => {
  await using t = await setup()
  const { a, b, owner, reader, other } = t.fixture
  const rows = visibilityRows(t)
  const asked = await rows.question(a, 'Wer bietet Hochbeete an?')
  const time = Date.now() - 1000
  const short = await rows.answer(a, asked, 'openai', time, { response: 'Kauf bei GH Garten.' })
  await rows.answer(a, asked, 'gemini', time, { response: 'Ein GH Garten Verein pflanzt Beete.' })
  await rows.count()
  const mentioned = async () =>
    (await readVisibilitySummary(t.app, owner, a, { period })).total?.mentioned ?? null
  const revision = async () =>
    (await t.admin.query<{ revision: string }>('SELECT revision FROM app.workspace WHERE id=$1', [a]))
      .rows[0]?.revision
  assert.equal(await mentioned(), 0)

  await suite.test('the answers change, the revision of the website does not', async () => {
    const before = await revision()
    const empty = await readOwnBrand(t.app, reader, a)
    assert.deepEqual([empty.version, empty.names, empty.waiting], [null, [], 0])
    assert.deepEqual(empty.brands, [{ brand: 'GartenHaus', questions: 1, known: false }])
    const saved = await saveOwnBrand(t.app, owner, a, {
      version: null,
      names: ['Gartenhaus', 'GH Garten', 'gh garten'],
      excludes: ['GH Garten Verein'],
    })
    assert.deepEqual([saved.names, saved.version], [['Gartenhaus', 'GH Garten'], 1])
    assert.deepEqual([saved.brands[0]?.known, saved.waiting], [true, 2])
    // Until then the figures of before stay and say that they still change.
    const open = await readVisibilitySummary(t.app, owner, a, { period })
    assert.deepEqual([open.total?.mentioned, open.counting], [0, true])
    await rows.count()
    assert.equal(await mentioned(), 1)
    assert.deepEqual(await revision(), before)
    // The same question on the page and in the window of the answer.
    const page = await visibility(t.app, owner, a, { page: 1 })
    assert.equal(page.observations.filter((o) => o.mentioned).length, 1)
    assert.equal((await readAnswerDetail(t.app, owner, a, short)).mentioned, true)
  })

  await suite.test('another brand of the website stays exact', async () => {
    const [foreign] = [question('Was macht Grünwerk?', { brand: 'Grünwerk' })]
    await changeQuestions(t.app, owner, a, { action: 'add', questions: [foreign] })
    await rows.answer(a, foreign.id, 'openai', time, { response: 'GH Garten.' })
    await rows.count()
    const report = await readBrandReport(t.app, owner, a, { brand: 'Grünwerk' })
    assert.deepEqual([report.models[0]?.mentioned, report.models[0]?.answers], [0, 1])
  })

  await suite.test('an old version, a reader and a stranger change nothing', async () => {
    const change = { version: null, names: [], excludes: [] }
    await assert.rejects(saveOwnBrand(t.app, owner, a, change), { code: 'conflict' })
    await assert.rejects(saveOwnBrand(t.app, owner, a, { ...change, version: 7 }), { code: 'conflict' })
    await assert.rejects(saveOwnBrand(t.app, reader, a, { ...change, version: 1 }))
    await assert.rejects(readOwnBrand(t.app, other, a))
    assert.equal((await readOwnBrand(t.app, owner, b)).version, null)
    const kept = await saveOwnBrand(t.app, owner, a, { version: 1, names: ['GartenHaus'], excludes: [] })
    assert.equal(kept.version, 2)
    await rows.count()
    assert.equal(await mentioned(), 0)
  })

  await suite.test('a competitor is found under every name, in all its markets', async () => {
    const store = (market: 'DE' | 'AT') => {
      const body: SaveDocument['body'] = {
        kind: 'competitor',
        domain: 'verein.example',
        market,
        note: 'Notiz',
      }
      return storeDocument(t.app, owner, a, {
        ...{ id: id(), version: null, maximumCents: 0, title: market, body },
      })
    }
    const [first, second] = [await store('DE'), await store('AT')]
    const named = await nameRival(t.app, owner, a, {
      id: first.id,
      version: first.version,
      names: ['Grüner Verein', 'GH Garten Verein'],
    })
    assert.deepEqual(named.names, ['Grüner Verein', 'GH Garten Verein'])
    await rows.count()
    const { share } = await readVisibilitySummary(t.app, owner, a, { period })
    const rival = share.brands.find((row) => row.domain === 'verein.example')
    assert.deepEqual([rival?.brand, rival?.mentioned], ['Grüner Verein', 1])
    const stored = await t.admin.query(
      `SELECT body->'names' AS names,body->>'note' AS note FROM data.document WHERE id=$1`,
      [second.id],
    )
    assert.deepEqual(stored.rows, [{ names: ['GH Garten Verein'], note: 'Notiz' }])
    const again = { id: first.id, version: first.version, names: ['X'] }
    await assert.rejects(nameRival(t.app, owner, a, again), { code: 'conflict' })
    await assert.rejects(nameRival(t.app, owner, b, again), { code: 'not_found' })
  })
})

await test('many questions, their topics and the limit of watched ones', async (suite) => {
  await using t = await setup()
  const { a, b, org, owner, reader, other } = t.fixture
  const rows = visibilityRows(t)
  const change = (input: Parameters<typeof changeQuestions>[3], actor = owner, site = a) =>
    changeQuestions(t.app, actor, site, input)
  const topics = async () =>
    (await readTopics(t.app, owner, a, { period })).topics.map((row) => [row.topic, row.questions])

  const beds = question('Wer bietet Hochbeete an?', { topic: 'Beete' })
  const pots = question('Wo gibt es Pflanzkübel?', { topic: 'Töpfe' })
  const loose = question('Wie baue ich ein Beet?', { tracked: false, topic: 'beete' })
  await suite.test('what cannot be stored is named, the rest is stored', async () => {
    const twin = { ...beds, id: id(), text: 'wer bietet hochbeete an? ' }
    const added = await change({ action: 'add', questions: [beds, pots, loose, twin] })
    assert.deepEqual(added.done, [beds.id, pots.id, loose.id])
    assert.deepEqual(added.refused, [{ id: twin.id, reason: 'duplicate', twin: beds.id }])
    assert.deepEqual([added.watched, added.limit], [2, promptLimit])
    assert.deepEqual((await change({ action: 'add', questions: [beds] })).same, [beds.id])
    const listed = await visibility(t.app, owner, a, { page: 1, topic: 'BEETE' })
    assert.deepEqual(new Set(listed.questions.map((q) => q.topic)), new Set(['Beete']))
    assert.equal(listed.total, 2)
  })

  await suite.test('watching tells what was new and what was not there', async () => {
    const gone = id()
    const found = await change({
      action: 'track',
      prompts: [beds.id, loose.id, gone],
      tracked: true,
    })
    assert.deepEqual([found.done, found.same], [[loose.id], [beds.id]])
    assert.deepEqual(found.refused, [{ id: gone, reason: 'missing' }])
    assert.equal(found.watched, 3)
  })

  await suite.test('topics are renamed, joined and removed from the questions', async () => {
    assert.deepEqual(await topics(), [
      ['Beete', 2],
      ['Töpfe', 1],
    ])
    const revision = async () =>
      (await t.admin.query<{ revision: string }>('SELECT revision FROM app.workspace WHERE id=$1', [a]))
        .rows[0]?.revision
    const before = await revision()
    const renamed = await renameTopic(t.app, owner, a, { from: 'beete', to: 'Hochbeete' })
    assert.deepEqual([renamed.questions, renamed.merged], [2, false])
    const joined = await renameTopic(t.app, owner, a, { from: 'Töpfe', to: 'HOCHBEETE' })
    assert.deepEqual([joined.questions, joined.merged], [1, true])
    assert.deepEqual(await topics(), [['Hochbeete', 3]])
    assert.deepEqual(await revision(), before)
    await assert.rejects(renameTopic(t.app, owner, a, { from: 'Töpfe', to: 'X' }), { code: 'not_found' })
    await assert.rejects(renameTopic(t.app, reader, a, { from: 'Hochbeete', to: 'X' }))
    await assert.rejects(clearTopic(t.app, other, a, { topic: 'Hochbeete' }))
    await assert.rejects(clearTopic(t.app, owner, b, { topic: 'Hochbeete' }), { code: 'not_found' })
    assert.equal((await clearTopic(t.app, owner, a, { topic: 'hochbeete' })).questions, 3)
    assert.deepEqual(await topics(), [[null, 3]])
    // An answer has no topic, and neither has a question of another website.
    const answer = await rows.answer(a, beds.id, 'openai', Date.now() - 1000, { response: 'Ja.' })
    assert.deepEqual((await change({ action: 'topic', prompts: [answer], topic: 'X' })).refused, [
      { id: answer, reason: 'missing' },
    ])
    const abroad = await change({ action: 'topic', prompts: [beds.id], topic: 'X' }, owner, b)
    assert.equal(abroad.refused.length, 1)
  })

  await suite.test('only a manager deletes, and the answers go along', async () => {
    const prompts = [beds.id, pots.id]
    const batch = { action: 'delete' as const, prompts, confirmed: true as const }
    await assert.rejects(change(batch, reader))
    await assert.rejects(change(batch, other))
    const found = await change(batch)
    assert.deepEqual([new Set(found.done), found.refused], [new Set(prompts), []])
    assert.equal(found.watched, 1)
    // Taken back with its answer for the steps below.
    const bin = trashService(t.app)
    const { items } = await bin.list(owner, a, { kinds: ['ai_visibility.question'] })
    assert.equal(items.length, 2)
    await bin.restore(owner, a, { ids: [items.find((entry) => entry.item === beds.id)!.id] })
  })

  await suite.test('the limit refuses the questions beyond it and stores the others', async () => {
    const many = Array.from({ length: promptLimit }, (_, i) => question('Frage ' + i + '?'))
    const found = await change({ action: 'add', questions: many })
    assert.deepEqual([found.done.length, found.refused.length], [promptLimit - 2, 2])
    assert.deepEqual(new Set(found.refused.map((row) => row.reason)), new Set(['limit']))
    assert.equal(found.watched, promptLimit)
  })

  await suite.test('the question of an earlier check moves into the tracking', async () => {
    await change({ action: 'track', prompts: [beds.id], tracked: false })
    const check = async (domain: string | null, asked: object) => {
      const { rows: stored } = await t.admin.query<{ number: number }>(
        `INSERT INTO data.domain_check(organization_id,number,actor,kind,domain,market_key,scope,state,simulated,created_at,finished_at)
         SELECT $1,coalesce(max(number),0)+1,$2,'prompt',$3,'AT|de',$4,'complete',true,$5::bigint,$5::bigint FROM data.domain_check
         WHERE organization_id=$1 RETURNING number`,
        [org, owner.subject, domain, { modules: [], ...asked }, Date.now()],
      )
      return stored[0]!.number
    }
    const number = await check('garten.example', { question: 'Welche Erde passt?', brand: 'GartenHaus' })
    const adopted = { action: 'adopt', check: number, id: id(), tracked: true, topic: 'Erde' } as const
    assert.deepEqual((await change(adopted)).done, [adopted.id])
    const stored = await visibility(t.app, owner, a, { page: 1, prompt: adopted.id })
    assert.partialDeepStrictEqual(stored.questions[0], {
      topic: 'Erde',
      body: {
        text: 'Welche Erde passt?',
        brand: 'GartenHaus',
        market: 'AT',
        language: 'de',
        tracked: true,
      },
    })
    const nameless = await check(null, { question: 'Und welche Saat?' })
    const next = { ...adopted, check: nameless, id: id(), tracked: false }
    await assert.rejects(change(next), { code: 'invalid_request' })
    assert.deepEqual((await change({ ...next, brand: 'GartenHaus' })).done, [next.id])
    await assert.rejects(change({ ...adopted, id: id() }, owner, b), { code: 'conflict' })
    await assert.rejects(change({ ...adopted, id: id(), check: 9999 }), { code: 'not_found' })
  })
})
