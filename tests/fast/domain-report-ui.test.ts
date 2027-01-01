import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DocumentInfo, Stored } from '@crawlfoundry/contracts/documents'
import { MarketQuote } from '@crawlfoundry/contracts/market-orders'
import { OrderPage } from '@crawlfoundry/contracts/orders'
import { marketReceipt } from '../../apps/web/src/market-library-data.ts'
import {
  catalogEntries,
  documentKind,
  monthly,
  reportBody,
  reportKind,
  reportLink,
  reportOwner,
  rowLimit,
  sameReport,
  segmentGroups,
} from '../../apps/web/src/market-report-data.ts'

const workspaceId = randomUUID()
const domain = 'shop.example'
const market = {
  market: 'DE',
  language: 'de',
  device: 'desktop',
  engine: 'google',
  location: null,
} as const
const scope = { domain, market, from: '2026-11-16', to: '2026-12-16' }

function stored(body: Record<string, unknown>, id = randomUUID()) {
  return Stored.parse({
    workspaceId,
    id,
    kind: body.kind,
    title: 'Bericht',
    createdAt: 1,
    updatedAt: 1,
    version: 1,
    body: {
      domain,
      market,
      date: '2026-12-01',
      partial: false,
      source: 'Competitors',
      delivery: 'purchase',
      ...body,
    },
  })
}

await test('row choices follow the operator limit, single totals and completed months', () => {
  const now = Date.parse('2026-12-16T12:00:00Z')
  assert.equal(rowLimit(undefined, 1500, now), 1500)
  assert.equal(rowLimit('rivals', 1500, now), 1000)
  assert.equal(rowLimit('anchors', 40, now), 40)
  assert.equal(rowLimit('totals', 1500, now), 1)
  assert.equal(rowLimit('linkTotals', 1500, now), 1)
  assert.equal(rowLimit('history', 1500, now), 74)
  assert.equal(rowLimit('linkHistory', 1500, now), 95)
  assert.equal(rowLimit('linkHistory', 1500, Date.parse('2031-06-01')), 120)
  // Without a direct account or simulation the row count is not selectable.
  assert.equal(rowLimit('rivals', undefined, now), undefined)
  assert.equal(rowLimit(undefined, undefined, now), undefined)
})

await test('modules map to the owning purchase and document kinds', () => {
  assert.equal(reportKind('paid'), 'domainSnapshot')
  assert.equal(documentKind('paid'), 'domainSnapshot')
  assert.equal(documentKind('rivals'), 'domainReport')
  assert.equal(reportKind('anchors'), 'marketLinks')
  assert.equal(documentKind('linkHistory'), 'linkReport')
  assert.ok(sameReport(undefined, undefined))
  assert.ok(sameReport({ type: 'gap', rival: 'a.example' }, { type: 'gap', rival: 'a.example' }))
  assert.ok(!sameReport({ type: 'gap', rival: 'a.example' }, { type: 'gap', rival: 'b.example' }))
  assert.ok(!sameReport({ type: 'totals' }, undefined))
  assert.ok(!sameReport(undefined, { type: 'paid' }))
})

await test('monthly series keep missing months as gaps across year boundaries', () => {
  const rows = [{ date: '2025-11-30' }, { date: '2026-02-28' }]
  assert.deepEqual(
    monthly(rows, (row) => row.date).map(({ month, row }) => [month, row?.date ?? null]),
    [
      ['2025-11', '2025-11-30'],
      ['2025-12', null],
      ['2026-01', null],
      ['2026-02', '2026-02-28'],
    ],
  )
  assert.deepEqual(
    monthly([], (row: { date: string }) => row.date),
    [],
  )
})

await test('eight position groups keep unknown counts apart from zero', () => {
  const groups = segmentGroups({ pos1: 2, pos2_3: 0, pos51_100: 9 })
  assert.deepEqual(
    groups.map(({ id, count }) => [id, count]),
    [
      ['r1', 2],
      ['r2', 0],
      ['r4', undefined],
      ['r11', undefined],
      ['r21', undefined],
      ['r31', undefined],
      ['r41', undefined],
      ['r51', 9],
    ],
  )
  assert.equal(segmentGroups(undefined).length, 8)
})

await test('a saved module opens only for the exact workspace, target, market, period and type', () => {
  const report = { type: 'rivals', rows: [{ domain: 'rival.example', intersections: 3 }] }
  const doc = stored({ kind: 'domainReport', total: 40, report })
  assert.ok(reportBody(doc, workspaceId, doc.id, 'rivals', scope))
  assert.equal(reportBody(doc, randomUUID(), doc.id, 'rivals', scope), null)
  assert.equal(reportBody(doc, workspaceId, randomUUID(), 'rivals', scope), null)
  assert.equal(reportBody(doc, workspaceId, doc.id, 'totals', scope), null)
  assert.equal(
    reportBody(doc, workspaceId, doc.id, 'rivals', { ...scope, domain: 'other.example' }),
    null,
  )
  assert.equal(
    reportBody(doc, workspaceId, doc.id, 'rivals', {
      ...scope,
      market: { ...market, device: 'mobile' },
    }),
    null,
  )
  // A module of the domain profile may predate the period while it is fresh.
  assert.ok(reportBody(doc, workspaceId, doc.id, 'rivals', { ...scope, from: '2026-12-02' }))
  assert.equal(
    reportBody(doc, workspaceId, doc.id, 'rivals', { ...scope, from: '2027-01-02', to: '2027-01-05' }),
    null,
  )
  assert.equal(reportBody(doc, workspaceId, doc.id, 'rivals', { ...scope, to: '2026-11-30' }), null)
  const links = stored({ kind: 'linkReport', report: { type: 'linkTotals', rows: [{ links: 4 }] } })
  assert.ok(reportBody(links, workspaceId, links.id, 'linkTotals', scope))
  assert.equal(reportBody(links, workspaceId, links.id, 'anchors', scope), null)
  // Only a purchase can create these documents.
  assert.throws(() => stored({ kind: 'domainReport', delivery: 'library', report }))
})

await test('a module receipt opens its own document, module, target, market and period', () => {
  const id = randomUUID()
  assert.deepEqual(reportLink({ type: 'rivals' }, id, { domain, market }, '30').search, {
    term: domain,
    kwMarket: 'DE',
    kwLanguage: 'de',
    kwDevice: 'desktop',
    kwLocation: undefined,
    zeit: '30',
    ansicht: undefined,
    reportDoc: id,
    modul: 'rivals',
  })
  assert.equal(reportLink({ type: 'pages' }, id, { domain, market }, '30').search.ansicht, 'seiten')
  const gap = reportLink({ type: 'gap', rival: 'rival.example' }, id, { domain, market }, '90').search
  assert.equal(gap.modul, 'gap')
  assert.equal(gap.reportDoc, id)
  const links = reportLink(
    { type: 'anchors' },
    id,
    { domain, market: { ...market, location: 'Berlin' } },
    '480',
  ).search
  assert.equal(links.ansicht, 'links')
  assert.equal(links.kwLocation, 'Berlin')
  assert.equal(links.modul, 'anchors')
  // Paid keywords are a domain snapshot and open in the paid keyword view.
  const paid = reportLink({ type: 'paid' }, id, { domain, market }, '30').search
  assert.equal(paid.marketDoc, id)
  assert.equal(paid.reportDoc, undefined)
  assert.equal(paid.modul, undefined)
  assert.equal(paid.status, 'paid')
  assert.equal(paid.ansicht, 'daten')
  // The owning feature decides access before anything opens.
  assert.equal(reportOwner('gap'), 'keywords')
  assert.equal(reportOwner('paid'), 'keywords')
  assert.equal(reportOwner('linkHistory'), 'backlinks')
})

await test('a receipt of a folder opens the view that shows its list', () => {
  const target = { scope: 'folder', path: '/blog' } as const
  const opened = (type: 'targetKeywords' | 'targetPages' | 'targetReferrers' | 'targetLinks') => {
    const { path, search } = reportLink({ type, target }, randomUUID(), { domain, market }, '30')
    assert.deepEqual([search.tgScope, search.tgPath, search.zeit], ['folder', '/blog', '30'])
    return [path, path === '/domain' ? search.term : search.blDomain, search.blTable]
  }
  assert.deepEqual(opened('targetKeywords'), ['/domain', domain, undefined])
  assert.deepEqual(opened('targetPages'), ['/domain', domain, undefined])
  assert.deepEqual(opened('targetReferrers'), ['/backlinks', domain, 'domains'])
  assert.deepEqual(opened('targetLinks'), ['/backlinks', domain, 'links'])
})

await test('a recovered receipt confirms only the quoted module', () => {
  const id = randomUUID()
  const documentId = randomUUID()
  const period = { from: '2026-11-16', to: '2026-12-16' }
  const selection = { kind: 'domainSnapshot', domain, market, ...period, page: 1 } as const
  const rival = 'rival.example'
  const quote = MarketQuote.parse({
    id,
    priceVersion: 1,
    maximumCents: 25,
    kind: 'domainSnapshot',
    domain,
    simulated: true,
    host: 'daten.example',
    expiresAt: 2,
    rows: 40,
    availableCents: 500,
    documentId: null,
    pending: false,
    report: { type: 'gap', rival },
  })
  const page = (report?: { type: 'gap' | 'rivals'; rival?: string }) =>
    OrderPage.parse({
      total: 1,
      counts: { completed: 1 },
      previous: null,
      next: null,
      rows: [
        {
          operationId: id,
          workspaceId,
          createdAt: 1,
          mine: true,
          origin: 'manual',
          kind: 'domainSnapshot',
          status: 'completed',
          detail: {
            simulated: true,
            priceVersion: 1,
            maximumCents: 25,
            chargedCents: 25,
            finishedAt: 2,
            sentAt: 1,
            nextCheckAt: null,
            channel: 'market',
            domain,
            market,
            ...period,
            rows: 40,
            refresh: false,
            documentId,
            failure: null,
            kept: false,
            ...(report && { report }),
          },
        },
      ],
    })
  const found = marketReceipt(page({ type: 'gap', rival }), workspaceId, selection, quote)
  assert.deepEqual(found?.report, { type: 'gap', rival })
  assert.equal(found?.documentId, documentId)
  const paid = page({ type: 'gap', rival })
  const detail = paid.rows[0]!.detail
  assert.ok(detail.channel === 'market')
  detail.simulated = false
  detail.payer = 'wallet'
  const offer = { ...quote, simulated: false, payer: 'wallet' as const }
  assert.equal(marketReceipt(paid, workspaceId, selection, offer)?.payer, 'wallet')
  assert.equal(marketReceipt(paid, workspaceId, selection, { ...offer, payer: 'connect' }), undefined)
  assert.equal(
    marketReceipt(page({ type: 'gap', rival: 'other.example' }), workspaceId, selection, quote),
    undefined,
  )
  assert.equal(marketReceipt(page({ type: 'rivals' }), workspaceId, selection, quote), undefined)
  assert.equal(marketReceipt(page(), workspaceId, selection, quote), undefined)
})

await test('the catalog lists one module newest first and ignores other modules', () => {
  const info = (reportType: string, date: string | null, updatedAt: number) =>
    DocumentInfo.parse({
      workspaceId,
      id: randomUUID(),
      kind: reportType.startsWith('link') ? 'linkReport' : 'domainReport',
      reportType,
      title: reportType + ' ' + updatedAt,
      createdAt: 1,
      updatedAt,
      version: 1,
      ...(date && {
        snapshot: {
          domain,
          market,
          date,
          source: 'Domain overview',
          origin: 'snapshot',
          partial: false,
        },
      }),
    })
  const older = info('totals', '2026-11-20', 9)
  const newer = info('totals', '2026-12-01', 1)
  const items = [older, info('history', '2026-12-10', 5), newer, info('linkTotals', '2026-12-10', 7)]
  assert.deepEqual(
    catalogEntries(items, 'totals').map((item) => item.id),
    [newer.id, older.id],
  )
  const first = info('pages', null, 2)
  const second = info('pages', null, 8)
  assert.deepEqual(
    catalogEntries([first, second], 'pages').map((item) => item.id),
    [second.id, first.id],
  )
})
