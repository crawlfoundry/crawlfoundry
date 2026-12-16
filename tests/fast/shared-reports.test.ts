import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SharedReport, SharedReportIndex, ReleaseCommand } from '@crawlfoundry/contracts/shared-reports'

const summary = {
  key: 'a'.repeat(64),
  title: 'Ergebnisse',
  domain: 'garten.example',
  period: { from: '2026-03-01', to: '2026-03-31' },
}
const section = { heading: 'Sichtbarkeit', text: 'Mehr Seiten gefunden.', date: '2026-03-31' }
const ready = { ...summary, intro: 'Einleitung', language: 'de', sections: [section] }

await test('the customer contract permits only explicitly projected report fields', () => {
  assert.deepEqual(SharedReport.parse(ready), ready)
  assert.ok(SharedReportIndex.safeParse({ items: [summary], more: false }).success)
  assert.ok(!SharedReportIndex.safeParse({ items: [ready], more: false }).success)
  for (const key of ['actor', 'workspaceId', 'customerId', 'note', 'raw', 'costCents', 'version']) {
    assert.ok(!SharedReport.safeParse({ ...ready, [key]: 'private' }).success)
  }
  assert.ok(!SharedReport.safeParse({ ...ready, sections: [{ ...section, source: 'private' }] }).success)
  assert.ok(!SharedReport.safeParse({ ...ready, sections: [] }).success)
})

await test('an explicit release is bound to the displayed report and site revisions', () => {
  const command = {
    id: crypto.randomUUID(),
    version: 1,
    siteRevision: 4,
    action: 'release',
    confirmed: true,
  }
  assert.deepEqual(ReleaseCommand.parse(command), command)
  for (const invalid of [
    { confirmed: false },
    { confirmed: undefined },
    { version: -1 },
    { siteRevision: undefined },
    { amount: 100 },
    { organizationId: crypto.randomUUID() },
    { action: 'publish' },
  ]) {
    assert.ok(!ReleaseCommand.safeParse({ ...command, ...invalid }).success)
  }
})
