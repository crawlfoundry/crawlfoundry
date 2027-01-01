import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DocumentId, type SaveDocument } from '@crawlfoundry/contracts/documents'
import {
  changeModule,
  getModules,
  readAnswerDetail,
  readAnswerExport,
  readCitationQuestions,
  readCitations,
  readMeasuredQuestions,
  readMeasuredSource,
  readMeasuredSources,
  readVisibilitySummary,
  saveOwnBrand,
  storeDocument,
  visibility,
} from '@crawlfoundry/core'
import { agentServer } from '../agent.ts'
import { setup } from '../setup.ts'
import { visibilityRows } from './visibility-rows.ts'

type Site = Awaited<ReturnType<typeof setup>>

async function save(t: Site, title: string, body: SaveDocument['body']) {
  const id = DocumentId.parse(randomUUID())
  const { owner, a } = t.fixture
  await storeDocument(t.app, owner, a, { id, title, version: null, maximumCents: 0, body })
  return id
}

async function shares(text: string) {
  await using t = await setup()
  const { owner, a } = t.fixture
  const rows = visibilityRows(t)
  await rows.competitor(a, 'nordrad.de', 'Nordrad')
  const prompt = await save(t, text, {
    kind: 'prompt',
    text,
    market: 'DE',
    language: 'de',
    brand: 'Main',
    tracked: true,
  })
  await saveOwnBrand(t.app, owner, a, {
    version: null,
    names: ['Main'],
    excludes: ['Frankfurt am Main'],
  })
  await save(t, 'ChatGPT', {
    kind: 'answer',
    prompt,
    model: 'ChatGPT',
    observedAt: Date.now() - 1000,
    response: 'Main und Nordrad liefern.',
    citations: [],
    sources: [],
    followUps: [],
  })
  await rows.count()
  const { total, share } = await readVisibilitySummary(t.app, owner, a, { period: { days: 30 } })
  assert.equal(total?.mentioned, 1)
  assert.equal(share.reason, null)
  assert.deepEqual(
    [share.brandQuestions, ...share.brands.map((brand) => brand.share)],
    [0, 50, 50],
    'Die Frage nennt nur einen Ort, beide Marken müssen je die Hälfte der Nennungen erhalten',
  )
}

await test('Ausgeschlossener Ortsname zählt nicht als Markenfrage', () =>
  shares('Wer liefert nach Frankfurt am Main?'))
await test('Eine Frage ohne Markenname zählt für beide Anbieter', () =>
  shares('Wer liefert nach Frankfurt?'))

async function postAnswer(text: string) {
  await using t = await setup()
  const { a } = t.fixture
  const promptId = await visibilityRows(t).question(a, 'Wer liefert Hochbeete?')
  await using server = await agentServer(t)
  const program = await server.connect('api')
  return await server.rest(program, 'POST', `/api/v1/sites/${a}/ai/answers`, {
    promptId,
    model: 'ChatGPT',
    text,
  })
}

await test('Ein unsichtbares Zeichen ist keine Antwort', async () => {
  const { status, body } = await postAnswer('\u200b')
  assert.deepEqual(
    [status, body.error],
    [400, 'invalid_request'],
    'Der Import muss eine Antwort ohne sichtbaren Inhalt ablehnen',
  )
  assert.deepEqual(body.fields, [{ path: 'text', issue: 'visible_text_required' }])
})

await test('Eine sichtbare Antwort lässt sich importieren', async () => {
  const { status, body } = await postAnswer('GartenHaus liefert.')
  assert.equal(status, 200)
  assert.partialDeepStrictEqual(body.data, { mentioned: true })
})

async function models(t: Site, count: number) {
  const rows = visibilityRows(t)
  const prompt = await rows.question(t.fixture.a, 'Wer liefert Hochbeete?')
  const observedAt = Date.now() - 1000
  for (let i = 1; i <= count; i++) {
    const model = 'Modell' + i
    await save(t, model, {
      kind: 'answer',
      prompt,
      model,
      observedAt,
      response: 'GartenHaus liefert.',
      citations: ['https://garten.example/a'],
      sources: [],
      followUps: [],
    })
  }
  await rows.count()
  return prompt
}

async function questions(count: number) {
  await using t = await setup()
  const { owner, a } = t.fixture
  const prompt = await models(t, count)
  await assert.doesNotReject(async () => {
    const list = await readMeasuredQuestions(t.app, owner, a, { size: 10 })
    assert.equal(list.assistants.length, count)
    assert.equal(list.rows[0]?.cells.length, count)
    const detail = await readMeasuredQuestions(t.app, owner, a, { prompts: [prompt], track: true })
    assert.equal(detail.track?.at(-1)?.answers.length, count)
  }, `Die einzige Frage muss mit allen ${count} importierten Modellen lesbar sein`)
}

async function sources(count: number) {
  await using t = await setup()
  const { owner, a } = t.fixture
  await models(t, count)
  await assert.doesNotReject(async () => {
    const list = await readMeasuredSources(t.app, owner, a, { size: 10 })
    assert.equal(list.assistants.length, count)
    assert.equal(list.rows[0]?.cited, count)
    const query = { view: 'pages', item: 'garten.example/a' } as const
    const detail = await readMeasuredSource(t.app, owner, a, query)
    assert.equal(detail.questions[0]?.answers.length, count)
    const period = { days: 30 }
    assert.equal((await readCitations(t.app, owner, a, { period })).sources.length, count)
    const links = await readCitationQuestions(t.app, owner, a, { period, ...query })
    assert.equal(links.questions[0]?.sources.length, count)
  }, `Die gemeinsame Quelle muss mit allen ${count} importierten Modellen lesbar sein`)
}

await test('Fragenliste mit 101 importierten Modellen', () => questions(101))
await test('Fragenliste mit 100 importierten Modellen', () => questions(100))
await test('Quellenliste mit 101 importierten Modellen', () => sources(101))
await test('Quellenliste mit 100 importierten Modellen', () => sources(100))

await test('Die Neuzählung erhält den Wortlaut und erkennt alte Kürzungen', async () => {
  await using t = await setup()
  const { owner, a, b } = t.fixture
  const rows = visibilityRows(t)
  const prompt = await rows.question(a, 'Wer liefert Hochbeete?')
  const at = Date.now() - 1000
  const run = await rows.run(a, 'settled', at)
  const response = 'Lieferung durch GartenHaus'
  const id = await rows.answer(a, prompt, 'chatgpt_app', at, { response }, run)
  await rows.ask(run, prompt, 'chatgpt_app', at, 'delivered', id)
  await t.admin.query('UPDATE data.visibility_run SET receipt=$3 WHERE workspace_id=$1 AND id=$2', [
    a,
    id,
    { shortened: ['response'] },
  ])
  const empty = await rows.answer(a, prompt, 'gemini', at, { response: '\u200b' })
  await rows.count()
  const detail = await readAnswerDetail(t.app, owner, a, id)
  assert.deepEqual([detail.record.body.response, detail.mentioned, detail.marks], [response, false, []])
  await assert.rejects(readAnswerDetail(t.app, owner, b, id), { code: 'not_found' })
  const list = await visibility(t.app, owner, a, { page: 1 })
  assert.equal(list.observationsTotal, 1)
  assert.deepEqual(
    list.observations.map((row) => row.mentioned),
    [false],
  )
  const file = await readAnswerExport(t.app, owner, a, { page: 1 })
  const exported = (answer: DocumentId) => file.rows.find((row) => row.id === answer)
  assert.partialDeepStrictEqual(exported(id), { response, mentioned: false })
  assert.partialDeepStrictEqual(exported(empty), { response: null, mentioned: null, brands: null })
})

await test('Ohne Wettbewerberzugriff verschwindet auch die Markierung der anderen Marke', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  const rows = visibilityRows(t)
  const prompt = await rows.question(a, 'Wer liefert Hochbeete?')
  await rows.competitor(a, 'nordrad.de', 'Nordrad')
  const id = await rows.answer(a, prompt, 'openai', Date.now() - 1000, {
    response: 'Nordrad und GartenHaus',
  })
  await rows.count()
  const marks = async () => (await readAnswerDetail(t.app, owner, a, id)).marks.map((mark) => mark.own)
  assert.deepEqual(await marks(), [false, true])
  const { organizationVersion } = await getModules(t.app, owner, a)
  await changeModule(t.app, owner, a, {
    feature: 'competition',
    level: 'organization',
    enabled: false,
    version: organizationVersion,
  })
  assert.deepEqual(await marks(), [true])
})
