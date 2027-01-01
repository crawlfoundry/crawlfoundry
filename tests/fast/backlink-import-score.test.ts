import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { BacklinkView } from '@crawlfoundry/contracts/backlinks'
import { periodWindow } from '@crawlfoundry/contracts/monitoring'
import { readSearchFile } from '../../apps/web/src/backlinks-import-read.ts'
import { readView, sort } from '../../packages/core/src/backlinks-analysis.ts'
import { readLinkReport } from '../../packages/core/src/providers/dataforseo-link-report.ts'
import { day, selection, target } from './link-report-fixture.ts'

function sites(rows: string) {
  const file = readSearchFile(target + '.csv', 'Site;Linking pages\n' + rows, target)
  assert.ok(file?.kind === 'sites')
  return file.rows.map((row) => row.pages)
}

await test('Ungültige Seitenzahlen im Linkbericht', () => {
  assert.deepEqual(
    sites('news.de;-12\nblog.de;1,5\ninfo.de;1e3\nquelle.de;17'),
    [17],
    'Nur die gültige Zeile darf in die Vorschau gelangen, keine erfundenen 12, 15 oder 13 Seiten',
  )
})

await test('Null und gruppierte Tausender bleiben beim Import erhalten', () => {
  assert.deepEqual(sites('news.de;0\nblog.de;1,204\ninfo.de;17'), [0, 1204, 17])
})

await test('Leere optionale Zahlen bleiben unbekannt, ungültige Zeilen werden gezählt', () => {
  const pages = readSearchFile(
    'pages.csv',
    'Target page;Incoming links;Linking sites\n' +
      [';3;', ';1.000;0', ';4;2.5', ';1,23,456;1', ';9007199254740992;1']
        .map((row, i) => 'https://' + target + '/' + i + row)
        .join('\n'),
    target,
  )
  assert.ok(pages?.kind === 'pages')
  assert.equal(pages.skipped, 3)
  assert.equal(pages.invalidCounts, true)
  assert.deepEqual(
    pages.rows.map(({ links, domains }) => [links, domains]),
    [
      [3, null],
      [1000, 0],
    ],
  )
  assert.deepEqual(sites('news.de;'), [null])
})

function overview(extra: { rank?: number; referring_domains?: number }) {
  const answer = readLinkReport('linkTotals', selection, { target, backlinks: 100, ...extra }, day, 1)
  assert.ok(answer.report.type === 'linkTotals')
  const data = sort([], target)
  data.reports.linkTotals.push({
    date: day,
    partial: answer.partial,
    total: answer.total,
    report: answer.report,
  })
  const site = WorkspaceId.parse('10000000-0000-4000-8000-000000000001')
  const read = { data, domain: target, own: true, at: day, window: periodWindow(30, Date.parse(day)) }
  return BacklinkView.parse(readView(read, selection.market, site))
}

await test('Fehlende Domainzahl ist keine gemessene Null', () => {
  const { totals, score } = overview({ rank: 800 })
  assert.equal(totals?.domains, null)
  assert.equal(totals?.authority, 80)
  assert.deepEqual(
    [score?.parts.strength, score?.parts.diversity, score?.total, overview({}).score],
    [80, null, 80, null],
    'Nur die Autorität ist messbar. Fehlt auch sie, muss die Linkstärke unbekannt bleiben',
  )
})

await test('Gemessene Domains zählen zu Stärke und Streuung', () => {
  const { score } = overview({ rank: 800, referring_domains: 10 })
  assert.deepEqual([score?.parts.strength, score?.parts.diversity, score?.total], [53, 50, 52])
})
