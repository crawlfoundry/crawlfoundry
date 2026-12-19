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
