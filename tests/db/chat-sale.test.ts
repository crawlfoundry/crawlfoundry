import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { ChatId, ChatTurn } from '@crawlfoundry/contracts/chat'
import { ChatOffer, ChatQuestion } from '@crawlfoundry/contracts/chat'
import { chatAvailability, chatSettings, digest, personalExtract } from '@crawlfoundry/core'
import { setup } from '../setup.ts'
import { enable, planFixture, scoped } from './chat-access-fixture.ts'
import { starterService } from '@crawlfoundry/core/starter'
import { aiPayer, personalAi } from '@crawlfoundry/core/ai-payer'
import { runChat } from '@crawlfoundry/core/chat-loop'
import { providerHub } from '@crawlfoundry/core/provider-settings'
import { chats } from '@crawlfoundry/core/chats'
import { agents, chat, exportFiles, listScopes, organizations } from '@crawlfoundry/database'
import { setPurchaseChannel } from '../../packages/database/src/purchase-channel.ts'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { agreedCloud } from '../cloud-purchase.ts'
import { day, installAgentCatalog } from './action-agent-fixture.ts'
import { access, role } from './connect-link-fixture.ts'
import { isolatedAgent } from './sandbox-access-fixture.ts'

const model = 'anthropic/claude-sonnet-5.6'
const question = 'PRIVATE-CHAT-QUESTION'
const limit = { ok: false, reason: 'limit_reached' }

async function shop(stack: AsyncDisposableStack, funded = true, open = true) {
  const t = await agreedCloud(stack, funded)
  const { app, cash, a, org, owner, urls, epoch } = t
  const pg = stack.use(await sharedPostgres())
  const worker = await isolatedAgent({ pg, urls, epoch }, (err) => assert.fail(err), 'cloud')
  stack.defer(() => worker.close())
  await cash.query(
    `INSERT INTO app.provider_setting(kind,settings,sealed,version,grant_id,updated_at,tested_at,test_outcome)
     VALUES('openrouter',$1,'simulation-only',3,$2,1,2,'ok')`,
    [{ models: [model], eurPerUsd: '1', monthlyLimitCents: 10000 }, randomUUID()],
  )
  await installAgentCatalog(app)
  await worker.process((tx) =>
    agents.beat(tx, { instance: randomUUID(), slots: 2, busy: 0, keyReady: true, stopping: false }),
  )
  const channel = (enabled: boolean) =>
    setPurchaseChannel(cash, { channel: 'cloud', supplier: 'openrouter', open: enabled, by: 'operator' })
  const agree = async (product: 'agent' | 'chat' = 'chat') => {
    const { rows } = await cash.query<{ id: string }>('SELECT billing.model_account() AS id')
    await t.agree({ supplier: 'openrouter', products: [product], accountHash: rows[0]!.id })
  }
  async function settings() {
    const info = await app.read(owner, (tx) => organizations.info(tx, org))
    assert.ok(info)
    const actor = { ...owner, expectedAccess: info.accessRevision }
    return { actor, now: await chatSettings(app, actor, org) }
  }
  async function configure(enabled: boolean, monthly = 2000) {
    const { actor, now } = await settings()
    const { revision } = now
    return chatSettings(app, actor, org, {
      revision,
      enabled,
      fast: model,
      deep: model,
      retentionDays: 90,
      conversationCents: 100,
      organizationMonthlyCents: monthly,
    })
  }
  if (open) {
    await agree()
    await channel(true)
    await configure(true)
  }
  async function service(site = a) {
    const [scope] = await app.read(owner, (tx) => listScopes(tx, site))
    assert.ok(scope)
    return chats(app, { ...owner, expectedAccess: scope.stamp }, site)
  }
  async function create(limitCents = 100) {
    const result = await (
      await service()
    ).create({ title: 'Private', area: 'audit', tier: 'fast', limitCents })
    assert.ok(result.ok)
    return result.chat.id
  }
  const offer = async (id: ChatId) => {
    const p = ChatOffer.parse(await (await service()).quote(id))
    assert.ok(p.ok && p.payer === 'wallet')
    assert.deepEqual([p.currency, p.markupPercent, p.price.model, p.eurPerUsd], ['EUR', 50, model, '1'])
    return p
  }
  const ask = async (id: ChatId) => {
    const { number, priceReceipt, maximumCents, approvalRequired, expiresAt } = await offer(id)
    assert.equal(approvalRequired, number === 1)
    const input = ChatQuestion.parse({
      number,
      priceReceipt,
      question,
      view: null,
      ...(approvalRequired && { wallet: { approved: true, maximumCents } }),
    })
    let answer = await (await service()).ask(id, input)
    // The five-minute price window can end between the offer and the question.
    if (!answer.ok && Date.now() >= expiresAt)
      answer = await (
        await service()
      ).ask(id, { ...input, priceReceipt: (await offer(id)).priceReceipt })
    assert.ok(answer.ok)
    return answer.turn
  }
  const claim = async (turn: ChatTurn) => {
    const job = { turnId: turn.id, generation: turn.generation, organizationId: org, workspaceId: a }
    const run = await worker.process((tx) => chat.claim(tx, job))
    assert.ok(run)
    const { lease } = run
    const terms = await worker.process((tx) => chat.check(tx, lease))
    assert.ok('payer' in terms && terms.payer === 'wallet')
    const reserve = (ref: string, round = 1, cap = 3, exposure = 2) =>
      worker.process((tx) => chat.reserve(tx, lease, ref, round, cap, terms.stamp, exposure))
    const record = async (ref: string, usd = '0.001', cents = 1) => {
      const receipt = { provider: 'openrouter' as const, hash: digest(ref), usd }
      assert.ok(await worker.process((tx) => chat.account(tx, lease, ref, receipt)))
      assert.ok(await worker.process((tx) => chat.account(tx, lease, ref, cents)))
      assert.equal(await worker.process((tx) => chat.account(tx, lease, ref, cents)), false)
    }
    const finish = () => worker.process((tx) => chat.finish(tx, lease, { state: 'done' }))
    const append = () => worker.process((tx) => chat.append(tx, lease, { kind: 'text', text: 'Answer' }))
    return { job, lease, reserve, record, finish, append, terms }
  }
  const recover = () => t.worker.process(chat.interruptExpired)
  return {
    ...t,
    agent: worker,
    agree,
    channel,
    settings,
    configure,
    service,
    create,
    ask,
    offer,
    claim,
    recover,
  }
}

await test('chat stays closed without its own agreement, switch and operator limit', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack, true, false)
  const closed = async () => {
    assert.equal((await chatAvailability(t.app, t.owner, t.a)).fast, null)
    // The page of the organization shows nothing of it either.
    const { now } = await t.settings()
    assert.deepEqual([now.enabled, now.usable], [false, []])
    await assert.rejects(t.configure(true), { code: 'invalid_request' })
    assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
  }
  await t.agree('agent')
  await t.channel(true)
  await closed()
  await t.channel(false)
  await t.agree()
  await closed()
  await t.cash.query(
    "UPDATE app.provider_setting SET settings=jsonb_set(settings,'{monthlyLimitCents}','0') WHERE kind='openrouter'",
  )
  await t.channel(true)
  await closed()
})

await test('the last operator cent covers its holder but cannot fund a new offer', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  assert.ok((await t.settings()).now.usable.includes(model))
  const next = await t.create()
  const run = await t.claim(await t.ask(await t.create()))
  const ref = randomUUID()
  assert.equal(await run.reserve(ref), 'ok')
  await t.cash.query(
    "UPDATE app.provider_setting SET settings=jsonb_set(settings,'{monthlyLimitCents}','2') WHERE kind='openrouter'",
  )
  await run.append()
  assert.deepEqual(await (await t.service()).quote(next), { ok: false, reason: 'unavailable' })
  await run.record(ref)
  await run.finish()
  assert.equal((await t.offer(next)).maximumCents, 100)
})

await test('account deletion cannot wait on a buyer that is waiting on the organization', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  const id = await t.create()
  const api = await t.service()
  await t.cash.query('BEGIN')
  try {
    await t.cash.query('SELECT FROM app.organization WHERE id=$1 FOR UPDATE', [t.org])
    assert.deepEqual(await api.quote(id), { ok: false, reason: 'unavailable' })
    await t.cash.query('SELECT FROM auth."user" WHERE id=$1 FOR UPDATE NOWAIT', [t.owner.subject])
  } finally {
    await t.cash.query('ROLLBACK')
  }
})

await test('deletion before first approval and export cleanup take the wallet first', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  const api = await t.service()
  const empty = await t.create()
  const idle = await t.create()
  await t.ask(idle)
  await t.cash.query(
    'UPDATE app.chat SET last_at=last_at-1800001,expires_at=expires_at-1800001 WHERE id=$1',
    [idle],
  )
  for (const action of [() => api.remove(empty), () => exportFiles.expire(t.worker)]) {
    await t.cash.query('BEGIN')
    let attempt: Promise<unknown> | undefined
    try {
      await t.cash.query('SELECT FROM billing.wallet WHERE organization_id=$1 FOR UPDATE', [t.org])
      attempt = action()
      void attempt.catch(() => undefined)
      const end = Date.now() + 5000
      for (;;) {
        const { rows } = await t.cash.query<{ exports: boolean }>(`
          SELECT EXISTS(SELECT FROM pg_locks x WHERE x.pid=l.pid AND x.relation='app.export_file'::regclass
            AND x.mode='RowExclusiveLock') AS exports
          FROM pg_locks l WHERE NOT l.granted AND pg_backend_pid()=ANY(pg_blocking_pids(l.pid))`)
        if (rows.length) {
          assert.equal(rows[0]!.exports, false)
          break
        }
        assert.ok(Date.now() < end, 'Expected a wallet wait')
        await delay(5)
      }
      await t.cash.query('SELECT FROM app.chat WHERE id=$1 FOR UPDATE NOWAIT', [empty])
    } finally {
      await t.cash.query('ROLLBACK')
      await attempt
    }
  }
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
  assert.deepEqual(await api.quote(idle), limit)
})

await test('only the signed-in buyer can confirm the exact cap and two tabs share one reservation', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  const id = await t.create()
  const api = await t.service()
  const { number, priceReceipt, maximumCents } = await t.offer(id)
  const input = { question: 'yes', view: null, number, priceReceipt }
  assert.equal(maximumCents, 100)
  assert.equal((await api.ask(id, input)).ok, false)
  const confirm = (cap: number) =>
    api.ask(id, { ...input, wallet: { approved: true, maximumCents: cap } })
  assert.equal((await confirm(99)).ok, false)
  await assert.rejects((await t.service(t.fixture.b)).quote(id), { code: 'not_found' })
  const [outside] = await t.app.read(t.other, (tx) => listScopes(tx, t.fixture.c))
  assert.ok(outside)
  const foreign = chats(t.app, { ...t.other, expectedAccess: outside.stamp }, outside.site)
  await assert.rejects(foreign.quote(id), { code: 'not_found' })
  await assert.rejects(foreign.ask(id, { ...input, wallet: { approved: true, maximumCents } }), {
    code: 'not_found',
  })
  assert.throws(
    () =>
      chats(t.app, { kind: 'api', digest: digest(randomUUID()), client: 'test', resource: t.a }, t.a),
    { code: 'forbidden' },
  )
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
  const tabs = await Promise.all([confirm(100), confirm(100)])
  assert.equal(tabs.filter((r) => r.ok).length, 1)
  assert.deepEqual(
    tabs.find((r) => !r.ok),
    limit,
  )
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 100 })
  assert.equal((await t.cash.query('SELECT FROM billing.chat_sale')).rowCount, 1)
  await assert.rejects(
    t.cash.query('UPDATE billing.chat_sale SET terms=terms||\'{"markupPercent":0}\' WHERE chat_id=$1', [
      id,
    ]),
  )
  await api.remove(id)
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
})

await test('changed terms invalidate an unspent approval and a model cannot consent', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  const id = await t.create()
  const { number, priceReceipt, maximumCents } = await t.offer(id)
  await t.cash.query(
    "UPDATE app.provider_setting SET version=version+1,grant_id=$1 WHERE kind='openrouter'",
    [randomUUID()],
  )
  await t.agree()
  assert.deepEqual(
    await (
      await t.service()
    ).ask(id, {
      number,
      priceReceipt,
      question,
      view: null,
      wallet: { approved: true, maximumCents },
    }),
    { ok: false, reason: 'forbidden' },
  )
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
  const run = await t.claim(await t.ask(id))
  assert.throws(() => chats(t.app, chat.principal(run.lease, 'audit', 'audit.pages'), t.a), {
    code: 'forbidden',
  })
  await run.finish()
})

await test('ten questions round only once and deletion keeps a receipt without text', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  const id = await t.create()
  for (let i = 0; i < 10; i++) {
    const run = await t.claim(await t.ask(id))
    const ref = randomUUID()
    assert.equal(await run.reserve(ref), 'ok')
    await run.record(ref)
    await run.append()
    await run.finish()
    assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 100 })
  }
  await (await t.service()).remove(id)
  await t.recover()
  assert.deepEqual(await t.wallet(), { balance: 998, reserved: 0 })
  const { rows } = await t.cash.query<{ charged: number; text: string; purpose: string }>(
    `SELECT s.charged_cents AS charged,s.terms::text,j.purpose FROM billing.chat_sale s
     CROSS JOIN LATERAL billing.booking_job(s.organization_id,'chat',s.chat_id) j WHERE s.chat_id=$1`,
    [id],
  )
  assert.equal(rows[0]?.charged, 2)
  assert.equal(rows[0]?.purpose, 'chat')
  assert.ok(!JSON.stringify(rows).includes(question))
  assert.equal((await t.cash.query('SELECT FROM app.chat_turn WHERE chat_id=$1', [id])).rowCount, 0)
  const spending = await t.cash.query(
    "SELECT FROM billing.spending_usage($1,0,$2) WHERE tool='chat' AND id=$3",
    [t.org, Date.now() + 1000, id],
  )
  assert.equal(spending.rowCount, 1)
})

await test('30 minutes of inactivity, disabling chat and the conversation limit release unused funds', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  const id = await t.create()
  const run = await t.claim(await t.ask(id))
  await run.finish()
  await t.cash.query(
    'UPDATE app.chat SET last_at=last_at-1800001,expires_at=expires_at-1800001 WHERE id=$1',
    [id],
  )
  await t.cash.query('UPDATE app.chat_turn SET finished_at=finished_at-1800001 WHERE chat_id=$1', [id])
  await t.recover()
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
  const capped = await t.create(1)
  const last = await t.claim(await t.ask(capped))
  assert.equal(await last.reserve(randomUUID()), 'limit')
  const ref = randomUUID()
  assert.equal(await last.reserve(ref, 1, 1, 1), 'ok')
  await last.record(ref)
  await last.finish()
  assert.deepEqual(await (await t.service()).quote(capped), limit)
  assert.deepEqual(await t.wallet(), { balance: 999, reserved: 0 })
  await t.ask(await t.create())
  await t.configure(false)
  assert.deepEqual(await t.wallet(), { balance: 999, reserved: 0 })
})

await test('a missing final receipt never erases verified usage after Stop and deletion', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  const { customerA } = t.fixture
  await t.cash.query('UPDATE app.customer SET name=$1 WHERE id=$2 AND organization_id=$3', [
    'Garden',
    customerA,
    t.org,
  ])
  const id = await t.create()
  const turn = await t.ask(id)
  const run = await t.claim(turn)
  for (const round of [1, 2]) {
    const ref = randomUUID()
    assert.equal(await run.reserve(ref, round), 'ok')
    await run.record(ref)
  }
  const pending = randomUUID()
  assert.equal(await run.reserve(pending, 3), 'ok')
  const api = await t.service()
  await api.stop(id, turn.id, turn.generation)
  assert.equal((await api.quote(id)).ok, false)
  await api.remove(id)
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 100 })
  await t.cash.query('UPDATE app.provider_usage SET created_at=created_at-$2 WHERE id=$1', [
    pending,
    day + 1,
  ])
  await Promise.all([t.recover(), t.agent.process(chat.interruptExpired)])
  assert.deepEqual(await t.wallet(), { balance: 999, reserved: 0 })
  assert.equal(await t.agent.process((tx) => chat.account(tx, run.lease, pending, 0)), false)
  const { rows } = await t.cash.query(
    `SELECT m.cents::int, b.used::int, u.cost_cents, s.charged_cents
     FROM billing.chat_sale s JOIN app.provider_usage u ON u.id=$2
     CROSS JOIN LATERAL billing.member_state(s.organization_id,s.actor,s.settled_at) b
     CROSS JOIN LATERAL billing.spending_money(s.organization_id,0,s.settled_at) m
     WHERE s.chat_id=$1 AND m.id=s.chat_id AND m.source='chat'`,
    [id, pending],
  )
  assert.deepEqual(rows, [{ cents: 1, used: 1, cost_cents: null, charged_cents: 1 }])
  const read = await role(stack, t.urls.app, t.epoch)
  const report = await read<{ lines: { service: string; count: number; costEur: string }[] }>(
    t.owner,
    'billing.monthly_usage($1,$2,$3)',
    [t.org, customerA, new Date().toISOString().slice(0, 7)],
  )
  const lines = report.lines.filter((line) => line.service === 'chat')
  assert.deepEqual(
    lines.map((line) => [line.count, line.costEur]),
    [[1, '0.01']],
  )
})

await test('a crash never repeats a send and after 24 hours only the operator hold survives', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  const id = await t.create()
  const turn = await t.ask(id)
  const run = await t.claim(turn)
  const ref = randomUUID()
  assert.equal(await run.reserve(ref), 'ok')
  await t.cash.query(
    'UPDATE app.chat_turn SET created_at=created_at-100000,deadline=deadline-100000 WHERE id=$1',
    [turn.id],
  )
  assert.equal(await t.recover(), 1)
  assert.equal(await t.agent.process((tx) => chat.claim(tx, run.job)), undefined)
  assert.equal((await (await t.service()).quote(id)).ok, false)
  await (await t.service()).remove(id)
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 100 })
  await t.cash.query('UPDATE app.provider_usage SET created_at=created_at-$2 WHERE id=$1', [
    ref,
    day + 1,
  ])
  await t.recover()
  await t.recover()
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
  assert.equal(await t.agent.process((tx) => chat.account(tx, run.lease, ref, 0)), false)
  assert.equal(
    (await t.cash.query('SELECT FROM app.provider_usage WHERE id=$1 AND cost_cents IS NULL', [ref]))
      .rowCount,
    1,
  )
})

for (const reason of ['switch', 'account', 'membership', 'chargeback'] as const) {
  await test(`a live answer stops after a change to ${reason}`, async () => {
    await using stack = new AsyncDisposableStack()
    const t = await shop(stack)
    const run = await t.claim(await t.ask(await t.create()))
    const ref = randomUUID()
    assert.equal(await run.reserve(ref), 'ok')
    await run.append()
    if (reason === 'switch') await t.channel(false)
    if (reason === 'membership') {
      await t.cash.query(
        'UPDATE app.membership SET active=false WHERE organization_id=$1 AND user_id=$2',
        [t.org, t.owner.subject],
      )
    }
    if (reason === 'account') {
      await t.cash.query(
        "UPDATE app.provider_setting SET version=version+1,grant_id=$1 WHERE kind='openrouter'",
        [randomUUID()],
      )
      await t.agree()
    }
    if (reason === 'chargeback') {
      await t.bank.record({
        ...t.payment,
        id: randomUUID(),
        reference: randomUUID(),
        bookedAtMs: Date.now(),
        feeCents: 0,
        kind: 'chargeback',
        basis: 'dispute',
        cumulativeGrossCents: 1190,
      })
    }
    await assert.rejects(run.append(), { code: 'forbidden' })
    await t.recover()
    assert.equal(await t.agent.process((tx) => chat.account(tx, run.lease, ref, 0)), true)
    assert.equal(await run.reserve(randomUUID(), 2), 'stopped')
    await t.recover()
    assert.equal((await t.wallet())?.reserved, 0)
  })
}

await test('the gift covers two packages per day and unused funds return to the same person', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack, false)
  await t.gift(500)
  const first = await t.create()
  await t.ask(first)
  await t.ask(await t.create())
  const third = await t.create()
  assert.deepEqual(await (await t.service()).quote(third), limit)
  await (await t.service()).remove(first)
  assert.equal((await t.offer(third)).maximumCents, 100)
})

await test('a qualifying top-up lifts the daily gift limit', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  await t.gift(500)
  for (let n = 0; n < 3; n++) {
    const id = await t.create()
    await t.ask(id)
    assert.deepEqual(await t.spent(id), [{ kind: 'gift', cents: 100 }])
  }
})

await test('a customer limit created during a conversation inherits the hold and release', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  const { customerA } = t.fixture
  await t.cash.query('UPDATE app.customer SET name=$1 WHERE id=$2 AND organization_id=$3', [
    'Garden',
    customerA,
    t.org,
  ])
  const id = await t.create()
  await t.ask(id)
  const update = await role(stack, t.urls.app, t.epoch)
  const me = await access(t.cash, t.org, t.owner.subject)
  assert.deepEqual(
    await update(t.owner, "billing.client_budget($1,$2,$3,'customer',$4,125)", [...me, customerA]),
    { organizationId: t.org },
  )
  const next = await t.create()
  assert.equal((await t.offer(next)).maximumCents, 25)
  await (await t.service()).remove(id)
  assert.equal((await t.offer(next)).maximumCents, 100)
})

await test('organization and personal ceilings include open chats', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  await t.configure(true, 120)
  await t.ask(await t.create())
  assert.equal((await t.offer(await t.create())).maximumCents, 20)
  await t.cash.query(
    "UPDATE billing.budget SET maximum=110 WHERE kind='member' AND subject=billing.member_subject($1,$2)",
    [t.org, t.owner.subject],
  )
  assert.equal((await t.offer(await t.create())).maximumCents, 10)
  await t.ask(await t.create(10))
  assert.deepEqual(await (await t.service()).quote(await t.create()), limit)
})

await test('a personal chat never falls back, even after quota or a changed preview', async () => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const { owner, a, org } = t.fixture
  const { link, requests, connect, key } = await planFixture(t)
  await enable(t)
  const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
  assert.ok(scope)
  const service = chats(t.app, { ...owner, expectedAccess: scope.stamp }, a, true)
  const created = await service.create({ title: 'Private', area: 'audit', tier: 'fast' })
  assert.ok(created.ok)
  const { id } = created.chat
  const local = await service.quote(id)
  assert.ok(local.ok && local.payer === null && local.way === 'local')
  await connect()
  const input = { question, view: null, number: 1, priceReceipt: null }
  assert.equal((await service.ask(id, { ...input, way: 'local', stamp: local.stamp })).ok, false)
  const plan = await service.quote(id)
  assert.ok(plan.ok && plan.payer === null && plan.way === 'chatgpt_plan')
  assert.equal(plan.maximumCents, 0)
  const accepted = await service.ask(id, { ...input, stamp: plan.stamp, way: plan.way })
  assert.ok(accepted.ok)
  assert.equal(accepted.turn.way, 'chatgpt_plan')
  const agent = await isolatedAgent(t, (error) => assert.fail(error))
  stack.defer(() => agent.close())
  requests.stream = () => [
    { type: 'response.output_text.delta', delta: 'Start' },
    { type: 'error', code: 'subscription_sharing_usage_limit_exceeded' },
  ]
  assert.ok(link.service)
  await runChat(
    agent,
    {
      organizationId: org,
      workspaceId: a,
      turnId: accepted.turn.id,
      generation: accepted.turn.generation,
    },
    {
      profile: providerHub(t.app, key).profile,
      plan: link.service,
      query: () => assert.fail('Unexpected tool'),
      watch: () => () => {},
      signal: new AbortController().signal,
    },
  )
  assert.equal((await link.status(owner)).reason, 'quota')
  assert.equal((await service.quote(id)).ok, false)
  assert.equal((await service.quote(id, 'wallet')).ok, false)
  await scoped(t, owner, async (tx, s) => {
    for (const feature of ['chat', 'text', 'agent'] as const) {
      const current = await aiPayer(tx, s, feature, { ownKey: true, connect: true, cloud: true })
      assert.equal(current.way, 'chatgpt_plan')
      assert.equal(current.ready, false)
    }
  })
  assert.equal(requests.sends, 1)
  assert.equal((await t.admin.query('SELECT FROM app.provider_usage')).rowCount, 0)
  assert.equal((await t.admin.query('SELECT FROM billing.chat_sale')).rowCount, 0)
  assert.equal((await t.admin.query("SELECT FROM billing.ledger_event WHERE source='chat'")).rowCount, 0)
})

await test('a wallet override applies to just the explicit question and still needs approval', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  const service = await t.service()
  const id = await t.create()
  const starter = starterService(t.app, 'https://garden.example')
  const { command } = await starter.code(t.owner)
  await starter.pair(
    new Request('https://garden.example', {
      headers: { authorization: 'Pair ' + command.split(' ').at(-1) },
    }),
    { platform: 'linux', release: 1, keyHash: digest(randomUUID()) },
  )
  await t.cash.query('UPDATE app.person_device SET seen_at=billing.now_ms()-46000 WHERE owner=$1', [
    t.owner.subject,
  ])
  assert.equal((await starter.view(t.owner)).device?.state, 'offline')
  assert.equal((await service.quote(id)).ok, false)
  const quote = await service.quote(id, 'wallet')
  assert.ok(quote.ok && quote.way === 'wallet' && quote.payer === 'wallet')
  assert.deepEqual(
    await service.ask(id, {
      question,
      view: null,
      number: quote.number,
      way: 'wallet',
      payWith: 'wallet',
      priceReceipt: quote.priceReceipt,
    }),
    { ok: false, reason: 'forbidden' },
  )
  const approved = {
    question,
    view: null,
    number: quote.number,
    priceReceipt: quote.priceReceipt,
    wallet: { approved: true as const, maximumCents: quote.maximumCents },
  }
  assert.equal((await service.ask(id, approved)).ok, false)
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
  assert.equal((await service.ask(id, { ...approved, payWith: 'wallet' })).ok, true)
  assert.equal((await service.quote(await t.create())).ok, false)
})

await test('personal selection survives new links, and Gemini chat uses only its own verified key', async () => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const { owner, editor, other, a, org } = t.fixture
  const { key, origin, connect } = await planFixture(t)
  await enable(t)
  const secret = randomUUID()
  let calls = 0
  const ai = personalAi(t.app, origin, key, {
    send: (url, init) => {
      assert.ok(typeof url === 'string')
      assert.equal(url.includes(secret), false)
      assert.equal(init?.redirect, 'error')
      const headers = new Headers(init?.headers)
      if (url.includes('models?')) {
        if (headers.get('x-goog-api-key') !== secret)
          return Promise.resolve(new Response(null, { status: 403 }))
        const response = Response.json({
          models: [
            { name: 'models/gemini-2.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
          ],
        })
        return Promise.resolve(response)
      }
      calls++
      assert.equal(headers.get('authorization') === 'Bearer ' + secret, true)
      assert.ok(typeof init?.body === 'string')
      assert.equal(init.body.includes(secret), false)
      const frame = { choices: [{ index: 0, delta: { content: 'Reply' }, finish_reason: 'stop' }] }
      return Promise.resolve(new Response('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n'))
    },
  })
  const view = () => ai.view(owner, a)
  await assert.rejects(ai.view(other, a))
  await assert.rejects(ai.link(owner, { key: randomUUID() }))
  await assert.rejects(ai.choose(owner, 'gemini_key'))
  assert.deepEqual(await ai.link(owner, { key: secret }), { ok: true })
  assert.equal((await view()).chat.way, 'gemini_key')
  await connect()
  assert.equal((await view()).text.way, 'chatgpt_plan')
  await ai.choose(owner, 'gemini_key')
  const starter = starterService(t.app, origin)
  const { command } = await starter.code(owner)
  await starter.pair(
    new Request(origin, {
      headers: { authorization: 'Pair ' + command.split(' ').at(-1) },
    }),
    { platform: 'linux', release: 1, keyHash: digest(randomUUID()) },
  )
  const snapshot = await view()
  assert.equal(snapshot.ways.filter((item) => item.connected).length, 3)
  assert.equal(snapshot.chat.way, 'gemini_key')
  assert.equal(snapshot.text.way, 'gemini_key')
  assert.equal(
    (await ai.view(editor, a)).ways.some((item) => item.connected),
    false,
  )
  await assert.rejects(ai.choose(editor, 'gemini_key'))
  await ai.unlink(editor)
  const impersonated = { ...editor, viewAs: owner.subject }
  await assert.rejects(ai.unlink(impersonated), { code: 'forbidden' })
  const exported = await personalExtract(t.app, owner)
  assert.equal(exported.ai?.preferred, 'gemini_key')
  assert.equal(JSON.stringify([snapshot, exported]).includes(secret), false)
  assert.doesNotMatch(
    JSON.stringify([snapshot, exported]),
    /sealed|keyHash|session_hash|synthetic-access/,
  )
  const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
  assert.ok(scope)
  const api = chats(t.app, { ...owner, expectedAccess: scope.stamp }, a, true)
  const made = await api.create({ title: 'Private', area: 'audit', tier: 'fast' })
  assert.ok(made.ok)
  const id = made.chat.id
  const quote = ChatOffer.parse(await api.quote(id))
  assert.ok(quote.ok && quote.payer === null && quote.google && quote.way === 'gemini_key')
  assert.ok(Number(quote.google.maximum) > 0)
  const input = { question, view: null, stamp: quote.stamp, priceReceipt: null, number: quote.number }
  assert.equal((await api.ask(id, input)).ok, false)
  await ai.choose(owner, null)
  assert.equal((await view()).chat.way, 'claude_computer')
  assert.equal((await api.ask(id, { ...input, way: quote.way })).ok, false)
  assert.equal(calls, 0)
  await ai.choose(owner, 'gemini_key')
  const current = await api.quote(id)
  assert.ok(current.ok && current.payer === null)
  const accepted = await api.ask(id, { ...input, stamp: current.stamp, way: 'gemini_key' })
  assert.ok(accepted.ok && ai.service)
  const agent = await isolatedAgent(t, (error) => assert.fail(error))
  stack.defer(() => agent.close())
  const job = {
    organizationId: org,
    workspaceId: a,
    turnId: accepted.turn.id,
    generation: accepted.turn.generation,
  }
  const deps = {
    profile: providerHub(t.app, key).profile,
    plan: ai.service,
    query: () => assert.fail('Unexpected tool'),
    watch: () => () => {},
    signal: new AbortController().signal,
  }
  await runChat(agent, job, deps)
  await runChat(agent, job, deps)
  assert.equal(calls, 1)
  assert.equal((await api.read(id)).turns[0]?.state, 'done')
  await ai.unlink(owner)
  assert.equal((await view()).text.way, 'claude_computer')
  assert.equal((await t.admin.query('SELECT FROM app.personal_ai WHERE sealed IS NOT NULL')).rowCount, 0)
  await ai.link(editor, { key: secret })
  const token = (await starter.code(editor)).command.split(' ').at(-1)
  await starter.pair(new Request(origin, { headers: { authorization: 'Pair ' + token } }), {
    platform: 'linux',
    release: 1,
    keyHash: digest(randomUUID()),
  })
  await t.admin.query('SELECT app.forget_person($1,$1)', [editor.subject])
  const removed = await t.admin.query(
    `SELECT FROM app.personal_ai WHERE owner=$1
    UNION ALL SELECT FROM app.person_device WHERE owner=$1`,
    [editor.subject],
  )
  assert.equal(removed.rowCount, 0)
  assert.equal((await view()).chat.way, 'claude_computer')
  await ai.choose(owner, 'claude_computer')
  await t.admin.query('SELECT app.withdraw_orders($1)', [owner.subject])
  const disconnected = await view()
  assert.equal(disconnected.ways.find((item) => item.way === 'claude_computer')?.connected, false)
  for (const payer of [disconnected.chat, disconnected.text]) {
    assert.equal(payer.way, 'claude_computer')
    assert.equal(payer.ready, false)
    assert.equal(payer.reason, 'disconnected')
  }
  assert.equal((await t.admin.query('SELECT FROM app.provider_usage')).rowCount, 0)
})
