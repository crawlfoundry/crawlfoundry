import { supplyMail } from '../../packages/core/src/operator-notice.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { createRelay } from '../../apps/server/src/connect-relay.ts'
import { reportHtml } from '../../packages/core/src/connect-relay/report-mail-html.ts'
import type { connectLinks, Database } from '@crawlfoundry/database'
import { proveOrigin } from '../../packages/core/src/connect-relay/origin.ts'
import { identity, contexts, signed } from '../../packages/core/src/connect-relay/signature.ts'
import { connectMessages } from '../../apps/web/src/connect-messages.ts'
import {
  ConnectMail,
  ConnectMailReady,
  ConnectMailSend,
  ConnectMailSendReply,
  ReportReceipt,
  ConnectMailTemplate,
  LinkCall,
} from '@crawlfoundry/contracts/connect-link'

await test('Connect mail keeps the original call and negotiates templates separately', () => {
  const ready = { action: 'mail-ready' }
  assert.deepEqual(LinkCall.parse(ready), ready)
  assert.ok(LinkCall.safeParse({ ...ready, templates: true }).success)
  assert.ok(!LinkCall.safeParse({ ...ready, templates: false }).success)
  assert.ok(!ConnectMailReady.safeParse({ ready: true, templates: ['invite'] }).success)
  const notice = { action: 'mail', event: randomUUID(), language: 'de', template: 1 }
  assert.deepEqual(ConnectMail.parse(notice), notice)
  assert.ok(!LinkCall.safeParse({ ...notice, to: 'recipient@example.org' }).success)
  assert.ok(!ConnectMailSendReply.safeParse({ state: 'sent', code: '000000' }).success)
  assert.ok(!ConnectMailSendReply.safeParse({ state: 'refused', reason: 'balance' }).success)
})

await test('member alerts contain only fixed events, a host and a count', () => {
  const valid = {
    action: 'mail-send',
    template: 'alert',
    event: randomUUID(),
    to: 'member@example.org',
    language: 'de',
    type: 'threshold_reached',
    domain: 'shop.example',
    count: 1,
  }
  assert.deepEqual(LinkCall.parse(valid), valid)
  assert.ok(LinkCall.safeParse({ ...valid, template: 'digest', count: 25 }).success)
  for (const extra of [
    { count: 2 },
    { template: 'digest', count: -1 },
    { type: 'report' },
    { title: 'Private' },
    { url: 'https://other.example' },
    { domain: 'https://other.example' },
    { domain: 'team@shop.example' },
    { domain: 'shop.example/path' },
    { domain: 'shop.example\\nHeader' },
    { customer: 'Private' },
    { score: 60 },
  ])
    assert.ok(!LinkCall.safeParse({ ...valid, ...extra }).success)
})

await test('link templates carry neither a destination nor free copy', () => {
  const base = {
    action: 'mail-send',
    event: randomUUID(),
    to: 'test@example.com',
    originHash: 'a'.repeat(64),
    language: 'de',
  }
  for (const fields of [
    { template: 'invite', token: 'A'.repeat(43) },
    { template: 'handover', token: ['0123', '4567', '89AB', 'CDEF'].join('-') },
    { template: 'received' },
  ]) {
    const valid = { ...base, ...fields }
    assert.ok(LinkCall.safeParse(valid).success)
    for (const name of [
      'Küste Nord',
      'Sparkasse Sicherheit Konto jetzt bestätigen',
      'x'.repeat(61),
      'ab\ncd',
      'Küste\r',
      'example.org',
      'https://example.org',
      'me@example.org',
      '+49 1234',
      'Telefon ０１２',
      '<a>',
      'a\u202eb',
      'Parkweg 15',
    ])
      assert.ok(!LinkCall.safeParse({ ...valid, name }).success)
    for (const extra of [
      { url: 'https://evil.example' },
      { origin: 'https://evil.example' },
      { text: 'copy' },
      { subject: 'pay' },
      { token: '#/../' },
    ])
      assert.ok(!LinkCall.safeParse({ ...valid, ...extra }).success)
  }
  assert.ok(!LinkCall.safeParse({ ...base, template: 'invite' }).success)
  assert.ok(!LinkCall.safeParse({ ...base, template: 'handover', token: 'A'.repeat(43) }).success)
  assert.ok(!LinkCall.safeParse({ ...base, template: 'received', token: 'A'.repeat(43) }).success)
})

await test('proof signs the current link, installation, epoch, nonce and public HTTPS origin', async () => {
  const own = identity()
  const caller = {
    link: randomUUID(),
    installation: randomUUID(),
    epoch: randomUUID(),
    key: own.keyHash,
  }
  const origin = 'https://studio.example'
  let calls = 0
  const check = (url: string, change: object = {}) =>
    proveOrigin(
      caller,
      url,
      own.publicKey,
      (request) =>
        new Promise<string>((resolve) => {
          calls++
          assert.equal(request.url, origin + '/.well-known/crawl-foundry-origin')
          assert.equal(request.onRedirect, undefined)
          const nonce = request.headers?.['x-crawl-challenge']
          assert.ok(nonce)
          resolve(
            JSON.stringify({
              signature: signed(own, contexts.origin, { ...caller, origin, nonce, ...change }),
            }),
          )
        }),
    )
  for (const url of [
    'http://studio.example',
    'https://localhost',
    'https://team.local',
    'https://10.1.1.1',
    'https://[::1]',
    'https://user@studio.example',
    'https://studio.example:444',
    'https://studio.example/path',
  ])
    assert.equal(await check(url), false)
  assert.equal(calls, 0)
  assert.equal(await check(origin), true)
  for (const change of [
    { origin: 'https://elsewhere.example' },
    { link: randomUUID() },
    { epoch: randomUUID() },
    { installation: randomUUID() },
    { nonce: randomUUID() },
  ])
    assert.equal(await check(origin, change), false)
})

await test('both operator views explain stopped codes on a copied connection', () => {
  for (const pair of [connectMessages.cnCopiedText, connectMessages.cnTwiceText]) {
    for (const text of pair) {
      assert.match(text, /Codes/i)
      assert.match(text, /E-?mail/i)
    }
  }
})

await test('both guides disclose the recipient and retention in both languages', async () => {
  for (const directory of ['docs/public/', 'docs/public/de/']) {
    for (const file of ['connect.md', 'installation.md']) {
      const guide = await readFile(new URL('../../' + directory + file, import.meta.url), 'utf8')
      assert.match(guide, /Resend[^\n]*30 (?:Tage|days)/)
      assert.match(guide, /Sperrliste|until unblocked/)
      assert.doesNotMatch(guide, /Delivery is still disabled|Der Versand ist noch gesperrt/)
    }
  }
})

await test('every account template accepts only its own fields', () => {
  const input = { action: 'mail-send', event: randomUUID(), language: 'en', to: ' User@Example.org ' }
  for (const template of ConnectMailTemplate.options) {
    const required = ['code', 'reset', 'address'].includes(template)
    const bare = { ...input, template }
    const coded = { ...bare, code: template === 'reset' ? '23456789ABCD' : '001234' }
    if (required)
      assert.ok(
        !LinkCall.safeParse({ ...bare, code: template === 'reset' ? '001234' : '23456789ABCD' }).success,
      )
    const valid = required ? coded : bare
    assert.equal(ConnectMailSend.parse(valid).to, 'User@Example.org')
    assert.ok(LinkCall.safeParse(valid).success)
    assert.ok(!LinkCall.safeParse(required ? bare : coded).success)
    for (const extra of [
      { code: '12345' },
      { code: '1234567' },
      { code: '12 345' },
      { code: 123456 },
      { to: 'one@example.org, two@example.org' },
      { to: 'a'.repeat(250) + '@example.org' },
      { language: 'fr' },
      { event: 'bad' },
      { token: 'access' },
      { link: 'https://example.org' },
      { subject: 'hello' },
      { sender: 'attacker@example.org' },
      { html: '<b>test</b>' },
      { text: 'test' },
    ])
      assert.ok(!LinkCall.safeParse({ ...valid, ...extra }).success)
  }
})

await test('report forms and answers have their own nonce and never allow arbitrary inline code', async () => {
  const { app } = createRelay({
    config: {
      mode: 'pairing-only',
      cloud: 'https://app.example.com',
      identity: identity(),
      nextPublicKey: null,
    },
    db: {} as Database,
    store: {} as connectLinks.RelayStore,
  })
  const nonces = new Set<string>()
  for (const method of ['GET', 'POST']) {
    const response = await app.request('/v1/mail/reports', {
      method,
      headers: { 'accept-language': 'de-DE,en' },
    })
    assert.equal(response.status, method === 'GET' ? 200 : 400)
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
    const body = await response.text()
    const nonce = body.match(/<style nonce="([^"]+)"/)?.[1] ?? assert.fail()
    nonces.add(nonce)
    const policy = response.headers.get('content-security-policy') ?? ''
    assert.ok(policy.includes("script-src 'nonce-" + nonce + "'"))
    assert.ok(policy.includes("style-src 'nonce-" + nonce + "'"))
    assert.doesNotMatch(policy, /unsafe-inline/)
    assert.match(body, /<html lang="de">/)
    if (method === 'GET') assert.ok(body.includes('<script nonce="' + nonce + '">'))
    else assert.doesNotMatch(body, /<script|<form/)
  }
  assert.equal(nonces.size, 2)
})

await test('report HTML escapes foreign labels and link attributes without changing the text', () => {
  const foreign = 'A & B "><img src=x>'
  const link = 'https://example.org/#" onclick="bad'
  const lines = [foreign, foreign, foreign, foreign, foreign, link, foreign, link, foreign, link]
  const before = [...lines]
  const html = reportHtml('de', 'confirm', lines)
  assert.deepEqual(lines, before)
  assert.doesNotMatch(html, /<img|onclick="/)
  assert.equal(html.split('A &amp; B &quot;&gt;&lt;img src=x&gt;').length - 1, 8)
  assert.equal(html.split('href="https://example.org/#&quot; onclick=&quot;bad"').length - 1, 3)
  assert.match(reportHtml('en', 'report', [foreign, link, foreign]), />Open report<\/a>/)
})

await test('customer mail has a strict target and never accepts a supplied URL, note, figure or attachment', () => {
  const confirm = {
    action: 'mail-send',
    event: randomUUID(),
    language: 'de',
    to: 'reports@example.org',
    template: 'confirm',
    domain: 'garten.example',
    organization: randomUUID(),
    originHash: 'a'.repeat(64),
  }
  const report = { ...confirm, template: 'report', linkId: 'A'.repeat(12), token: 'B'.repeat(43) }
  for (const item of [confirm, report]) {
    assert.deepEqual(LinkCall.parse(item), item)
    for (const agency of [
      'Küste Nord',
      'example.org',
      'www.example.org',
      'mail@example.org',
      'Foo\nLink',
      'A'.repeat(61),
      'Street 123',
      'https://shop.example',
      'shop。example',
      'A\u202eB',
    ])
      assert.ok(!LinkCall.safeParse({ ...item, agency }).success)
    for (const extra of [
      { domain: 'a@b.example' },
      { domain: 'https://shop.example' },
      { domain: 'shop.example/path' },
      { domain: 'shop.example:443' },
      { domain: 'a'.repeat(65) + '.example' },
      { domain: '127.0.0.1' },
      { note: 'Hi' },
      { pdf: true },
      { url: 'https://other.example' },
      { count: 1 },
      { title: 'Name' },
      { replyTo: 'other@example.org' },
      { senderName: 'Other' },
    ])
      assert.ok(!LinkCall.safeParse({ ...item, ...extra }).success)
  }
  assert.ok(!LinkCall.safeParse({ ...confirm, token: report.token }).success)
  assert.ok(!LinkCall.safeParse({ ...report, token: '#wrong' }).success)
  assert.ok(!LinkCall.safeParse({ ...report, linkId: '../wrong' }).success)
  const receipt = { action: 'mail-receipt', event: report.event }
  assert.deepEqual(LinkCall.parse(receipt), receipt)
  assert.ok(!LinkCall.safeParse({ ...receipt, to: report.to }).success)
  assert.ok(!LinkCall.safeParse({ ...receipt, event: 'unknown' }).success)
  assert.deepEqual(ReportReceipt.options, ['missing', 'sent', 'rejected', 'unclear'])
  assert.deepEqual(ConnectMailSendReply.parse({ state: 'unclear' }), { state: 'unclear' })
  assert.ok(!ConnectMailSendReply.safeParse({ state: 'unclear', reason: 'unavailable' }).success)
  assert.ok(LinkCall.safeParse({ action: 'mail-reports' }).success)
  assert.ok(!LinkCall.safeParse({ action: 'mail-reports', to: report.to }).success)
})

await test('the mail about the purchase limit names amount, effect and way out', () => {
  const month = Date.UTC(2026, 11, 1),
    near = supplyMail({ percent: 80, used: 41050, limit: 50000, month })
  assert.match(near.subject, /82 %/)
  assert.match(near.text, /410,50\s€ von 500,00\s€[^]*2027-01-01[^]*€410\.50 of €500\.00/)
  assert.match(
    supplyMail({ percent: 100, used: 49900, limit: 50000, month }).text,
    /abgelehnt[^]*refused/,
  )
  const missing = supplyMail({ percent: 0, used: 0, limit: 0, month })
  assert.match(missing.subject, /missing/)
  assert.match(missing.text, /keine Einkaufsgrenze[^]*limit-connect[^]*no purchase limit/)
})
