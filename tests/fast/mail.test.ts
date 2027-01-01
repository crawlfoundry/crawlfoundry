import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { MailMessage, MailSettingsInput, RemoveMailSettings } from '@crawlfoundry/contracts/mail'
import { connectionKey } from '@crawlfoundry/core'
import {
  checkSmtp,
  composeMail,
  MailError,
  mailKey,
  sendSmtp,
  type SmtpConfig,
} from '@crawlfoundry/core/mail'
import { mountedMailKey } from '@crawlfoundry/worker/mail'
import { derivedMailKey } from '../../deploy/mail.ts'
import { fakeSmtp } from '../smtp.ts'

const message = {
  key: 'report:1',
  to: 'team@studio.example',
  subject: 'Wochenbericht für Garten',
  text: 'Hallo\r\n.\r\nZeile',
}
const local = { resolve: () => Promise.resolve('127.0.0.1'), plaintext: true, timeout: 5000 }
function config(port: number, change: Partial<SmtpConfig> = {}): SmtpConfig {
  return {
    host: 'smtp.studio.example',
    port,
    security: 'starttls',
    username: 'relay',
    password: 'pa55:Secret',
    sender: 'reports@studio.example',
    ...change,
  }
}

await test('messages reject header injection and unsafe markup', () => {
  assert.ok(MailMessage.safeParse(message).success)
  for (const change of [
    { subject: 'Hello\r\nBcc: victim@example.com' },
    { subject: 'Hello\nX: 1' },
    { to: 'team@studio.example\r\nBcc: victim@example.com' },
    { to: 'team@studio.example>' },
    { key: 'with space' },
    { html: '<p onclick="x()">Hi</p>' },
    { html: '<script>alert(1)</script>' },
    { html: '<a href="javascript:alert(1)">x</a>' },
    { html: '<img src=x>' },
    { html: '<!-- x --><p>a</p>' },
  ])
    assert.equal(MailMessage.safeParse({ ...message, ...change }).success, false, JSON.stringify(change))
  assert.ok(
    MailMessage.safeParse({ ...message, html: '<p>Hi <a href="https://x.example/a">link</a><br/></p>' })
      .success,
  )
  const settings = { version: 0, host: 'smtp.example', port: 587, security: 'starttls', username: null }
  assert.equal(
    MailSettingsInput.safeParse({ ...settings, sender: 'a@b.example\r\nX: y' }).success,
    false,
  )
  assert.equal(
    MailSettingsInput.safeParse({ ...settings, sender: 'a@b.example', host: 'a b' }).success,
    false,
  )
  assert.throws(
    () => composeMail('a@b.example', { id: 'x', ...message, to: 'a@b.example\nX: y' }),
    MailError,
  )
  const raw = composeMail('a@b.example', { id: 'x', ...message })
  assert.match(raw, /^Subject: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/m)
  assert.equal(raw.split('\r\n\r\n')[0]?.split('\r\n').length, 8)
})

await test('a loopback relay receives the message with the stored credentials', async () => {
  await using smtp = await fakeSmtp()
  await sendSmtp(config(smtp.port), { id: 'm1', ...message }, local)
  const token = smtp.commands.find((c) => c.startsWith('AUTH PLAIN '))?.slice(11)
  assert.equal(Buffer.from(token ?? '', 'base64').toString(), '\0relay\0pa55:Secret')
  assert.deepEqual(
    smtp.commands.filter((c) => /^(MAIL|RCPT)/.test(c)),
    ['MAIL FROM:<reports@studio.example>', 'RCPT TO:<team@studio.example>'],
  )
  assert.equal(smtp.messages.length, 1)
  assert.match(smtp.messages[0] ?? '', /^Message-ID: <m1@studio\.example>$/m)
  await using login = await fakeSmtp({ capabilities: ['AUTH LOGIN'] })
  await sendSmtp(config(login.port), { id: 'm2', ...message }, local)
  assert.equal(Buffer.from(login.commands[3] ?? '', 'base64').toString(), 'pa55:Secret')
})

await test('SMTP checks have a single deadline and disclose only the failed step', async () => {
  await using relay = await fakeSmtp()
  assert.equal(await checkSmtp(config(relay.port), local), null)
  assert.equal(relay.messages.length, 0)
  assert.equal(
    relay.commands.some((line) => /^(RCPT|DATA)/.test(line)),
    false,
  )
  assert.equal(
    await checkSmtp(config(relay.port), {
      resolve: () => Promise.reject(new Error('private detail')),
    }),
    'dns',
  )
  assert.equal(
    await checkSmtp(config(relay.port), {
      timeout: 20,
      resolve: () => new Promise<string>(() => {}),
    }),
    'timeout',
  )
  await using stalled = await fakeSmtp({ reply: () => '250-wait' })
  assert.equal(await checkSmtp(config(stalled.port), { ...local, timeout: 100 }), 'timeout')
  assert.equal(await checkSmtp(config(relay.port), { ...local, plaintext: false }), 'tls')
  for (const [command, code, reason] of [
    ['EHLO', '421', 'connect'],
    ['AUTH', '535', 'auth'],
    ['MAIL', '550', 'sender'],
    // A server that is busy says nothing about the password or the sender.
    ['AUTH', '454', 'connect'],
    ['MAIL', '451', 'connect'],
  ] as const) {
    await using broken = await fakeSmtp({
      reply: (line) => (line.startsWith(command) ? code + ' private detail' : undefined),
    })
    assert.equal(await checkSmtp(config(broken.port), local), reason)
    assert.equal(broken.messages.length, 0)
  }
})

await test('the password never travels without TLS and private servers are refused', async () => {
  await using smtp = await fakeSmtp()
  // The relay does not offer STARTTLS. Delivery stops before any credential is sent.
  await assert.rejects(
    sendSmtp(config(smtp.port), { id: 'm1', ...message }, { ...local, plaintext: false }),
    (e) => e instanceof MailError && e.failure === 'tls',
  )
  assert.deepEqual(smtp.commands, ['EHLO localhost'])
  for (const host of ['127.0.0.1', 'localhost', '10.0.0.5'])
    await assert.rejects(
      sendSmtp(config(smtp.port, { host }), { id: 'm1', ...message }),
      (e) => e instanceof MailError && e.failure === 'setup',
    )
  await assert.rejects(
    sendSmtp(
      config(smtp.port),
      { id: 'm1', ...message },
      { ...local, resolve: () => Promise.resolve('203.0.113.7') },
    ),
    (e) => e instanceof MailError && e.failure === 'setup',
  )
  await using refusing = await fakeSmtp({
    reply: (line) => (line.startsWith('RCPT') ? '550 no such user' : undefined),
  })
  await assert.rejects(
    sendSmtp(config(refusing.port), { id: 'm1', ...message }, local),
    (e) => e instanceof MailError && e.failure === 'rejected' && !e.uncertain,
  )
  await using denied = await fakeSmtp({
    reply: (line) => (line.startsWith('AUTH') ? '535 bad credentials' : undefined),
  })
  await assert.rejects(
    sendSmtp(config(denied.port), { id: 'm1', ...message }, local),
    (e) => e instanceof MailError && e.failure === 'auth',
  )
})

await test('only an explicit refusal after DATA permits another submission', async () => {
  for (const dataReply of ['451 try later', '550 refused', null]) {
    await using smtp = await fakeSmtp({ dataReply })
    await assert.rejects(
      sendSmtp(config(smtp.port), { id: 'm1', ...message }, local),
      (error) => error instanceof MailError && error.uncertain === (dataReply === null),
    )
    assert.equal(smtp.messages.length, 1)
  }
})

await test('removal contracts require explicit confirmation and compose isolates the mail worker and derived key', async () => {
  assert.ok(RemoveMailSettings.safeParse({ version: 0, confirmed: true }).success)
  for (const invalid of [
    {},
    { version: 0 },
    { version: 0, confirmed: false },
    { version: -1, confirmed: true },
    { version: 1, confirmed: true, extra: 1 },
  ])
    assert.equal(RemoveMailSettings.safeParse(invalid).success, false, JSON.stringify(invalid))

  const compose = await readFile(resolve('deploy/templates/compose.yaml'), 'utf8')
  const [servicesBlock = '', tail = ''] = compose.split(/\nsecrets:\s*\n/)
  const blocks = servicesBlock.split(/\n {2}(?=[a-z]+:\s*\n)/)
  const mailBlock = blocks.find((block) => block.startsWith('mail:\n'))
  assert.ok(mailBlock)
  assert.match(mailBlock, /image: \$\{CF_WORKER_IMAGE:\?\}/)
  assert.match(mailBlock, /CF_TASK: mail/)
  assert.match(mailBlock, /CF_EPOCH: \$\{CF_EPOCH:\?\}/)
  assert.match(mailBlock, /CF_DB_HOST: postgres/)
  assert.match(mailBlock, /networks: \[state, mail-outbound\]/)
  assert.match(mailBlock, /secrets: \[worker, mail\]/)
  assert.match(mailBlock, /test -f \/tmp\/cf-ready/)
  assert.doesNotMatch(
    mailBlock,
    /signing|secrets:\s*\[[^\]]*\b(app|auth|postgres|valkey)\b|ports:|volumes:|\/srv\/crawl\/bridge/,
  )
  for (const other of blocks.filter((block) => !block.startsWith('mail:\n'))) {
    assert.doesNotMatch(other, /mail-outbound|\bmail\b/)
  }
  assert.match(tail, /mail: \{ file: \.\/secrets\/mail \}/)
  assert.match(tail, /mail-outbound:\s*\n\s+driver: bridge/)

  const signing = randomBytes(32).toString('hex')
  const epoch = randomUUID()
  const expected = mailKey(connectionKey(signing, epoch))
  const hex = derivedMailKey(signing, epoch)
  assert.equal(hex, expected.toString('hex'))
  assert.notEqual(hex, signing)

  const staging = resolve('.agent-work/staging')
  await mkdir(staging, { recursive: true })
  const parent = await realpath(staging)
  const dir = await mkdtemp(join(parent, 'mail-secret-'))
  try {
    const file = join(dir, 'mail')
    await writeFile(file, hex + '\n', { flag: 'wx', mode: 0o444 })
    assert.deepEqual(await mountedMailKey(file), expected)
  } finally {
    assert.equal(dirname(dir), parent)
    assert.equal(await realpath(dir), dir)
    await rm(dir, { recursive: true, maxRetries: 3 })
  }
})

await test('SMTP SIZE counts the entire encoded report and never drops invoices', async () => {
  const attachment = {
    name: 'report.pdf',
    type: 'application/pdf',
    content: Buffer.alloc(800).toString('base64'),
  }
  for (const limit of [1000, 10000, 0]) {
    await using smtp = await fakeSmtp({ capabilities: ['AUTH PLAIN', 'SIZE ' + limit] })
    let skipped = 0
    await sendSmtp(
      config(smtp.port),
      { id: 'report', ...message, attachment },
      {
        ...local,
        reportTooLarge: () => {
          skipped++
        },
      },
    )
    assert.equal(skipped, Number(limit === 1000))
    assert.equal(smtp.messages.length, 1)
    assert.equal(smtp.messages[0]?.includes('multipart/mixed'), limit !== 1000)
    await sendSmtp(config(smtp.port), { id: 'invoice', ...message, attachment }, local)
    assert.match(smtp.messages[1] ?? '', /multipart\/mixed/)
  }
})

await test('only a definite size rejection after DATA retries once without the PDF', async () => {
  const attachment = { name: 'report.pdf', type: 'application/pdf', content: 'JVBERi0=' }
  const report = { id: 'report', ...message, attachment }
  for (const rejection of ['552 too large', '554 5.3.4 message exceeds limit']) {
    let count = 0
    const replies = {
      dataReply: '',
      reply(line: string) {
        if (line === 'DATA') replies.dataReply = ++count === 1 ? rejection : '250 queued'
        return undefined
      },
    }
    await using smtp = await fakeSmtp(replies)
    let skipped = 0
    await sendSmtp(config(smtp.port), report, {
      ...local,
      reportTooLarge: () => {
        skipped++
      },
    })
    assert.deepEqual([count, skipped, smtp.messages.length], [2, 1, 2])
    assert.match(smtp.messages[0] ?? '', /multipart\/mixed/)
    assert.doesNotMatch(smtp.messages[1] ?? '', /multipart\/mixed/)
    assert.ok(smtp.messages[1]?.includes(Buffer.from(message.text).toString('base64').slice(0, 60)))
  }
  for (const dataReply of [null, '550 refused', '552 5.2.2 mailbox full', '552 too large']) {
    await using smtp = await fakeSmtp({ dataReply })
    await assert.rejects(sendSmtp(config(smtp.port), report, { ...local, reportTooLarge: () => {} }))
    assert.equal(smtp.messages.length, dataReply === '552 too large' ? 2 : 1)
  }
  await using invoice = await fakeSmtp({ dataReply: '552 too large' })
  await assert.rejects(sendSmtp(config(invoice.port), report, local))
  assert.equal(invoice.messages.length, 1)
})

await test('SMTP streams complete MIME lines and skips a large report without SIZE', async () => {
  await using smtp = await fakeSmtp()
  const file = Buffer.alloc(233472 * 2 + 5, 65)
  const offsets: number[] = []
  const read = (position: number) => {
    offsets.push(position)
    return Promise.resolve(file.subarray(position - 1, position - 1 + 233472).toString('base64'))
  }
  const attachment = {
    name: 'report.pdf',
    type: 'application/pdf',
    bytes: file.length,
    content: await read(1),
    read,
  }
  const report = { id: 'report', ...message, attachment }
  await sendSmtp(config(smtp.port), report, { ...local, reportTooLarge: () => assert.fail() })
  const encoded = smtp.messages[0]?.split('filename="report.pdf"')[1]?.split('\r\n\r\n')[1]
  assert.deepEqual(offsets, [1, 233473, 466945])
  assert.equal(encoded?.split('\r\n--')[0]?.replaceAll('\r\n', ''), file.toString('base64'))
  let skipped = 0
  await sendSmtp(
    config(smtp.port),
    { ...report, attachment: { ...attachment, bytes: 7_000_001 } },
    {
      ...local,
      reportTooLarge: () => {
        skipped++
      },
    },
  )
  assert.equal(skipped, 1)
  assert.equal(offsets.length, 3)
  assert.doesNotMatch(smtp.messages[1] ?? '', /multipart\/mixed/)
})
