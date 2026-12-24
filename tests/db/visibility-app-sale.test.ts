// The Cloud sells answers from the apps as a product of their own, only for the account of its agreement.
// The rules for real money apply here, the test profile would hide them.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Cents } from '@crawlfoundry/contracts/access'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  VisibilityAction,
  VisibilityTerms,
  visibilityRunCents,
  type VisibilityProvider,
} from '@crawlfoundry/contracts/visibility'
import { automationService, storeDocument, visibilityService } from '@crawlfoundry/core'
import {
  processVisibilityApps,
  reconcileAutomationCompletions,
  runAutomationPlannerTick,
} from '@crawlfoundry/core/worker'
import { listScopes } from '@crawlfoundry/database'
import { revokeAgreement, type SupplierAgreement } from '../../packages/database/src/purchase-channel.ts'
import { agreedCloud } from '../cloud-purchase.ts'
import { appService } from '../visibility-apps.ts'
import { distantTime } from '../visibility-suppliers.ts'

const signal = new AbortController().signal
const refused = { code: 'conflict', details: { reason: 'sale_closed' } }
type Products = SupplierAgreement['products']

await test('the Cloud sells answers from the apps under their own agreement', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const cloud = await agreedCloud(stack)
  const { app, worker, cash, owner, org, a, epoch, rates, profile, secret, agree, sell, paid } = cloud
  await sell(true)
  const service = appService()
  const ai = visibilityService(app)
  const own = {
    ...secret.account,
    ...{ hash: profile, eurPerUsd: '1', priceVersion: rates.priceVersion, validUntil: rates.validUntil },
  }
  const pass = () =>
    processVisibilityApps(
      worker,
      () => Promise.resolve({ current: own, known: [own] }),
      signal,
      service.send,
    )
  const later = () =>
    cash.query(`UPDATE jobs.visibility_dispatch SET next_check=0 WHERE state IN ('intent','accepted','unclear');
      UPDATE jobs.visibility_task SET checked_at=NULL; DELETE FROM jobs.visibility_app_wait`)
  async function settle() {
    await ai.runBatches(signal)
    await ai.batchesIdle()
  }
  // Replaces what is on sale.
  const active: string[] = []
  async function offer(...agreements: [products: Products, accountHash?: string][]) {
    for (const id of active.splice(0)) assert.ok(await revokeAgreement(cash, epoch, id))
    for (const [products, accountHash = profile] of agreements)
      active.push(await agree({ products, accountHash }))
  }
  const everything: Products = ['visibility', 'visibility_app']
  const foreign = 'f'.repeat(64)
  const money = async () =>
    (
      await cash.query<{ balance: number; reserved: number; runs: number }>(
        `SELECT w.balance::int,w.reserved::int,
           (SELECT count(*) FROM jobs.visibility_batch WHERE organization_id=$1)::int AS runs
         FROM billing.wallet w WHERE w.organization_id=$1`,
        [org],
      )
    ).rows[0]!
  const asks = async () =>
    (
      await cash.query<{ provider: string; state: string; reason: string | null }>(
        `SELECT provider,state,reason FROM jobs.visibility_ask WHERE run_id=(
           SELECT id FROM jobs.visibility_batch ORDER BY measured_at DESC,id LIMIT 1) ORDER BY provider`,
      )
    ).rows
  let texts = 0
  const question = () => {
    const text = `Welches Hochbeet ist Nummer ${'I'.repeat(++texts)}?`
    return storeDocument(app, owner, a, {
      id: DocumentId.parse(randomUUID()),
      version: null,
      maximumCents: 0,
      title: text,
      body: { kind: 'prompt', text, brand: 'GartenHaus', market: 'DE', language: 'de', tracked: true },
    })
  }
  const send = (input: unknown) => ai.change(owner, a, VisibilityAction.parse(input), signal, paid)
  // The consent as the page sends it, given while everything is on sale.
  async function consent(providers: VisibilityProvider[]) {
    await offer([everything])
    const doc = await question()
    const prompts = [{ prompt: doc.id, version: doc.version }]
    const target = { action: 'run-batch', prompts, providers }
    const quote = (await send({ action: 'quote', target }))?.quote
    assert.ok(quote?.affordable)
    return {
      ...target,
      request: quote.approval.request,
      approval: quote.approval,
      profiles: quote.lines.map((line) => line.profile),
      maximumCents: quote.totalMaximumCents,
      priceVersion: quote.priceVersion,
      confirmed: true,
    }
  }
  // Ends everything that is open, so the next case starts without a run.
  async function clear() {
    await cash.query(
      "UPDATE jobs.visibility_ask SET state='not_asked',reason='limit' WHERE state='waiting'",
    )
    await settle()
    await reconcileAutomationCompletions(worker)
    assert.equal((await money()).reserved, 0)
  }

  const [google, chatGpt] = ['google_ai_overview', 'chatgpt_app'] as const
  for (const [name, providers, agreements, starts] of [
    ['a mixed run without the product of the apps', [google, chatGpt], [[['visibility']]], false],
    ['a mixed run without the other product', [google, chatGpt], [[['visibility_app']]], false],
    ['only apps without their product', [chatGpt], [[['visibility']]], false],
    [
      'only apps with an agreement for another account',
      [chatGpt],
      [[['visibility_app'], foreign]],
      false,
    ],
    ['only apps with their product', [chatGpt], [[['visibility_app']]], true],
    ['no app without the product of the apps', [google], [[['visibility']]], true],
    ['a mixed run with both products', [google, chatGpt], [[everything]], true],
  ] as [string, VisibilityProvider[], [Products, string?][], boolean][])
    await suite.test(`by hand: ${name}`, async () => {
      const order = await consent(providers)
      const before = await money()
      await offer(...agreements)
      if (starts) {
        await send(order)
        const after = await money()
        assert.equal(after.runs, before.runs + 1)
        // One reservation for the whole run.
        assert.equal(after.reserved, order.maximumCents)
        assert.deepEqual(
          (await asks()).map((row) => [row.provider, row.state]),
          providers.map((provider) => [provider, 'waiting']).sort(),
        )
        await clear()
      } else {
        await assert.rejects(send(order), refused)
        assert.deepEqual(await money(), before)
      }
    })

  await suite.test('a closed product stops waiting questions until it is sold again', async () => {
    const order = await consent([chatGpt])
    const before = await money()
    await send(order)
    await offer([['visibility']])
    await pass()
    assert.equal(service.sent.length, 0)
    assert.partialDeepStrictEqual(await asks(), [{ state: 'waiting' }])
    await offer([everything])
    await later()
    await pass()
    assert.equal(service.sent.length, 1)
    // What is on its way arrives, whatever is sold by then.
    await offer()
    await later()
    await pass()
    await settle()
    assert.partialDeepStrictEqual(await asks(), [{ state: 'delivered' }])
    assert.deepEqual(await money(), {
      ...{ balance: before.balance - 1, reserved: 0, runs: before.runs + 1 },
    })
    // The balance paid, so the operator's own meter stays empty.
    assert.equal((await cash.query('SELECT FROM app.provider_usage')).rowCount, 0)
  })

  // An app question without a receipt: only the product of the apps decides about the rest.
  for (const [name, products, rest] of [
    ['is held while only the apps are sold', ['visibility_app'], 1],
    ['is not held once the apps are closed', ['visibility'], null],
  ] as [string, Products, number | null][])
    await suite.test(`the rest of an unclear answer ${name}`, async () => {
      service.sent.length = 0
      const order = await consent([chatGpt])
      const { balance } = await money()
      await send(order)
      service.state.lost = true
      service.state.ready = false
      await pass()
      service.state.lost = false
      assert.equal(service.sent.length, 1)
      await offer([products])
      const age = (hours: number) =>
        cash.query(
          "UPDATE jobs.visibility_dispatch SET sent_at=sent_at-$1::bigint WHERE state='unclear'",
          [hours * 3_600_000],
        )
      await age(13)
      await settle()
      const { rows } = await cash.query<{ state: string; cost: number; rest: number | null }>(
        `SELECT state,cost_cents::int AS cost,rest_cents::int AS rest FROM jobs.visibility_batch
         ORDER BY measured_at DESC,id LIMIT 1`,
      )
      assert.deepEqual(rows, [{ state: 'settled', cost: 0, rest }])
      assert.partialDeepStrictEqual(await money(), { balance, reserved: rest ?? 0 })
      // Nothing arrived within a day, so the rest goes back.
      await age(12)
      await cash.query('UPDATE jobs.visibility_batch SET rest_until=1 WHERE rest_until IS NOT NULL')
      await settle()
      assert.partialDeepStrictEqual(await money(), { balance, reserved: 0 })
      service.state.ready = true
    })

  await suite.test('the page about the schedule offers only what is sold', async () => {
    const offered = async (...agreements: [Products, string?][]) => {
      await offer(...agreements)
      return (await ai.schedulePage(owner, a)).offers.map((line) => line.provider).sort()
    }
    const answers = ['google_ai_mode', 'google_ai_overview']
    const apps = ['chatgpt_app', 'gemini_app']
    assert.deepEqual(await offered([['visibility']]), answers)
    assert.deepEqual(await offered([['visibility_app']]), apps)
    assert.deepEqual(await offered([everything]), [...apps, ...answers].sort())
    assert.deepEqual(await offered([['visibility']], [['visibility_app'], foreign]), answers)
  })

  await suite.test('a schedule asks what is sold and names the rest', async () => {
    await offer([everything])
    const doc = await question()
    // The version of the balance, as the page about the schedule names it. The supplier's rates have their own.
    const { rows: versions } = await cash.query<{ version: number }>(
      'SELECT price_version::int AS version FROM billing.wallet WHERE organization_id=$1',
      [org],
    )
    const terms = VisibilityTerms.parse({
      payer: 'wallet',
      priceVersion: versions[0]?.version,
      markup: 1.5,
      lines: [google, chatGpt].map((provider) => ({
        provider,
        model: 'test-model',
        estimatedMicros: 6000,
        maximumMicros: 9000,
      })),
    })
    const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
    const [scope] = await app.read(owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const plans = automationService(app, undefined, undefined, undefined, () =>
      Promise.resolve({ terms, account: profile }),
    )
    const saved = await plans.createSchedule({ ...owner, expectedAccess: scope.stamp }, a, {
      toolKind: 'visibility',
      name: 'KI-Sichtbarkeit',
      scope: {
        kind: 'visibility',
        prompts: 'selected',
        promptIds: [doc.id],
        providers: [google, chatGpt],
      },
      rhythm: {
        frequency: 'daily',
        timeOfDay: distantTime(),
        timezone: 'Europe/Berlin',
        startDate: day(0),
        endDate: day(60),
      },
      capPerRunCents: Cents.parse(visibilityRunCents(terms.lines, 1).advised),
      capPerMonthCents: Cents.parse(9999),
    })
    async function due() {
      await cash.query('UPDATE jobs.automation_schedule SET next_run_at=$2 WHERE id=$1', [
        saved.id,
        Date.now() - 3_600_000,
      ])
      await runAutomationPlannerTick(worker)
    }
    const waits = (provider: string) => ({ provider, state: 'waiting', reason: null })
    const closed = (provider: string) => ({ provider, state: 'not_asked', reason: 'sale_closed' })

    // The last one has an agreement for the apps, but for another account.
    for (const agreements of [[[['visibility']]], [[['visibility']], [['visibility_app'], foreign]]] as [
      Products,
      string?,
    ][][]) {
      await offer(...agreements)
      await due()
      assert.deepEqual(await asks(), [closed(chatGpt), waits(google)])
      // Only the open question holds money.
      assert.equal((await money()).reserved, 1)
      await clear()
    }

    service.sent.length = 0
    await offer([['visibility_app']])
    await due()
    assert.deepEqual(await asks(), [waits(chatGpt), closed(google)])
    await later()
    await pass()
    assert.equal(service.sent.length, 1)
    // A schedule waits in the slower and cheaper queue.
    assert.equal(service.sent[0]?.[0]?.priority, 1)
    await later()
    await pass()
    await settle()
    assert.partialDeepStrictEqual(await asks(), [{ state: 'delivered' }, { state: 'not_asked' }])

    // Nothing is sold: no run, no reservation, and the reason stands with the date.
    await reconcileAutomationCompletions(worker)
    const before = await money()
    await offer()
    await due()
    assert.deepEqual(await money(), before)
    const { rows } = await cash.query<{ status: string; reason: string | null }>(
      'SELECT status,reason FROM jobs.automation_run WHERE schedule_id=$1 ORDER BY slot_at DESC,id LIMIT 1',
      [saved.id],
    )
    assert.deepEqual(rows, [{ status: 'failed', reason: 'sale_closed' }])
  })
})
