import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Matrix, TopicRows } from '@crawlfoundry/contracts/agent/keywords'
import { importKeywords, keywordOverview, library } from '@crawlfoundry/core'
import { agentServer } from '../agent.ts'
import { setup, type TestSystem } from '../setup.ts'
import { town, towns } from './local-volume-fixture.ts'

const market = { market: 'DE', language: 'de', device: 'desktop', location: null } as const
const base = { ...market, engine: 'google', list: null, tracked: false, maximumCents: 0 } as const
const month = '2024-01-01'
const observedAt = Date.UTC(2024, 1, 1)

async function localRows(t: TestSystem, volume: number) {
  await towns(t)
  await t.admin.query(
    `INSERT INTO data.local_volume(workspace_id,market,language,place,key,outcome,volume,trend,
       series_key,phrase_key,measured_at,order_id)
     SELECT $1,'DE','de',$2,word,'value',90,$3::jsonb,
       data.volume_series(90,NULL,NULL,$3::jsonb),data.volume_phrase(word,'de'),$4,gen_random_uuid()
     FROM (VALUES ('rose'),('tulpe')) AS terms(word)`,
    [t.fixture.a, town, JSON.stringify([{ month, volume }]), observedAt],
  )
}

async function demand(local: boolean, volume: number) {
  await using t = await setup()
  const { a, owner } = t.fixture
  const metrics = {
    kind: 'metrics' as const,
    source: 'file' as const,
    observedAt,
    costCents: 0 as const,
    value: {
      volume: null,
      difficulty: null,
      competition: null,
      cpc: null,
      intent: null,
      trend: [{ month, volume }],
    },
  }
  const saved = await importKeywords(t.app, owner, a, {
    ...base,
    source: 'csv',
    entries: ['Rose', 'Tulpe'].map((phrase) => ({ phrase, topic: null, ...(!local && { metrics }) })),
  })
  assert.equal(saved.ids.length, 2)
  if (local) await localRows(t, volume)
  const filter = {
    page: 1,
    order: 'volume' as const,
    desc: true,
    ...(local && { market: market.market, language: market.language, place: town }),
  }
  const read = async (text?: string) => {
    const page = await library(t.app, owner, a, { ...filter, ...(text && { text }) })
    return local ? page.local?.demand : page.demand
  }
  assert.deepEqual(await read('Rose'), [{ month, volume, counted: 1 }], 'Der Einzelwert ist gültig')
  const message = 'Die Monatssumme zweier Keywords darf die Obergrenze eines Einzelwerts überschreiten'
  await assert.doesNotReject(async () => {
    assert.deepEqual(await read(), [{ month, volume: 2 * volume, counted: 2 }], message)
  }, message)
  if (!local) {
    const overview = await keywordOverview(t.app, owner, a, {})
    assert.deepEqual(overview.demand, [{ month, volume: 2 * volume, counted: 2 }])
  }
}

await test('Die Übersicht bleibt bei zwölf Milliarden Suchen lesbar', () => demand(false, 6_000_000_000))
await test('Die Übersicht addiert kleine Monatswerte', () => demand(false, 60))
await test('Die Ortsauswahl verträgt zwölf Milliarden Suchen', () => demand(true, 6_000_000_000))
await test('Die Ortsauswahl addiert kleine Monatswerte', () => demand(true, 60))

async function matrix(volume: number | null) {
  await using t = await setup()
  await using server = await agentServer(t)
  const program = await server.connect('mcp')
  const metrics =
    volume === null ? {} : { metrics: { measuredAt: new Date(observedAt).toISOString(), volume } }
  const saved = await server.call(program, 'keywords_save', {
    action: 'add',
    ...market,
    keywords: [{ phrase: 'Rose', topic: 'Beet', ...metrics }],
  })
  assert.equal(saved.status, 200, 'Das Keyword muss vor dem Matrixabruf gespeichert sein')
  const reply = await server.call(program, 'keywords_list', { view: 'matrix', axis: 'status' })
  assert.equal(reply.status, 200)
  const data = Matrix.parse(reply.body.data)
  const list = await server.call(program, 'keyword_groups_list', { view: 'topics' })
  assert.equal(list.status, 200)
  const { items } = TopicRows.parse(list.body.data)
  assert.equal(items.find((row) => row.topic === 'Beet')?.volume, volume)
  const topic = data.topics.find((row) => row.topic === 'Beet')
  const cell = topic?.cells.find((item) => item.column === 'backlog')
  assert.equal(topic?.cells.find((item) => item.column === 'published')?.volume, null)
  assert.deepEqual([data.total, topic?.total, cell?.count], [1, 1, 1])
  assert.deepEqual(
    [data.volume, topic?.volume, cell?.volume],
    [volume, volume, volume],
    'Gesamtwert, Thema und Status müssen eine gemessene Null von einem fehlenden Wert unterscheiden',
  )
}

await test('Die Matrix gibt eine gemessene Null als Zahl zurück', () => matrix(0))
await test('Die Matrix unterscheidet einen positiven Wert und fehlende Messungen', async () => {
  await matrix(25)
  await matrix(null)
})

async function addPhrase(phrase: string) {
  await using t = await setup()
  await using server = await agentServer(t)
  return await server.call(await server.connect('mcp'), 'keywords_save', {
    action: 'add',
    ...market,
    keywords: [{ phrase }],
  })
}

await test('Ein Programm darf keinen unsichtbaren Begriff speichern', async () => {
  const reply = await addPhrase('\u200b')
  assert.deepEqual(
    [reply.status, reply.body.error],
    [400, 'invalid_request'],
    'U+200B allein muss bereits beim Anlegen abgewiesen werden',
  )
})

await test('Ein sichtbarer Begriff lässt sich über ein Programm anlegen', async () => {
  const reply = await addPhrase('Rose')
  assert.equal(reply.status, 200, 'Ein sichtbarer Begriff darf angelegt werden')
  assert.partialDeepStrictEqual(reply.body.data, { added: 1 })
})
