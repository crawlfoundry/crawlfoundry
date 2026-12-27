// A self-hosted installation connects with a Cloud, chooses its source, sets its
// limits and disconnects. Two real databases, one relay in memory, no network.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { agent } from './action-agent-fixture.ts'
import {
  agents,
  mail,
  connectLinks,
  listScopes,
  openDatabase,
  type Database,
} from '@crawlfoundry/database'
import { automationService, policy } from '@crawlfoundry/core'
import { noticeOperator, reconcileAutomationCompletions } from '@crawlfoundry/core/worker'
import { connectCloudService } from '@crawlfoundry/core/connect-cloud'
import type { NotificationRuleInput } from '@crawlfoundry/contracts/automation'
import { MailError, type SmtpMessage } from '@crawlfoundry/core/mail'
import { connectMailDispatch, connectService, linkUpkeep } from '@crawlfoundry/core/connect-installation'
import { providerKey } from '@crawlfoundry/core/provider-settings'
import { relayConfig } from '../../packages/core/src/connect-relay/config.ts'
import { exportKey, identity } from '../../packages/core/src/connect-relay/signature.ts'
import { supplierAccount } from '../../packages/core/src/connect-relay/supplier.ts'
import { createRelay } from '../../apps/server/src/connect-relay.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { setup, type TestSystem } from '../setup.ts'
import { exampleRates } from '../keyword-orders.ts'
import { connectCloud, value } from './connect-link-fixture.ts'

async function checkAgentNotice(own: TestSystem, worker: Database) {
  const { a, c, owner, other, org, foreignOrg } = own.fixture
  for (const [site, user, team, prefix] of [
    [c, other, foreignOrg, '0'],
    [a, owner, org, 'f'],
  ] as const) {
    const lead = agent('strategist', 500, site)
    assert.equal(
      (await own.app.write(user, (tx) => agents.configureAgent(tx, team, lead))).status,
      'created',
    )
    await own.admin.query(
      `INSERT INTO jobs.agent_run(id,organization_id,workspace_id,customer_id,agent_id,environment,
       runner,provider,model,chosen_by,state,actor,request,generation,playbook_version,knowledge_version,
       input_digest,maximum_cents,charged_cents,price_version,created_at,finished_at,settled_at,failure)
     SELECT $1,organization_id,id,customer_id,$2,'crawlfoundry','platform','crawlfoundry','model','user',
       'failed',$3,gen_random_uuid(),1,'1','1',repeat('a',64),9,0,1,$4,$4,$4,'provider_balance'
     FROM app.workspace WHERE id=$5 AND organization_id=$6`,
      [prefix + randomUUID().slice(1), lead.agentId, 'user:' + user.subject, Date.now(), site, team],
    )
  }
  assert.ok(await noticeOperator(worker, 'agents'))
  const rows = await own.admin.query<{
    id: string
    key: string
    team: string
  }>(`SELECT id,idempotency AS key,connect_team AS team FROM app.mail_outbox
   WHERE idempotency LIKE 'operator:agent:provider_balance:%' AND state='pending'`)
  assert.equal(rows.rowCount, 1)
  assert.equal(rows.rows[0]!.team, org)
  assert.equal(await noticeOperator(worker, 'agents'), false)
  return rows.rows[0]!
}

async function checkAutomationNotices(own: TestSystem, worker: Database) {
  const { a, c, owner, other } = own.fixture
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
        recipients: [member.subject],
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
      if (site === a) keys.push('auto:' + run + ':2:connect')
    }
  }
  const notices = async () =>
    (
      await own.admin.query<{ key: string }>(
        "SELECT idempotency AS key FROM app.mail_outbox WHERE purpose='automation'",
      )
    ).rows
      .map((r) => r.key)
      .sort()
  await reconcileAutomationCompletions(worker, () => now)
  assert.deepEqual(await notices(), keys.sort())
  assert.equal(
    await value<number>(
      own.admin,
      "count(*)::int FROM app.automation_notification WHERE email_digest_status='pending'",
    ),
    4,
  )
  await reconcileAutomationCompletions(worker, () => now + 86400000 * 2)
  assert.deepEqual(await notices(), keys)
  assert.equal(
    await value<number>(
      own.admin,
      "count(*)::int FROM app.automation_notification WHERE email_digest_status='pending'",
    ),
    0,
  )
}

const secret = identity()
const cloudOrigin = 'https://app.crawlfoundry.com'
const config = relayConfig({
  cloud: cloudOrigin,
  key: exportKey(secret.privateKey),
  nextPublicKey: null,
  priceVersion: 2,
  eurPerUsd: '0.9',
  rateValidUntil: '2099-01-01',
  dataforseo: { login: 'test@example.com', password: 'not-real' },
  openrouter: null,
})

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
            host: 'smtp.separate.example',
            port: 465,
            security: 'tls',
            username: 'test',
            password: 'test',
          },
        },
        db: cloudDb,
        store: connectLinks.relayStore(cloudDb),
        supplier: supplierAccount(config, () => Promise.resolve(priceReply(1000))),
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

        await checkAutomationNotices(own, worker)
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
    offline = true
    const ended = await service.act(operator, { action: 'end', link })
    assert.equal(ended.view.link?.state, 'ended', 'here it ends at once')
    assert.equal((await payer.list(owner, org)).items.length, 1)
    offline = false
    await upkeep()
    assert.deepEqual((await payer.list(owner, org)).items, [])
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

await test('Connect: the code of the install command works once', async () => {
  await using stack = new AsyncDisposableStack()
  const cloud = stack.use(await connectCloud())
  const { org, owner, other } = cloud.fixture
  const cloudDb = await openDatabase({
    url: cloud.urls.app,
    role: 'app',
    epoch: cloud.epoch,
    policy,
    serviceMode: 'cloud',
  })
  stack.defer(() => cloudDb.close())
  const relay = createRelay({
    config,
    db: cloudDb,
    store: connectLinks.relayStore(cloudDb),
    supplier: supplierAccount(config, () => Promise.resolve(priceReply(1000))),
    patience: 400,
  })
  const access = {
    keys: [secret.publicKey],
    cloud: cloudOrigin,
    post: async (path: string, body: unknown) => {
      const reply = await relay.app.request(path, { method: 'POST', body: JSON.stringify(body) })
      return { status: reply.status, body: (await reply.json()) as unknown }
    },
  }
  const payer = connectCloudService(cloudDb)
  await assert.rejects(payer.ticket(other, org, { monthlyLimit: 2500 }))
  const { code } = await payer.ticket(owner, org, { monthlyLimit: 2500 })
  assert.match(code, /^[2-9A-HJ-NP-Z]{4}(?:-[2-9A-HJ-NP-Z]{4}){2}$/)
  assert.equal(
    await value<number>(cloud.admin, 'count(*)::int FROM billing.connect_ticket WHERE code_hash=$1', [
      code,
    ]),
    0,
    'only the hash is stored',
  )
  const fresh = async () => {
    const own = stack.use(await setup())
    const operator = own.fixture.owner
    await own.admin.query('UPDATE app.installation SET operator_id=$1', [operator.subject])
    return connectService(
      own.app,
      randomBytes(32),
      'https://' + randomUUID() + '.example',
      () => Promise.resolve(undefined),
      {
        access,
        ticket: code,
      },
    ).view(operator)
  }
  const first = await fresh()
  assert.deepEqual([first.link?.state, first.link?.monthlyLimit], ['active', 2500])
  const second = await fresh()
  assert.deepEqual([second.link, second.attempt], [null, null], 'a used code connects nobody')
  assert.equal((await payer.list(owner, org)).items.length, 1)
})
