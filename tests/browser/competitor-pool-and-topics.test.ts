import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import {
  CompetitorAnalysis,
  CompetitorPool,
  PoolResult,
  type PoolState,
} from '@crawlfoundry/contracts/competitors'
import { MutationResult } from '@crawlfoundry/contracts/keywords'
import { at, iso, keywords, today } from '../db/rankings-fixture.ts'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'

const domain = 'rival.example'
const start = () => product(undefined, undefined, undefined, { open: false })
type Product = Awaited<ReturnType<typeof start>>

async function prepare({ site }: Product, confirmed = domain) {
  const owner = await featureClient(site, 'owner')
  const put = async (host: string, state: PoolState, label: string | null) => {
    const body = { domain: host, state, label }
    const saved = await ok(await owner.call('competitors/pool', body, site.fixture.a, {}, 'PUT'))
    assert.equal(PoolResult.parse(saved).entry?.label, label)
  }
  const list = async (state: PoolState, page = 1) =>
    CompetitorPool.parse(await ok(await owner.call('competitors/pool/list', { state, page })))
  await put(confirmed, 'confirmed', null)
  return { owner, put, list }
}

async function openPool({ site, page }: Product) {
  await page.goto(site.origin + '/#/domains?site=' + site.fixture.a)
  await page.getByRole('button', { name: 'Wettbewerber 1/10' }).click()
  const frame = page.getByRole('dialog', { name: 'Wettbewerber', exact: true })
  await frame.getByRole('list', { name: 'Dabei' }).locator('.cp-host').first().waitFor()
  return frame
}

async function undoHidden(label: string | null) {
  await using p = await start()
  const { put, list } = await prepare(p, 'west.example')
  await put(domain, 'hidden', label)
  const frame = await openPool(p)
  const field = frame.getByRole('textbox', { name: 'Domain des Wettbewerbers' })
  await field.fill(domain)
  await frame.getByText('War ausgeblendet.').waitFor()
  await field.press('Enter')
  const undo = frame.getByRole('button', { name: 'Rückgängig' })
  await undo.waitFor()
  assert.equal((await list('confirmed')).items.find((row) => row.host === domain)?.label, label)
  await undo.click()
  await undo.waitFor({ state: 'detached' })
  const saved = (await list('hidden')).items.find((row) => row.host === domain)
  assert.ok(saved, 'Rückgängig muss die Domain wieder ausblenden')
  assert.equal(saved.label, label, 'Rückgängig nach der Eingabe muss den gespeicherten Namen bewahren')
}

await test('Rückgängig behält den Namen der ausgeblendeten Domain', () => undoHidden('Nord'))
await test('Rückgängig erhält auch einen leeren Namen', () => undoHidden(null))

async function takeSuggestion(page: number) {
  await using p = await start()
  const { put, list } = await prepare(p)
  for (let i = 0; i < 11; i++) await put('rose' + i + '.example', 'suggested', null)
  const target = (await list('suggested', page)).items[0]?.host
  assert.ok(target)
  const frame = await openPool(p)
  await frame.getByRole('list', { name: 'Vorschläge' }).locator('.cp-host').nth(9).waitFor()
  const field = frame.getByRole('textbox', { name: 'Domain des Wettbewerbers' })
  await field.fill(target)
  await field.press('Enter')
  await frame.locator('.win-say').filter({ hasText: target }).waitFor()
  assert.ok(
    (await list('confirmed')).items.some((row) => row.host === target),
    'Die Eingabe muss einen unveränderten Vorschlag auch ab Seite zwei ohne Versionskonflikt aufnehmen',
  )
}

await test('Eingabe eines Vorschlags von Seite zwei', () => takeSuggestion(2))
await test('Eingabe eines Vorschlags von der ersten Seite', () => takeSuggestion(1))

async function readings(p: Product, phrases: string[], volume?: number) {
  const { owner } = await prepare(p)
  const entries = phrases.map((phrase) => ({ phrase, topic: 'Garten' }))
  const imported = await ok(await owner.call('keywords/import', keywords(entries)))
  const { ids } = MutationResult.parse(imported)
  const manual = { source: 'manual', costCents: 0, observedAt: at(today - 1) }
  const hosts = volume === undefined ? [domain, 'garten.example'] : [domain]
  const results = hosts.map((host, i) => ({
    absolute: i + 1,
    organic: i + 1,
    url: 'https://' + host + '/rosen',
    title: null,
  }))
  for (const id of ids) {
    if (volume !== undefined) {
      const value = { volume, difficulty: null, competition: null, cpc: null, intent: null, trend: [] }
      await ok(
        await owner.call('keywords/readings', { id, reading: { ...manual, kind: 'metrics', value } }),
      )
    }
    const reading = { ...manual, kind: 'serp', value: { depth: results.length, results } }
    await ok(await owner.call('keywords/readings', { id, reading }))
  }
  const admin = new Client({ connectionString: p.site.urls.migrate })
  await admin.connect()
  try {
    await admin.query('SELECT data.rank_maintain()')
  } finally {
    await admin.end()
  }
  const period = { from: iso(today - 1), to: iso(today) }
  const data = CompetitorAnalysis.parse(await ok(await owner.call('competitors/analysis', { period })))
  assert.equal(data.hosts.find((host) => host.host === domain)?.top10, phrases.length)
  return data
}

async function facts(phrases: string[]) {
  await using p = await start()
  await readings(p, phrases)
  const frame = await openPool(p)
  const row = frame
    .getByRole('list', { name: 'Dabei' })
    .getByRole('listitem')
    .filter({ hasText: domain })
  const share = row.locator('.cp-share')
  return [await share.getAttribute('title'), await share.locator('.sr').textContent()]
}

await test('Ein belegter Treffer darf im Pool nicht verneint werden', async () => {
  for (const text of await facts(['rote Rosen'])) {
    assert.ok(text)
    assert.doesNotMatch(text, /für keins/i, 'Hinweis und Vorlesetext dürfen den Treffer nicht verneinen')
  }
})

await test('Zwei gemeinsame Treffer stehen im Vergleich', async () => {
  for (const text of await facts(['rote Rosen', 'gelbe Rosen']))
    assert.match(text ?? '', /2 gemeinsame Keywords/, 'Beide gemeinsamen Treffer müssen genannt werden')
})

async function shownVolume(volume: number) {
  await using p = await start()
  const data = await readings(p, ['rote Rosen'], volume)
  assert.deepEqual(data.topics[0]?.top10, [0, 1])
  assert.equal(data.topics[0]?.gapVolume, volume)
  await p.page.goto(p.site.origin + '/#/domains?site=' + p.site.fixture.a + '&zeit=30&cpView=topics')
  const row = p.page.locator('.ca-topics tbody tr').filter({ hasText: 'Garten' })
  assert.equal(
    await row.locator('.ca-value .ca-num').innerText(),
    String(volume),
    'Das gemessene Suchvolumen der Lücke muss auch bei 0 als Zahl sichtbar bleiben',
  )
}

await test('Gemessenes Suchvolumen 0 in der Thementabelle', () => shownVolume(0))
await test('Positives Suchvolumen steht in der Thementabelle', () => shownVolume(120))
