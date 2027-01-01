// A self-hosted installation connects with a Cloud, chooses its source, sets its
// limits and disconnects. Two real databases, one relay in memory, no network.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  mail,
  connectLinks,
  openDatabase,
  organizations,
  reportDelivery as deliveries,
} from '@crawlfoundry/database'
import { paymentService, polarSimulator } from '@crawlfoundry/core/payments'
import { checkAgentNotice, checkOperatorMail } from './connect-installation-mail.ts'
import { checkAutomationNotices, checkLinkMail } from './connect-relay-mail-delivery.ts'
import { checkCustomerReports } from './connect-relay-mail.ts'
import { reportDelivery, policy, signupService } from '@crawlfoundry/core'
import { noticeOperator } from '@crawlfoundry/core/worker'
import { connectCloudService } from '@crawlfoundry/core/connect-cloud'
import { MailError, type SmtpMessage } from '@crawlfoundry/core/mail'
import { connectMailDispatch, connectService, linkUpkeep } from '@crawlfoundry/core/connect-installation'
import { providerKey } from '@crawlfoundry/core/provider-settings'
import { relayConfig } from '../../packages/core/src/connect-relay/config.ts'
import { supplierAccount } from '../../packages/core/src/connect-relay/supplier.ts'
import { createRelay } from '../../apps/server/src/connect-relay.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { setup } from '../setup.ts'
import { connectCloud, value } from './connect-link-fixture.ts'
import { relaySettings, secret } from './connect-linked-fixture.ts'

const cloudOrigin = relaySettings.cloud
const config = relayConfig(relaySettings)

await test('Connect: an installation and its payer', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const cloud = stack.use(await connectCloud())
  const own = stack.use(await setup())
  const { org, owner, other, foreignOrg } = cloud.fixture
  const cloudDb = await openDatabase({
    url: cloud.urls.app,
    role: 'app',
    epoch: cloud.epoch,
    policy,
    serviceMode: 'cloud',
  })
  stack.defer(() => cloudDb.close())
  await cloud.admin.query(
    `SELECT billing.grant_paid($1,gen_random_uuid(),gen_random_uuid(),$2,10000,billing.now_ms()-1000,11900,1900,0,2,'tax-19','eur-1')`,
    [org, owner.subject],
  )
  await cloud.admin.query('SELECT billing.set_connect_supply_limit(5000,$1)', ['test'])
  await own.admin.query('UPDATE app.installation SET operator_id=$1', [own.fixture.owner.subject])
  const worker = await own.worker()
  stack.defer(() => worker.close())

  const relay = createRelay({
    config,
    db: cloudDb,
    store: connectLinks.relayStore(cloudDb),
    supplier: supplierAccount(config, () => Promise.resolve(priceReply(1000))),
    patience: 400,
  })
  let offline = false
  const access = {
    keys: [secret.publicKey],
    cloud: cloudOrigin,
    post: async (path: string, body: unknown) => {
      if (offline) return { status: 502, body: null }
      const reply = await relay.app.request(path, { method: 'POST', body: JSON.stringify(body) })
      return { status: reply.status, body: (await reply.json()) as unknown }
    },
  }
  const connectionKey = randomBytes(32)
  const origin = 'https://seo.example'
  const changed = () => Promise.resolve()
  const operator = own.fixture.owner
  const install = (ticket?: string) =>
    connectService(own.app, connectionKey, origin, changed, { access, ticket })
  const upkeep = linkUpkeep(worker, providerKey(connectionKey), access)
  const payer = connectCloudService(cloudDb)
  const service = install()
  const approve = { approve: true, label: 'Studio', monthlyLimit: 5000, dailyLimit: null }
  const asked = (url: string | undefined) => {
    assert.ok(url?.startsWith(cloudOrigin + '/connect/'))
    return url!.slice(-36)
  }

  let link = ''
  await suite.test('only the operator connects and only an owner pays', async () => {
    await assert.rejects(service.view(own.fixture.other), { code: 'forbidden' })
    await assert.rejects(service.act(own.fixture.other, { action: 'start' }), { code: 'forbidden' })
    const first = await service.view(operator)
    assert.deepEqual(
      [first.available, first.link, first.attempt, first.sources.data.source],
      [true, null, null, 'own_key'],
    )
    const started = await service.act(operator, { action: 'start' })
    assert.equal(started.issue, null)
    const id = asked(started.view.attempt?.url)
    assert.equal((await service.act(operator, { action: 'collect' })).view.link, null)
    const request = await payer.request(owner, id)
    assert.deepEqual([request.origin, request.state], [origin, 'open'])
    await assert.rejects(payer.decide(other, org, id, approve))
    assert.equal((await payer.decide(owner, org, id, approve)).state, 'approved')
    const { issue, view } = await service.act(operator, { action: 'collect' })
    assert.equal(issue, null)
    assert.ok(view.link && !view.attempt)
    link = view.link.id
    assert.deepEqual(
      [
        view.link.state,
        view.link.monthlyLimit,
        view.link.availableCents,
        view.link.stopped,
        view.reachable,
      ],
      ['active', 5000, 10000, null, true],
    )
    assert.equal(view.sources.data.source, 'connect', 'without an own account it takes over at once')
  })

  await suite.test(
    'one queued notice without local SMTP, including a retry after dispatch',
    async () => {
      const order = randomUUID()
      await own.admin.query(
        `INSERT INTO jobs.market_order(id,workspace_id,organization_id,customer_id,epoch,actor,
          session_hash,access_stamp,modules_stamp,scope_key,purchase_key,plan,kind,state,failure,
          price,price_version,created_at,expires_at,accepted_at,settled_at,charged)
         VALUES ($1,$2,$3,$4,$5,$6,'x','x','x',repeat('a',64),repeat('b',64),
          '{"selection":{"kind":"marketLinks","domain":"garten.example"},"simulated":true}',
          'marketLinks','failed','balance',6,1,1,600001,1,1,0)`,
        [order, own.fixture.a, own.fixture.org, own.fixture.customerA, own.epoch, operator.subject],
      )
      const alert = () =>
        noticeOperator(worker, order, 'balance', () =>
          Promise.resolve({ day: '2026-12-27', operator: 'local@example.com' }),
        )
      const queued = () =>
        value<{ id: string } | null>(
          own.admin,
          "jsonb_build_object('id',id) FROM app.mail_outbox WHERE idempotency='operator:market:balance:2026-12-27'",
        )
      await alert()
      assert.equal(await queued(), null)
      const delivered: SmtpMessage[] = []
      let failure: MailError | undefined
      let submissions = 0
      const app = createRelay({
        config: {
          ...config,
          mail: {
            origin: 'https://connect.example',
            sender: 'notices@separate.example',
            apiKey: 're_' + randomBytes(24).toString('hex'),
            addressKey: randomBytes(32).toString('hex'),
            webhookSecret: 'whsec_' + randomBytes(32).toString('base64'),
          },
        },
        db: cloudDb,
        store: connectLinks.relayStore(cloudDb),
        supplier: supplierAccount(config, () => Promise.resolve(priceReply(1000))),
        originSend: async ({ headers }) =>
          JSON.stringify(await service.originProof(headers?.['x-crawl-challenge'])),
        mailSender: (_, message) => {
          submissions++
          if (failure) return Promise.reject(failure)
          delivered.push(message)
          return Promise.resolve()
        },
      }).app
      const post = async (path: string, body: unknown) => {
        const result = await app.request(path, { method: 'POST', body: JSON.stringify(body) })
        return { status: result.status, body: (await result.json()) as unknown }
      }
      const testAccess = { ...access, post }
      const settings = () => mail.settings(own.app, operator)
      const connected = connectService(own.app, connectionKey, origin, changed, { access: testAccess })
      const verified = await value<boolean>(
        cloud.admin,
        '"emailVerified" FROM auth."user" WHERE id=$1',
        [owner.subject],
      )
      try {
        await cloud.admin
          .query(`CREATE OR REPLACE FUNCTION billing.connect_mail_released() RETURNS boolean
        LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT true $$`)
        await cloud.admin.query('UPDATE auth."user" SET "emailVerified"=true WHERE id=$1', [
          owner.subject,
        ])
        await connected.act(operator, { action: 'refresh' })
        assert.equal((await settings()).connect, true)
        assert.equal((await settings()).configured, false)
        const stale = () =>
          own.admin.query('UPDATE billing.connect_local SET status_at=billing.now_ms()-901000')
        const refresh = () => connected.act(operator, { action: 'refresh' })
        const later = async (id: string, tomorrow = false) => {
          const deferred = await value<{ job: string; attempts: number; due: number }>(
            own.admin,
            `jsonb_build_object('job',m.connect_job,'attempts',m.attempts,
              'due',extract(epoch FROM j.start_after)*1000)
             FROM app.mail_outbox m JOIN pgboss.job j ON j.id=m.connect_job
             WHERE m.id=$1 AND m.state='pending' AND m.connect_stage IS NULL`,
            [id],
          )
          assert.ok(deferred)
          assert.equal(deferred.attempts, 0)
          if (tomorrow) assert.equal(deferred.due, (Math.floor(Date.now() / 86400000) + 1) * 86400000)
          else assert.ok(deferred.due > Date.now())
          return deferred.job
        }
        await stale()
        assert.equal((await settings()).connect, undefined)
        await alert()
        const row = await queued()
        assert.ok(row)
        await alert()
        assert.deepEqual(await queued(), row)
        const outbound = await value<string>(
          own.admin,
          'row_to_json(m)::text FROM app.mail_outbox m WHERE id=$1',
          [row.id],
        )
        assert.ok(!outbound.includes('@'))
        assert.equal(
          await value<number>(
            own.admin,
            "count(*)::int FROM pgboss.job WHERE name='mail-v1' AND id=$1",
            [row.id],
          ),
          1,
        )
        assert.equal(await mail.claim(worker, row.id), null)
        const delayed = await later(row.id)
        await refresh()
        assert.equal(await mail.claim(worker, row.id), null)
        assert.ok(await mail.claim(worker, delayed))
        await stale()
        assert.equal(await mail.nextNotice(worker), null)
        const postponed = await later(row.id)
        assert.notEqual(postponed, delayed)
        await refresh()
        const first = await mail.claim(worker, postponed)
        assert.ok(first && 'connect' in first)
        const lost = connectMailDispatch(worker, providerKey(connectionKey), {
          ...testAccess,
          post: async (path, body) => {
            await post(path, body)
            return { status: 502, body: null }
          },
        })
        assert.ok(lost)
        await lost()
        assert.equal(await mail.noticeResult(worker, row.id, first.attempt), 'retry')
        const next = await mail.claim(worker, postponed)
        assert.ok(next && 'connect' in next)
        const dispatch = connectMailDispatch(worker, providerKey(connectionKey), testAccess)
        assert.ok(dispatch)
        await dispatch()
        assert.equal(await mail.noticeResult(worker, row.id, next.attempt), 'sent')
        assert.equal(delivered.length, 1)
        assert.equal(await mail.claim(worker, row.id), null)
        const pending = await worker.process((tx) =>
          mail.enqueueNotice(tx, worker.queue, 'operator:backup:test', 4, 'de'),
        )
        assert.ok(pending && 'id' in pending)
        const path = new URL(delivered[0]!.unsubscribe!).pathname
        await app.request(path, { method: 'POST' })
        await mail.claim(worker, pending.id)
        await dispatch()
        assert.equal(delivered.length, 1)
        assert.equal(
          await value<string>(own.admin, 'failure FROM app.mail_outbox WHERE id=$1', [pending.id]),
          'rejected',
        )

        const backup = async () => {
          const result = await worker.process((tx) =>
            mail.enqueueNotice(tx, worker.queue, 'operator:backup:' + randomUUID(), 4, 'en'),
          )
          assert.ok(result && 'id' in result)
          return result.id
        }
        const editor = cloud.fixture.editor.subject
        const approveAs = (person: string) =>
          cloud.admin.query(
            `UPDATE billing.connect_grant g SET approver=m.user_id,incarnation=m.incarnation
             FROM app.membership m WHERE g.id=$1 AND m.organization_id=g.organization_id AND m.user_id=$2`,
            [link, person],
          )
        await cloud.admin.query(
          "UPDATE app.membership SET role='owner' WHERE organization_id=$1 AND user_id=$2",
          [org, editor],
        )
        await cloud.admin.query('UPDATE auth."user" SET "emailVerified"=true WHERE id=$1', [editor])
        await cloud.admin.query('UPDATE auth."user" SET "emailVerified"=false WHERE id=$1', [
          owner.subject,
        ])
        await refresh()
        assert.equal(await own.app.entry((tx) => mail.route(tx, 'reset')), 'connect')
        assert.ok(!(await settings()).connect)
        await cloud.admin.query('UPDATE auth."user" SET "emailVerified"=true WHERE id=$1', [
          owner.subject,
        ])
        await approveAs(editor)
        await refresh()
        assert.equal((await settings()).connect, true)
        const old = await app.request(path, { method: 'POST' })
        assert.match(await old.text(), /gilt nicht mehr/)
        const changedPayer = await backup()
        await mail.claim(worker, changedPayer)
        await dispatch()
        assert.equal(await mail.noticeResult(worker, changedPayer, 1), 'sent')
        await approveAs(owner.subject)
        await app.request(path + '?resume=1', { method: 'POST' })
        await cloud.admin.query('SELECT app.forget_person($1,$1)', [editor])
        assert.equal(
          await value<number>(cloud.admin, 'count(*)::int FROM billing.connect_mail WHERE grant_id=$1', [
            link,
          ]),
          1,
        )
        await refresh()
        assert.equal((await settings()).connect, true)

        await cloud.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
        await cloud.admin.query(
          `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
           VALUES ('smtp.example',465,'tls','relay@example.com',1,1)`,
        )
        const failed = await backup()
        failure = new MailError('connection')
        for (let attempt = 1; attempt <= 5; attempt++) {
          await mail.claim(worker, failed)
          await dispatch()
          assert.equal(
            await mail.noticeResult(worker, failed, attempt),
            attempt < 5 ? 'retry' : 'failed',
          )
          assert.equal(
            await value<number>(
              cloud.admin,
              "count(*)::int FROM app.mail_outbox WHERE idempotency LIKE 'operator:connect-mail:%'",
            ),
            attempt < 5 ? 0 : 1,
          )
        }
        const mixed = await backup()
        for (let attempt = 1; attempt <= 5; attempt++) {
          await mail.claim(worker, mixed)
          if (attempt === 1) await mail.finish(worker, mixed, attempt, 'unavailable')
          else await dispatch()
        }
        assert.equal(
          await value<string>(cloud.admin, 'state FROM billing.connect_mail WHERE event_id=$1', [mixed]),
          'exhausted',
        )
        failure = new MailError('timeout', true)
        const unknown = await backup()
        const before = submissions
        await mail.claim(worker, unknown)
        await lost()
        assert.equal(await mail.noticeResult(worker, unknown, 1), 'retry')
        await mail.claim(worker, unknown)
        await dispatch()
        assert.equal(await mail.noticeResult(worker, unknown, 2), 'failed')
        assert.equal(await mail.claim(worker, unknown), null)
        await dispatch()
        assert.equal(submissions, before + 1)
        failure = undefined

        await cloud.admin.query(
          `INSERT INTO billing.connect_mail(grant_id,event_id,approver,attempts,template,language,
            state,unsubscribe_hash,created_at,finished_at)
           SELECT $1,gen_random_uuid(),$2,1,4,'de','sent',repeat('f',64),billing.now_ms(),billing.now_ms()
           FROM generate_series(1,48)`,
          [link, owner.subject],
        )
        const full = await backup()
        await mail.claim(worker, full)
        await dispatch()
        await later(full, true)
        const replaced = await backup()
        await own.admin.query('UPDATE app.mail_outbox SET connect_link=$2 WHERE id=$1', [
          replaced,
          randomUUID(),
        ])
        assert.equal(await mail.claim(worker, replaced), null)
        assert.equal(await mail.noticeResult(worker, replaced, 0), 'failed')
        const expired = await backup()
        await own.admin.query('UPDATE app.mail_outbox SET created_at=1 WHERE id=$1', [expired])
        assert.equal(await mail.claim(worker, expired), null)
        assert.equal(await mail.noticeResult(worker, expired, 0), 'failed')

        // Start a new UTC budget after filling the notice quota.
        await cloud.admin.query(
          'UPDATE billing.connect_mail SET created_at=created_at-86400000 WHERE grant_id=$1',
          [link],
        )
        const interrupt = async () => {
          const interrupted = connectService(own.app, connectionKey, origin, changed, {
            access: {
              ...testAccess,
              post: (path, body) => {
                const { envelope } = body as { envelope?: { call: { action: string } } }
                return envelope?.call.action === 'mail-kinds'
                  ? Promise.resolve({ status: 503, body: null })
                  : post(path, body)
              },
            },
          })
          await interrupted.act(operator, { action: 'refresh' })
        }
        await checkAutomationNotices(
          own,
          worker,
          dispatch,
          delivered,
          app,
          cloud.admin,
          interrupt,
          refresh,
        )
        await cloud.admin.query(
          'UPDATE billing.connect_send SET created_at=created_at-86400000,finished_at=finished_at-86400000',
        )
        const reportsWay = async () =>
          (await settings()).kinds.find((item) => item.kind === 'reports')?.way
        assert.equal(await reportsWay(), 'connect')
        const pauseReports = async (enabled: boolean) => {
          await cloud.admin.query("SELECT billing.set_connect_mail($1,NULL,'test',$2)", [enabled, link])
          await refresh()
        }
        await cloud.admin.query(
          'UPDATE billing.connect_grant SET mail_verified_at=NULL,mail_checked_at=billing.now_ms() WHERE id=$1',
          [link],
        )
        await refresh()
        assert.equal(await reportsWay(), 'connect')
        assert.equal(
          await value(
            own.admin,
            "status->>'mailReportsDelayed' FROM billing.connect_local WHERE grant_id=$1",
            [link],
          ),
          'true',
        )
        await cloud.admin.query('UPDATE billing.connect_grant SET mail_checked_at=NULL WHERE id=$1', [
          link,
        ])
        await pauseReports(false)
        assert.equal(await reportsWay(), 'link')
        assert.equal(await reportDelivery.canMail(own.app, operator, own.fixture.a), false)
        await pauseReports(true)
        assert.equal(await reportsWay(), 'connect')
        await checkCustomerReports(own, worker, dispatch, delivered, origin, app, cloud.admin)
        const waitingAddress = 'waiting-server@example.org'
        const questionAt = () =>
          value(own.admin, 'question_at FROM app.report_delivery_recipient WHERE address=$1', [
            waitingAddress,
          ])
        for (const outcome of ['wait', 'tomorrow', 'rejected', 'stop'] as const) {
          const job = await deliveries.nextReport(worker)
          assert.ok(job && job.to === waitingAddress)
          assert.equal(await deliveries.admitReport(worker, job, null), true)
          const denied = outcome === 'stop'
          await deliveries.finishReport(
            worker,
            job,
            denied ? 'blocked' : 'new',
            outcome,
            denied ? 'recipients' : null,
          )
          assert.equal(await questionAt(), null)
          await own.admin.query(
            "UPDATE app.report_delivery_recipient SET report_due=1,consent='new',report_failure=NULL WHERE address=$1",
            [waitingAddress],
          )
        }
        const daily = await checkAgentNotice(own, worker)
        const waiting = await backup()
        await mail.claim(worker, waiting)
        const saved = await mail.save(own.app, operator, {
          version: 0,
          host: 'smtp.example',
          port: 465,
          security: 'tls',
          username: null,
          sealed: null,
          sender: 'own@example.com',
        })
        assert.equal(saved.issue, 'ok')
        assert.equal(
          await value(
            own.admin,
            'report_failure FROM app.report_delivery_recipient WHERE address=$1 AND report_due IS NULL',
            [waitingAddress],
          ),
          'server_changed',
        )
        assert.ok(saved.settings.kinds.every((item) => item.way === 'smtp' && item.limit === null))
        assert.equal(await own.app.entry((tx) => mail.route(tx, 'code')), 'smtp')
        assert.equal(await own.app.entry((tx) => mail.route(tx, 'invite')), 'smtp')
        assert.equal(await own.app.entry((tx) => mail.route(tx, 'handover')), 'smtp')
        assert.equal(await mail.noticeResult(worker, daily.id, 0), 'failed')
        const duplicate = await worker.process((tx) =>
          mail.enqueue(tx, worker.queue, {
            key: daily.key,
            to: 'local@example.com',
            subject: 'Notice',
            text: 'Notice',
          }),
        )
        assert.deepEqual(
          duplicate,
          { id: daily.id, created: false },
          'the same daily notice is not sent by the new server',
        )
        assert.equal(await mail.noticeResult(worker, waiting, 1), 'failed')
        assert.equal(await mail.noticeResult(worker, full, 0), 'failed')
        assert.equal(await mail.nextNotice(worker), null)
        await mail.remove(own.app, operator, saved.settings.version)
        // A legacy relay accepts only the original boolean probe.
        const route = () => own.app.entry((tx) => mail.route(tx, 'code'))
        assert.equal(await route(), 'connect')
        await own.admin.query('UPDATE app.installation SET operator_id=$1', [own.fixture.other.subject])
        assert.equal(await route(), 'connect')
        await own.admin.query('UPDATE app.installation SET operator_id=$1', [operator.subject])
        await own.admin.query(`UPDATE billing.connect_local SET status=jsonb_set(
          status,'{mailKinds,templates}','["alert"]'::jsonb)`)
        assert.equal((await settings()).kinds.find((item) => item.kind === 'alerts')?.way, 'off')
        const legacy = connectService(own.app, connectionKey, origin, changed, {
          access: {
            ...testAccess,
            post: (path, body) => {
              const { envelope } = body as {
                envelope?: { call: { action: string; templates?: boolean } }
              }
              const action = envelope?.call.action
              if (action === 'mail-reports' || (action === 'mail-ready' && envelope?.call.templates))
                return Promise.resolve({ status: 400, body: null })
              return post(path, body)
            },
          },
        })
        await legacy.act(operator, { action: 'refresh' })
        assert.deepEqual(
          (await settings()).kinds.find((item) => item.kind === 'alerts'),
          {
            kind: 'alerts',
            way: 'off',
            reason: 'mail_unavailable',
            today: 1,
            limit: null,
          },
        )
        assert.equal(await route(), null)
        assert.equal((await settings()).kinds.find((item) => item.kind === 'reports')?.way, 'link')
        assert.equal(await reportDelivery.canMail(own.app, operator, own.fixture.a), false)
        assert.equal(await own.app.entry((tx) => mail.route(tx, 'invite')), null)
        await own.admin.query(`UPDATE billing.connect_local SET status=status||
           '{"state":"active","mailTemplates":["code","known"],"stopped":"balance"}'::jsonb,
           status_at=billing.now_ms()`)
        assert.equal(await route(), 'connect')
        assert.equal(await own.app.entry((tx) => mail.route(tx, 'reset')), null)
        await own.admin.query('UPDATE app.installation SET allow_organizations=true')
        const accounts = signupService(own.app, connectionKey, origin)
        await own.admin.query(
          'UPDATE app.installation SET allow_registration=true,registration_mode=NULL',
        )
        assert.equal(await accounts.registration(), 'approval')
        await accounts.setRegistration(operator, { chosen: 'code' })
        assert.equal(await accounts.registration(), 'code')
        const start = (email: string) =>
          accounts.start({ email, password: 'x'.repeat(16), proof: 'checked' }, '127.0.0.1', () =>
            Promise.resolve('z'.repeat(100)),
          )
        const job = (address: string) =>
          value<string>(own.admin, 'id FROM app.mail_outbox WHERE recipient=$1', [address])
        const sent = await start('code@example.org')
        const sentId = await job(sent.email)
        assert.ok(await mail.claim(worker, sentId))
        const beforeCode = submissions
        await dispatch()
        assert.equal(await mail.noticeResult(worker, sentId, 1), 'sent')
        assert.equal(delivered.at(-1)?.to, sent.email)
        assert.match(delivered.at(-1)!.text, /\b\d{6}\b/)
        assert.equal(await mail.claim(worker, sentId), null)
        await dispatch()
        assert.equal(submissions, beforeCode + 1)
        const retry = await start('temporary@example.org')
        const retryId = await job(retry.email)
        failure = new MailError('connection')
        assert.ok(await mail.claim(worker, retryId))
        await dispatch()
        assert.equal(await mail.noticeResult(worker, retryId, 1), 'retry')
        failure = undefined
        assert.ok(await mail.claim(worker, retryId))
        await dispatch()
        assert.equal(await mail.noticeResult(worker, retryId, 2), 'sent')
        assert.equal(delivered.filter((message) => message.to === retry.email).length, 1)
        const foreign = await start('foreign@example.org')
        const foreignId = await job(foreign.email)
        await own.admin.query('UPDATE app.mail_outbox SET connect_team=$2 WHERE id=$1', [
          foreignId,
          own.fixture.foreignOrg,
        ])
        assert.equal(await mail.claim(worker, foreignId), null)
        const waitingCode = await start('offline@example.org')
        const event = await job(waitingCode.email)
        assert.ok(await mail.claim(worker, event))
        const requests: unknown[] = []
        const offlineDispatch = connectMailDispatch(worker, providerKey(connectionKey), {
          ...testAccess,
          post: (_path, body) => {
            requests.push(body)
            return Promise.resolve({ status: 502, body: null })
          },
        })
        await offlineDispatch!()
        assert.equal(requests.length, 1)
        const { envelope } = requests[0] as {
          envelope: { call: { action: string; event: string; code: string } }
        }
        assert.equal(envelope.call.action, 'mail-send')
        assert.equal(envelope.call.event, event)
        assert.match(envelope.call.code, /^\d{6}$/)
        assert.equal(await mail.noticeResult(worker, event, 1), 'failed')
        assert.equal(await mail.claim(worker, event), null)
        assert.equal((await accounts.state(waitingCode.ticket)).reason, undefined)
        await own.admin.query('UPDATE billing.connect_local SET status_at=billing.now_ms()-901000')
        assert.equal((await accounts.state(waitingCode.ticket)).reason, 'code_undelivered')
        await own.admin.query(
          `UPDATE billing.connect_local SET status=status||'{"state":"copied"}'::jsonb`,
        )
        assert.equal(await route(), null)
        await own.admin.query(
          `UPDATE billing.connect_local SET status=status||'{"state":"paused"}'::jsonb`,
        )
        assert.equal(await route(), null)
        await refresh()
        await checkLinkMail(own, worker, connectionKey, origin, dispatch, delivered)
        await checkOperatorMail(own, accounts, worker, dispatch, delivered, cloud.admin, link)
      } finally {
        await cloud.admin
          .query(`CREATE OR REPLACE FUNCTION billing.connect_mail_released() RETURNS boolean
        LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT false $$`)
        await cloud.admin.query('UPDATE auth."user" SET "emailVerified"=$2 WHERE id=$1', [
          owner.subject,
          verified,
        ])
        await service.act(operator, { action: 'refresh' })
      }
      assert.equal((await settings()).connect, undefined)
    },
  )

  await suite.test('limits: raised by the payer, lowered here', async () => {
    const limit = async (cents: number | null) => service.act(operator, { action: 'limit', link, cents })
    assert.equal((await limit(6000)).issue, 'invalid')
    assert.equal((await limit(3000)).view.link?.monthlyLimit, 3000)
    const view = await service.view(operator)
    const team = view.organizations.find((o) => o.id === own.fixture.org)
    assert.ok(team)
    const share = (cents: number, revision: number) =>
      service.act(operator, { action: 'share', link, organizationId: team.id, cents, revision })
    assert.equal((await share(3001, team.revision)).issue, 'invalid')
    const shared = await share(500, team.revision)
    assert.equal(shared.issue, null)
    assert.equal(shared.view.organizations.find((o) => o.id === team.id)?.limit, 500)
    assert.equal((await share(600, team.revision)).issue, 'conflict')
    assert.equal(
      (
        await payer.change(owner, org, link, {
          action: 'limits',
          label: 'Studio Server',
          monthlyLimit: 2000,
          dailyLimit: null,
        })
      ).state,
      'changed',
    )
    const known = (await service.act(operator, { action: 'refresh' })).view.link
    assert.deepEqual([known?.monthlyLimit, known?.payerLimit], [2000, 2000])
    assert.equal((await limit(null)).view.link?.monthlyLimit, 2000)
  })

  await suite.test('a used up limit is named as the reason', async () => {
    const stopped = async () => (await service.view(operator)).link?.stopped
    assert.equal(await stopped(), null)
    await own.admin.query(
      `INSERT INTO billing.connect_order(id,grant_id,organization_id,source,product,maximum,charged,state,accepted_at,settled_at)
       VALUES(gen_random_uuid(),$1,$2,'market','organic',2000,2000,'complete',billing.now_ms(),billing.now_ms())`,
      [link, own.fixture.org],
    )
    assert.equal(await stopped(), 'month')
    await own.admin.query('UPDATE billing.connect_grant SET daily_limit=500 WHERE id=$1', [link])
    await own.admin.query('UPDATE billing.connect_order SET maximum=500,charged=500')
    assert.equal(await stopped(), 'day')
    await own.admin.query('UPDATE billing.connect_grant SET daily_limit=NULL WHERE id=$1', [link])
    await own.admin.query('DELETE FROM billing.connect_order')
  })

  await suite.test('one unreachable order does not stop the next receipt', async () => {
    const first = randomUUID()
    const next = randomUUID()
    await own.admin.query(
      `INSERT INTO billing.connect_order(id,grant_id,organization_id,source,product,maximum,state,accepted_at)
       VALUES($1,$3,$4,'market','organic',1,'open',billing.now_ms()-1000),
             ($2,$3,$4,'market','organic',1,'open',billing.now_ms())`,
      [first, next, link, own.fixture.org],
    )
    let attempts = 0
    const waits: number[] = []
    const pass = linkUpkeep(worker, providerKey(connectionKey), {
      ...access,
      wait: (ms) => {
        waits.push(ms)
        return Promise.resolve()
      },
      post: async (path, body) => {
        if (!JSON.stringify(body).includes(first)) return access.post(path, body)
        attempts++
        return { status: 502, body: null }
      },
    })
    await pass()
    assert.deepEqual(waits, [500, 1000, 2000, 4000, 8000])
    const state = (id: string) =>
      value<string>(own.admin, 'state FROM billing.connect_order WHERE id=$1', [id])
    assert.equal(attempts, 6)
    assert.deepEqual([await state(first), await state(next)], ['open', 'failed'])
    await upkeep()
    assert.equal(await state(first), 'failed')
  })

  await suite.test('nothing is offered beyond what Crawl Foundry can sell', async () => {
    const left = async () => {
      await own.admin.query(`SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)`, [
        own.epoch,
        policy,
      ])
      return value<number>(own.admin, 'billing.connect_left($1,billing.now_ms())::int', [
        own.fixture.org,
      ])
    }
    const refresh = async () => (await service.act(operator, { action: 'refresh' })).view.link?.stopped
    const limit = (cents: number) =>
      cloud.admin.query('SELECT billing.set_connect_supply_limit($1,$2)', [cents, 'test'])
    assert.equal(await left(), 500, 'the share of this organization')
    await cloud.admin.query('DELETE FROM billing.connect_supply_limit')
    assert.equal(await refresh(), 'sales', 'no recorded amount')
    assert.equal(await left(), 0)
    await limit(100)
    assert.equal(await refresh(), null)
    assert.equal(await left(), 140, 'at the sales price')

    // Another buyer was faster: declined before anything was reserved there.
    const id = randomUUID()
    const now = Date.now()
    await own.admin.query(
      `INSERT INTO jobs.market_order(id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,
         access_stamp,modules_stamp,scope_key,purchase_key,plan,kind,state,failure,price,price_version,
         created_at,expires_at,accepted_at,settled_at,charged)
       VALUES($1,$2,$3,$4,$5,$6,'x','x','x',$7,$8,$9,'marketLinks','failed','declined',90,1,$10,$11,$10,$10,0)`,
      [
        id,
        own.fixture.a,
        own.fixture.org,
        own.fixture.customerA,
        own.epoch,
        operator.subject,
        randomBytes(32).toString('hex'),
        randomBytes(32).toString('hex'),
        JSON.stringify({ selection: { kind: 'marketLinks', domain: 'garten.example' } }),
        now,
        now + 600000,
      ],
    )
    await own.admin.query(
      `INSERT INTO billing.connect_order(id,grant_id,organization_id,source,product,maximum,state,accepted_at)
       VALUES($1,$2,$3,'market','marketLinks',90,'open',billing.now_ms())`,
      [id, link, own.fixture.org],
    )
    assert.equal(await left(), 50, 'confirmed since the last contact')
    await upkeep()
    const { rows } = await own.admin.query(
      'SELECT state,charged FROM billing.connect_order WHERE id=$1',
      [id],
    )
    assert.deepEqual(rows, [{ state: 'failed', charged: 0 }], 'closed and free')
    assert.equal(await left(), 140)
    await own.admin.query('DELETE FROM billing.connect_order')
    await own.admin.query('DELETE FROM jobs.market_order WHERE id=$1', [id])

    await limit(5000)
    assert.equal(await refresh(), null)
    assert.equal(await left(), 500)
  })

  await suite.test('the payer sees its own installations only', async () => {
    const { items, stopped } = await payer.list(owner, org)
    assert.equal(stopped, null)
    assert.deepEqual(
      items.map((item) => [item.id, item.label, item.origin, item.state, item.monthlyLimit]),
      [[link, 'Studio Server', origin, 'active', 2000]],
    )
    // An organization without funds is told so, never why another one stands still.
    const empty = await payer.list(other, foreignOrg)
    assert.deepEqual([empty.items, empty.stopped], [[], 'balance'])
    await assert.rejects(payer.list(other, org))
    // The top-up page leads back to the confirmed address, and only for this organization.
    assert.deepEqual(await payer.origin(owner, org, link), { origin })
    assert.deepEqual(await payer.origin(owner, org, randomUUID()), { origin: null })
    assert.deepEqual(await payer.origin(other, org, link), { origin: null })
    assert.deepEqual(await payer.origin(other, foreignOrg, link), { origin: null })
    await assert.rejects(payer.change(other, org, link, { action: 'end' }))
    const foreign = await payer.change(other, foreignOrg, link, { action: 'end' }).then(
      ({ state }) => state,
      () => 'refused',
    )
    assert.notEqual(foreign, 'changed')
  })

  await suite.test('a pause and an outage reach the installation', async () => {
    assert.equal((await payer.change(owner, org, link, { action: 'pause' })).state, 'changed')
    assert.equal((await service.act(operator, { action: 'refresh' })).view.link?.state, 'paused')
    assert.equal((await payer.change(owner, org, link, { action: 'resume' })).state, 'changed')
    await upkeep()
    assert.equal((await service.view(operator)).link?.state, 'active')
    offline = true
    await upkeep()
    const silent = await service.act(operator, { action: 'refresh' })
    assert.equal(silent.view.link?.state, 'active', 'the stored state stays')
    offline = false
  })

  await suite.test('the worker renews the key', async () => {
    const before = await value<string>(own.admin, 'key_hash FROM billing.connect_secret')
    await upkeep(Date.now() + 31 * 86_400_000)
    assert.notEqual(await value<string>(own.admin, 'key_hash FROM billing.connect_secret'), before)
    assert.equal((await service.act(operator, { action: 'refresh' })).view.link?.state, 'active')
  })

  await suite.test('the source changes without a new installation', async () => {
    const source = (to: string, revision: number) =>
      service.act(operator, { action: 'source', area: 'data', source: to, revision })
    const { revision } = (await service.view(operator)).sources.data
    const back = await source('own_key', revision)
    assert.deepEqual([back.issue, back.view.sources.data.source], [null, 'own_key'])
    assert.equal((await source('connect', revision)).issue, 'conflict')
    const again = await source('connect', back.view.sources.data.revision)
    assert.deepEqual([again.issue, again.view.sources.data.source], [null, 'connect'])
  })

  await suite.test('disconnected during an outage, reported later, then renewed', async () => {
    await cloud.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
    await cloud.admin.query('UPDATE auth."user" SET "twoFactorEnabled"=true WHERE id=$1', [
      owner.subject,
    ])
    const sim = polarSimulator()
    const shop = paymentService(cloudDb, {
      origin: cloudOrigin,
      key: randomBytes(32),
      providers: sim.providers(),
    })
    const accountId = randomUUID()
    const saved = await shop.save(owner, {
      id: accountId,
      version: 0,
      mode: 'test',
      provider: 'polar',
      product: sim.product,
      key: sim.key,
    })
    const enabled = await shop.command(owner, {
      action: 'enable',
      id: accountId,
      version: saved.board.accounts[0]!.version,
    })
    assert.equal(enabled.result, 'ok')
    const info = await cloudDb.read(owner, (tx) => organizations.info(tx, org))
    const buyer = { ...owner, expectedAccess: info!.accessRevision }
    const page = { returnPath: '/o/local/w/site-de/keywords', connectId: link }
    const checkout = await shop.start(buyer, org, {
      accountId,
      requestId: randomUUID(),
      netCents: 1000,
      grossCents: null,
      business: false,
      locale: 'de',
      ...page,
    })
    assert.ok(checkout.ok)
    const receipt = () => shop.status(buyer, org, checkout.id, false)
    assert.partialDeepStrictEqual(await receipt(), page)
    offline = true
    const ended = await service.act(operator, { action: 'end', link })
    assert.equal(ended.view.link?.state, 'ended', 'here it ends at once')
    assert.equal((await payer.list(owner, org)).items.length, 1)
    offline = false
    await upkeep()
    assert.deepEqual((await payer.list(owner, org)).items, [])
    assert.partialDeepStrictEqual(await receipt(), { returnPath: null, connectId: null })
    const started = await service.act(operator, { action: 'start' })
    const id = asked(started.view.attempt?.url)
    const request = await payer.request(owner, id)
    assert.equal(request.renews, org)
    assert.equal((await payer.request(other, id)).renews, null, 'strangers never learn the payer')
    assert.equal((await payer.decide(owner, org, id, approve)).state, 'approved')
    const { view } = await service.act(operator, { action: 'collect' })
    assert.deepEqual([view.link?.id, view.link?.state], [link, 'active'], 'the same link lives on')
    assert.equal((await service.act(operator, { action: 'end', link })).view.link?.state, 'ended')
    assert.deepEqual((await payer.list(owner, org)).items, [])
  })
})
