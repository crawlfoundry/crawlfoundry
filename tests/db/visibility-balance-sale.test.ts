// Only the Cloud sells Google answers for the balance. A self-hosted installation has no balance to sell
// from, so its own account answers only as the operator allowed it, and never for a balance.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { Cents } from '@crawlfoundry/contracts/access'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  VisibilityAction,
  visibilityRunCents,
  VisibilityTerms,
} from '@crawlfoundry/contracts/visibility'
import { automationService, policy, storeDocument, visibilityService } from '@crawlfoundry/core'
import { cloudMarket } from '@crawlfoundry/core/cloud-metrics'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import {
  importProviderSettings,
  installationMeter,
  installationVisibility,
  providerHub,
} from '@crawlfoundry/core/provider-settings'
import { runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { listScopes, openDatabase, type Database, type Principal } from '@crawlfoundry/database'
import { seed } from '@crawlfoundry/database/testing'
import { revokeAgreement } from '../../packages/database/src/purchase-channel.ts'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { agreedCloud } from '../cloud-purchase.ts'
import { distantTime } from '../visibility-suppliers.ts'

const signal = new AbortController().signal
const refused = { code: 'conflict', details: { reason: 'sale_closed' } }
const google = ['google_ai_mode', 'google_ai_overview']
type Ai = ReturnType<typeof visibilityService>
type Site = Parameters<Ai['change']>[1]
type Source = Parameters<Ai['change']>[4]

// The rules for real money apply. The test profile would hide them.
async function selfHosted(stack: AsyncDisposableStack) {
  const pg = stack.use(await sharedPostgres())
  const { urls, epoch } = await pg.live('selfhost')
  const fixture = await seed(urls.migrate, epoch)
  const app = await openDatabase({ url: urls.app, role: 'app', epoch, policy })
  stack.defer(() => app.close())
  const worker = await openDatabase({ url: urls.worker, role: 'worker', epoch, policy })
  stack.defer(() => worker.close())
  const sql = new Client({ connectionString: urls.migrate })
  await sql.connect()
  stack.defer(() => sql.end())
  return { ...fixture, app, worker, sql, urls, epoch }
}

const send = (ai: Ai, owner: Principal, a: Site, input: unknown, supplier?: Source) =>
  ai.change(owner, a, VisibilityAction.parse(input), signal, supplier)
async function offered(ai: Ai, owner: Principal, a: Site, supplier?: Source) {
  const state = await send(ai, owner, a, { action: 'explorer-status' }, supplier)
  assert.ok(state)
  return state.offers.map((o) => [o.provider, o.payer ?? 'wallet']).sort()
}
const ask = (app: Database, owner: Principal, a: Site) =>
  storeDocument(app, owner, a, {
    id: DocumentId.parse(randomUUID()),
    version: null,
    maximumCents: 0,
    title: 'Wer baut Hochbeete?',
    body: {
      kind: 'prompt',
      text: 'Wer baut Hochbeete?',
      brand: 'GartenHaus',
      market: 'DE',
      language: 'de',
      tracked: true,
    },
  })

// The consent for one question at Google, as the page sends it after the preview.
async function consent(
  ai: Ai,
  owner: Principal,
  a: Site,
  doc: Awaited<ReturnType<typeof ask>>,
  supplier?: Source,
) {
  const target = {
    action: 'run-batch',
    prompts: [{ prompt: doc.id, version: doc.version }],
    providers: ['google_ai_overview'],
  }
  const quote = (await send(ai, owner, a, { action: 'quote', target }, supplier))?.quote
  assert.ok(quote && quote.totalMaximumCents > 0)
  assert.equal(quote.approval.externalMaximumCents, 0)
  const order = {
    ...target,
    request: quote.approval.request,
    approval: quote.approval,
    profiles: quote.lines.map((l) => l.profile),
    maximumCents: quote.totalMaximumCents,
    priceVersion: quote.priceVersion,
    confirmed: true,
  }
  return { quote, order }
}

async function money(sql: Client, org: string) {
  const { rows } = await sql.query<{
    balance: number
    reserved: number
    bookings: number
    runs: number
    holds: number
  }>(
    `SELECT w.balance,w.reserved,
       (SELECT count(*) FROM billing.ledger_event WHERE organization_id=$1 AND kind='reserve')::int AS bookings,
       (SELECT count(*) FROM jobs.visibility_batch WHERE organization_id=$1)::int AS runs,
       (SELECT count(*) FROM billing.visibility_batch_hold WHERE NOT settled)::int AS holds
     FROM billing.wallet w WHERE w.organization_id=$1`,
    [org],
  )
  assert.equal(rows.length, 1)
  return rows[0]
}

await test('a self-hosted installation offers no answers for a balance', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const { app, owner, org, a, customerA, urls, epoch } = await selfHosted(stack)
  const key = randomBytes(32)
  const file = productionSupplier.parse({
    provider: 'dataforseo',
    organizationId: org,
    workspaceId: a,
    customerId: customerA,
    grantId: randomUUID(),
    keepCopy: true,
    login: 'operator@example.invalid',
    password: 'not-a-real-credential',
    priceVersion: 1,
    validUntil: Date.now() + 3_600_000,
    dailyBudgetCents: 500,
    eurPerUsd: '0.95',
    keywords: true,
  })
  const hub = providerHub(app, key, { marketSupplier: file })
  await hub.refresh()
  const ai = visibilityService(app)
  const store = async (aiSearch: boolean) => {
    const [stored] = await importProviderSettings(
      urls.migrate,
      epoch,
      key,
      [
        {
          kind: 'dataforseo',
          settings: {
            login: 'operator@example.invalid',
            eurPerUsd: '0.95',
            keywords: true,
            domainRows: null,
            linkRows: null,
            aiSearch,
            dailyLimitCents: 100,
            monthlyLimitCents: 500,
          },
          secret: 'not-a-real-credential',
        },
      ],
      true,
    )
    assert.equal(stored?.issue, 'ok')
    await hub.refresh()
    ai.configure(installationVisibility(hub.profile()), installationMeter(app))
  }
  const scope = { org, site: a, customer: customerA }

  // The file has no field that allows AI answers.
  await suite.test('with the account from the file', async () => {
    assert.equal(hub.supplier(scope), file)
    assert.deepEqual(await offered(ai, owner, a, hub.supplier), [])
  })

  await suite.test('with a stored account whose AI answers are switched off', async () => {
    await store(false)
    assert.ok(hub.supplier(scope)?.dataforseo)
    assert.deepEqual(await offered(ai, owner, a, hub.supplier), [])
  })

  await suite.test('with AI answers switched on the operator pays', async () => {
    await store(true)
    assert.deepEqual(
      await offered(ai, owner, a, hub.supplier),
      google.map((provider) => [provider, 'operator']),
    )
  })
})

// The providers are passed in directly here, so the balance is the payer whatever the settings offer.
await test('a self-hosted installation reserves nothing for a balance', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const { app, worker, sql, owner, org, a } = await selfHosted(stack)
  const ai = visibilityService(app, {
    dataforseo: { login: 'test@example.com', password: 'fake-password', eurPerUsd: '1' },
    transports: { google_ai_overview: () => assert.fail('Unexpected supplier request') },
  })
  const doc = await ask(app, owner, a)
  const { quote, order } = await consent(ai, owner, a, doc)
  const before = await money(sql, org)

  await suite.test('by hand the run is refused at once', async () => {
    assert.equal(quote.affordable, false)
    await assert.rejects(send(ai, owner, a, order), refused)
    assert.deepEqual(await money(sql, org), before)
  })

  const terms = VisibilityTerms.parse({
    payer: 'wallet',
    priceVersion: quote.priceVersion,
    markup: 1.2,
    lines: [
      {
        provider: 'google_ai_overview',
        model: quote.lines[0]?.model,
        estimatedMicros: 20_000,
        maximumMicros: 40_000,
      },
    ],
  })
  const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
  async function schedule(prices: Ai['scheduleTerms']) {
    const [scope] = await app.read(owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const plans = automationService(app, undefined, undefined, undefined, prices)
    return plans.createSchedule({ ...owner, expectedAccess: scope.stamp }, a, {
      toolKind: 'visibility',
      name: 'KI-Sichtbarkeit',
      scope: {
        kind: 'visibility',
        prompts: 'selected',
        promptIds: [doc.id],
        providers: ['google_ai_overview'],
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
  }

  await suite.test('a schedule has no price and is not created', async () => {
    assert.deepEqual((await ai.schedulePage(owner, a)).offers, [])
    await assert.rejects(schedule(ai.scheduleTerms), { code: 'not_configured' })
  })

  await suite.test('a schedule that exists anyway fails and names the reason', async () => {
    const saved = await schedule(() => Promise.resolve({ terms, account: null }))
    await sql.query('UPDATE jobs.automation_schedule SET next_run_at=$2 WHERE id=$1', [
      saved.id,
      Date.now() - 3_600_000,
    ])
    await runAutomationPlannerTick(worker)
    const { rows } = await sql.query<{ status: string; reason: string | null }>(
      'SELECT status,reason FROM jobs.automation_run WHERE schedule_id=$1',
      [saved.id],
    )
    assert.deepEqual(rows, [{ status: 'failed', reason: 'sale_closed' }])
    assert.deepEqual(await money(sql, org), before)
  })
})

await test('the Cloud sells Google answers only under an agreement', async () => {
  await using stack = new AsyncDisposableStack()
  const { app, cash, owner, org, a, epoch, rates, secret, agree, sell } = await agreedCloud(stack)
  const supplier = cloudMarket(rates, secret.account)
  const ai = visibilityService(app)
  await sell(true)
  assert.deepEqual(await offered(ai, owner, a, supplier), [])
  const agreement = await agree({ products: ['visibility'] })
  assert.deepEqual(
    await offered(ai, owner, a, supplier),
    google.map((provider) => [provider, 'wallet']),
  )
  // Without the agreement the consent from the preview buys nothing.
  const { quote, order } = await consent(ai, owner, a, await ask(app, owner, a), supplier)
  assert.ok(quote.affordable)
  const before = await money(cash, org)
  assert.ok(await revokeAgreement(cash, epoch, agreement))
  assert.deepEqual(await offered(ai, owner, a, supplier), [])
  await assert.rejects(send(ai, owner, a, order, supplier), refused)
  assert.deepEqual(await money(cash, org), before)
})
