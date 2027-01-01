import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  SharedReport,
  SharedReportIndex,
  ReleaseCommand,
  ReportReply,
  ReportPreview,
} from '@crawlfoundry/contracts/shared-reports'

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

await test('only a question carries plain text and personal feedback never enters previews', () => {
  const question = { kind: 'question', text: '<b>Why?</b>' }
  assert.deepEqual(ReportReply.parse({ ...question, text: '  ' + question.text + '  ' }), question)
  assert.ok(ReportReply.safeParse({ ...question, text: 'a'.repeat(1000) }).success)
  for (const invalid of [
    { ...question, kind: 'approve' },
    { ...question, text: '   ' },
    { ...question, text: 'a'.repeat(1001) },
    { ...question, userId: 'other' },
  ])
    assert.equal(ReportReply.safeParse(invalid).success, false)
  const answer = { approved: true, questions: 3 }
  assert.deepEqual(SharedReport.parse({ ...ready, answer }).answer, answer)
  const preview = ReportPreview.parse({
    title: ready.title,
    language: ready.language,
    period: ready.period,
    domain: ready.domain,
    intro: ready.intro,
    sections: ready.sections,
  })
  assert.equal(ReportPreview.safeParse({ ...preview, answer }).success, false)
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
