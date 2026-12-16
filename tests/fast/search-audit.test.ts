import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AuditSummary } from '@crawlfoundry/contracts/audit'
import { UrlWindow } from '@crawlfoundry/contracts/reader'
import { findAuditPage } from '../../apps/web/src/search-audit.ts'

const summary = AuditSummary.parse({
  auditId: randomUUID(),
  workspaceId: randomUUID(),
  domain: 'garten.example',
  revision: 1,
  source: 'http',
  checkedAt: Date.now(),
  pageLimit: 100,
  pagesChecked: 93,
  findingCount: 1,
  warningCount: 0,
  coverage: 'partial',
  nextAction: 'review_findings',
})
const rows = Array.from({ length: summary.pagesChecked }, (_, i) => ({
  urlId: randomUUID(),
  path: '/rosen/' + String(i).padStart(2, '0'),
  findings: i === 92 ? 1 : 0,
  incoming: 1,
  outgoing: 0,
  status: 200,
}))
const expiresAt = Date.now() + 60000
function windowFor(page: string) {
  const end = Number(page) * 20
  return UrlWindow.parse({
    run: {
      summary,
      view: '/#/lauf?site=' + summary.workspaceId + '&job=' + randomUUID() + '&from=history',
      details: 'available',
      expiresAt,
      ruleVersion: 3,
      normalization: 1,
      rendering: false,
    },
    total: rows.length,
    rows: rows.slice(end - 20, end),
  })
}

await test('landing pages resolve to exact audit rows with only page numbers sent to the server', async () => {
  for (const path of ['/rosen/92', '/rosen/00', '/rosen/40', '/rosen/40/', '/Rosen/40', '/rosen/9']) {
    const calls: string[] = []
    const match = await findAuditPage(summary, path, (page) => {
      calls.push(page)
      return Promise.resolve(windowFor(page))
    })
    assert.ok(calls.length <= 3)
    assert.ok(calls.every((page) => /^[1-5]$/.test(page)))
    assert.deepEqual(match, { row: rows.find((row) => row.path === path), expiresAt })
  }
})

await test('an expired or inconsistent audit window cannot be linked or reported as a clean page', async () => {
  const window = windowFor('3')
  const lookup = (value: UrlWindow) => findAuditPage(summary, '/rosen/40', () => Promise.resolve(value))
  for (const change of [
    { workspaceId: randomUUID() },
    { domain: 'other.example' },
    { auditId: randomUUID() },
    { pagesChecked: 0 },
    { source: 'sample' },
  ]) {
    const run = { ...window.run, summary: AuditSummary.parse({ ...summary, ...change }) }
    assert.equal(await lookup({ ...window, run }), 'proxy')
  }
  assert.equal(await lookup({ ...window, total: 92 }), 'proxy')
  assert.equal(await lookup({ ...window, rows: window.rows.slice(1) }), 'proxy')
  assert.equal(await lookup({ ...window, rows: window.rows.toReversed() }), 'proxy')
  assert.equal(await lookup({ ...window, run: { ...window.run, expiresAt: 1 } }), 'detail_expired')
})
