import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sharedTop10 } from '@crawlfoundry/contracts/domain-field'
import {
  bands,
  historySeries,
  pageList,
  readDocs,
  withinMonths,
} from '@crawlfoundry/contracts/domain-view'
import { worthIt } from '../../apps/web/src/bulk-checks-data.ts'
import { readDomainReport } from '../../packages/core/src/providers/dataforseo-domain-report.ts'

function positions(known: boolean) {
  const domain = 'shop.example'
  const date = '2026-03-19'
  const market = {
    market: 'DE',
    language: 'de',
    engine: 'google',
    device: 'desktop',
    location: null,
  } as const
  const selection = { kind: 'domainSnapshot', domain, market, page: 1, from: date, to: date } as const
  const scope = { se_type: 'google', location_code: 2276, language_code: 'de' }
  const organic = {
    count: 8,
    pos_51_60: 1,
    pos_61_70: 1,
    pos_71_80: 1,
    pos_81_90: 0,
    pos_91_100: 0,
    ...(known && {
      pos_1: 0,
      pos_2_3: 0,
      pos_4_10: 0,
      pos_11_20: 5,
      pos_21_30: 0,
      pos_31_40: 0,
      pos_41_50: 0,
    }),
  }
  function report(type: 'pages' | 'history' | 'totals', extra: object) {
    const items = [{ ...scope, ...extra, metrics: { organic, paid: null } }]
    const result = { ...scope, target: domain, items, items_count: 1, total_count: 1 }
    const parsed = readDomainReport(type, selection, result, date, 1)
    const kind = 'domainReport'
    const body = { kind, domain, market, date, source: 'Fixture', delivery: 'purchase', ...parsed }
    return { id: type, kind, body }
  }
  const docs = readDocs(
    [
      report('pages', { page_address: 'https://shop.example/shop' }),
      report('history', { year: 2026, month: 2 }),
      report('totals', {}),
    ],
    domain,
    market,
  )
  const [page] = pageList(docs, [])
  const [month] = historySeries(docs, 2)
  assert.ok(docs.totals && page && month)
  assert.deepEqual([page.keywords, month.keywords], [8, 8])
  return [page.top10, month.top3, month.top10, bands(docs, [], 'keywords')]
}

await test('Fehlende Positionen bleiben unbekannt', () => {
  assert.deepEqual(
    positions(false),
    [null, null, null, undefined],
    'Drei Treffer ab Platz 51 belegen weder null Top-Plätze noch eine vollständige Verteilung',
  )
})

await test('Gemessene Nullen in allen Positionsgruppen', () => {
  assert.deepEqual(positions(true), [0, 0, 0, [0, 0, 5, 0, 3]], 'Gemessene Nullen bleiben erhalten')
})

await test('Die ersten zehn Plätze brauchen nur ihre eigenen Gruppen', () => {
  assert.equal(sharedTop10({ pos1: 2, pos4_10: 1 }), null)
  assert.equal(sharedTop10({ pos1: 2, pos2_3: 0, pos4_10: 1 }), 3)
})

await test('Monatswerte zählen auch am Monatsende zum gewählten Kalendermonat', () => {
  const days = ['2025-12-31', '2026-01-31', '2026-02-28']
  const range = { from: '2026-01-10', to: '2026-01-11' }
  assert.deepEqual(
    withinMonths(days, (day) => day, range),
    ['2026-01-31'],
  )
})

const point = { traffic: 5000, authority: 40 }

await test('Unbekannter Spam-Wert', () => {
  assert.equal(worthIt({ ...point, spamScore: null }), false, 'Ohne Messung kein Tipp für wenig Spam')
})

await test('Gemessener Spam-Wert 0 erlaubt die Empfehlung', () => {
  assert.equal(worthIt({ ...point, spamScore: 0 }), true, 'Gemessene null Punkte erlauben den Tipp')
})
