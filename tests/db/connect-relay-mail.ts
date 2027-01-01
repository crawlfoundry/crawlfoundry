import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { checkDelivery, signedFeedback, signedMail } from './connect-relay-mail-delivery.ts'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { october } from '../capabilities/reports.ts'
import { reportLinks, sharedReports, storeDocument, reportDelivery } from '@crawlfoundry/core'
import { listScopes, connectInstallation, connectLinks, type Database } from '@crawlfoundry/database'
import { ConnectMail, LinkStatus } from '@crawlfoundry/contracts/connect-link'
import { composeMail, MailError, type SmtpMessage } from '@crawlfoundry/core/mail'
import { logOutput } from '@crawlfoundry/core/log'
import { createRelay } from '../../apps/server/src/connect-relay.ts'
import { ProviderResponse } from '../../packages/core/src/providers/provider-http.ts'
import { digest } from '../../packages/core/src/digest.ts'
import { contexts, signed } from '../../packages/core/src/connect-relay/signature.ts'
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
      apiKey: 're_' + randomBytes(24).toString('hex'),
      addressKey: randomBytes(32).toString('hex'),
      webhookSecret: 'whsec_' + randomBytes(32).toString('base64'),
    },
  }
  let smtpFailure: MailError | undefined
  let uncertain = false
  let attempts = 0
  const transient: SmtpMessage[] = []
  let alertDelayed = false
  let rejectQuestion = true
  let delayed: SmtpMessage | undefined
  const hosts = new Map([['https://studio.example', a]])
  const startMail = () =>
    createRelay({
      config: withMail,
      db,
      store: connectLinks.relayStore(db),
      supplier,
      originSend: ({ url, headers }) =>
        new Promise<string>((resolve) => {
          const origin = new URL(url).origin
          const local = hosts.get(origin) ?? a
          resolve(
            JSON.stringify({
              signature: signed(local.key, contexts.origin, {
                origin,
                link: local.link,
                installation: local.installation,
                epoch: local.epoch,
                key: local.key.keyHash,
                nonce: headers?.['x-crawl-challenge'],
              }),
            }),
          )
        }),
      mailSender: (_, message, options) => {
        attempts++
        if (message.to === 'alert-429@example.org' && message.unsubscribe && !alertDelayed) {
          alertDelayed = true
          return Promise.reject(new ProviderResponse(429))
        }
        if (message.to === 'invite-429@example.org' && !delayed) {
          delayed = message
          return Promise.reject(new ProviderResponse(429))
        }
        if (message.to === 'reject-once@example.org' && rejectQuestion) {
          rejectQuestion = false
          return Promise.reject(new ProviderResponse(422))
        }
        if (smtpFailure) return Promise.reject(smtpFailure)
        if (message.to === 'throttle@example.org' && transient.length < 2) {
          transient.push(message)
          return Promise.reject(new ProviderResponse(transient.length === 1 ? 429 : 503))
        }
        messages.push(message)
        if (uncertain || (message.to === 'uncertain-report@example.org' && message.unsubscribe))
          return Promise.reject(new MailError('timeout', true))
        options?.receipt?.('QUEUE123')
        return Promise.resolve()
      },
    }).app
  let service = startMail()
  const api = signedMail(() => service, config.identity.publicKey)
  assert.deepEqual(await api.offer(a), { ready: false, templates: [] })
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
    admin.query("SELECT billing.set_connect_mail($1,1000,'test')", [enabled])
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
    const other = await connect()
    hosts.set('https://second.example', other)
    const second = linkClient(direct, pinned, other)
    const limited = { state: 'refused', reason: 'limit_reached' }
    for (let i = 1; i < 12; i++) assert.deepEqual(await another(), { state: 'sent' })
    assert.deepEqual(await second.mail({ ...notice, event: randomUUID() }), limited)
    await admin.query('UPDATE billing.connect_grant SET issued_at=issued_at-691200000 WHERE id=$1', [
      a.link,
    ])
    assert.deepEqual(await another(), limited)
    const credit = async (grant: string) => {
      const payment = randomUUID()
      await admin.query(
        `INSERT INTO billing.checkout(id,organization_id,beneficiary,epoch,request_id,provider,mode,
          account,currency,price_version,tax_version,net,tax,gross,created_at,expires_at,payment_id,paid_at)
         SELECT $2,organization_id,approver,epoch,gen_random_uuid(),'bank','live','test','EUR',
          1,'test',100,0,100,1,2,$2::uuid::text,billing.now_ms() FROM billing.connect_grant WHERE id=$1`,
        [grant, payment],
      )
      const fresh = () =>
        value(
          admin,
          'billing.new_mail_payer(organization_id,billing.now_ms()) FROM billing.connect_grant WHERE id=$1',
          [grant],
        )
      assert.equal(await fresh(), true)
      await admin.query('UPDATE billing.checkout SET paid_at=billing.now_ms()-604800000 WHERE id=$1', [
        payment,
      ])
      assert.equal(await fresh(), false)
      await admin.query('UPDATE billing.checkout SET refunded_gross=100 WHERE id=$1', [payment])
      assert.equal(await fresh(), true)
      await admin.query('UPDATE billing.checkout SET refunded_gross=0 WHERE id=$1', [payment])
      return payment
    }
    const paid = await credit(a.link)
    for (let i = 12; i < 40; i++) assert.deepEqual(await another(), { state: 'sent' })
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
    // At 50 of 62, only an older payer can use the reserve.
    await admin.query("SELECT billing.set_connect_mail(true,62,'test')")
    const full = () =>
      value(admin, 'billing.connect_mail_full($1,billing.now_ms()-billing.now_ms()%86400000)', [b.link])
    assert.equal(await full(), true)
    await admin.query('UPDATE billing.connect_grant SET issued_at=issued_at-691200000 WHERE id=$1', [
      b.link,
    ])
    assert.equal(await full(), true)
    const otherPaid = await credit(b.link)
    assert.equal(await full(), false)
    await admin.query('DELETE FROM billing.checkout WHERE id=$1', [otherPaid])
    await admin.query('UPDATE billing.connect_grant SET issued_at=issued_at+691200000 WHERE id=$1', [
      b.link,
    ])
    await release(true)
    const path = new URL(first.unsubscribe!).pathname
    const change = async (url: string) =>
      (await service.request(url, { method: 'POST', body: 'List-Unsubscribe=One-Click' })).text()
    assert.match(await change(path.replace(/[a-f0-9]{64}$/, '0'.repeat(64))), /gilt nicht mehr/)
    assert.match(await change(path), /Hinweise wieder senden/)
    assert.equal(await second.mailReady(), false)
    assert.ok((await api.offer(other)).templates.includes('code'))
    assert.equal(await offered(), false)
    assert.deepEqual(await another(), { state: 'refused', reason: 'forbidden' })
    assert.deepEqual(
      await client.mailSend({
        action: 'mail-send',
        event: randomUUID(),
        template: 'alert',
        to: payer.email,
        type: 'finished',
        count: 1,
        domain: 'site.example',
        language: 'de',
      }),
      { state: 'refused', reason: 'blocked' },
    )
    assert.match(await change(path + '?resume=1'), /wieder Hinweise/)
    assert.equal(await offered(), true)
    assert.equal(await second.mailReady(), true)
    assert.deepEqual(await wallet(fixture.org), before)
    assert.ok(output.some((line) => line.includes('connect.call')))
    assert.ok(!output.join('').includes(payer.email))
    await admin.query('UPDATE billing.wallet SET balance=0 WHERE organization_id=$1', [fixture.org])
    try {
      await checkDelivery({
        admin,
        api,
        a,
        b: other,
        separate: b,
        paid,
        messages,
        output,
        webhookSecret: withMail.mail.webhookSecret,
        service: () => service,
        restart: () => {
          service = startMail()
        },
        failure: (fail) => {
          uncertain = fail
        },
      })
      hosts.set('https://foreign.example', b)
      await checkReportMail(
        admin,
        client,
        service,
        messages,
        linkClient(direct, pinned, b),
        signedFeedback(() => service, withMail.mail.webhookSecret),
      )
      await checkAlertReserve(admin, client, service, messages, paid, a.link)
      assert.ok(delayed)
      assert.deepEqual(
        delayed,
        messages.find((m) => m.to === 'invite-429@example.org'),
      )
      assert.equal(transient.length, 2)
      assert.deepEqual(transient[0], transient[1])
      assert.deepEqual(
        transient[1],
        messages.find((m) => m.to === 'throttle@example.org'),
      )
      assert.deepEqual(await wallet(fixture.org), { balance: 0, reserved: 0 })
    } finally {
      await admin.query('DELETE FROM billing.checkout WHERE id=$1', [paid])
      await admin.query('UPDATE billing.wallet SET balance=$2 WHERE organization_id=$1', [
        fixture.org,
        before.balance,
      ])
    }
    await admin.query('UPDATE billing.connect_grant SET mail_checked_at=NULL')
    assert.ok((await second.origin('https://second.example')).verified)
    const request = {
      action: 'mail-send',
      template: 'confirm',
      language: 'en',
      event: randomUUID(),
      organization: randomUUID(),
      originHash: digest('https://second.example'),
      domain: 'former.example',
      to: 'former@example.org',
    } as const
    assert.deepEqual(await second.mailSend(request), { state: 'sent' })
    const body = messages.at(-1)!.text
    assert.doesNotMatch(body, /payer|Zahler|;|…|\.\.\./i)
    const decide = (answer: string) => {
      const url = body
        .split('\r\n')
        .find((line) => line.includes('/reports#') && line.includes('#stop-') === (answer === 'no'))
      return service.request('/v1/mail/reports', {
        method: 'POST',
        body: new URLSearchParams({ proof: new URL(url!).hash.slice(1), answer }),
      })
    }
    assert.equal((await decide('yes')).status, 200)
    const proof = new URL(
      first.text.split('\r\n').find((line) => line.includes('/v1/mail/block'))!,
    ).hash.slice(1)
    const blocked = await service.request('/v1/mail/block', {
      method: 'POST',
      body: new URLSearchParams({ proof, confirm: 'block' }),
    })
    assert.equal(blocked.status, 200)
    assert.equal(await offered(), false)
    assert.deepEqual(await another(), { state: 'refused', reason: 'forbidden' })
    assert.equal(await second.leave(), 'changed')
    assert.equal((await decide('no')).status, 200)
    assert.equal((await decide('yes')).status, 400)
    assert.deepEqual(
      await client.mailSend({
        ...request,
        originHash: digest('https://studio.example'),
        event: randomUUID(),
        organization: randomUUID(),
        domain: 'another.example',
      }),
      { state: 'refused', reason: 'blocked' },
    )
    assert.equal(
      await value(admin, 'count(*)::int FROM billing.report_consent WHERE grant_id=$1', [other.link]),
      0,
    )
    assert.deepEqual(await api.offer(other), { ready: false, templates: [] })
    assert.deepEqual(
      await api.send(other, {
        action: 'mail-send',
        event: randomUUID(),
        template: 'test',
        to: 'revoked@example.org',
        language: 'en',
      }),
      { state: 'refused', reason: 'paused' },
    )
    assert.deepEqual(await wallet(fixture.org), before)
  } finally {
    logOutput.write = previous
    await release(false)
    await verify(payer.verified)
  }
}

async function checkAlertReserve(
  admin: TestSystem['admin'],
  client: Client,
  relay: ReturnType<typeof createRelay>['app'],
  messages: SmtpMessage[],
  paid: string,
  link: string,
) {
  const tomorrow = () =>
    admin.query(
      'UPDATE billing.connect_send SET created_at=created_at-86400000,finished_at=finished_at-86400000',
    )
  const original = await value<string>(admin, 'issued_at FROM billing.connect_grant WHERE id=$1', [link])
  for (const [attempts, allowed] of [
    [12, 5],
    [100, 60],
  ] as const) {
    await tomorrow()
    const fresh = attempts === 12
    await admin.query('UPDATE billing.checkout SET refunded_gross=$2 WHERE id=$1', [
      paid,
      fresh ? 100 : 0,
    ])
    await admin.query(
      'UPDATE billing.connect_grant SET issued_at=billing.now_ms()-$2::bigint WHERE id=$1',
      [link, fresh ? 0 : 691200000],
    )
    if (fresh) {
      const base = {
        action: 'mail-send',
        language: 'de',
        originHash: digest('https://studio.example'),
      } as const
      const organization = randomUUID()
      for (let i = 0; i < 5; i++)
        assert.deepEqual(
          await client.mailSend({
            ...base,
            event: randomUUID(),
            template: 'confirm',
            organization,
            domain: 'other.example',
            to: 'question-' + i + '@example.org',
          }),
          { state: 'sent' },
        )
      assert.deepEqual(
        await client.mailSend({
          ...base,
          event: randomUUID(),
          template: 'invite',
          to: 'invite-after@example.org',
          token: 'A'.repeat(43),
        }),
        { state: 'sent' },
      )
      await tomorrow()
    }
    const target = (n: number) =>
      ({
        action: 'mail-send',
        event: randomUUID(),
        template: 'alert',
        language: 'en',
        type: 'failed',
        count: 1,
        domain: 'site.example',
        to: 'reserve-' + attempts + '-' + n + '@example.org',
      }) as const
    const pending = { state: 'refused', reason: 'confirmation_pending' }
    for (let i = 0; i < allowed; i++) {
      assert.deepEqual(await client.mailSend(target(i)), pending)
      const line = messages
        .at(-1)!
        .text.split('\r\n')
        .find((item) => item.includes('#alert-'))!
      const url = new URL(line)
      const reply = await relay.request(url.pathname, {
        method: 'POST',
        body: new URLSearchParams({ proof: url.hash.slice(1), answer: 'alerts' }),
      })
      assert.equal(reply.status, 200)
    }
    assert.deepEqual(await client.mailSend(target(allowed)), { state: 'refused', reason: 'limit' })
    await tomorrow()
    for (let i = 0; i < attempts; i++) {
      const expected = i < allowed ? { state: 'sent' } : { state: 'refused', reason: 'limit' }
      assert.deepEqual(await client.mailSend(target(i)), expected)
    }
    const to = target(0).to
    const base = { action: 'mail-send', language: 'en', to } as const
    for (const template of ['code', 'changed'] as const) {
      const event = randomUUID()
      const message =
        template === 'code' ? { ...base, event, template, code: '234567' } : { ...base, event, template }
      assert.deepEqual(await client.mailSend(message), { state: 'sent' })
    }
    assert.deepEqual(
      await client.mailSend({
        ...base,
        event: randomUUID(),
        template: 'address',
        to: target(1).to,
        code: '234567',
      }),
      { state: 'sent' },
    )
  }
  await admin.query('UPDATE billing.connect_grant SET issued_at=$2 WHERE id=$1', [link, original])
  await tomorrow()
}

async function checkReportMail(
  admin: TestSystem['admin'],
  client: Client,
  app: ReturnType<typeof createRelay>['app'],
  messages: SmtpMessage[],
  separate: Client,
  post: ReturnType<typeof signedFeedback>,
) {
  const origin = 'https://studio.example'
  await admin.query('UPDATE billing.connect_grant SET mail_checked_at=NULL')
  await admin.query(
    'UPDATE billing.connect_send SET created_at=created_at-86400000,finished_at=finished_at-86400000',
  )
  assert.equal((await client.origin(origin)).verified, true)
  assert.deepEqual(await client.mailReports(), { templates: ['confirm', 'report'] })
  const age = (template: string) =>
    admin.query('UPDATE billing.connect_send SET created_at=created_at-46000 WHERE template=$1', [
      template,
    ])
  const target = {
    to: 'client@example.org',
    domain: 'garten.example',
    organization: randomUUID(),
    originHash: digest(origin),
  }
  const ask = (to: string) =>
    client.mailSend({
      ...target,
      to,
      event: randomUUID(),
      action: 'mail-send',
      template: 'confirm',
      language: 'de',
    })
  const report = {
    ...target,
    event: randomUUID(),
    action: 'mail-send',
    template: 'report',
    language: 'de',
    linkId: 'L'.repeat(12),
    token: 'T'.repeat(43),
  } as const
  const proof = (stop = false) => {
    const url = messages
      .at(-1)!
      .text.split('\r\n')
      .find((line) => line.includes('/v1/mail/reports#') && line.includes('#stop-') === stop)
    return new URL(url ?? assert.fail()).hash.slice(1)
  }
  const reply = (token: string, answer = 'yes') =>
    app.request('/v1/mail/reports', {
      method: 'POST',
      body: new URLSearchParams({ proof: token, answer }),
    })
  assert.equal((await client.mailSend(report)).state, 'refused')
  assert.equal((await ask(target.to)).state, 'sent')
  assert.doesNotMatch(messages.at(-1)!.text, /Zahler|payer|;|…|\.\.\./i)
  const yes = proof()
  const no = proof(true)
  assert.ok(messages.at(-1)!.html?.includes('/v1/mail/reports#' + yes))
  assert.ok(!messages.at(-1)!.text.includes('/r/'))
  for (const body of [messages.at(-1)!.text, messages.at(-1)!.html!]) {
    assert.doesNotMatch(body, /Studio Nord/)
    assert.match(body, /garten\.example/)
    assert.match(body, /studio\.example/)
  }
  assert.match(no, /^stop-[a-f0-9]{96}$/)
  const labels = { domain: target.domain, host: 'studio.example' }
  for (const token of [yes, no]) assert.deepEqual(await (await reply(token, 'preview')).json(), labels)
  assert.equal((await reply(no + 'x', 'no')).status, 400)
  assert.equal((await reply(yes + 'x', 'preview')).status, 400)
  assert.equal((await app.request('/v1/mail/reports')).status, 200)
  assert.equal(await client.mailConsent(target), 'asked')
  assert.equal((await reply(yes + 'a')).status, 400)
  assert.equal((await reply(no)).status, 400)
  assert.equal((await ask(target.to)).state, 'refused')
  assert.equal((await reply(yes)).status, 200)
  assert.equal((await reply(yes)).status, 400)
  assert.equal(await client.mailConsent(target), 'confirmed')
  for (const other of [
    { organization: randomUUID() },
    { domain: 'shop.example' },
    { to: 'other@example.org' },
  ]) {
    assert.equal(await client.mailConsent({ ...target, ...other }), 'new')
    assert.equal((await client.mailSend({ ...report, ...other, event: randomUUID() })).state, 'refused')
  }
  await age('confirm')
  const before = messages.length
  assert.deepEqual(await client.mailSend(report), { state: 'sent' })
  assert.deepEqual(await client.mailSend(report), { state: 'sent' })
  assert.equal(messages.length, before + 1)
  assert.equal(messages.at(-1)!.subject, 'Crawl Foundry · Neuer Bericht für garten.example')
  assert.ok(messages.at(-1)!.text.includes(origin + '/r/' + report.linkId + '#' + report.token))
  assert.equal(messages.at(-1)!.attachment, undefined)
  const delivered = messages.at(-1)!
  assert.ok(delivered.unsubscribe)
  assert.ok(delivered.html?.includes(origin + '/r/' + report.linkId + '#' + report.token))
  const stop = proof(true)
  assert.ok(delivered.unsubscribe.endsWith('/' + stop))
  assert.equal(stop, no)
  assert.doesNotMatch(delivered.text + delivered.html, /Studio Nord/)
  assert.match(delivered.text, /Versandt über Crawl Foundry von studio\.example/)
  const anotherDomain = {
    ...target,
    action: 'mail-send',
    template: 'confirm',
    language: 'de',
    domain: 'second.example',
    event: randomUUID(),
  } as const
  await age('report')
  assert.deepEqual(await client.mailSend(anotherDomain), { state: 'sent' })
  const pendingYes = proof()
  assert.notEqual(proof(true), stop)
  await age('confirm')
  assert.deepEqual(
    await client.mailSend({ ...anotherDomain, event: randomUUID(), domain: 'third.example' }),
    { state: 'refused', reason: 'recipient_limit' },
  )
  assert.equal((await separate.origin('https://foreign.example')).verified, true)
  assert.deepEqual(
    await separate.mailSend({ ...anotherDomain, originHash: digest('https://foreign.example') }),
    { state: 'sent' },
  )
  for (const template of ['code', 'changed'] as const) {
    const base = { action: 'mail-send', language: 'en', event: randomUUID(), to: target.to } as const
    const input = template === 'code' ? { ...base, template, code: '234567' } : { ...base, template }
    assert.deepEqual(await client.mailSend(input), { state: 'sent' })
  }
  assert.equal((await reply(stop, 'no')).status, 200)
  assert.equal((await reply(pendingYes)).status, 400)
  assert.deepEqual(
    await client.mailSend({ ...anotherDomain, organization: randomUUID(), event: randomUUID() }),
    { state: 'refused', reason: 'blocked' },
  )
  assert.equal(await client.mailConsent(target), 'declined')
  assert.equal(await client.mailConsent({ ...target, domain: 'second.example' }), 'declined')
  await admin.query('UPDATE billing.report_consent SET asked_at=asked_at-31*86400000::bigint')
  assert.equal((await ask(target.to)).state, 'refused')
  assert.equal((await client.mailSend({ ...report, event: randomUUID() })).state, 'refused')
  await admin.query(
    'UPDATE billing.connect_send SET created_at=created_at-86400000,finished_at=finished_at-86400000',
  )
  const rejected = 'reject-once@example.org'
  assert.deepEqual(await ask(rejected), { state: 'refused', reason: 'unavailable' })
  assert.equal(await client.mailConsent({ ...target, to: rejected }), 'new')
  assert.deepEqual(await ask(rejected), { state: 'refused', reason: 'recipient_limit' })
  await admin.query('UPDATE billing.connect_send SET created_at=created_at-46000 WHERE rejected')
  assert.equal((await ask(rejected)).state, 'sent')
  const lost = { ...report, to: 'uncertain-report@example.org', event: randomUUID() }
  assert.equal((await ask(lost.to)).state, 'sent')
  assert.equal((await reply(proof())).status, 200)
  await age('confirm')
  const count = messages.length
  assert.equal(await client.mailReceipt(lost.event), 'missing')
  assert.deepEqual(await client.mailSend(lost), { state: 'unclear' })
  assert.equal(await client.mailReceipt(lost.event), 'unclear')
  assert.equal(await separate.mailReceipt(lost.event), 'missing')
  assert.deepEqual(await client.mailSend(lost), { state: 'unclear' })
  const hook = JSON.stringify({
    type: 'email.delivered',
    data: { to: [lost.to], tags: { dispatch: messages.at(-1)!.id } },
  })
  assert.equal((await post(hook, randomUUID())).status, 200)
  assert.equal(await client.mailReceipt(lost.event), 'sent')
  assert.deepEqual(await client.mailSend(lost), { state: 'sent' })
  assert.equal(messages.length, count + 1)
  const path = new URL(messages.at(-1)!.unsubscribe!).pathname
  assert.ok(!path.includes(lost.to))
  await admin.query('UPDATE billing.connect_send SET created_at=1 WHERE event_id=$1', [lost.event])
  await admin.query('SELECT billing.connect_mail_expire(billing.now_ms())')
  assert.equal(await client.mailReceipt(lost.event), 'missing')
  assert.equal((await app.request(path + 'x', { method: 'POST' })).status, 400)
  assert.equal((await app.request(path, { method: 'GET' })).status, 200)
  assert.equal(await client.mailConsent({ ...target, to: lost.to }), 'confirmed')
  assert.equal((await app.request(path, { method: 'POST' })).status, 200)
  assert.equal(await client.mailConsent({ ...target, to: lost.to }), 'declined')
  await admin.query(
    'UPDATE billing.connect_send SET created_at=created_at-86400000,finished_at=finished_at-86400000',
  )
  const expired = 'expired-report@example.org'
  assert.equal((await ask(expired)).state, 'sent')
  const old = proof()
  await admin.query(
    'UPDATE billing.report_consent SET asked_at=asked_at-14*86400000 WHERE accepted IS NULL',
  )
  assert.equal((await reply(old)).status, 400)
  assert.equal((await ask(expired)).state, 'refused')
  await admin.query(
    'UPDATE billing.report_consent SET asked_at=asked_at-17*86400000 WHERE accepted IS NULL',
  )
  await admin.query(
    "UPDATE billing.connect_send SET created_at=created_at-86400000,finished_at=finished_at-86400000 WHERE template='confirm'",
  )
  assert.equal((await ask(expired)).state, 'sent')
  assert.equal((await reply(old)).status, 400)
  const replacement = proof()
  assert.equal((await reply(proof(true), 'no')).status, 200)
  assert.equal((await reply(replacement)).status, 400)
  assert.equal(await client.mailConsent({ ...target, to: expired }), 'declined')
  assert.equal(await client.mailConsent({ ...target, to: 'bounced@example.org' }), 'blocked')
  assert.equal(await separate.mailConsent({ ...target, to: 'bounced@example.org' }), 'new')
  assert.equal((await ask('bounced@example.org')).state, 'refused')
  await admin.query(`INSERT INTO billing.report_consent(scope,team_mac,recipient_mac,address_mac,question,asked_at)
    SELECT lpad(n::text,64,'0'),t.team_mac,t.recipient_mac,t.address_mac,gen_random_uuid(),billing.now_ms()
    FROM (SELECT * FROM billing.report_consent ORDER BY asked_at DESC LIMIT 1) t
    CROSS JOIN generate_series(1,19) n`)
  assert.deepEqual(await ask('one-too-many@example.org'), { state: 'refused', reason: 'limit' })
  assert.deepEqual(await ask('bounced@example.org'), { state: 'refused', reason: 'limit' })
  assert.equal(await client.mailConsent({ ...target, to: 'one-too-many@example.org' }), 'new')
  await admin.query(
    `INSERT INTO billing.connect_send(grant_id,event_id,template,address_mac,state,created_at,finished_at)
     SELECT s.grant_id,gen_random_uuid(),'confirm',repeat('f',64),'sent',billing.now_ms(),billing.now_ms()
     FROM billing.connect_send s CROSS JOIN generate_series(1,20) WHERE s.event_id=$1`,
    [report.event],
  )
  assert.deepEqual(
    await client.mailSend({
      ...anotherDomain,
      to: 'new-team@example.org',
      organization: randomUUID(),
      event: randomUUID(),
    }),
    { state: 'refused', reason: 'limit' },
  )
}

export async function checkCustomerReports(
  t: TestSystem,
  worker: Database,
  dispatch: () => Promise<void>,
  messages: SmtpMessage[],
  origin: string,
  relay: ReturnType<typeof createRelay>['app'],
  admin: TestSystem['admin'],
) {
  const { a, owner, other } = t.fixture
  const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
  assert.ok(scope)
  const actor = { ...owner, expectedAccess: scope.stamp }
  const create = async () => {
    const id = DocumentId.parse(randomUUID())
    await storeDocument(t.app, actor, a, {
      id,
      title: 'Private title',
      version: null,
      maximumCents: 0,
      body: october,
    })
    return id
  }
  const first = await create()
  const latest = await create()
  const address = 'reports@example.org'
  const input = { confirmed: true, expiry: '30d' } as const
  const send = (doc: typeof first, to = address) =>
    reportDelivery.deliver(t.app, actor, origin, a, doc, { ...input, recipients: [to] })
  await assert.rejects(reportDelivery.deliveries(t.app, other, a, first))
  for (const extra of [{ note: 'Private note' }, { pdf: true }]) {
    await assert.rejects(
      reportDelivery.deliver(t.app, actor, origin, a, first, {
        ...input,
        ...extra,
        recipients: [address],
      }),
      { code: 'invalid_request' },
    )
  }
  const before = messages.length
  const rename = (name: string) =>
    t.admin.query('UPDATE app.organization SET name=$2 WHERE id=$1', [t.fixture.org, name])
  const original = await value<string>(t.admin, 'name FROM app.organization WHERE id=$1', [
    t.fixture.org,
  ])
  await rename('Müller GmbH & Co. KG')
  const started = await send(first)
  await rename('SEO24')
  assert.ok(started.state === 'sent' && started.connect?.[0]?.consent === 'new')
  await dispatch()
  const confirm = () => {
    const line = messages
      .at(-1)!
      .text.split('\r\n')
      .find((line) => line.includes('/v1/mail/reports#'))
    const url = new URL(line ?? assert.fail())
    return relay.request(url.pathname, {
      method: 'POST',
      body: new URLSearchParams({ proof: url.hash.slice(1), answer: 'yes' }),
    })
  }
  const status = async (doc: typeof first) =>
    (await reportDelivery.deliveries(t.app, actor, a, doc)).items[0]?.recipients[0] ?? assert.fail()
  assert.equal((await status(first)).connect?.consent, 'asked')
  assert.doesNotMatch(messages.at(-1)!.text, /Müller|SEO24/)
  await rename(original)
  const waiting = async () =>
    value<boolean>(
      t.admin,
      `report_due>app.slug_now()+840000 AND report_failure IS NULL
      FROM app.report_delivery_recipient WHERE address=$1 AND report_due IS NOT NULL`,
      [address],
    )
  assert.equal(await waiting(), true)
  const due = () =>
    t.admin.query(
      'UPDATE app.report_delivery_recipient SET report_due=1 WHERE report_due IS NOT NULL AND address=$1',
      [address],
    )
  const link = await value<string>(
    t.admin,
    'relay_id FROM app.report_delivery_recipient WHERE address=$1',
    [address],
  )
  const current = () =>
    value<LinkStatus & { mailOrigin: string; mailReports: string[] }>(
      t.admin,
      'status FROM billing.connect_local WHERE grant_id=$1',
      [link],
    )
  const signedStatus = await current()
  const withdrawn = { ...signedStatus, mailReports: [] }
  await connectInstallation.storeStatus(worker, link, withdrawn)
  assert.equal((await status(first)).connect?.waiting, 'unavailable')
  await connectInstallation.storeStatus(worker, link, signedStatus)
  const interrupted = { ...signedStatus, mailOrigin: null, mailReports: null }
  await connectInstallation.storeStatus(worker, link, interrupted)
  assert.equal((await status(first)).connect?.waiting, 'delayed')
  assert.equal((await current()).mailOrigin, digest(origin))
  assert.deepEqual((await current()).mailReports, ['confirm', 'report'])
  await due()
  await dispatch()
  assert.equal(await waiting(), true)
  await connectInstallation.storeStatus(worker, link, signedStatus)
  await t.admin.query('UPDATE billing.connect_local SET status_at=status_at-901000 WHERE grant_id=$1', [
    link,
  ])
  await due()
  await dispatch()
  assert.equal(await waiting(), true)
  await t.admin.query('UPDATE billing.connect_local SET status_at=billing.now_ms() WHERE grant_id=$1', [
    link,
  ])
  assert.equal(messages.length, before + 1)
  const delivery = randomUUID()
  const planned = await reportDelivery.deliver(t.app, actor, origin, a, latest, {
    ...input,
    recipients: [address],
    delivery,
    at: Date.now() + 600000,
  })
  assert.equal(planned.state, 'planned')
  await t.admin.query('UPDATE app.report_send SET due_at=1 WHERE id=$1', [delivery])
  await reportDelivery.sendDue(worker)
  await dispatch()
  assert.equal(messages.length, before + 1)
  assert.equal((await status(latest)).state, 'pending')
  assert.equal((await confirm()).status, 200)
  await admin.query(
    "UPDATE billing.connect_send SET created_at=created_at-46000 WHERE template='confirm'",
  )
  await t.admin.query('UPDATE app.report_delivery_recipient SET report_due=1 WHERE delivery_id=$1', [
    delivery,
  ])
  await dispatch()
  await dispatch()
  assert.equal((await status(first)).state, 'failed')
  assert.equal((await status(latest)).connect?.consent, 'confirmed')
  assert.ok((await status(latest)).connect?.sentAt)
  const activity = await reportDelivery.activity(t.app, actor, a, { ids: [latest] })
  assert.equal(activity.items[0]?.recipients[0]?.connect?.consent, 'confirmed')
  assert.equal(messages.length, before + 2)
  const last = messages.at(-1)!
  assert.ok(!last.attachment && !last.text.includes('Private title'))
  const url = new URL(
    last.text.split('\r\n').find((line) => line.startsWith(origin + '/r/')) ?? assert.fail(),
  )
  const id = url.pathname.slice(3)
  assert.equal((await reportDelivery.deliveries(t.app, actor, a, latest)).items[0]?.linkId, id)
  assert.equal(
    (await reportLinks.openReport(t.app, { id, secret: url.hash.slice(1) }, 'local')).state,
    'ready',
  )
  // A lost local reply keeps the public fragment valid. A receipt settles it without resending.
  const event = await value<string>(
    t.admin,
    'report_event FROM app.report_delivery_recipient WHERE delivery_id=$1',
    [delivery],
  )
  await t.admin.query(
    'UPDATE app.report_delivery_recipient SET report_unclear=true,report_sent_at=NULL,report_due=1 WHERE report_event=$1',
    [event],
  )
  await admin.query(
    "UPDATE billing.connect_send SET state='refused',reason='unavailable',confirmed_at=NULL WHERE event_id=$1",
    [event],
  )
  await dispatch()
  assert.equal((await status(latest)).state, 'pending')
  assert.equal((await status(latest)).connect?.unclear, true)
  assert.equal((await status(latest)).connect?.failure, null)
  assert.equal(
    (await reportLinks.openReport(t.app, { id, secret: url.hash.slice(1) }, 'local')).state,
    'ready',
  )
  await admin.query('UPDATE billing.connect_send SET confirmed_at=billing.now_ms() WHERE event_id=$1', [
    event,
  ])
  await due()
  await dispatch()
  assert.ok((await status(latest)).connect?.sentAt)
  assert.equal((await status(latest)).connect?.unclear, undefined)
  assert.equal(messages.length, before + 2)
  await t.admin.query('UPDATE app.report_delivery SET created_at=1 WHERE id=$1', [delivery])
  await t.admin.query(
    'UPDATE app.report_delivery_recipient SET report_unclear=true,report_sent_at=NULL,report_due=1 WHERE report_event=$1',
    [event],
  )
  await dispatch()
  const expired = await status(latest)
  assert.equal(expired.state, 'failed')
  assert.equal(expired.connect?.failure, 'unresolved')
  assert.equal(expired.connect?.unclear, undefined)
  assert.equal(messages.length, before + 2)
  const pending = await send(first, 'withdrawn@example.org')
  assert.ok(pending.state === 'sent')
  await dispatch()
  await reportLinks.revokeLink(t.app, actor, a, pending.link.id)
  assert.equal((await confirm()).status, 200)
  await t.admin.query(
    'UPDATE app.report_delivery_recipient SET report_due=1 WHERE report_due IS NOT NULL',
  )
  await dispatch()
  assert.equal((await status(first)).connect?.failure, 'not_shared')
  assert.equal(messages.length, before + 3)
  await sharedReports.changeSchedule(t.app, actor, a, {
    id: first,
    version: null,
    action: 'save',
    cadence: 'weekly',
    day: 1,
  })
  const plan = await reportDelivery.savePlan(t.app, actor, origin, a, first, {
    version: 0,
    recipients: [address],
    note: null,
  })
  assert.equal(plan.mailReady, true)
  const edition = await create()
  await t.admin.query(
    `INSERT INTO app.report_edition(schedule_id,due_at,workspace_id,delivery,period_from,period_to,state,
      document_id,created_at,finished_at)
     SELECT id,1,workspace_id,$2,current_date-7,current_date,'ready',$2,1,2
     FROM app.report_schedule WHERE workspace_id=$1 AND document_id=$3`,
    [a, edition, first],
  )
  const issue = () => worker.process((tx) => reportDelivery.deliverEdition(tx, worker.queue, edition))
  await issue()
  await issue()
  await admin.query(
    "UPDATE billing.connect_send SET created_at=created_at-46000 WHERE template='report'",
  )
  await dispatch()
  assert.ok((await status(edition)).connect?.sentAt)
  assert.equal(messages.length, before + 4)
  await send(await create(), 'waiting-server@example.org')
  await admin.query(
    "UPDATE billing.connect_send SET created_at=created_at-86400000,finished_at=finished_at-86400000 WHERE template IN ('confirm','report')",
  )
}
