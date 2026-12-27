import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { connectLinks, type Database } from '@crawlfoundry/database'
import { ConnectMail, LinkStatus } from '@crawlfoundry/contracts/connect-link'
import { composeMail, MailError, type SmtpMessage } from '@crawlfoundry/core/mail'
import { logOutput } from '@crawlfoundry/core/log'
import { createRelay } from '../../apps/server/src/connect-relay.ts'
import { linkClient } from '../../packages/core/src/connect-relay/client.ts'
import type { RelayConfig } from '../../packages/core/src/connect-relay/config.ts'
import type { supplierAccount } from '../../packages/core/src/connect-relay/supplier.ts'
import type { TestSystem } from '../setup.ts'
import { value } from './connect-link-fixture.ts'

type Client = ReturnType<typeof linkClient>
type Link = Parameters<typeof linkClient>[2] & { client: Client }

export async function checkMail({
  admin,
  fixture,
  db,
  config,
  supplier,
  pinned,
  a,
  b,
  connect,
  wallet,
}: Pick<TestSystem, 'admin' | 'fixture'> & {
  db: Database
  config: RelayConfig
  supplier: ReturnType<typeof supplierAccount>
  pinned: Parameters<typeof linkClient>[1]
  a: Link
  b: Link
  connect: () => Promise<Link>
  wallet: (org: string) => Promise<{ balance: number; reserved: number }>
}) {
  const messages: SmtpMessage[] = []
  const withMail = {
    ...config,
    mail: {
      origin: 'https://connect.example',
      sender: 'notice@separate.example',
      host: 'smtp.separate.example',
      port: 465,
      security: 'tls' as const,
      username: 'test',
      password: 'test',
    },
  }
  let smtpFailure: MailError | undefined
  let attempts = 0
  const startMail = () =>
    createRelay({
      config: withMail,
      db,
      store: connectLinks.relayStore(db),
      supplier,
      mailSender: (_, message, options) => {
        attempts++
        if (smtpFailure) return Promise.reject(smtpFailure)
        messages.push(message)
        options?.receipt?.('QUEUE123')
        return Promise.resolve()
      },
    }).app
  let service = startMail()
  const direct = async (path: string, body: unknown) => {
    const result = await service.request(path, { method: 'POST', body: JSON.stringify(body) })
    return { status: result.status, body: (await result.json()) as unknown }
  }
  const client = linkClient(direct, pinned, a)
  const notice = { action: 'mail', event: randomUUID(), template: 2, language: 'en' } as const
  const offered = client.mailReady
  const disabled = { state: 'refused', reason: 'mail_unavailable' }
  assert.equal(await offered(), false)
  assert.deepEqual(await client.mail(notice), disabled)
  for (const extra of [
    { template: 6 },
    { template: 'password' },
    { template: 'invite' },
    { template: 'code' },
    { template: 'verify' },
    { language: 'fr' },
    { to: 'third@example.com' },
    { link: 'https://example.com' },
    { text: 'extra' },
  ]) {
    const invalid = { ...notice, ...extra }
    assert.equal(ConnectMail.safeParse(invalid).success, false)
    const response = await direct('/v1/link', { envelope: { call: invalid } })
    assert.equal(response.status, 400)
    assert.deepEqual(response.body, { error: 'invalid_request', reason: 'own_mail_server_required' })
  }
  const release = (enabled: boolean) =>
    admin.query(`CREATE OR REPLACE FUNCTION billing.connect_mail_released() RETURNS boolean
        LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT ${enabled ? 'true' : 'false'} $$`)
  const verify = (yes: boolean) =>
    admin.query('UPDATE auth."user" SET "emailVerified"=$2 WHERE id=$1', [fixture.owner.subject, yes])
  const payer = await value<{ email: string; verified: boolean }>(
    admin,
    `jsonb_build_object('email', email, 'verified', "emailVerified") FROM auth."user" WHERE id=$1`,
    [fixture.owner.subject],
  )
  const before = await wallet(fixture.org)
  const output: string[] = []
  const previous = logOutput.write
  logOutput.write = (line) => {
    output.push(line)
  }
  try {
    await release(true)
    await verify(false)
    assert.equal(await offered(), false)
    assert.deepEqual(await client.mail(notice), { state: 'refused', reason: 'forbidden' })
    await verify(true)
    assert.deepEqual(await a.client.mail(notice), disabled, 'no separate SMTP account')
    assert.equal(await offered(), true)
    // LinkStatus retains the strict pre-mail product schema.
    const status = await client.status()
    assert.deepEqual(LinkStatus.parse(status), status)
    assert.ok(status.products.every((product) => product.product !== 'mail'))
    assert.equal(
      LinkStatus.safeParse({
        ...status,
        products: [{ product: 'mail', supplier: 'connect', blocked: false }],
      }).success,
      false,
    )
    smtpFailure = new MailError('connection')
    assert.deepEqual(await client.mail(notice), { state: 'pending' })
    assert.ok(output.some((line) => line.includes('connect.mail_failed') && line.includes('connection')))
    smtpFailure = undefined
    const lost = linkClient(
      async (path, body) => {
        await direct(path, body)
        return { status: 502, body: null }
      },
      pinned,
      a,
    )
    await assert.rejects(lost.mail(notice))
    service = startMail()
    assert.deepEqual(await client.mail(notice), { state: 'sent' })
    assert.equal(messages.length, 1)
    const first = messages[0]!
    assert.equal(first.to, payer.email)
    assert.match(first.subject, /audit/)
    assert.match(
      composeMail(withMail.mail.sender, first),
      /List-Unsubscribe-Post: List-Unsubscribe=One-Click/,
    )
    const stored = await value<string>(
      admin,
      'row_to_json(m)::text FROM billing.connect_mail m WHERE event_id=$1',
      [notice.event],
    )
    assert.ok(!stored.includes(payer.email))
    assert.match(stored, /QUEUE123/)
    const foreign = linkClient(direct, pinned, { ...b, link: a.link })
    await assert.rejects(foreign.mail(notice))
    assert.equal(messages.length, 1)
    const another = () => client.mail({ ...notice, event: randomUUID() })
    const second = linkClient(direct, pinned, await connect())
    const limited = { state: 'refused', reason: 'limit_reached' }
    for (let i = 1; i < 40; i++) assert.deepEqual(await another(), { state: 'sent' })
    assert.deepEqual(await another(), limited)
    assert.deepEqual(await second.mail({ ...notice, event: randomUUID() }), limited)
    const warning = (via: Client, template: 4 | 5) =>
      via.mail({ ...notice, event: randomUUID(), template })
    for (let i = 0; i < 9; i++) assert.deepEqual(await warning(client, 4), { state: 'sent' })
    const last = await Promise.all([warning(client, 5), warning(second, 5)])
    assert.ok(last.some((r) => r.state === 'refused' && r.reason === 'limit_reached'))
    assert.equal(messages.length, 50)
    assert.deepEqual(await warning(second, 4), limited)
    assert.equal(attempts, 51)
    const path = new URL(first.unsubscribe!).pathname
    const change = async (url: string) =>
      (await service.request(url, { method: 'POST', body: 'List-Unsubscribe=One-Click' })).text()
    assert.match(await change(path.replace(/[a-f0-9]{64}$/, '0'.repeat(64))), /gilt nicht mehr/)
    assert.match(await change(path), /Hinweise wieder senden/)
    assert.equal(await second.mailReady(), false)
    assert.equal(await offered(), false)
    assert.deepEqual(await another(), { state: 'refused', reason: 'forbidden' })
    assert.match(await change(path + '?resume=1'), /wieder Hinweise/)
    assert.equal(await offered(), true)
    assert.equal(await second.mailReady(), true)
    assert.deepEqual(await wallet(fixture.org), before)
    assert.ok(output.some((line) => line.includes('connect.call')))
    assert.ok(!output.join('').includes(payer.email))
  } finally {
    logOutput.write = previous
    await release(false)
    await verify(payer.verified)
  }
}
