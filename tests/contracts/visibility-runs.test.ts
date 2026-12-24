import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from 'pg'
import { Stored } from '@crawlfoundry/contracts/documents'
import { Visibility, VisibilityState } from '@crawlfoundry/contracts/visibility'
import { visibilityService } from '@crawlfoundry/core'
import { local } from '../../tools/local.ts'
import { expectProblem } from '../client.ts'
import { featureClient, ok } from '../features.ts'
import { visibilityModel } from '../visibility-model.ts'

const path = 'documents/visibility-runs'
const draft = () => ({
  id: randomUUID(),
  version: null,
  title: 'Compare pages',
  maximumCents: 0,
  body: {
    kind: 'prompt',
    text: 'How can I compare pages?',
    brand: 'Foundry',
    market: 'DE',
    language: 'de',
    tracked: true,
  },
})
await test('local measurements require a configured free model and a managing session', async () => {
  await using t = await local({ worker: false })
  const owner = await featureClient(t, 'owner')
  const record = Stored.parse(await ok(await owner.call('documents/save', draft())))
  const status = VisibilityState.parse(
    await ok(await owner.call(path, { action: 'status', prompt: record.id })),
  )
  assert.equal(status.offer, null)
  await expectProblem(
    await owner.call(path, {
      action: 'run',
      prompt: record.id,
      version: 0,
      request: randomUUID(),
      confirmed: true,
      maximumCents: 0,
      profile: 'a'.repeat(64),
    }),
    409,
  )
})

await test('private model responses and dispatch receipts stay separate', async (suite) => {
  await using model = await visibilityModel()
  const { providers, state, calls } = model
  const config = providers.visibility
  await using t = await local({ worker: false, providers })
  const owner = await featureClient(t, 'owner')
  const reader = await featureClient(t, 'reader')
  const editor = await featureClient(t, 'editor')
  const subject = draft()
  const prompt = Stored.parse(await ok(await owner.call('documents/save', subject)))
  const read = { action: 'status', prompt: prompt.id }
  const run = async (body: unknown = read) =>
    VisibilityState.parse(await ok(await owner.call(path, body)))
  const evidence = async () =>
    Visibility.parse(
      await ok(
        await reader.call('documents/visibility', { prompt: prompt.id, page: 1, includeSources: true }),
      ),
    )
  const initial = await run()
  assert.ok(initial.offer && initial.canManage)
  assert.equal(initial.plan, null)
  assert.equal(initial.quotas.trackedPromptsLimit, 200)
  assert.equal(initial.quotas.answersPerRunLimit, 3000)
  const base = {
    prompt: prompt.id,
    version: 0,
    profile: initial.offer.profile,
    confirmed: true,
    maximumCents: 0,
  }
  const once = () => ({ ...base, action: 'run', request: randomUUID() })
  const schedule = { ...base, action: 'schedule', runs: 3, days: 7, previous: null }
  const pg = new Client({ connectionString: t.urls.migrate })
  await pg.connect()
  await using resources = new AsyncDisposableStack()
  resources.defer(() => pg.end())
  const due = async () => {
    await pg.query('UPDATE data.visibility_plan SET next_at=1 WHERE prompt=$1', [prompt.id])
  }
  const service = visibilityService(t.db, config)
  const tick = () => service.runDue(new AbortController().signal)
  await suite.test(
    'invalid consent, unapproved source, other site and insufficient permissions fail closed',
    async () => {
      for (const bad of [
        { maximumCents: -1 },
        { confirmed: false },
        { port: 8888 },
        { endpoint: 'https://elsewhere.example' },
      ])
        await expectProblem(await owner.call(path, { ...once(), ...bad }), 400)
      await expectProblem(await owner.call(path, { ...once(), maximumCents: 1 }), 409)
      await expectProblem(await owner.call(path, { ...schedule, runs: 31 }), 400)
      await expectProblem(await owner.call(path, { ...once(), version: 1 }), 409)
      await expectProblem(await owner.call(path, { ...once(), profile: 'b'.repeat(64) }), 409)
      await expectProblem(await owner.call(path, read, t.fixture.b), 404)
      await expectProblem(await owner.call(path, once(), t.fixture.b), 409)
      // The edit level buys one answer (edit-level.test.ts). It does not plan repeated ones.
      for (const [user, canBuy] of [
        [editor, true],
        [reader, false],
      ] as const) {
        const seen = VisibilityState.parse(await ok(await user.call(path, read)))
        assert.deepEqual([seen.canBuy, seen.canManage], [canBuy, false])
        await expectProblem(await user.call(path, schedule), 403)
      }
      await expectProblem(await reader.call(path, once()), 403)
      assert.equal(calls.length, 0)
    },
  )
  await suite.test(
    'one call, no automatic retry, structured citations and untrusted text links',
    async () => {
      const command = once()
      const result = await run(command)
      assert.equal(result.runs[0]?.state, 'completed')
      assert.deepEqual(await run(command), result)
      assert.equal(calls.length, 1)
      assert.deepEqual(calls[0], {
        path: '/v1/chat/completions',
        body: {
          model: config.model,
          max_tokens: 512,
          stream: false,
          n: 1,
          messages: [
            { role: 'system', content: 'Answer in de for the DE market.' },
            { role: 'user', content: subject.body.text },
          ],
        },
      })
      const report = await evidence()
      assert.equal(report.observationsTotal, 1)
      const row = report.observations[0]
      assert.ok(row)
      assert.equal(row.localRun, 'once')
      assert.equal(row.mentioned, true)
      assert.deepEqual(row.citationUrls, [state.citation])
      assert.deepEqual(row.sourceUrls, [state.research])
      assert.equal(row.id, result.runs[0]?.answer)
      const answer = Stored.parse(await ok(await reader.call('documents/answer/' + row.id)))
      assert.ok(answer.body.kind === 'answer')
      assert.equal(answer.body.response, state.answer)
      assert.equal(answer.body.model, config.model)
      assert.equal(answer.body.observedAt, row.observedAt)
    },
  )
  await suite.test('truncated, empty and redirected responses cost a slot, never a miss', async () => {
    state.finish = 'length'
    assert.equal((await run(once())).runs[0]?.state, 'invalid')
    state.finish = 'stop'
    state.answer = '   '
    assert.equal((await run(once())).runs[0]?.state, 'invalid')
    state.status = 307
    state.redirect = 'http://127.0.0.1:' + config.port + '/wrong'
    assert.equal((await run(once())).runs[0]?.state, 'invalid')
    state.status = 200
    state.redirect = ''
    assert.equal(calls.length, 4)
    assert.equal((await evidence()).observationsTotal, 1)
  })
  await suite.test('a missed week produces one fresh result under concurrent dispatch', async () => {
    const result = await run(schedule)
    assert.ok(result.plan?.active && result.plan.nextAt && result.plan.nextAt > Date.now())
    assert.equal(calls.length, 4)
    await expectProblem(await owner.call(path, schedule), 409)
    state.answer = 'Another brand.'
    await due()
    await Promise.all([tick(), tick()])
    await tick()
    const saved = await run()
    assert.equal(saved.plan?.remaining, 2)
    assert.ok(saved.plan?.nextAt && saved.plan.nextAt > Date.now())
    assert.equal(calls.length, 5)
    const data = await evidence()
    assert.equal(data.observationsTotal, 2)
    assert.equal(data.observations[0]?.localRun, 'scheduled')
    assert.equal(data.observations[0]?.mentioned, false)
  })
  await suite.test('pausing during a request prevents publication and stale reactivation', async () => {
    const before = await run()
    const gate = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    state.hold = () => {
      started.resolve()
      return gate.promise
    }
    await due()
    const job = tick()
    try {
      await Promise.race([
        started.promise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Dispatch timeout')), 5000).unref(),
        ),
      ])
      assert.equal((await run(once())).issue, 'busy')
      const stopped = await run({
        action: 'pause',
        version: 0,
        prompt: prompt.id,
        previous: before.plan?.version,
      })
      assert.equal(stopped.plan?.active, false)
      await expectProblem(await owner.call(path, { ...schedule, previous: before.plan?.version }), 409)
    } finally {
      gate.resolve()
      await job
    }
    assert.equal((await evidence()).observationsTotal, 2)
    assert.equal((await run()).runs[0]?.state, 'revoked')
    assert.equal(calls.length, 6)
  })
  await suite.test(
    'failed local attempts do not consume paid balance and free option stays unbounded by 10/100 limits',
    async () => {
      state.status = 401
      assert.equal((await run(once())).runs[0]?.state, 'unavailable')
      state.status = 200
      state.model = 'unexpected-model'
      assert.equal((await run(once())).runs[0]?.state, 'invalid')
      state.model = config.model
      // Verify more than 10 attempts in 24h are no longer blocked by the legacy non-contract 10/site cap
      for (let n = 0; n < 3; n++) await run(once())
      assert.equal(calls.length, 11)
    },
  )
  await suite.test(
    'the configured model, grants and prompt version bind recurring consent',
    async () => {
      await pg.query('UPDATE data.visibility_run SET started_at=1')
      const active = await run({ ...schedule, previous: (await run()).plan?.version })
      assert.ok(active.plan?.active)
      await due()
      const other = visibilityService(t.db, { ...config, model: 'different-model' })
      await other.runDue(new AbortController().signal)
      assert.equal(calls.length, 11)
      const toggle = async (version: number, enabled: boolean) =>
        ok(
          await owner.call('settings/modules', {
            level: 'organization',
            feature: 'visibility',
            version,
            enabled,
          }),
        )
      await toggle(0, false)
      await expectProblem(await owner.call(path, read), 403)
      await tick()
      await toggle(1, true)
      await tick()
      const blocked = await run()
      assert.equal(blocked.plan?.active, false)
      assert.equal(calls.length, 11)
      await run({ ...schedule, previous: blocked.plan?.version })
      await ok(
        await owner.call('documents/save', {
          ...subject,
          version: 0,
          body: { ...subject.body, tracked: false },
        }),
      )
      await due()
      await tick()
      assert.equal((await run()).plan?.active, false)
      assert.equal(calls.length, 11)
    },
  )
  await suite.test(
    'a restored membership needs new consent, then the app runs once without a browser',
    async () => {
      const saved = Stored.parse(
        await ok(await owner.call('documents/save', { ...subject, version: 1 })),
      )
      const renew = { ...schedule, version: saved.version, runs: 1, days: 1 }
      await run({ ...renew, previous: (await run()).plan?.version })
      for (const enabled of [false, true])
        await pg.query('UPDATE app.membership SET active=$1 WHERE organization_id=$2 AND user_id=$3', [
          enabled,
          t.fixture.org,
          owner.data.identity.subject,
        ])
      await due()
      await tick()
      const signedIn = await featureClient(t, 'owner')
      const blocked = VisibilityState.parse(await ok(await signedIn.call(path, read)))
      assert.equal(blocked.plan?.active, false)
      assert.equal(calls.length, 11)
      await ok(await signedIn.call(path, { ...renew, previous: blocked.plan?.version }))
      await pg.query('DELETE FROM auth.session')
      await due()
      for (let n = 0; n < 120; n++) {
        const result = await pg.query(
          'SELECT FROM data.visibility_run WHERE prompt=$1 AND plan IS NOT NULL AND started_at>1 AND finished_at IS NOT NULL',
          [prompt.id],
        )
        if (result.rowCount) break
        await delay(150)
      }
      assert.equal(calls.length, 12)
      assert.equal((await pg.query('SELECT FROM auth.session')).rowCount, 0)
      const reopened = await featureClient(t, 'owner')
      const completed = VisibilityState.parse(await ok(await reopened.call(path, read)))
      assert.equal(completed.runs[0]?.state, 'completed')
      assert.equal(completed.runs[0]?.scheduled, true)
      assert.equal(completed.plan?.remaining, 0)
      await tick()
      assert.equal(calls.length, 12)
    },
  )
})
