import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { StartQuote, type StartTask } from '@crawlfoundry/contracts/agents'
import { digest, policy } from '@crawlfoundry/core'
import {
  issueProposer,
  proposerAccess,
  proposerGrants,
  pullTask,
  revokeProposer,
  startTask,
} from '@crawlfoundry/core/tasks'
import { agentReadiness } from '@crawlfoundry/core/agents'
import { agents, listScopes, openDatabase, organizations } from '@crawlfoundry/database'
import { pricing } from '../../apps/worker/src/agent/store.ts'
import { directTaskFixture } from './agent-direct-fixture.ts'
import { agentLine, profileHash } from '../../packages/core/src/connect-relay/agents.ts'
import { priceProof } from '../../packages/core/src/agent-model-catalog.ts'
import { modelTariff, publishCatalog } from '../../packages/core/src/platform-catalog.ts'
import { playbookVersion } from '@crawlfoundry/core/agent-loop'
import { setup } from '../setup.ts'
import { installAgentCatalog } from './action-agent-fixture.ts'
import { connectCloud } from './connect-link-fixture.ts'

await test('the relay owns both playbooks and refuses unknown versions', async () => {
  await using system = await setup()
  const eurPerUsd = '0.9'
  const catalog = publishCatalog(await installAgentCatalog(system.app), eurPerUsd, 'connect')
  const model = catalog.models.find((m) => m.price.route?.storage === 'none')
  assert.ok(model)
  const priceHash = priceProof(model.price).hash
  const operation = randomUUID()
  const turn = async (version: string, hash = priceHash, rate = eurPerUsd) => {
    const profile = {
      model: model.model,
      priceHash: hash,
      tariff: modelTariff('connect', rate, hash),
      playbookVersion: version,
      role: 'strategist' as const,
      type: 'strategist' as const,
      name: null,
      instructions: '',
      workTypes: [],
      knowledge: false,
      company: false,
      evidence: [],
    }
    const maximumCents = 378
    return agentLine(
      {
        saleId: randomUUID(),
        operation,
        product: 'agent',
        state: 'sent',
        maximumCents,
        chargedCents: null,
        receipt: null,
        parts: [],
        offer: {
          agentHash: profileHash(profile),
          externalUsd: '3',
          eurPerUsd,
          maximumCents,
          supplier: 'openrouter',
        },
      },
      {
        action: 'agent-turn',
        operation,
        round: 1,
        profile,
        messages: [{ role: 'user', content: 'Plan' }],
      },
      catalog,
      () => Promise.resolve(null),
    )
  }
  const previousVersion = 'pb2+d8df7b0a3d66'
  const previous = await turn(previousVersion)
  const current = await turn(playbookVersion)
  assert.ok(previous && previous !== 'budget' && current && current !== 'budget')
  const prompt = previous.text.request.messages[0]!
  assert.equal(prompt.role, 'system')
  assert.match(prompt.content, /# Role: Strategist/)
  assert.doesNotMatch(prompt.content, /## Understand the company first/)
  assert.match(current.text.request.messages[0]!.content, /## Understand the company first/)
  assert.equal(await turn('pb2+d8df7b0a3d67'), null)
  const changed = priceProof({ ...model.price, inputUsdPer1M: '500' })
  for (const version of [previousVersion, playbookVersion]) {
    assert.equal(await turn(version, changed.hash), null)
    assert.equal(await turn(version, priceHash, '1.8'), null)
  }
})

for (const mode of ['selfhost', 'cloud'] as const) {
  await test(mode + ' rejects a live 24-hour grant despite the releases', async () => {
    await using system = await (mode === 'cloud' ? connectCloud() : setup())
    const { admin, epoch, fixture } = system
    await admin.query("SELECT set_config('cf.epoch',$1,false)", [epoch])
    const { rows } = await admin.query(`SELECT app.service_mode() AS mode,
      billing.connect_agents_released() AS agents,billing.connect_texts_released() AS texts`)
    assert.deepEqual(rows, [{ mode, agents: true, texts: true }])
    await assert.rejects(
      admin.query(
        `INSERT INTO billing.connect_grant(id,side,organization_id,approver,incarnation,epoch,
          installation,key_hash,price_version,daily_limit,issued_at,expires_at,redeemed_at,term)
         SELECT gen_random_uuid(),$1,m.organization_id,m.user_id,m.incarnation,$2,gen_random_uuid(),
           repeat('a',64),2,500,billing.now_ms(),billing.now_ms()+86400000,billing.now_ms(),1
         FROM app.membership m WHERE m.organization_id=$3 AND m.user_id=$4`,
        [mode === 'cloud' ? 'cloud' : 'local', epoch, fixture.org, fixture.owner.subject],
      ),
      { code: '42501' },
    )
  })
}

await test('an installation on Connect keeps its own key and its own computers', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const t = await directTaskFixture(stack)
  const { admin, app, owner, org, a } = t
  const start = t.path + '/start'
  const facts = () => app.read(owner, (tx) => agents.readiness(tx, org))
  const choose = (kind: 'connect' | 'own_key', revision: number) =>
    app.write(owner, (tx) => agents.setSource(tx, kind, revision))

  await suite.test('each product needs a current Connect agreement and a link', async () => {
    await admin.query("SELECT set_config('cf.epoch',epoch::text,false) FROM app.installation")
    const gate = async () => {
      const { rows } =
        await admin.query<object>(`SELECT billing.purchase_block('connect','openrouter','agent',repeat('a',64)) AS agent,
        billing.purchase_block('connect','openrouter','text',repeat('a',64)) AS text`)
      return rows[0]
    }
    // Agents through Connect stay closed until their release. Texts need the agreement only.
    const denied = { agent: 'closed', text: 'agreement' }
    await admin.query(
      `INSERT INTO billing.supplier_agreement(epoch,channel,supplier,account_hash,products,uses,reference,evidence_hash,starts_at,created_at)
       SELECT epoch,'selfhost','openrouter',repeat('a',64),ARRAY['agent','text'],ARRAY['wallet','connect','app','export'],
         'other-channel',repeat('b',64),1,billing.now_ms() FROM app.installation`,
    )
    assert.deepEqual(await gate(), denied)
    for (const product of ['agent', 'text']) {
      await admin.query(
        `INSERT INTO billing.supplier_agreement(epoch,channel,supplier,account_hash,products,uses,reference,evidence_hash,starts_at,created_at,ends_at)
         SELECT epoch,'connect','openrouter',repeat('a',64),ARRAY[$1::text],ARRAY['wallet','connect','app','export'],
           'gate-'||$1,repeat('b',64),1,billing.now_ms(),billing.now_ms()+86400000 FROM app.installation`,
        [product],
      )
      const agreed = product === 'text' ? { ...denied, text: null } : denied
      assert.deepEqual(await gate(), agreed)
      await admin.query('BEGIN')
      try {
        await admin.query(`CREATE OR REPLACE FUNCTION billing.now_ms() RETURNS bigint
          LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
          SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint+86400000 $$`)
        assert.deepEqual(await gate(), denied)
      } finally {
        await admin.query('ROLLBACK')
      }
      assert.deepEqual(await gate(), agreed)
      await admin.query(
        'UPDATE billing.supplier_agreement SET revoked_at=billing.now_ms() WHERE reference=$1',
        ['gate-' + product],
      )
      assert.deepEqual(await gate(), denied)
    }
    const { source } = await facts()
    assert.deepEqual([source.kind, source.recommended], ['own_key', 'connect'])
    assert.deepEqual(source.options, [
      { kind: 'connect', blockedBy: ['not_released', 'not_bound'] },
      { kind: 'own_key', blockedBy: [] },
    ])
    assert.equal(await choose('connect', 0), 'conflict')
    assert.ok(StartQuote.parse(await t.post(start, { quote: true })).direct)
  })

  await suite.test(
    'a full service is ready, missing price terms refuse both the offer and readiness',
    async () => {
      const info = await app.read(owner, (tx) => organizations.info(tx, org))
      const current = { ...owner, expectedAccess: info!.accessRevision }
      const ready = () => agentReadiness(app, current, org)
      const beat = { instance: randomUUID(), slots: 2, busy: 2, keyReady: true, stopping: false }
      await assert.rejects(
        app.write(owner, (tx) => agents.beat(tx, beat)),
        { code: 'forbidden' },
      )
      await t.db.process((tx) => agents.beat(tx, beat))
      const full = await ready()
      assert.deepEqual([full.place.slots, full.place.busy, full.ready, full.reason], [2, 2, true, null])
      assert.equal('modelRate' in full, false)
      const privateReason = async (reason: string) => {
        const state = await ready()
        assert.deepEqual([state.ready, state.reason], [false, reason])
        const member = await app.read(t.reader, (tx) => agents.readiness(tx, org))
        const own = member.source.options.find((item) => item.kind === 'own_key')
        assert.ok(own?.blockedBy.includes('payer'))
        assert.ok(!JSON.stringify(member).includes(reason))
      }
      const clear = async (field: string, reason: string) => {
        await admin.query(
          "UPDATE app.provider_setting SET settings=settings-$1::text WHERE kind='openrouter'",
          [field],
        )
        await privateReason(reason)
        assert.partialDeepStrictEqual(await t.post(start, { quote: true }, 409), {
          error: 'conflict',
          reason,
        })
      }
      await admin.query('UPDATE app.installation SET operator_id=$1', [t.reader.subject])
      assert.equal((await ready()).reason, 'operator_not_owner')
      assert.partialDeepStrictEqual(await t.post(start, { quote: true }, 409), {
        reason: 'operator_not_owner',
      })
      await admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
      await admin.query('UPDATE billing.wallet SET balance=1 WHERE organization_id=$1', [org])
      assert.equal((await ready()).reason, 'wallet_in_use')
      assert.partialDeepStrictEqual(await t.post(start, { quote: true }, 409), {
        reason: 'wallet_in_use',
      })
      await admin.query('UPDATE billing.wallet SET balance=0 WHERE organization_id=$1', [org])
      for (const [result, reason] of [
        ['invalid_key', 'provider_access'],
        ['balance', 'provider_balance'],
        ['key_limit', 'provider_limit'],
      ] as const) {
        await admin.query(
          "UPDATE app.provider_setting SET setup_result=$1,test_outcome=NULL,tested_at=NULL WHERE kind='openrouter'",
          [result],
        )
        await privateReason(reason)
      }
      await admin.query(
        "UPDATE app.provider_setting SET setup_result='funded',test_outcome='ok',tested_at=updated_at WHERE kind='openrouter'",
      )
      await clear('eurPerUsd', 'rate_missing')
      await admin.query(
        'UPDATE app.provider_setting SET settings=settings||\'{"eurPerUsd":"1"}\' WHERE kind=\'openrouter\'',
      )
      await clear('monthlyLimitCents', 'limit_missing')
      await admin.query(
        "UPDATE app.provider_setting SET settings=settings||'{\"monthlyLimitCents\":10000}' WHERE kind='openrouter'",
      )
      assert.equal((await ready()).ready, true)
      await t.db.process((tx) => agents.beat(tx, { ...beat, stopping: true }))
    },
  )

  await suite.test('a computer stays connected for the confirmed time and reports in', async () => {
    const origin = 'http://127.0.0.1:3100'
    const issue = async (client: string, hours?: number) =>
      issueProposer(
        app,
        owner,
        a,
        {
          requestId: randomUUID(),
          client,
          domain: 'garten.example',
          confirmed: true,
          ...(hours && { hours }),
        },
        origin,
      )
    const row = async (id: string) =>
      (await proposerGrants(app, owner, a)).grants.find((g) => g.grantId === id)
    const long = await issue('workshop', 720)
    const before = await row(long.grantId)
    assert.ok(before?.active && long.expiresAt)
    assert.equal(before.lastSeenAt, null)
    assert.equal(long.expiresAt, before.approvedAt + 720 * 3_600_000)
    assert.equal(before.expiresAt, long.expiresAt)
    const short = await issue('visit')
    assert.equal(short.expiresAt, (await row(short.grantId))!.approvedAt + 3_600_000)
    await assert.rejects(issue('forever', 721))

    const actor = ({ token, client, resource }: typeof long) =>
      ({ kind: 'mcp', digest: digest(token), client, resource }) as const
    const pull = (key: typeof long) =>
      pullTask(app, actor(key), a, {
        workspaceId: a,
        domain: 'garten.example',
        environment: 'own_computer',
        agentId: t.maker.agentId,
        model: 'local-model',
        requestId: randomUUID(),
      })
    await app.write(owner, (tx) => agents.setEnvironment(tx, org, 'own_computer', 0))
    assert.deepEqual((await facts()).place.state, 'never')
    // A key from before this decision does not count for it.
    await assert.rejects(pull(long))
    assert.equal((await row(long.grantId))?.lastSeenAt, null)
    const bench = await issue('bench', 24)
    const from = Date.now()
    assert.equal((await pull(bench)).status, 'empty')
    const seen = (await row(bench.grantId))?.lastSeenAt
    assert.ok(seen && seen >= from - 1000)
    const { place } = await facts()
    assert.deepEqual([place.state, place.lastSeenAt], ['running', seen])
    // At most two marks a minute, however often the program asks.
    await pull(bench)
    assert.equal((await row(bench.grantId))?.lastSeenAt, seen)
    await revokeProposer(app, owner, a, bench.grantId)
    await assert.rejects(pull(bench))
    assert.equal((await facts()).place.state, 'never')
    await revokeProposer(app, owner, a, long.grantId)
    // A revoked key leaves the list.
    assert.equal(await row(long.grantId), undefined)
    assert.equal(await proposerAccess(app, actor(long), a), false)
  })

  await suite.test('Connect mode needs an explicit choice before the own key pays', async () => {
    await admin.query('BEGIN')
    await admin.query('UPDATE app.installation SET paused=true')
    await admin.query("SELECT set_config('cf.bind_service_mode','connect-local',true)")
    await admin.query("UPDATE app.installation SET service_mode='connect-local'")
    await admin.query('UPDATE app.installation SET paused=false')
    await admin.query('COMMIT')
    const release = await admin.query(`SELECT billing.connect_agents_released() AS agents,
      billing.connect_texts_released() AS texts`)
    assert.deepEqual(release.rows, [{ agents: false, texts: false }])
    // Outside self-hosting the operator works only with the second step.
    await admin.query('UPDATE auth."user" SET "twoFactorEnabled"=true WHERE id=$1', [owner.subject])
    const { rows: bound } = await admin.query<{ epoch: string }>('SELECT epoch FROM app.installation')
    const common = { epoch: bound[0]!.epoch, policy, serviceMode: 'connect-local' as const }
    const local = await openDatabase({ ...common, url: t.urls.app, role: 'app' })
    stack.defer(() => local.close())
    const worker = await openDatabase({ ...common, url: t.urls.worker, role: 'worker' })
    stack.defer(() => worker.close())
    const [scope] = await local.read(owner, (tx) => listScopes(tx, a))
    const actor = { ...owner, expectedAccess: scope!.stamp }
    const start = (command: StartTask) => startTask(local, actor, a, t.packageId, command)
    const choose = (kind: 'connect' | 'own_key', revision: number) =>
      local.write(owner, (tx) => agents.setSource(tx, kind, revision))
    await local.write(owner, (tx) => agents.setEnvironment(tx, org, 'crawlfoundry', 1))

    assert.equal((await local.read(owner, (tx) => agents.readiness(tx, org))).source.kind, 'connect')
    const wallet = { expiresAt: Date.now() + 60_000, proof: 'a'.repeat(64) }
    await assert.rejects(start({ key: randomUUID(), maximumCents: 50, wallet }), {
      code: 'conflict',
      details: { reason: 'preview_outdated', start: { at: wallet.expiresAt } },
    })
    await assert.rejects(start({ quote: true }), { code: 'conflict' })
    assert.equal(await choose('own_key', 0), 'changed')
    assert.equal(await choose('connect', 0), 'conflict')
    const quote = StartQuote.parse(await start({ quote: true }))
    assert.ok(quote.direct && !quote.connect)
    const { proof, expiresAt } = quote.direct
    const { maximumCents } = quote
    await start({ key: randomUUID(), maximumCents, direct: { proof, expiresAt } })
    const price = await worker.process((tx) => agents.agentPrice(tx, a))
    assert.ok(price?.direct && price.connectMode && !price.connect)
    assert.deepEqual(await pricing(worker, () => 'selfhost').price(a), {
      billed: true,
      direct: true,
      channel: 'selfhost',
      priceVersion: price.priceVersion,
    })
    assert.equal(await pricing(worker, () => undefined).price(a), null)
    // Changing back closes the start that nobody picked up yet.
    assert.equal(await choose('connect', 1), 'changed')
    const { rows } = await admin.query('SELECT state FROM jobs.task_wake WHERE package_id=$1', [
      t.packageId,
    ])
    assert.deepEqual(rows, [{ state: 'cancelled' }])
  })
})
