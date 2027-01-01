import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ImportResult, type ImportKeywords } from '@crawlfoundry/contracts/keywords'
import { featureClient, ok } from '../features.ts'
import { garden, journey } from './journey-research.ts'

async function openMatrix(p: Awaited<ReturnType<typeof journey>>, entries: ImportKeywords['entries']) {
  const owner = await featureClient(p.site, 'owner')
  const saved = ImportResult.parse(
    await ok(
      await owner.call('keywords/import', {
        market: 'DE',
        language: 'de',
        device: 'desktop',
        engine: 'google',
        location: null,
        source: 'csv',
        list: null,
        tracked: false,
        maximumCents: 0,
        entries,
      }),
    ),
  )
  assert.equal(saved.ids.length, entries.length)
  await p.visit(garden + '/keywords/library?mode=topics')
  const table = p.main.locator('.kl-matrix table')
  await table.locator('tbody tr').first().waitFor()
  return table
}

const rose = { phrase: 'Rose', topic: 'Blumen' }

await test('Die Spalten der Themenmatrix tragen die Statusnamen der Website', async () => {
  await using p = await journey()
  const table = await openMatrix(p, [rose])
  const titles = await table.locator('thead th').allTextContents()
  assert.deepEqual(
    titles.slice(1, -1),
    ['Backlog', 'Recherchiert', 'In Arbeit', 'Veröffentlicht', 'Archiviert'],
    'Die fünf Status dürfen nicht alle „Ohne Ranking“ heißen',
  )
  assert.match(
    (await table.locator('tbody .col-col_backlog button').getAttribute('aria-label')) ?? '',
    /Backlog/,
    'Auch die Schaltfläche muss den Status nennen',
  )
})

await test('Die Randspalten zeigen Thema und Anzahl', async () => {
  await using p = await journey()
  const table = await openMatrix(p, [rose])
  const titles = await table.locator('thead th').allTextContents()
  assert.deepEqual([titles[0], titles.at(-1)], ['Thema', 'Keywords'], 'Die Randspalten sind beschriftet')
  assert.equal(await table.locator('tbody .col-total strong').textContent(), '1')
})

async function shownVolume(measured: boolean) {
  await using p = await journey()
  const table = await openMatrix(p, [
    measured
      ? {
          ...rose,
          metrics: {
            kind: 'metrics',
            source: 'file',
            observedAt: Date.UTC(2024, 1, 1),
            costCents: 0,
            value: {
              volume: 0,
              difficulty: null,
              competition: null,
              cpc: null,
              intent: null,
              trend: [],
            },
          },
        }
      : rose,
  ])
  return await table.locator('tbody .sub').allTextContents()
}

await test('Ein Treffer ohne Messung hat kein bekanntes Suchvolumen', async () => {
  assert.deepEqual(await shownVolume(false), ['–', '–'], 'Status und Thema zeigen ohne Messung Striche')
})

await test('Eine gemessene Null steht in Status und Themensumme', async () => {
  assert.deepEqual(await shownVolume(true), ['0', '0'], 'Beide Spalten zeigen die gemessene Null')
})

async function drill(topic: string) {
  await using p = await journey()
  const table = await openMatrix(p, [
    { phrase: 'Rose', topic },
    { phrase: 'Tulpe', topic: 'Haus' },
    { phrase: 'Nelke', topic: 'Garten' },
  ])
  await table.getByRole('button', { name: topic, exact: true }).click()
  await p.page.waitForURL((url) => url.searchParams.has('subject'))
  await p.page.reload()
  const phrases = p.main.locator('.kt tbody .kt-phrase button')
  await phrases.first().waitFor()
  return await phrases.allTextContents()
}

await test('Der Themenklick behält Sonderzeichen auch im Lesezeichen', async () => {
  assert.deepEqual(await drill('Haus|Garten'), ['Rose'], 'Haus und Garten sind zwei andere Themen')
  assert.deepEqual(await drill('~'), ['Rose'], 'Die Tilde bleibt ein eigenes Thema')
})

await test('Der Klick auf ein einfaches Thema öffnet nur dessen Keywords', async () => {
  assert.deepEqual(await drill('Beet'), ['Rose'], 'Der Klick auf Beet öffnet nur die Rose')
})
