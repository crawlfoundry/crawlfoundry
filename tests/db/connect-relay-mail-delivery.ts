import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import {
  ConnectMailKinds,
  ConnectMailReady,
  OriginOffer,
  ConnectMailSend,
  ConnectMailSendReply,
  ConnectMailTemplate,
  SignedReply,
} from '@crawlfoundry/contracts/connect-link'
import { account, listScopes, mail as outbox, type Database } from '@crawlfoundry/database'
import { operatorUserService } from '@crawlfoundry/core/operator-users'
import { automationService, signupService, organizationService, dashboard } from '@crawlfoundry/core'
import type { SmtpMessage } from '@crawlfoundry/core/mail'
import { digest } from '../../packages/core/src/digest.ts'
import { contexts, signed, verified } from '../../packages/core/src/connect-relay/signature.ts'
import type { linkClient } from '../../packages/core/src/connect-relay/client.ts'
import type { createRelay } from '../../apps/server/src/connect-relay.ts'
import type { TestSystem } from '../setup.ts'
import type { NotificationRuleInput } from '@crawlfoundry/contracts/automation'
import { reconcileAutomationCompletions } from '@crawlfoundry/core/worker'
import { exampleRates } from '../keyword-orders.ts'
import { value } from './connect-link-fixture.ts'

export async function checkAutomationNotices(
  own: TestSystem,
  worker: Database,
  dispatch: () => Promise<void>,
  delivered: SmtpMessage[],
  relay: Relay,
  admin: Admin,
  interrupt: () => Promise<void>,
  refresh: () => Promise<unknown>,
) {
  const { a, c, owner, other, reader, editor } = own.fixture
  const svc = automationService(own.app, () => exampleRates({ validUntil: Date.now() + 86400000 }))
  const now = Date.now()
  const keys: string[] = []
  for (const [site, member] of [
    [a, owner],
    [c, other],
  ] as const) {
    const [scope] = await own.app.read(member, (tx) => listScopes(tx, site))
    assert.ok(scope)
    const schedule = await svc.createSchedule({ ...member, expectedAccess: scope.stamp }, site, {
      toolKind: 'audit',
      name: 'Mail',
      scope: { kind: 'audit', mode: 'standard', maxPages: 25 },
      rhythm: {
        frequency: 'daily',
        timeOfDay: '07:00',
        timezone: 'Europe/Berlin',
        startDate: '2026-01-01',
      },
      rules: (['immediate', 'daily_08'] as const).map<NotificationRuleInput>((bundling) => ({
        event: 'finished',
        enabled: true,
        channels: ['email'],
        recipients:
          site === c
            ? [member.subject]
            : bundling === 'immediate'
              ? [reader.subject]
              : [reader.subject, owner.subject, editor.subject],
        bundling,
      })),
    })
    for (const slot of [now - 1000, now]) {
      const run = randomUUID()
      await own.admin.query(
        `INSERT INTO jobs.automation_run(id,schedule_id,slot_at,workspace_id,organization_id,status,
           cost_cents,created_at,finished_at,alert_state)
         SELECT $1,id,$3,workspace_id,organization_id,'completed',0,$3,$3,'pending'
         FROM jobs.automation_schedule WHERE id=$2`,
        [run, schedule.id, slot],
      )
      if (site === a) keys.push('auto:' + run + ':finished:' + reader.subject)
    }
  }
  const notices = async () => {
    const { rows } = await own.admin.query<{ key: string }>(
      "SELECT idempotency AS key FROM app.mail_outbox WHERE purpose='automation'",
    )
    return rows.map((r) => r.key).sort()
  }
  const kinds = async () => (await outbox.settings(own.app, owner)).kinds
  const before = await kinds()
  const initial = (kind: (typeof before)[number]['kind']) => before.find((item) => item.kind === kind)
  const unused = { way: 'connect', today: 0, poolUsed: 0, ownUsed: 0 }
  const shared = { ...unused, shared: true, limit: 5 }
  assert.deepEqual(initial('alerts'), { ...shared, kind: 'alerts', sharedWith: ['reports'] })
  assert.deepEqual(initial('reports'), { ...shared, kind: 'reports', sharedWith: ['alerts'] })
  assert.deepEqual(initial('codes'), { ...unused, kind: 'codes', limit: 20 })
  await reconcileAutomationCompletions(worker, () => now)
  assert.deepEqual(await notices(), keys.sort())
  const id = (key: string) =>
    value<string>(own.admin, 'id FROM app.mail_outbox WHERE idempotency=$1', [key])
  const first = await id(keys[0]!)
  assert.ok(await outbox.claim(worker, first))
  await own.admin.query('DELETE FROM app.assignment WHERE user_id=$1 AND target=$2', [reader.subject, a])
  await dispatch()
  assert.equal(await outbox.noticeResult(worker, first, 1), 'failed')
  await own.admin.query('INSERT INTO app.assignment(user_id,organization_id,target) VALUES($1,$2,$3)', [
    reader.subject,
    own.fixture.org,
    a,
  ])
  const second = await id(keys[1]!)
  assert.ok(await outbox.claim(worker, second))
  const stop = await account.update(own.app, reader, { action: 'alertMail', enabled: false })
  assert.equal(stop?.alertsOff, true)
  assert.equal((await own.app.read(owner, account.read)).alertsOff, undefined)
  await dispatch()
  assert.equal(await outbox.noticeResult(worker, second, 1), 'failed')
  await account.update(own.app, reader, { action: 'alertMail', enabled: true })
  const pending = () =>
    value<number>(
      own.admin,
      "count(*)::int FROM app.automation_notification WHERE email_digest_status='pending'",
    )
  assert.equal(await pending(), 4)
  await own.admin.query('UPDATE auth."user" SET "emailVerified"=false WHERE id=$1', [editor.subject])
  await reconcileAutomationCompletions(worker, () => now + 86400000 * 2)
  await own.admin.query('UPDATE auth."user" SET "emailVerified"=true WHERE id=$1', [editor.subject])
  const digest = await value<string>(
    own.admin,
    "idempotency FROM app.mail_outbox WHERE person_template='digest' AND recipient='owner@demo.example'",
  )
  assert.ok(digest.startsWith('auto-digest:' + owner.subject))
  assert.deepEqual(await notices(), [...keys, digest].sort())
  const summary = await id(digest)
  await interrupt()
  assert.equal(await own.app.entry((tx) => outbox.route(tx, 'alert')), 'connect')
  assert.equal(await outbox.claim(worker, summary), null)
  const delayed = () =>
    value<string>(
      own.admin,
      "connect_job FROM app.mail_outbox WHERE id=$1 AND state='pending' AND attempts=0",
      [summary],
    )
  const retry = await delayed()
  await refresh()
  assert.ok(await outbox.claim(worker, retry))
  const beforeSend = delivered.length
  await dispatch()
  assert.equal(delivered.length, beforeSend + 1)
  const page = await svc.listNotifications(owner, a)
  assert.ok(page.items.some((item) => !item.deliveredEmail && item.message.includes('Bestätige')))
  // The relay asked for consent. The local digest is still pending.
  assert.deepEqual(await kinds(), before)
  await confirmAlerts(relay, admin, delivered.at(-1)!)
  assert.ok(await outbox.claim(worker, await delayed()))
  await dispatch()
  assert.equal(await outbox.noticeResult(worker, summary, 1), 'sent')
  assert.equal(delivered.length, beforeSend + 2)
  assert.equal(delivered.at(-1)?.to, 'owner@demo.example')
  assert.match(delivered.at(-1)!.text, /Auftrag abgeschlossen · garten\.example · Anzahl 2/)
  assert.equal(await outbox.claim(worker, summary), null)
  assert.deepEqual(
    await kinds(),
    before.map((item) => {
      if (item.kind === 'alerts') return { ...item, today: 1, poolUsed: 1, ownUsed: 1 }
      // The digest uses both the shared alert allowance and the installation allowance.
      if (item.kind === 'reports' || item.kind === 'codes') return { ...item, poolUsed: 1 }
      return item
    }),
  )
  assert.equal(await pending(), 0)
}

export async function checkLinkMail(
  own: TestSystem,
  worker: Database,
  key: Buffer,
  origin: string,
  dispatch: () => Promise<void>,
  sent: SmtpMessage[],
) {
  const { owner, other, org, foreignOrg, a, c } = own.fixture
  const service = organizationService(own.app, key, undefined, origin)
  const local = operatorUserService(own.app, 'http://localhost', key)
  const people = operatorUserService(own.app, origin, key)
  const signup = signupService(own.app, key, origin)
  assert.equal(await signup.invitationWay(), 'code')
  const permission = {
    role: 'member',
    level: 'edit',
    scope: 'site',
    targets: [c],
    billing: false,
  } as const
  const input = {
    organizationId: foreignOrg,
    email: 'copy@example.org',
    permission: { ...permission, targets: [c] },
  }
  await assert.rejects(people.invite(other, input))
  await assert.rejects(local.invite(owner, input), { code: 'mail_unavailable' })
  const copied = await local.invite(owner, { ...input, copy: true })
  assert.ok(copied.token)
  assert.equal(
    await value(own.admin, 'count(*)::int FROM app.mail_outbox WHERE recipient=$1', [input.email]),
    0,
  )
  await assert.rejects(
    service.register({ token: copied.token, name: 'New', password: 'x'.repeat(16) }, () =>
      Promise.resolve('z'.repeat(100)),
    ),
  )
  const job = (email: string) =>
    value<string>(own.admin, 'id FROM app.mail_outbox WHERE recipient=$1', [email])
  const go = async (email: string) => {
    const id = await job(email)
    assert.ok(await outbox.claim(worker, id))
    await dispatch()
    assert.equal(await outbox.noticeResult(worker, id, 1), 'sent')
    assert.equal(sent.at(-1)?.to, email)
    return sent.at(-1)!.text
  }
  const email = 'operator-invite@example.org'
  assert.equal((await people.invite(owner, { ...input, email })).token, undefined)
  assert.ok((await go(email)).includes(origin + '/invite#'))
  const context = async () => {
    const { directory } = await dashboard(own.app, owner)
    const row = directory?.organizations.find((item) => item.organizationId === org)
    assert.ok(row)
    return { actor: { ...owner, expectedAccess: row.accessRevision }, revision: row.revision }
  }
  const team = await context()
  const target = 'team-invite@example.org'
  const made = await service.change(team.actor, org, {
    revision: team.revision,
    change: { action: 'invite', email: target, permission: { ...permission, targets: [a] }, mail: true },
  })
  assert.ok('mailed' in made && made.mailed)
  const delivery = async () =>
    (await service.team((await context()).actor, org)).invitations.find((i) => i.email === target)
      ?.delivery
  assert.equal(await delivery(), 'pending')
  assert.ok((await go(target)).includes(origin + '/invite#'))
  assert.equal(await delivery(), 'sent')
  const failed = 'failed-team@example.org'
  const updated = await context()
  await service.change(updated.actor, org, {
    revision: updated.revision,
    change: { action: 'invite', email: failed, permission: { ...permission, targets: [a] }, mail: true },
  })
  const failedId = await job(failed)
  assert.ok(await outbox.claim(worker, failedId))
  await outbox.finish(worker, failedId, 1, 'rejected')
  const view = await service.team((await context()).actor, org)
  assert.equal(view.invitations.find((i) => i.email === failed)?.delivery, 'failed')
  assert.ok(!JSON.stringify(view.invitations).includes(failedId))
  const handover = async (change: Parameters<typeof service.handover>[2]['change']) => {
    const { actor, revision } = await context()
    return service.handover(actor, org, { revision, change }, '127.0.0.1')
  }
  const check = await handover({ action: 'check', workspaceId: a })
  assert.ok(check.action === 'check' && !check.mailUnavailable)
  const to = 'website@example.org'
  const issued = await handover({ action: 'create', scope: check.scope, email: to })
  assert.ok(issued.action === 'create' && issued.mailed)
  assert.ok(
    !(
      await value<string>(own.admin, 'text_body FROM app.mail_outbox WHERE recipient=$1', [to])
    ).includes(issued.code),
  )
  const listed = await handover({ action: 'list' })
  assert.ok(
    listed.action === 'list' && listed.items.some((i) => i.id === issued.id && i.delivery === 'pending'),
  )
  const event = await job(to)
  assert.ok(await outbox.claim(worker, event))
  await handover({ action: 'withdraw', id: issued.id })
  await dispatch()
  assert.equal(await outbox.noticeResult(worker, event, 1), 'failed')
}

type Link = Parameters<typeof linkClient>[2]
type Relay = ReturnType<typeof createRelay>['app']
type Admin = TestSystem['admin']
const sent = { state: 'sent' }
const refused = (reason: string) => ({ state: 'refused', reason })
const baseMail = (to: string) =>
  ({ action: 'mail-send', event: randomUUID(), language: 'de', to }) as const
const mail = (to: string) => ConnectMailSend.parse({ ...baseMail(to), template: 'code', code: '074392' })

export function signedMail(service: () => Relay, publicKey: string) {
  async function call(
    link: Link,
    input:
      | ConnectMailSend
      | { action: 'mail-kinds' }
      | { action: 'mail-answer'; receipt: string }
      | { action: 'origin'; origin: string }
      | { action: 'mail-ready'; templates: true },
  ) {
    const envelope = {
      link: link.link,
      installation: link.installation,
      epoch: link.epoch,
      key: link.key.keyHash,
      nonce: randomUUID(),
      at: Date.now(),
      call: input,
    }
    const response = await service().request('/v1/link', {
      method: 'POST',
      body: JSON.stringify({ envelope, signature: signed(link.key, contexts.call, envelope) }),
    })
    assert.equal(response.status, 200)
    const { reply, signature } = SignedReply.parse(await response.json())
    assert.equal(reply.nonce, envelope.nonce)
    assert.ok(verified(publicKey, contexts.reply, reply, signature))
    return reply.body
  }
  return {
    kinds: async (link: Link) => ConnectMailKinds.parse(await call(link, { action: 'mail-kinds' })),
    accepted: (link: Link, receipt: string) => call(link, { action: 'mail-answer', receipt }),
    origin: async (link: Link, origin: string) =>
      OriginOffer.parse(await call(link, { action: 'origin', origin })),
    send: async (link: Link, input: ConnectMailSend) =>
      ConnectMailSendReply.parse(await call(link, input)),
    offer: async (link: Link) =>
      ConnectMailReady.parse(await call(link, { action: 'mail-ready', templates: true })),
  }
}

type Context = {
  separate: Link
  paid: string
  admin: Admin
  service: () => Relay
  api: ReturnType<typeof signedMail>
  a: Link
  b: Link
  messages: SmtpMessage[]
  output: string[]
  webhookSecret: string
  failure: (fail: boolean) => void
  restart: () => void
}

export function signedFeedback(service: Context['service'], webhookSecret: string) {
  const post = (body: string, id: string, fake = false, age = 0) => {
    const time = String(Math.floor(Date.now() / 1000) - age)
    const proof = createHmac('sha256', Buffer.from(webhookSecret.slice(6), 'base64'))
      .update([id, time, body].join('.'))
      .digest('base64')
    return service().request('/v1/mail/webhook', {
      method: 'POST',
      headers: { 'svix-id': id, 'svix-timestamp': time, 'svix-signature': 'v1,' + proof },
      body: fake ? body + ' ' : body,
    })
  }
  return post
}

async function checkFeedback(ctx: Context) {
  const { admin, service, webhookSecret, api, a, messages, failure, restart } = ctx
  const unknown = mail('unknown@example.org')
  const last = messages.length
  failure(true)
  assert.deepEqual(await api.send(a, unknown), refused('unavailable'))
  failure(false)
  restart()
  const post = signedFeedback(service, webhookSecret)
  for (let i = 0; i < 61; i++)
    assert.equal((await post('{"type":"email.opened"}', randomUUID())).status, 200)
  const receipt = JSON.stringify({
    type: 'email.sent',
    data: { to: [unknown.to], tags: { dispatch: messages[last]!.id } },
  })
  const hookId = randomUUID()
  await admin.query(
    'REVOKE EXECUTE ON FUNCTION billing.connect_mail_feedback(text,text,text,text,uuid) FROM cf_app',
  )
  try {
    assert.equal((await post(receipt, hookId)).status, 503)
  } finally {
    await admin.query(
      'GRANT EXECUTE ON FUNCTION billing.connect_mail_feedback(text,text,text,text,uuid) TO cf_app',
    )
  }
  assert.equal((await post(receipt, hookId)).status, 200)
  const report = (type: string, dispatch?: string) =>
    JSON.stringify({
      type: 'email.bounced',
      data: { to: [unknown.to], bounce: { type }, tags: { dispatch } },
    })
  for (const body of [
    report('Transient', messages[last]!.id),
    report('Permanent'),
    report('Permanent', 'a'.repeat(64)),
  ])
    assert.equal((await post(body, randomUUID())).status, 200)
  assert.equal(
    await value(admin, 'count(*)::int FROM billing.mail_block WHERE reason=$1', ['bounced']),
    0,
  )
  assert.equal(
    await value(admin, 'confirmed_at IS NOT NULL FROM billing.connect_send WHERE event_id=$1', [
      unknown.event,
    ]),
    true,
  )
  assert.deepEqual(await api.send(a, unknown), refused('unavailable'))
  assert.equal(messages.length, last + 1)
  for (const reason of ['bounced', 'suppressed', 'complained']) {
    const id = randomUUID()
    const to = reason + '@example.org'
    assert.deepEqual(await api.send(a, mail(to)), sent)
    const body = JSON.stringify({
      type: 'email.' + reason,
      data: { to: [to], tags: { dispatch: messages.at(-1)!.id }, bounce: { type: 'Permanent' } },
    })
    assert.equal((await post(body, id, true)).status, 401)
    assert.equal((await post(body, id, false, 360)).status, 401)
    assert.equal((await post(body, id)).status, 200)
    restart()
    assert.equal((await post(body, id)).status, 200)
    assert.deepEqual(await api.send(a, mail('other-' + to)), sent)
    const repeated = JSON.stringify({
      type: 'email.' + reason,
      data: {
        to: ['other-' + to],
        tags: { dispatch: messages.at(-1)!.id },
        bounce: { type: 'Permanent' },
      },
    })
    assert.equal((await post(repeated, id)).status, 200)
    assert.deepEqual(await api.send(a, mail('other-' + to)), refused('recipient_limit'))
    assert.deepEqual(await api.send(a, mail(to)), refused('blocked'))
    assert.equal(
      await value(admin, 'count(*)::int FROM billing.mail_block WHERE reason=$1', [reason]),
      1,
    )
  }
}

async function checkBlock({ service, api, a, b, messages, admin }: Context) {
  const to = 'B.lock+alias@gmail.com'
  const alias = 'bl.ock+next@googlemail.com'
  assert.deepEqual(await api.send(a, mail(to)), sent)
  assert.equal(messages.at(-1)!.to, to)
  const url = new URL(messages.at(-1)!.text.split('\r\n').at(-1)!)
  assert.equal(url.pathname, '/v1/mail/block')
  const proof = url.hash.slice(1)
  const post = (proof: string, confirm = 'block') =>
    service().request(url.pathname, { method: 'POST', body: new URLSearchParams({ proof, confirm }) })
  assert.match(await (await service().request(url.pathname)).text(), /<button/)
  assert.equal((await post(proof, '')).status, 400)
  assert.equal((await post(proof + '0')).status, 400)
  assert.deepEqual(await api.send(a, mail(alias)), refused('recipient_limit'))
  assert.deepEqual(await api.send(b, mail(to)), sent)
  assert.equal((await post(proof)).status, 200)
  assert.deepEqual(await api.send(a, mail(to)), refused('blocked'))
  assert.deepEqual(await api.send(b, mail(to)), refused('blocked'))
  assert.deepEqual(await api.send(b, mail(alias)), refused('blocked'))
  assert.equal((await post(proof + '0', 'unblock')).status, 400)
  assert.equal((await post(proof, 'unblock')).status, 200)
  const notice = ConnectMailSend.parse({
    action: 'mail-send',
    event: randomUUID(),
    language: 'de',
    to: alias,
    template: 'resetAsked',
  })
  assert.deepEqual(await api.send(a, notice), sent)
  assert.equal((await post(proof)).status, 200)
  assert.equal(await value(admin, 'billing.unblock_connect_mail($1)', [proof.split('.')[0]]), true)
  assert.deepEqual(await api.send(b, { ...notice, event: randomUUID() }), sent)
}

async function confirmAlerts(relay: Relay, admin: Admin, request: SmtpMessage) {
  const url = new URL(request.text.split('\r\n').find((line) => line.includes('#alert-'))!)
  assert.equal((await relay.request(url.pathname)).status, 200)
  const answer = (proof: string) =>
    relay.request(url.pathname, {
      method: 'POST',
      body: new URLSearchParams({ proof, answer: 'alerts' }),
    })
  assert.equal((await answer(url.hash.slice(1) + 'x')).status, 400)
  assert.equal((await answer(url.hash.slice(1))).status, 200)
  assert.equal((await answer(url.hash.slice(1))).status, 400)
  await admin.query(
    "UPDATE billing.connect_send SET created_at=created_at-46000 WHERE template='alertAsk'",
  )
}

async function checkMemberMail({ admin, service, api, a, b, messages }: Context, origin: string) {
  const tomorrow = () =>
    admin.query(
      'UPDATE billing.connect_send SET created_at=created_at-86400000,finished_at=finished_at-86400000',
    )
  const to = 'member@example.org'
  const alert = ConnectMailSend.parse({
    ...baseMail(to),
    template: 'alert',
    originHash: digest(origin),
    type: 'failed',
    count: 1,
    domain: 'site.example',
  })
  assert.ok(alert.template === 'alert')
  const before = messages.length
  const pending = refused('confirmation_pending')
  assert.deepEqual(await Promise.all([api.send(a, alert), api.send(a, alert)]), [pending, pending])
  assert.equal(messages.length, before + 1)
  const request = messages[before]!
  assert.doesNotMatch(request.text + request.html, /site\.example|studio\.example|fehlgeschlagen/)
  assert.deepEqual(await api.send(a, alert), pending)
  await admin.query(
    `UPDATE billing.connect_send SET state='refused',reason='unavailable',confirmed_at=billing.now_ms()
     WHERE grant_id=$1 AND template='alertAsk' AND state='sent'`,
    [a.link],
  )
  assert.deepEqual(await api.send(a, alert), pending)
  assert.equal(messages.length, before + 1)
  await confirmAlerts(service(), admin, request)
  assert.deepEqual(await Promise.all([api.send(a, alert), api.send(a, alert)]), [sent, sent])
  assert.equal(messages.length, before + 2)
  const delivery = messages[before + 1]!
  assert.ok(delivery.unsubscribe)
  assert.equal(delivery.to, to)
  assert.ok(delivery.text.includes(origin))
  assert.match(delivery.text, /Auftrag fehlgeschlagen · site\.example · Anzahl 1/)
  const proof = new URL(delivery.text.split('\r\n').at(-1)!).hash.slice(1)
  const change = (confirm: string, token = proof) =>
    service().request('/v1/mail/block', {
      method: 'POST',
      body: new URLSearchParams({ proof: token, confirm }),
    })
  const summary = ConnectMailSend.parse({
    ...alert,
    template: 'digest',
    event: randomUUID(),
    count: 3,
  })
  assert.deepEqual(await api.send(a, summary), refused('recipient_limit'))
  assert.equal((await change('stopAlerts', proof + '0')).status, 400)
  assert.equal((await change('stopAlerts')).status, 200)
  assert.deepEqual(await api.send(a, summary), refused('blocked'))
  assert.deepEqual(await api.send(b, summary), refused('blocked'))
  assert.deepEqual(await api.send(a, mail(to)), sent)
  assert.equal((await change('resumeAlerts')).status, 200)
  assert.deepEqual(await api.send(b, summary), pending)
  await confirmAlerts(service(), admin, messages.at(-1)!)
  assert.deepEqual(await api.send(b, summary), sent)
  assert.ok(!messages.at(-1)!.text.includes(origin))
  assert.ok(!messages.at(-1)!.text.includes('second.example'))
  assert.match(messages.at(-1)!.text, /Anzahl 3/)
  await tomorrow()
  const retry = { ...alert, to: 'alert-429@example.org', event: randomUUID() }
  assert.deepEqual(await api.send(a, retry), pending)
  await confirmAlerts(service(), admin, messages.at(-1)!)
  assert.deepEqual(await api.send(a, retry), { state: 'pending' })
  assert.deepEqual(await api.send(a, { ...retry, to }), refused('unavailable'))
  assert.deepEqual(await api.send(a, { ...retry, originHash: digest('https://changed.example') }), sent)
  assert.deepEqual(await api.send(a, retry), sent)
  assert.equal(messages.filter((item) => item.to === retry.to && item.unsubscribe).length, 1)
  const stop = new URL(delivery.unsubscribe).pathname
  assert.match(stop, /\/alerts-[a-f0-9]{96}$/)
  const forged = stop.replace('alerts-', 'stop-')
  assert.equal((await service().request(forged, { method: 'POST' })).status, 400)
  assert.equal((await service().request(stop, { method: 'POST' })).status, 200)
  assert.deepEqual(await api.send(a, summary), refused('blocked'))
  await tomorrow()
}

async function checkLinks(context: Context) {
  const { admin, service, api, a, b, messages, output, paid } = context
  await admin.query('UPDATE billing.checkout SET refunded_gross=100 WHERE id=$1', [paid])
  const origin = 'https://studio.example'
  const other = 'https://second.example'
  const send = (link: Link, to: string, template: 'invite' | 'handover' | 'received' = 'invite') =>
    api.send(
      link,
      ConnectMailSend.parse({
        action: 'mail-send',
        language: 'de',
        template,
        to,
        event: randomUUID(),
        originHash: digest(link === a ? origin : other),
        ...(template === 'received'
          ? {}
          : { token: template === 'invite' ? 'B'.repeat(43) : '1234-ABCD-EFGH-5678' }),
      }),
    )
  const to = 'A.B+one@gmail.com'
  const alias = 'ab+more@googlemail.com'
  const next = () =>
    admin.query('UPDATE billing.connect_grant SET mail_checked_at=NULL WHERE id IN ($1,$2)', [
      a.link,
      b.link,
    ])
  assert.deepEqual(await send(a, to), refused('unavailable'))
  assert.equal((await api.origin(b, origin)).verified, false)
  await next()
  assert.equal((await api.origin(a, origin)).verified, true)
  assert.equal((await api.origin(b, other)).verified, true)
  assert.deepEqual(await api.kinds(a), {
    templates: ['alert', 'digest'],
    limits: { accounts: 20, alerts: 5, invitations: 5, notices: 12 },
  })
  await checkMemberMail(context, origin)
  assert.deepEqual(await send(a, 'bounced@example.org'), refused('blocked'))
  await admin.query(
    'UPDATE billing.connect_grant SET mail_probe=mail_proof,mail_checked_at=billing.now_ms() WHERE id IN ($1,$2)',
    [a.link, b.link],
  )
  await admin.query('UPDATE billing.connect_grant SET mail_verified_at=NULL WHERE id=$1', [b.link])
  assert.deepEqual(await send(b, to), { state: 'pending' })
  assert.deepEqual(await send(a, to), sent)
  const first = messages.at(-1)!
  await admin.query(
    'UPDATE billing.connect_grant SET mail_probe=NULL,mail_verified_at=billing.now_ms() WHERE id IN ($1,$2)',
    [a.link, b.link],
  )
  assert.ok(first.text.includes(origin + '/invite#' + 'B'.repeat(43)))
  assert.match(first.html!, /<p>studio\.example<\/p>/)
  assert.doesNotMatch(first.text + first.html, /Studio Nord/)
  const receipt = first.text.split('/invite#')[1]!.split('\r')[0]!.slice(44)
  assert.equal(await api.accepted(b, receipt), false)
  assert.doesNotMatch(first.subject, /Studio Nord/)
  assert.ok(!output.join('').includes('B'.repeat(43)))
  const proof = new URL(first.text.split('\r\n').find((x) => x.includes('/v1/mail/block'))!).hash.slice(
    1,
  )
  const answer = (token: string) =>
    service().request('/v1/mail/block', {
      method: 'POST',
      body: new URLSearchParams({ proof: token, confirm: 'answer' }),
    })
  const minute = () =>
    admin.query(
      "UPDATE billing.connect_send SET created_at=created_at-46000 WHERE template IN ('invite','handover','received')",
    )
  assert.deepEqual(await send(a, alias), refused('recipient_limit'))
  assert.deepEqual(await send(b, alias, 'handover'), sent)
  assert.ok(messages.at(-1)!.text.includes(other + '/#handover=1234-ABCD-EFGH-5678'))
  const transfer = messages.at(-1)!.text.split('/#handover=')[1]!.split('\r')[0]!.slice(20)
  assert.equal(await api.accepted(a, transfer), false)
  await minute()
  assert.deepEqual(await send(a, alias, 'received'), sent)
  assert.ok(messages.at(-1)!.text.includes(origin + '/\r\n'))
  assert.equal((await answer(proof + 'a')).status, 400)
  // Two invitations and one receipt still leave one unanswered slot.
  assert.deepEqual(await send(b, to), sent)
  await minute()
  assert.deepEqual(await send(a, alias), refused('recipient_limit'))
  assert.equal(await api.accepted(a, receipt), true)
  assert.equal(
    await value(admin, 'answered_at IS NOT NULL FROM billing.connect_send WHERE event_id=$1', [
      receipt.split('.')[0],
    ]),
    true,
  )
  assert.equal((await answer(proof)).status, 200)
  assert.equal((await answer(proof)).status, 200)
  // Reserve the last slot concurrently, across installations of one payer.
  const final = await Promise.all([send(a, alias), send(b, alias)])
  assert.deepEqual(final.map((r) => r.state).sort(), ['refused', 'sent'])
  assert.deepEqual(await send(a, 'six@example.org'), refused('limit'))
  assert.equal(await api.accepted(b, transfer), true)
  assert.equal(
    await value(admin, 'answered_at IS NOT NULL FROM billing.connect_send WHERE event_id=$1', [
      transfer.split('.')[0],
    ]),
    true,
  )
  await admin.query('UPDATE billing.checkout SET refunded_gross=0 WHERE id=$1', [paid])
  const issued = await value<string>(admin, 'issued_at FROM billing.connect_grant WHERE id=$1', [a.link])
  await admin.query('UPDATE billing.connect_grant SET issued_at=issued_at-691200000 WHERE id=$1', [
    a.link,
  ])
  for (let i = 5; i < 20; i++) assert.deepEqual(await send(a, 'slot' + i + '@example.org'), sent)
  assert.deepEqual(await send(a, 'last@example.org'), refused('limit'))
  await admin.query('UPDATE billing.connect_grant SET issued_at=$2 WHERE id=$1', [a.link, issued])
  await admin.query('UPDATE billing.checkout SET refunded_gross=100 WHERE id=$1', [paid])
  assert.deepEqual(await api.send(b, mail('new-payer@example.org')), refused('limit'))
  await admin.query('UPDATE billing.checkout SET refunded_gross=0 WHERE id=$1', [paid])
  // Isolate the next budget scenario, keeping the delivery records.
  await admin.query(
    "UPDATE billing.connect_send SET created_at=created_at-86400000 WHERE template IN ('invite','handover','received')",
  )
  const retry = ConnectMailSend.parse({
    action: 'mail-send',
    language: 'de',
    template: 'invite',
    to: 'invite-429@example.org',
    event: randomUUID(),
    originHash: digest(origin),
    token: 'C'.repeat(43),
  })
  assert.deepEqual(await api.send(a, retry), { state: 'pending' })
  await admin.query(
    'UPDATE billing.connect_grant SET mail_verified_at=billing.now_ms()-901000 WHERE id=$1',
    [a.link],
  )
  assert.deepEqual(await api.send(a, retry), refused('unavailable'))
  await next()
  assert.equal((await api.origin(a, origin)).verified, true)
  assert.deepEqual(await api.send(a, { ...retry, to: 'tampered@example.org' }), refused('unavailable'))
  assert.deepEqual(await api.send(a, retry), sent)
  assert.deepEqual(await api.send(a, retry), sent)
  assert.equal(messages.filter((m) => m.to === retry.to).length, 1)
  await admin.query('UPDATE billing.connect_send SET created_at=created_at-86400000 WHERE event_id=$1', [
    retry.event,
  ])
  await admin.query(
    'UPDATE billing.connect_grant SET mail_checked_at=NULL,mail_verified_at=billing.now_ms()-901000 WHERE id=$1',
    [a.link],
  )
  assert.deepEqual(await send(a, 'expired@example.org'), refused('unavailable'))
  assert.equal((await api.origin(a, 'http://127.0.0.1')).verified, false)
  assert.deepEqual(await send(a, 'private@example.org'), refused('unavailable'))
}

async function checkReserve({ admin, api, a, b, paid }: Context) {
  await admin.query('UPDATE billing.checkout SET refunded_gross=100 WHERE id=$1', [paid])
  await admin.query('UPDATE billing.connect_grant SET issued_at=billing.now_ms() WHERE id=$1', [a.link])
  const ordinary = (to: string) => ConnectMailSend.parse({ ...baseMail(to), template: 'test' })
  for (let i = 0; i < 12; i++)
    assert.deepEqual(await api.send(a, ordinary('public' + i + '@example.org')), sent)
  const blocked = ordinary('public12@example.org')
  const alert = ConnectMailSend.parse({
    ...baseMail('reserve@example.org'),
    template: 'digest',
    language: 'en',
    type: 'budget_low',
    count: 1,
    domain: 'site.example',
  })
  for (const to of ['reserve@example.org', 'bounced@example.org']) {
    assert.deepEqual(await api.send(a, { ...alert, to }), refused('limit'))
    assert.deepEqual(await api.send(a, ordinary(to)), refused('limit'))
  }
  assert.deepEqual(await api.send(a, blocked), refused('limit'))
  assert.deepEqual(await api.send(b, blocked), refused('limit'))
  assert.deepEqual(await api.send(a, mail('signup-reserve@example.org')), sent)
  await admin.query('UPDATE billing.checkout SET refunded_gross=0 WHERE id=$1', [paid])
  assert.deepEqual(await api.send(a, blocked), refused('limit'))
  const reset = { template: 'reset', code: '23456789ABCD' } as const
  for (let i = 1; i < 8; i++) {
    const item = { ...baseMail('priority' + i + '@example.org'), ...reset }
    assert.deepEqual(await api.send(a, item), sent)
  }
  assert.deepEqual(
    await api.send(a, { ...mail('full@example.org'), template: 'address', code: '123456' }),
    refused('limit'),
  )
  await admin.query('UPDATE billing.connect_send SET created_at=created_at-86400000')
  for (let i = 0; i < 17; i++)
    assert.deepEqual(await api.send(a, mail('code' + i + '@example.org')), sent)
  assert.deepEqual(await api.send(a, mail('reserve18@example.org')), refused('limit'))
  for (let i = 0; i < 3; i++) {
    const change = { ...baseMail(i + '@example.org'), template: 'address', code: '074392' } as const
    assert.deepEqual(await api.send(a, change), sent)
  }
  assert.deepEqual(await api.send(a, mail('reserve21@example.org')), refused('limit'))
  await admin.query('UPDATE billing.connect_send SET created_at=created_at-86400000')
}

async function checkPause({ admin, api, a, b, separate, messages, service, webhookSecret }: Context) {
  const post = signedFeedback(service, webhookSecret)
  const issue = async (item: SmtpMessage, reason: 'bounced' | 'complained') => {
    const body = JSON.stringify({
      type: 'email.' + reason,
      data: { to: [item.to], tags: { dispatch: item.id }, bounce: { type: 'Permanent' } },
    })
    assert.equal((await post(body, randomUUID())).status, 200)
  }
  const enabled = (link: Link) => value(admin, 'billing.connect_mail_enabled($1)', [link.link])
  const resume = () =>
    admin.query(
      "SELECT billing.resume_connect_payer(organization_id,'review') FROM billing.connect_grant WHERE id=$1",
      [a.link],
    )
  await admin.query('UPDATE billing.connect_mail SET created_at=created_at-691200000')
  await admin.query('UPDATE billing.connect_send SET created_at=created_at-691200000')
  await admin.query(
    'UPDATE app.installation SET operator_id=(SELECT approver FROM billing.connect_grant WHERE id=$1) WHERE operator_id IS NULL',
    [a.link],
  )
  await admin.query(
    `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
      VALUES('smtp.example',465,'tls','relay@example.org',1,1) ON CONFLICT DO NOTHING`,
  )
  const baseline = messages.length
  for (let i = 0; i < 19; i++)
    assert.deepEqual(await api.send(a, mail('bounce' + i + '@example.org')), sent)
  const batch = messages.slice(baseline)
  await issue(batch[0]!, 'bounced')
  await issue(batch[1]!, 'bounced')
  await issue(batch[1]!, 'bounced')
  assert.equal(await enabled(a), true)
  assert.deepEqual(await api.send(a, mail('bounce19@example.org')), sent)
  assert.equal(await enabled(a), true)
  await issue(batch[2]!, 'bounced')
  assert.equal(await enabled(a), false)
  assert.equal(await enabled(b), false)
  assert.equal(await enabled(separate), true)
  assert.deepEqual(await api.send(b, mail('held@example.org')), refused('paused'))
  assert.equal(
    await value(
      admin,
      "count(*)::int FROM app.mail_outbox WHERE idempotency LIKE 'operator:connect-mail-pause-%'",
    ),
    1,
  )
  await resume()
  assert.equal(await enabled(b), true)
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await api.send(a, mail('abuse' + i + '@example.org')), sent)
    await issue(messages.at(-1)!, 'complained')
    assert.equal(await enabled(a), i === 0)
  }
  assert.equal(await enabled(separate), true)
  await resume()
  assert.equal(await enabled(a), true)
}

async function checkLimits({ admin, api, a, b }: Context) {
  const first = mail('daily@example.org')
  assert.notEqual(a.installation, b.installation)
  assert.deepEqual(await api.send(a, first), sent)
  assert.deepEqual(await api.send(a, mail('daily+tag@example.org')), refused('recipient_limit'))
  assert.deepEqual(await api.send(b, mail(first.to)), sent)
  await admin.query(
    `INSERT INTO billing.connect_send(grant_id,event_id,template,address_mac,state,created_at,finished_at)
       SELECT grant_id,gen_random_uuid(),'reset',address_mac,'sent',created_at,finished_at
       FROM billing.connect_send CROSS JOIN generate_series(1,9) WHERE event_id=$1`,
    [first.event],
  )
  await admin.query(
    `UPDATE billing.connect_send SET created_at=created_at-61000
      WHERE address_mac=(SELECT address_mac FROM billing.connect_send WHERE event_id=$1)`,
    [first.event],
  )
  assert.deepEqual(await api.send(a, mail(first.to)), refused('recipient_limit'))
  assert.deepEqual(await api.send(b, mail(first.to)), sent)
  await admin.query(
    `INSERT INTO billing.connect_send(grant_id,event_id,template,address_mac,state,created_at,finished_at)
       SELECT grant_id,gen_random_uuid(),'reset',address_mac,'sent',created_at,finished_at
       FROM billing.connect_send CROSS JOIN generate_series(1,8) WHERE event_id=$1`,
    [first.event],
  )
  await admin.query('UPDATE billing.connect_send SET created_at=created_at-46000 WHERE grant_id=$1', [
    b.link,
  ])
  assert.deepEqual(await api.send(b, mail(first.to)), refused('recipient_limit'))
  await admin.query(
    `INSERT INTO billing.connect_send(grant_id,event_id,template,address_mac,state,created_at,finished_at)
     SELECT $1,gen_random_uuid(),'test',repeat('0',64),'sent',billing.now_ms(),billing.now_ms()
       FROM generate_series(1,99-(SELECT count(*)::int FROM billing.connect_send
         WHERE grant_id=$1 AND created_at>=billing.now_ms()-billing.now_ms()%86400000
           AND (reason IS NULL OR reason='unavailable')))`,
    [a.link],
  )
  assert.deepEqual(await api.send(a, mail('new-limit@example.org')), refused('limit'))
  const issued = await value<string>(admin, 'issued_at FROM billing.connect_grant WHERE id=$1', [a.link])
  await admin.query('UPDATE billing.connect_grant SET issued_at=issued_at-691200000 WHERE id=$1', [
    a.link,
  ])
  const last = await Promise.all(['one', 'two'].map((name) => api.send(a, mail(name + '@example.org'))))
  await admin.query('UPDATE billing.connect_grant SET issued_at=$2 WHERE id=$1', [a.link, issued])
  assert.ok(last.some((r) => r.state === 'sent'))
  assert.ok(last.some((r) => r.state === 'refused' && r.reason === 'limit'))
  assert.equal(
    await value(
      admin,
      "count(*)::int FROM billing.connect_send WHERE reason IN ('limit','recipient_limit')",
    ),
    0,
  )
  assert.equal(
    await value(
      admin,
      "count(*)::int FROM billing.connect_mail_replay WHERE reason IN ('limit','recipient_limit')",
    ),
    0,
  )
  await admin.query('UPDATE billing.connect_grant SET issued_at=issued_at-691200000 WHERE id=$1', [
    a.link,
  ])
  await admin.query("SELECT billing.set_connect_mail(true,120,'test')")
  assert.deepEqual(await api.send(b, mail('shared@example.org')), refused('limit'))
  await admin.query("SELECT billing.set_connect_mail(true,1000,'test')")
  assert.deepEqual(await api.send(b, mail('shared@example.org')), sent)
  await admin.query(
    `INSERT INTO billing.connect_send(grant_id,event_id,template,address_mac,state,created_at,finished_at)
     SELECT $1,gen_random_uuid(),'test',repeat('0',64),'sent',billing.now_ms(),billing.now_ms()
     FROM generate_series(1,200-billing.connect_mail_total(billing.now_ms()-billing.now_ms()%86400000))`,
    [a.link],
  )
  assert.deepEqual(await api.send(b, mail('payer@example.org')), refused('limit'))
}

export async function checkDelivery(ctx: Context) {
  const { admin, api, a, b, messages, output, restart } = ctx
  const control = (enabled: boolean, maximum: number | null, link: string | null = null) =>
    admin.query("SELECT billing.set_connect_mail($1,$2,'test',$3)", [enabled, maximum, link])
  await control(false, null, a.link)
  assert.deepEqual(await api.offer(a), { ready: false, templates: [] })
  const held = mail('paused@example.org')
  assert.deepEqual(await api.send(a, held), refused('paused'))
  assert.deepEqual((await api.offer(b)).templates, ConnectMailTemplate.options)
  assert.equal(
    await value(admin, 'count(*)::int FROM billing.connect_send WHERE event_id=$1', [held.event]),
    0,
  )
  await control(true, null, a.link)
  assert.deepEqual(await api.send(a, held), sent)
  await admin.query('UPDATE billing.connect_send SET created_at=created_at-86400000 WHERE event_id=$1', [
    held.event,
  ])
  await assert.rejects(api.send({ ...b, link: a.link }, held), /401/)
  const before = messages.length
  const first = mail('New@Example.org')
  assert.equal(first.to, 'New@Example.org')
  // 50 legacy notices already consumed part of the shared UTC budget.
  await control(true, 65)
  assert.deepEqual(await Promise.all([api.send(a, first), api.send(a, first)]), [sent, sent])
  restart()
  assert.deepEqual(await api.send(a, first), sent)
  assert.equal(messages.length, before + 1)
  const delivery = messages[before]!
  assert.match(delivery.text, /074392/)
  assert.match(delivery.html!, /<strong>074392<\/strong>/)
  assert.equal(delivery.html!.match(/href=/g)?.length, 1)
  assert.match(delivery.text, /selbst betriebenen Installation/)
  assert.ok(!delivery.text.includes('seo.example'))
  const stored = await value<string>(
    admin,
    'row_to_json(s)::text FROM billing.connect_send s WHERE event_id=$1',
    [first.event],
  )
  for (const secret of ['074392', first.to, delivery.text.split('#').at(-1)!]) {
    assert.ok(!stored.includes(secret))
    assert.ok(!output.join('').includes(secret))
  }
  assert.deepEqual(
    await api.send(b, {
      ...mail('reset@example.org'),
      template: 'reset',
      code: '23456789ABCD',
      language: 'en',
    }),
    sent,
  )
  assert.match(messages.at(-1)!.text, /self-hosted/)
  assert.match(messages.at(-1)!.text, /2345 6789 ABCD/)
  assert.match(messages.at(-1)!.html!, /2345 6789 ABCD/)
  assert.ok(output.some((line) => line.includes('operator.notice')))
  assert.deepEqual(await api.send(b, mail('payer-limit@example.org')), refused('limit'))
  await control(true, 52)
  assert.deepEqual(await api.send(a, mail('limit@example.org')), refused('limit'))
  await control(true, 1000)
  await checkBlock(ctx)
  await checkFeedback(ctx)
  assert.equal(
    await value(
      admin,
      "count(*)::int FROM billing.connect_send WHERE reason IN ('paused','blocked')",
      [],
    ),
    0,
  )
  // Retries keep the same event across relay restarts.
  const throttle = mail('throttle@example.org')
  assert.deepEqual(await api.send(a, throttle), { state: 'pending' })
  restart()
  assert.deepEqual(await api.send(a, { ...throttle, to: 'changed@example.org' }), refused('unavailable'))
  await control(false, null, a.link)
  assert.deepEqual(await api.send(a, throttle), refused('paused'))
  await control(true, null, a.link)
  assert.deepEqual(await api.send(a, throttle), { state: 'pending' })
  assert.deepEqual(await api.send(a, throttle), sent)
  assert.deepEqual(await api.send(a, throttle), sent)
  assert.equal(messages.filter((m) => m.to === throttle.to).length, 1)
  await admin.query('UPDATE billing.connect_grant SET issued_at=billing.now_ms() WHERE id=$1', [a.link])
  await admin.query('UPDATE billing.connect_mail SET created_at=created_at-86400000')
  await admin.query('UPDATE billing.connect_send SET created_at=created_at-86400000')
  await checkLinks(ctx)
  await checkReserve(ctx)
  await checkLimits(ctx)
  await checkPause(ctx)
  const count = messages.length
  await admin.query(
    'UPDATE billing.connect_send SET created_at=created_at-2678400000 WHERE event_id=$1',
    [first.event],
  )
  await admin.query('SELECT billing.connect_mail_expire(billing.now_ms())')
  assert.equal(
    await value(admin, 'count(*)::int FROM billing.connect_send WHERE event_id=$1', [first.event]),
    0,
  )
  assert.deepEqual(await api.send(a, first), sent)
  assert.equal(messages.length, count)
  await control(false, 1000)
  assert.deepEqual(await api.send(a, mail('off@example.org')), refused('paused'))
  await control(true, 1000)
}
