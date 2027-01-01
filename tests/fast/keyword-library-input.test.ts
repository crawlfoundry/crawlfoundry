import assert from 'node:assert/strict'
import { test } from 'node:test'
import { KeywordRow, SavedViewState } from '@crawlfoundry/contracts/keywords'
import { csvRow } from '@crawlfoundry/contracts/spreadsheet'
import { csvTable } from '../../apps/web/src/export-data.ts'
import { keywordArea } from '../../apps/web/src/export-keywords.ts'
import {
  hasHead,
  needsDate,
  readKeywords,
  readLines,
  readRows,
  suggestMapping,
} from '../../apps/web/src/keyword-import.ts'
import { toEntry } from '../../apps/web/src/keyword-library-data.ts'
import { fromView, readState } from '../../apps/web/src/keyword-library-state.ts'
import { translator } from '../../apps/web/src/messages.ts'

const defaults = { date: '2025-01-02', currency: 'EUR' } as const

function preview(text: string, date: string = defaults.date) {
  const rows = readRows(text)
  const head = hasHead(rows)
  return readKeywords(head ? rows.slice(1) : rows, suggestMapping(rows, head), { ...defaults, date })
}

function dated(date: string) {
  return preview('Keyword;Volume;Date\nTulpe;12;2024-01-01\nRose;10;' + date + '\nNelke;5;', date)
}

await test('Ein zu früher Messtag lässt die gültige Zeile stehen', () => {
  assert.doesNotThrow(() => {
    const { entries, refused } = dated('1999-12-31')
    assert.deepEqual(
      entries.map((entry) => entry.phrase),
      ['Tulpe'],
      'Die Tulpe bleibt speicherbar',
    )
    assert.deepEqual(
      refused.map(({ line, role }) => [line, role]),
      [
        [3, 'date'],
        [4, 'date'],
      ],
      'Datum aus Zelle und Vorgabe müssen jeweils als Zeilenfehler erscheinen',
    )
  }, 'Ein Datum vor 2000 darf die Vorschau nicht abbrechen')
})

await test('Eine leere Datumszelle lässt den Dateitag korrigieren', () => {
  const rows = readRows('Keyword;Volume;metrics_at\nRose;10;2024-01-01\nTulpe;5;')
  const mapping = suggestMapping(rows, true)
  assert.equal(needsDate(mapping, rows.slice(1, 2)), false)
  assert.equal(needsDate(mapping, rows.slice(1)), true)
})

await test('Der erste zulässige Messtag gilt auch als Vorgabe', () => {
  const { entries, refused } = dated('2000-01-01')
  assert.deepEqual(refused, [])
  assert.deepEqual(
    entries.map((entry) => entry.metrics?.observedAt),
    [Date.UTC(2024, 0, 1), Date.UTC(2000, 0, 1), Date.UTC(2000, 0, 1)],
    'Ab dem 1. Januar 2000 gelten sowohl Zelle als auch Vorgabe',
  )
})

await test('Fehlerhafte Preise und Monatswerte werden nicht umgedeutet', () => {
  const { entries, refused } = preview(
    'Keyword;CPC;Trend\nRose;1..2,34;\nTulpe;;2024-02=25=777\nNelke;1,23;2024-02=25',
  )
  assert.deepEqual(
    refused.map(({ line, role }) => [line, role]),
    [
      [2, 'cpc'],
      [3, 'trend'],
    ],
    '1..2,34 ist kein Preis und 25=777 ist keine Suchzahl',
  )
  assert.deepEqual(
    entries.map((entry) => entry.phrase),
    ['Nelke'],
  )
})

await test('Auch eine einzige fehlerhafte Probe bleibt ihrer Spalte zugeordnet', () => {
  for (const [role, value] of [
    ['date', '1999-12-31'],
    ['cpc', '1..2,34'],
    ['cpc', '12,34.56'],
    ['trend', '2024-02=25=777'],
    ['volume', '10000000001'],
  ] as const) {
    const result = preview('Keyword;' + role + '\nRose;' + value)
    assert.deepEqual(result.entries, [])
    assert.equal(result.refused[0]?.role, role)
  }
})

await test('Tausendergruppe und Monatswert bleiben erhalten', () => {
  const value = preview('Keyword;CPC;Trend\nRose;1.234,56;2024-02=25').entries[0]?.metrics?.value
  assert.deepEqual(value?.cpc, { currency: 'EUR', minor: 123456 }, 'Tausendergruppe und Cent bleiben')
  assert.deepEqual(value?.trend, [{ month: '2024-02-01', volume: 25 }], 'Ein Monatswert ist gültig')
})

await test('Überzählige Zellen und Text nach dem Schlusszeichen bleiben draußen', () => {
  const { entries, refused } = preview(
    'Keyword,Topic,Volume,CPC\nRose,Garten,100,1,25\nTulpe,"Garten"99,25,1\nNelke,Beet,5',
  )
  assert.deepEqual(
    refused.map(({ line }) => line),
    [2, 3],
    'Weder der abgeschnittene Preis noch das zusammengesetzte Thema darf übernommen werden',
  )
  assert.deepEqual(
    entries.map((entry) => entry.phrase),
    ['Nelke'],
    'Ein leeres Endfeld ist erlaubt',
  )
})

await test('Ein Komma innerhalb von Anführungszeichen gehört zum Preis', () => {
  const { entries, refused } = preview('Keyword,Topic,Volume,CPC\nRose,"Garten",100,"1,25"')
  assert.deepEqual(refused, [])
  assert.deepEqual(
    [entries[0]?.topic, entries[0]?.metrics?.value.cpc?.minor],
    ['Garten', 125],
    'Das Komma in Anführungszeichen gehört zum Preis',
  )
})

await test('Der eigene CSV-Export behält den Messtag beim Einlesen', () => {
  const createdAt = Date.UTC(2024, 3, 10)
  const row = KeywordRow.parse({
    id: '20000000-0000-4000-8000-000000000001',
    phrase: 'Rose',
    topic: null,
    lists: [],
    tracked: false,
    source: 'csv',
    market: 'DE',
    language: 'de',
    device: 'desktop',
    engine: 'google',
    location: null,
    createdAt,
    updatedAt: createdAt,
    adoptedAt: createdAt,
    version: 1,
    metrics: preview('Keyword;Volume;Date\nRose;10;2023-02-01').entries[0]?.metrics,
    position: null,
    previous: null,
  })
  const area = keywordArea({ t: translator('de'), locale: 'de', domain: 'garten.example' })
  const rows = [toEntry(row)]
  const table = csvTable(area.used!(rows), rows)
  assert.ok(table[0]?.includes('metrics_at'), 'Der Export enthält den Messtag')
  const reading = preview('\uFEFF' + table.map(csvRow).join('')).entries[0]?.metrics
  assert.equal(reading?.value.volume, 10)
  assert.equal(reading?.observedAt, Date.UTC(2023, 1, 1), 'Der Messtag geht Aufnahme und Datei vor')
})

await test('Ohne Messtag gilt der Dateitag', () => {
  const reading = preview('Keyword;Volume\nRose;10').entries[0]?.metrics
  assert.equal(reading?.observedAt, Date.UTC(2025, 0, 2), 'Ohne Datum gilt der Tag der Datei')
})

function reopen(topic: string) {
  const state = SavedViewState.parse({
    order: 'volume',
    desc: true,
    columns: 'standard',
    mode: 'table',
    topics: [topic, null],
  })
  return readState(fromView('Garten', state), '', 10).filter.topics
}

await test('Die Tilde ist ein eigener Themenname', () => {
  assert.deepEqual(reopen('%7E'), ['%7E', null])
  assert.deepEqual(reopen('~'), ['~', null], 'Das Thema „~“ und „Ohne Thema“ müssen getrennt bleiben')
})

await test('Ein Thema bleibt neben der Auswahl ohne Thema erhalten', () => {
  assert.deepEqual(reopen('Beet'), ['Beet', null], 'Das Thema bleibt neben „Ohne Thema“ erhalten')
})

function pasted(text: string) {
  return readKeywords(readLines(text), { keyword: 0 }, defaults).entries.map((entry) => entry.phrase)
}

await test('Ein unsichtbarer Zwischenraum ergibt kein Keyword', () => {
  assert.deepEqual(pasted('\u200b \u2060\n\u200d\ufe0f'), [])
  assert.deepEqual(pasted('Rose\n\u200b'), ['Rose'], 'U+200B allein darf kein neuer Eintrag sein')
})

await test('Verbundene Emoji bleiben in der Eingabe erhalten', () => {
  assert.deepEqual(pasted('Rose\n👩‍🌾'), ['Rose', '👩‍🌾'], 'Das zusammengesetzte Emoji bleibt erhalten')
})
