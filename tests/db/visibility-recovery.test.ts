import { priceReply } from '../dataforseo-rates.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { z } from 'zod'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  isLive,
  VisibilityAction,
  type LiveVisibilityProvider,
} from '@crawlfoundry/contracts/visibility'
import { digest, purchaseService, storeDocument, visibilityService } from '@crawlfoundry/core'
import { visibilityRuns, type Principal } from '@crawlfoundry/database'
import { moduleCommand, purchaseCommand } from '../../packages/core/src/modules.ts'
import type { ProviderRequest } from '../../packages/core/src/providers/provider-http.ts'
import { agentServer, origin } from '../agent.ts'
import { setup } from '../setup.ts'

const prompt = {
  text: 'Wer bietet Hochbeete an?',
  brand: 'GartenHaus',
  market: 'DE',
  language: 'de',
} as const
const provider = 'google_ai_overview'
const config = { dataforseo: { login: 'test@example.com', password: 'fake-password', eurPerUsd: '1' } }
const signal = new AbortController().signal

await test('abandoned visibility runs and explorations close once against the original reservation', async (suite) => {
  await using t = await setup()
  const { owner, org, a, b } = t.fixture
  const budget = randomUUID()
  await t.admin.query('UPDATE billing.wallet SET balance=500 WHERE organization_id=$1', [org])
  await t.admin.query("INSERT INTO billing.budget VALUES ($1,'organization',$2,'cents','daily',500)", [
    budget,
    org,
  ])
  const account = async (balance: number, reserved: number, externalHeld = 0, externalSpent = 0) => {
    const rows = await t.admin.query(
      'SELECT balance::int,reserved::int FROM billing.wallet WHERE organization_id=$1',
      [org],
    )
    assert.deepEqual(rows.rows, [{ balance, reserved }])
    const counters = await t.admin.query(
      'SELECT sum(consumed)::int AS consumed,sum(reserved)::int AS reserved FROM billing.counter WHERE budget=$1',
      [budget],
    )
    assert.deepEqual(counters.rows, [
      { consumed: 500 - balance + externalSpent, reserved: reserved + externalHeld },
    ])
  }
  const doc = await storeDocument(t.app, owner, a, {
    id: DocumentId.parse(randomUUID()),
    version: null,
    maximumCents: 0,
    title: 'Hochbeete',
    body: { ...prompt, kind: 'prompt', tracked: true },
  })
  const service = visibilityService(t.app, config)
  const status = await service.change(owner, a, { action: 'status', prompt: doc.id }, signal)
  const offer = status?.offers.find((o) => o.provider === provider)
  assert.ok(offer && offer.maximumCents === 1)
  const consent = {
    provider,
    version: doc.version,
    prompt: doc.id,
    profile: offer.profile,
    maximumCents: offer.maximumCents,
    priceVersion: offer.priceVersion,
    confirmed: true,
  } as const
  async function due() {
    const before = await service.change(owner, a, { action: 'status', prompt: doc.id }, signal)
    const target = {
      action: 'schedule',
      provider,
      prompt: doc.id,
      version: doc.version,
      previous: before?.plans[0]?.version ?? null,
      days: 1,
      runs: 1,
    } as const
    const approval = (await service.change(owner, a, { action: 'quote', target }, signal))?.quote
      ?.approval
    assert.ok(approval)
    await service.change(owner, a, { ...consent, ...target, approval }, signal)
    await t.admin.query(
      'UPDATE data.visibility_plan SET next_at=1 WHERE workspace_id=$1 AND prompt=$2',
      [a, doc.id],
    )
    const ticket = await t.app.entry((tx) => visibilityRuns.claim(tx, [offer!]))
    assert.ok(ticket && typeof ticket !== 'string')
    return ticket
  }
  const sweep = () => t.app.entry(visibilityRuns.recover)
  const ageRun = (id: string) =>
    t.admin.query('UPDATE data.visibility_run SET started_at=1 WHERE id=$1', [id])
  const ageExplorer = (id: string) =>
    t.admin.query('UPDATE data.visibility_exploration SET created_at=1 WHERE id=$1', [id])
  const selection = [
    {
      provider: offer.provider,
      label: offer.label,
      model: offer.model,
      profile: offer.profile,
      maximumCents: offer.maximumCents,
    },
  ]
  const startExplorer = async () => {
    const result = await moduleCommand('visibility', t.app, owner, a, (tx, s) =>
      visibilityRuns.startExploration(tx, s, {
        ...prompt,
        text: 'Welche Hochbeete passen auf einen Balkon?',
        request: randomUUID(),
        selection,
        maximumCents: offer.maximumCents,
        priceVersion: offer.priceVersion,
        eurPerUsd: offer.eurPerUsd,
      }),
    )
    assert.ok(result?.status === 'ok')
    return result.id
  }

  await suite.test('a restart without a configured provider releases only unsent work', async () => {
    const run = await due()
    const exp = await startExplorer()
    await account(500, 2)
    assert.equal(await sweep(), 0)
    await ageRun(run.id)
    await ageExplorer(exp)
    await assert.rejects(t.app.write(owner, visibilityRuns.recover), { code: 'forbidden' })
    await visibilityService(t.app).runDue(signal)
    await account(500, 0)
    assert.equal(await sweep(), 0)
    assert.equal(await t.app.entry((tx) => visibilityRuns.markSent(tx, run.id, run.profile)), false)
    assert.equal(
      await moduleCommand('visibility', t.app, owner, a, (tx, s) =>
        visibilityRuns.markExplorationSent(tx, s, exp),
      ),
      false,
    )
    const runs = await service.change(owner, a, { action: 'status', prompt: doc.id }, signal)
    assert.equal(runs?.runs[0]?.state, 'interrupted')
    const explorer = await service.change(owner, a, { action: 'explorer-status' }, signal)
    assert.equal(explorer?.explorations?.[0]?.state, 'failed')
    assert.equal(explorer?.explorations?.[0]?.results[0]?.chargedCents, 0)
  })

  await suite.test(
    'two sweepers, a late scheduled answer and a concurrent receipt share one debit',
    async () => {
      const run = await due()
      assert.equal(await t.app.entry((tx) => visibilityRuns.markSent(tx, run.id, run.profile)), true)
      await ageRun(run.id)
      assert.deepEqual((await Promise.all([sweep(), sweep()])).sort(), [0, 1])
      await account(500, 1)
      const answer = {
        response: 'GartenHaus',
        citations: ['https://garten.example/'],
        sources: [],
        chargedCents: 1,
        actualUsd: '0.004',
      }
      // As in the service: the payer comes before the website, otherwise the two wait for each other.
      const reconcile = () =>
        purchaseCommand('visibility', t.app, owner, a, (tx, s) =>
          visibilityRuns.reconcile(tx, s, run.id, { ...answer, status: 'completed' }),
        )
      assert.equal(
        await moduleCommand('visibility', t.app, owner, b, (tx, s) =>
          visibilityRuns.reconcile(tx, s, run.id, { ...answer, status: 'completed' }),
        ),
        false,
      )
      assert.equal(
        await t.app.entry((tx) => visibilityRuns.finish(tx, run.id, 'x'.repeat(64), answer)),
        false,
      )
      await account(500, 1)
      const closed = await Promise.all([
        t.app.entry((tx) => visibilityRuns.finish(tx, run.id, run.profile, answer)),
        reconcile(),
      ])
      assert.equal(closed.filter(Boolean).length, 1)
      assert.equal(await reconcile(), false)
      await account(499, 0)
      assert.equal(
        (
          await t.admin.query(
            "SELECT FROM data.document WHERE workspace_id=$1 AND id=$2 AND kind='answer'",
            [a, run.id],
          )
        ).rowCount,
        1,
      )
    },
  )

  await suite.test('a withdrawn plan settles the late charge without publishing an answer', async () => {
    const run = await due()
    assert.equal(await t.app.entry((tx) => visibilityRuns.markSent(tx, run.id, run.profile)), true)
    await ageRun(run.id)
    assert.equal(await sweep(), 1)
    await t.admin.query(
      'UPDATE data.visibility_plan SET version=gen_random_uuid() WHERE workspace_id=$1 AND prompt=$2',
      [a, doc.id],
    )
    const answer = {
      response: 'GartenHaus',
      citations: [],
      sources: [],
      chargedCents: 1,
      actualUsd: '0.004',
    }
    assert.equal(await t.app.entry((tx) => visibilityRuns.finish(tx, run.id, run.profile, answer)), true)
    await account(498, 0)
    assert.equal((await t.admin.query('SELECT FROM data.document WHERE id=$1', [run.id])).rowCount, 0)
    assert.deepEqual(
      (await t.admin.query('SELECT failure FROM data.visibility_run WHERE id=$1', [run.id])).rows,
      [{ failure: 'revoked' }],
    )
  })

  await suite.test(
    'Explorer holds unknown costs and reconciles by the original per-model tag without a second purchase',
    async () => {
      let tag = ''
      let purchases = 0
      let recovered = 0
      let phase = 'missing'
      const sender = async (request: ProviderRequest) => {
        if (request.url.endsWith('/appendix/user_data')) return priceReply()
        if (request.url.includes('/live/')) {
          purchases++
          tag = z.array(z.object({ tag: z.string() })).parse(JSON.parse(request.body!))[0]!.tag
          const current = await t.admin.query<{ id: string }>(
            "SELECT id FROM data.visibility_exploration WHERE state='running' AND sent_at IS NOT NULL",
          )
          assert.equal(current.rowCount, 1)
          await ageExplorer(current.rows[0]!.id)
          recovered = await sweep()
          // Other questions push the original off page one while its provider is answering.
          if (purchases === 1)
            await t.admin.query(
              `INSERT INTO data.visibility_exploration
               (workspace_id,organization_id,customer_id,actor,request,prompt_text,brand,market,language,
                providers,maximum_cents,charged_cents,state,results,created_at)
               SELECT workspace_id,organization_id,customer_id,actor,gen_random_uuid(),'Later '||n,brand,
                market,language,'[]',0,0,'failed',results,created_at+n
               FROM data.visibility_exploration CROSS JOIN generate_series(1,20) n WHERE id=$1`,
              [current.rows[0]!.id],
            )
          throw new Error('simulated dropped response')
        }
        const result = request.url.endsWith('/id_list')
          ? { status_code: 20000, result: phase === 'missing' ? [] : [{ id: 'one', tag }] }
          : {
              id: 'one',
              status_code: 20000,
              data: { tag: phase === 'wrong' ? 'another' : tag },
              cost: phase === 'no-cost' ? undefined : 0.004,
              result: [{ items: [{ type: 'ai_overview', text: 'GartenHaus bietet Hochbeete.' }] }],
            }
        return JSON.stringify({ status_code: 20000, tasks: [result] })
      }
      const api = visibilityService(t.app, { ...config, transports: { google_ai_overview: sender } })
      async function approvalFor(client: typeof api, providers: LiveVisibilityProvider[]) {
        const approval = (
          await client.change(
            owner,
            a,
            {
              action: 'explorer-quote',
              ...prompt,
              providers,
            },
            signal,
          )
        )?.explorationQuote?.approval
        assert.ok(approval)
        return { request: approval.request, approval }
      }
      const request = VisibilityAction.parse({
        action: 'explorer-run',
        ...prompt,
        ...(await approvalFor(api, [provider])),
        providers: [provider],
        profiles: [offer.profile],
        priceVersion: offer.priceVersion,
        maximumCents: 1,
        confirmed: true,
      })
      const first = await api.change(owner, a, request, signal)
      assert.equal(recovered, 1)
      const exp = first?.exploration
      assert.ok(exp && exp.state === 'unresolved')
      assert.equal(first?.explorations?.length, 20)
      assert.equal(
        first?.explorations?.some((row) => row.id === exp.id),
        false,
      )
      assert.equal(exp.results[0]?.state, 'unresolved')
      await account(498, 1)
      const reconcile = () =>
        api.change(owner, a, { action: 'reconcile', explorationId: exp.id }, signal)
      for (phase of ['missing', 'wrong', 'no-cost']) {
        await reconcile()
        await account(498, 1)
      }
      await using server = await agentServer(t)
      const program = await server.connect('mcp')
      const actor: Principal = {
        ...{ kind: program.channel, digest: digest(program.token), client: '' },
        ...{ area: 'ai_visibility', right: 'buy', resource: origin + program.address },
      }
      const buyer = purchaseService(t.app, { keywordRates: undefined, questions: () => api }, origin)
      const check = () => buyer.reconcileExploration({ actor, site: a }, exp.id)
      assert.equal(await check(), 'unresolved')
      await account(498, 1)
      phase = 'found'
      assert.equal(await check(), 'completed')
      assert.equal(await check(), 'completed')
      await reconcile()
      await reconcile()
      const replay = await api.change(owner, a, request, signal)
      assert.equal(replay?.exploration?.state, 'completed')
      assert.equal(replay?.exploration?.results[0]?.mentioned, true)
      assert.equal(purchases, 1)
      await account(497, 0)

      // In one exploration, a wallet-paid answer is already complete and
      // an operator-paid lookup only resolves after the send lease expired.
      const mixed = visibilityService(t.app, {
        openai: { apiKey: 'simulated-key-for-test', simulated: true },
        gemini: { apiKey: 'simulated-key-for-test', model: 'gemini-2.5-flash-lite' },
        transports: {
          google_ai_overview: sender,
          openai: () => Promise.reject(new Error('unexpected dispatch')),
          gemini: () => Promise.reject(new Error('simulated dropped response')),
        },
      })
      const charges: [string, number][] = []
      const holds: string[] = []
      mixed.configure(config, {
        reserve: (_kind, id) => {
          holds.push(id)
          return Promise.resolve('ok')
        },
        settle: (id, cents) => {
          charges.push([id, cents])
          return Promise.resolve(true)
        },
      })
      const offers = (await mixed.change(owner, a, { action: 'explorer-status' }, signal))?.offers
      const wallet = offers?.find((o) => o.provider === 'openai')
      const external = offers?.find((o) => o.provider === provider)
      assert.ok(wallet && wallet.maximumCents > 0 && external && external.maximumCents === 0)
      assert.ok(external.externalMaximumCents)
      await t.admin.query('UPDATE billing.budget SET maximum=3 WHERE id=$1', [budget])
      const stopped = await mixed.change(
        owner,
        a,
        {
          action: 'explorer-quote',
          ...prompt,
          providers: [provider],
        },
        signal,
      )
      assert.equal(stopped?.explorationQuote?.blocked, 'limit')
      assert.equal(stopped?.explorationQuote?.affordable, false)
      assert.equal(
        stopped?.explorationQuote?.limit?.raise?.neededCents,
        3 + external.externalMaximumCents,
      )
      await t.admin.query('UPDATE billing.budget SET maximum=500 WHERE id=$1', [budget])
      const mixedRequest = VisibilityAction.parse({
        ...request,
        ...(await approvalFor(mixed, ['openai', provider])),
        providers: ['openai', provider],
        profiles: [wallet.profile, external.profile],
        maximumCents: wallet.maximumCents,
      })
      const pending = (await mixed.change(owner, a, mixedRequest, signal))?.exploration
      assert.ok(pending && pending.state === 'unresolved')
      assert.equal(pending.results[0]?.state, 'completed')
      assert.equal(pending.results[1]?.state, 'unresolved')
      assert.deepEqual(holds, [tag])
      assert.deepEqual(charges, [])
      await account(497, wallet.maximumCents, external.externalMaximumCents)
      await mixed.change(owner, a, { action: 'reconcile', explorationId: pending.id }, signal)
      const done = (await mixed.change(owner, a, mixedRequest, signal))?.exploration
      assert.ok(done && done.state === 'completed')
      assert.deepEqual(done.results[0], pending.results[0])
      assert.equal(done.results[1]?.chargedCents, 0)
      assert.deepEqual(charges, [[tag, 1]])
      assert.ok(done.chargedCents && done.chargedCents === pending.results[0]?.chargedCents)
      assert.equal(purchases, 2)
      await account(497 - done.chargedCents, 0, 0, 1)

      // An unknown wallet charge must not block a later operator receipt.
      const missing = offers?.filter(isLive).find((o) => o.provider === 'gemini')
      assert.ok(missing && missing.maximumCents > 0)
      const lost = VisibilityAction.parse({
        ...request,
        ...(await approvalFor(mixed, [missing.provider, provider])),
        providers: [missing.provider, provider],
        profiles: [missing.profile, external.profile],
        maximumCents: missing.maximumCents,
      })
      const both = (await mixed.change(owner, a, lost, signal))?.exploration
      assert.ok(both && both.results.every((line) => line.state === 'unresolved'))
      assert.equal(charges.length, 1)
      await mixed.change(owner, a, { action: 'reconcile', explorationId: both.id }, signal)
      assert.deepEqual(charges[1], [tag, 1])
      assert.equal(purchases, 3)
      const partial = (await mixed.change(owner, a, lost, signal))?.exploration
      assert.equal(partial?.state, 'unresolved')
      assert.equal(partial?.chargedCents, null)
      assert.equal(partial?.results[0]?.state, 'unresolved')
      assert.equal(partial?.results[1]?.state, 'completed')
      assert.equal(partial?.results[1]?.response, 'GartenHaus bietet Hochbeete.')
      await mixed.change(owner, a, { action: 'reconcile', explorationId: both.id }, signal)
      assert.equal(charges.length, 2)
      assert.equal(purchases, 3)
      await account(497 - done.chargedCents, missing.maximumCents, external.externalMaximumCents, 1)
    },
  )
})
