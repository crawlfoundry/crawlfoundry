import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bandsOf, marketRow, readFigures } from '@crawlfoundry/contracts/competitor-figures'
import { DomainReportDocument } from '@crawlfoundry/contracts/market-reports'
import { readDomainReport } from '../../packages/core/src/providers/dataforseo-domain-report.ts'

const domain = 'rival.example'
const date = '2024-03-19'
const market = {
  market: 'DE',
  language: 'de',
  engine: 'google',
  device: 'desktop',
  location: null,
} as const
const scope = { se_type: 'google', location_code: 2276, language_code: 'de' }
const complete = {
  count: 8,
  pos_1: 1,
  pos_2_3: 0,
  pos_4_10: 1,
  pos_11_20: 0,
  pos_21_30: 1,
  pos_31_40: 3,
  pos_41_50: 0,
  pos_51_60: 2,
  pos_61_70: 0,
  pos_71_80: 0,
  pos_81_90: 0,
  pos_91_100: 0,
}

function bands(type: 'totals' | 'history', organic: Record<string, number | null>) {
  const month = type === 'history' ? { year: 2024, month: 2 } : {}
  const items = [{ ...scope, ...month, metrics: { organic } }]
  const delivery = readDomainReport(
    type,
    { kind: 'domainSnapshot', market, domain, page: 1, from: date, to: date },
    { ...scope, target: domain, total_count: 1, items_count: 1, items },
    date,
    1,
  )
  const body = DomainReportDocument.parse({
    kind: 'domainReport',
    delivery: 'purchase',
    source: 'DataForSEO',
    domain,
    market,
    date,
    ...delivery,
  })
  const figures = new Map([[domain, readFigures([body], false)]])
  const row = marketRow(figures, domain, 'garten.example')
  assert.equal(row?.source, type)
  assert.equal(row?.organic?.keywords, 8, 'Die belegte Gesamtzahl muss erhalten bleiben')
  return bandsOf(row)
}

await test('Keine vollständige Verteilung aus einzelnen Positionsangaben', () => {
  const result = bands('totals', { count: 8, pos_1: 1, pos_2_3: null, pos_51_60: 2 })
  assert.equal(result, undefined, 'Zwei Treffer auf Platz 51–60 schließen eine Null für 51–100 aus')
})

await test('Vollständige Positionsgruppen in der Übersicht', () => {
  assert.deepEqual(bands('totals', complete), [1, 1, 0, 4, 2], 'Gemessene Nullen sind gültige Werte')
})

await test('Auch beim letzten Marktmonat im Duell muss die Gruppe 21–50 vollständig sein', () => {
  const result = bands('history', { ...complete, pos_31_40: null })
  assert.equal(
    result,
    undefined,
    'Ohne Plätze 31–40 darf die Teilsumme nicht als ganze Gruppe erscheinen',
  )
})

await test('Vollständige Positionsgruppen im letzten Marktmonat', () => {
  assert.deepEqual(
    bands('history', complete),
    [1, 1, 0, 4, 2],
    'Der vollständige Monat liefert alle Gruppen',
  )
})
