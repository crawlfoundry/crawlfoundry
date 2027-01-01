import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addReading, exportService, exportSources, importKeywords } from '@crawlfoundry/core'
import { competitorAnalysisService, competitorPoolService } from '@crawlfoundry/core/competitors'
import { setup, type TestSystem } from '../setup.ts'
import { at, iso, keywords, today } from './rankings-fixture.ts'

const domain = 'rival.example'
const own = 'garten.example'
const observedAt = at(today - 1)
const period = { from: iso(today - 1), to: iso(today) }

async function measure(t: TestSystem, phrases: string[], hosts: string[], volume?: number) {
  const { owner, a } = t.fixture
  const entries = phrases.map((phrase) => ({ phrase, topic: 'Garten' }))
  const { ids } = await importKeywords(t.app, owner, a, keywords(entries))
  assert.equal(ids.length, entries.length)
  const manual = { source: 'manual', costCents: 0, observedAt } as const
  const results = hosts.map((host, i) => ({
    absolute: i + 1,
    organic: i + 1,
    url: 'https://' + host + '/rosen',
    title: null,
  }))
  for (const id of ids) {
    if (volume !== undefined)
      await addReading(t.app, owner, a, {
        id,
        reading: {
          ...manual,
          kind: 'metrics',
          value: { volume, difficulty: null, competition: null, cpc: null, intent: null, trend: [] },
        },
      })
    await addReading(t.app, owner, a, {
      id,
      reading: { ...manual, kind: 'serp', value: { depth: results.length, results } },
    })
  }
  await t.admin.query('SELECT data.rank_maintain()')
}

async function overlap(hosts: string[], shared: number) {
  await using t = await setup()
  await measure(t, ['rote Rosen', 'gelbe Rosen'], hosts)
  const { owner, a } = t.fixture
  const pool = await competitorPoolService(t.app).list(owner, a, { state: 'suggested' })
  const evidence = pool.items.find((row) => row.host === domain)?.evidence
  assert.ok(evidence, 'Der Vorschlag muss die beiden Treffer belegen')
  assert.deepEqual([evidence.keywords, evidence.shared], [2, shared])
  return evidence.overlap
}

await test('Ohne eigene Platzierung gibt es keine positive Überschneidung', async () => {
  const share = await overlap([domain], 0)
  assert.ok(share === null || share === 0, 'Ohne eigene Platzierung darf der Pool keine 100 % melden')
})

await test('Zwei gemeinsame Keywords ergeben volle Überschneidung', async () => {
  assert.equal(
    await overlap([domain, own], 2),
    10000,
    'Zwei von zwei gemeinsamen Keywords ergeben 100 %',
  )
})

await test('Ohne Lücke bleibt die Summe auch ohne Volumenmessung 0', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  await competitorPoolService(t.app).change(owner, a, { domain, state: 'confirmed' })
  await measure(t, ['rote Rosen'], [domain, own])
  const data = await competitorAnalysisService(t.app).analysis(owner, a, { period })
  assert.deepEqual(data.topics[0]?.top10, [1, 1])
  const { topics, lists, terms } = data
  assert.deepEqual([topics[0]?.gapVolume, lists[0]?.gapVolume, terms[0]?.gapVolume], [0, 0, 0])
})

async function gap(volume: number | null) {
  await using t = await setup()
  const { owner, a } = t.fixture
  await competitorPoolService(t.app).change(owner, a, { domain, state: 'confirmed' })
  await measure(t, ['rote Rosen'], [domain], volume ?? undefined)
  const service = competitorAnalysisService(t.app)
  const duel = await service.duel(owner, a, { period, a: own, b: domain })
  assert.deepEqual(
    duel.points.map((p) => [p.a, p.b, p.volume]),
    [[null, 1, volume]],
  )
  const { topics, lists, terms } = await service.analysis(owner, a, { period })
  assert.deepEqual(topics[0]?.top10, [0, 1])
  const files = exportService(t.app, exportSources(t.app))
  const file = await files.create(owner, a, {
    kind: 'competitors.topics',
    format: 'json',
    filter: { period, filter: {}, groupBy: 'topics' },
  })
  const chunks: Uint8Array[] = []
  for await (const chunk of (await files.open(owner, a, file.id)).body) chunks.push(chunk)
  const rows = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { gap_volume: number | null }[]
  assert.deepEqual(
    [
      duel.pages[0]?.volume,
      topics[0]?.gapVolume,
      lists[0]?.gapVolume,
      terms[0]?.gapVolume,
      rows[0]?.gap_volume,
    ],
    [volume, volume, volume, volume, volume],
    'Duellseite, Thema, Liste, Hauptbegriff und Export müssen fehlendes Suchvolumen von 0 unterscheiden',
  )
}

await test('Ohne Messung bleibt das Suchvolumen der Lücke unbekannt', () => gap(null))
await test('Gemessenes Suchvolumen null bleibt in allen Ausgaben erhalten', () => gap(0))
