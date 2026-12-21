import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MailMessage } from '@crawlfoundry/contracts/mail'
import { SupportReport } from '@crawlfoundry/contracts/support'
import { supportMail, supportRecipient } from '@crawlfoundry/core/support'

const facts = {
  kind: 'bug' as const,
  message: 'Der Export <script>alert(1)</script> & "Liste"\nbricht ab.',
  page: '/o/studio/w/garten/audit',
  origin: 'https://app.example',
  name: 'Mara <Admin>',
  email: 'mara@studio.example',
  organization: 'Studio & Co',
  workspace: 'garten.example',
  at: Date.UTC(2026, 11, 19, 9, 30),
}

await test('a problem report mail carries the facts once, escapes HTML and passes the outbox rules', () => {
  const mail = supportMail(facts)
  assert.ok(
    MailMessage.safeParse({ key: 'support:x:1:1', to: 'ops@example.com', ...mail }).success,
    'outbox contract',
  )
  assert.doesNotMatch(mail.subject, /[\r\n]/)
  assert.match(mail.subject, /^Crawl Foundry · Bug · Der Export/)
  for (const part of [
    'Bug melden / Bug report',
    'mara@studio.example',
    'Studio & Co',
    'garten.example',
    '/o/studio/w/garten/audit',
    '2026-12-19T09:30:00.000Z (UTC)',
  ])
    assert.ok(mail.text.includes(part), part)
  assert.ok(mail.text.endsWith(facts.message))
  assert.ok(mail.html.includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;Liste&quot;'))
  assert.ok(mail.html.includes('Mara &lt;Admin&gt;'))
  assert.doesNotMatch(mail.html, /<script|<Admin>/)
  // The last refusals before the report and the release find the log lines.
  const id = '7f3a9c21-5d0e-4b8a-9a11-2f6c0f1e9b40'
  const traced = supportMail({
    ...facts,
    version: '0.0.2',
    problems: [{ code: 'rate_limited', reference: id, at: facts.at - 1000, page: '/tools/prompts' }],
  })
  assert.ok(traced.text.includes('Version: 0.0.2'))
  assert.ok(
    traced.text.includes(
      'Problem 1: rate_limited · ' + id + ' · 2026-12-19T09:29:59.000Z (UTC) · /tools/prompts',
    ),
  )
  assert.ok(mail.text.includes('Version: –'))
  const help = supportMail({ ...facts, kind: 'help', organization: undefined, workspace: undefined })
  assert.match(help.text, /Hilfe anfordern \/ Help request/)
  assert.match(help.text, /Workspace: –/)
})

await test('reports accept a plain path and a bounded description only', () => {
  const base = { kind: 'help', message: 'Wie lese ich den Bericht?', page: '/dashboard' }
  assert.equal(
    SupportReport.parse({ ...base, message: '  ' + base.message + '  ' }).message,
    base.message,
  )
  for (const page of ['/a?token=1', '/a#secret', 'https://evil.example/', '/a b', '/a\nb', ''])
    assert.equal(SupportReport.safeParse({ ...base, page }).success, false, page)
  assert.equal(SupportReport.safeParse({ ...base, message: 'kurz' }).success, false)
  assert.equal(SupportReport.safeParse({ ...base, message: 'x'.repeat(4001) }).success, false)
  assert.equal(SupportReport.safeParse({ ...base, kind: 'wish' }).success, false)
  assert.equal(SupportReport.safeParse({ ...base, organizationId: 'x' }).success, false)
  // Problems carry code, request ID, time and a plain path, never more than three or a text.
  const problem = { code: 'conflict', reference: crypto.randomUUID(), at: 1, page: '/dashboard' }
  assert.equal(SupportReport.safeParse({ ...base, problems: [problem] }).success, true)
  assert.equal(
    SupportReport.safeParse({ ...base, problems: [{ code: 'network', at: 1, page: '/' }] }).success,
    true,
  )
  for (const bad of [
    { ...problem, page: '/a?token=1' },
    { ...problem, code: 'boom' },
    { ...problem, message: 'Server said no' },
    { ...problem, reference: 'not-a-uuid' },
  ])
    assert.equal(SupportReport.safeParse({ ...base, problems: [bad] }).success, false)
  assert.equal(SupportReport.safeParse({ ...base, problems: Array(4).fill(problem) }).success, false)
})

await test('the recipient comes from the operator and must be a single valid address', () => {
  assert.equal(supportRecipient(undefined), undefined)
  assert.equal(supportRecipient(''), undefined)
  assert.equal(supportRecipient('support@crawlfoundry.example'), 'support@crawlfoundry.example')
  for (const bad of [
    'a@b.example, c@d.example',
    'Ops <ops@example.com>',
    'ops@example.com\r\nBcc: x@y.z',
  ])
    assert.throws(() => supportRecipient(bad))
})
