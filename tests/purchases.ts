import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { Client } from 'pg'
import type { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { RunDetail } from '@crawlfoundry/contracts/agent/runs'
import type { BudgetTerms } from '@crawlfoundry/contracts/agent/budgets'
import { Purchase, PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import { agentConnections, connectionBudgets, importKeywords, purchaseService } from '@crawlfoundry/core'
import { cloudKeywordSource, keywordSource } from '@crawlfoundry/core/dataforseo'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import type { Transport } from '@crawlfoundry/core/providers'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import type { Principal } from '@crawlfoundry/database'
import type { ServerOptions } from '@crawlfoundry/server/app'
import { agentServer, budgetOf, origin, type AgentServer, type Program, type Reply } from './agent.ts'
import { rateScope } from '../packages/core/src/keyword-quote.ts'
import type { PurchaseDeps } from '../packages/core/src/purchases/source.ts'
import type { SupplierAgreement } from '../packages/database/src/purchase-channel.ts'
import { agreedCloud } from './cloud-purchase.ts'
import { priceReply } from './dataforseo-rates.ts'
import { exampleRates } from './keyword-orders.ts'
import { metrics } from './keyword-supplier.ts'
import { setup, type TestSystem } from './setup.ts'

// Programs that buy from a simulated supplier. Nothing ever leaves the computer.
type Installation = {
  app: TestSystem['app']
  worker: TestSystem['app']
  admin: Client
  fixture: TestSystem['fixture']
  options: Partial<ServerOptions>
  // What else the page of a person buys with, as the server finds it for its programs.
  desk?: Pick<PurchaseDeps, 'questions' | 'checkAccounts' | 'knowledgeHub'>
  source: (send: Transport) => Parameters<typeof processKeywordOrder>[2]
}
// The same unfinished order is returned on a second confirmation. The time
// until its next check keeps counting down while the two requests travel.
export function samePendingOrder(first: Purchase, second: Purchase) {
  const { afterSeconds: before, ...original } = first
  const { afterSeconds: now, ...repeated } = second
  assert.deepEqual(repeated, original)
  assert.ok(before !== null && now !== null && now > 0 && now <= before)
}

// A Cloud that sells under a written agreement and is paid from the balance.
export async function hosted(
  resources: AsyncDisposableStack,
  uses: SupplierAgreement['uses'] = ['app', 'wallet', 'report', 'export', 'reuse', 'api', 'mcp'],
) {
  const cloud = await agreedCloud(resources)
  const { app, worker, cash, fixture, rates, secret, origin, epoch } = cloud
  await cloud.agree({ uses })
  await cloud.sell(true)
  const installation: Installation = {
    app,
    worker,
    admin: cash,
    fixture,
    options: { origin, cloudCard: rates },
    source: (send) => cloudKeywordSource(secret, origin, epoch, send),
  }
  return { ...cloud, installation }
}
// An installation with example data that is paid from the balance.
export async function sampled(resources: AsyncDisposableStack): Promise<Installation> {
  const t = resources.use(await setup({ price: 1 }))
  const rates = exampleRates()
  const worker = resources.adopt(await t.worker(), (db) => db.close())
  const options = { providers: { keywordRates: rates } }
  return { ...t, worker, options, source: (simulate) => ({ rates, simulate }) }
}
// An installation with its own supplier account, billed in US dollars.
export async function selfHosted(resources: AsyncDisposableStack): Promise<Installation> {
  const t = resources.use(await setup())
  const { org, a, customerA } = t.fixture
  const config = productionSupplier.parse({
    provider: 'dataforseo',
    ...{ organizationId: org, workspaceId: a, customerId: customerA, grantId: randomUUID() },
    ...{ keepCopy: true, validUntil: Date.now() + 3600000, priceVersion: 1, dailyBudgetCents: 100 },
    ...{ eurPerUsd: '0.95', login: 'test@example.org', password: randomUUID(), keywords: true },
  })
  const source = (send: Transport) => keywordSource(config, send) ?? assert.fail()
  const { rates } = source(figures)
  await shareable(t.admin, t.epoch, 'selfhost', rateScope(rates), ['keywordMetrics', 'organic'])
  const worker = resources.adopt(await t.worker(), (db) => db.close())
  const options = { providers: { keywordRates: rates } }
  return { ...t, worker, options, source }
}
// Its terms allow programs to read and buy the data of this account.
export const shareable = (
  admin: Client,
  epoch: string,
  channel: 'selfhost' | 'connect',
  account: string,
  products: string[],
) =>
  admin.query(
    `INSERT INTO billing.supplier_agreement(epoch,channel,supplier,account_hash,products,uses,reference,evidence_hash,starts_at,created_at)
     VALUES($1,$2,'dataforseo',$3,$4::text[],ARRAY['app','wallet','connect','report','export','reuse','api','mcp'],'test',repeat('e',64),1,1)`,
    [epoch, channel, account, products],
  )
// The supplier answers with figures at the price of its list.
export const figures: Transport = (request) =>
  Promise.resolve(
    request.url.endsWith('/appendix/user_data') ? priceReply() : metrics(request, { cost: 0.01212 }),
  )

export async function buying(resources: AsyncDisposableStack, installation: Installation) {
  const { app, worker, admin, fixture, options, desk, source } = installation
  const { owner, org, a } = fixture
  const server = resources.use(await agentServer({ app, fixture }, options))
  // What an owner agrees to in the browser.
  async function agree(
    { connection }: Program,
    budget: Partial<z.input<typeof BudgetTerms>> = {},
    person: Principal = owner,
  ) {
    const { payer } = await connectionBudgets.purchasePayer(app, person, org)
    const { connections } = await agentConnections.listConnections(app, person, org)
    const seen = connections.find(({ id }) => id === connection.id)?.sites ?? []
    const terms = budgetOf(
      payer,
      seen.map(({ id }) => id),
      budget,
    )
    const done = await connectionBudgets.confirmBudget(app, person, org, connection.id, terms)
    return done.budget ?? assert.fail()
  }
  async function add(phrases: string[], site: WorkspaceId = a) {
    const { ids } = await importKeywords(app, owner, site, {
      market: 'DE',
      language: 'de',
      device: 'mobile',
      engine: 'google',
      location: null,
      source: 'manual',
      list: null,
      maximumCents: 0,
      tracked: true,
      entries: phrases.map((phrase) => ({ phrase, topic: null })),
    })
    return ids
  }
  const send = (program: Program, path: string, body: object, site: string = a) =>
    server.rest(program, 'POST', `/api/v1/sites/${site}${path}`, body)
  function data<T>(schema: z.ZodType<T>, { status, body, text }: Reply) {
    assert.ok(status === 200 || status === 202, text)
    return schema.parse(body.data)
  }
  // REST with a token for programs, tools with one for MCP. Both do the same.
  const ask = (program: Program, path: string, tool: string, body: object) =>
    program.channel === 'mcp' ? server.call(program, tool, body) : send(program, path, body)
  const preview = async (program: Program, input: object) =>
    data(PurchasePreview, await ask(program, '/keywords/data/preview', 'keyword_data_preview', input))
  const confirm = async (program: Program, previewId: string | null) =>
    data(Purchase, await ask(program, '/purchases', 'purchases_confirm', { previewId }))
  // Search volume of these phrases: ordered at once, or a question to a person.
  async function buy(program: Program, phrases: string[]) {
    const { previewId } = await preview(program, { keywordIds: await add(phrases) })
    return confirm(program, previewId)
  }
  // What the supplier was asked, without its price list.
  const requests: string[] = []
  const deliver = (id: string, answer = figures, site: WorkspaceId = a) =>
    processKeywordOrder(
      worker,
      KeywordDelivery.parse({ v: 1, id, workspaceId: site, organizationId: org }),
      source((request) => {
        if (request.method === 'POST') requests.push(request.url)
        return answer(request)
      }),
    )
  const wallet = async () =>
    (
      await admin.query<{ balance: number; reserved: number }>(
        'SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1',
        [org],
      )
    ).rows[0]
  const budget = ({ connection }: Program) =>
    connectionBudgets.connectionBudget(app, owner, org, connection.id)
  // The page on which a person answers, and what an owner does with a budget.
  const keywordRates = options.cloudCard ?? options.providers?.keywordRates
  const people = purchaseService(
    app,
    { keywordRates, schedules: { getRates: () => keywordRates }, ...desk },
    options.origin ?? origin,
  )
  const setBudget = async (program: Program, action: 'pause' | 'resume' | 'end') => {
    const { budget: open } = await budget(program)
    const id = open?.id ?? assert.fail()
    await connectionBudgets.setBudget(app, owner, org, program.connection.id, { action, budgetId: id })
  }
  // Moves the start of a budget back, as if this many days had passed.
  async function age({ connection }: Program, days: number) {
    await admin.query('ALTER TABLE app.grant_mandate DISABLE TRIGGER guard_mandate')
    await admin.query('UPDATE app.grant_mandate SET starts_at=starts_at-$2 WHERE grant_id=$1', [
      connection.id,
      days * 86_400_000,
    ])
    await admin.query('ALTER TABLE app.grant_mandate ENABLE TRIGGER guard_mandate')
  }
  return {
    ...{ app, worker, admin, fixture, server, requests, agree, add, send, data },
    ...{ preview, confirm, buy, deliver, wallet, budget, people, setBudget, age, ask },
  }
}
export type Buying = Awaited<ReturnType<typeof buying>>

// What the supplier charged for a run, wherever a program could read it.
export async function supplierAmounts(server: AgentServer, org: string, program: Program, run: string) {
  const read = async <T>(tool: string, args: object) => {
    const { status, text, body } = await server.call(program, tool, args)
    assert.equal(status, 200, text)
    return body.data as T
  }
  type Amount = { providerUsd: number | null }
  const { supplierUsd } = await read<RunDetail>('runs_get', { runId: run })
  const { total, parts } = await read<{ total: Amount; parts: Amount[] }>('team_spending', {})
  const { items } = await read<{ items: Amount[] }>('team_spending', { view: 'purchases' })
  const path = `/api/v1/organizations/${org}/spending/export?format=json`
  const api = await server.connect('api', { rights: program.connection.rights })
  const { status, text, body } = await server.rest(api, 'GET', path)
  assert.equal(status, 200, text)
  const { url } = body.data as { url: string }
  const file = await server.rest(api, 'GET', new URL(url).pathname)
  assert.equal(file.status, 200, file.text)
  const amount = ({ providerUsd }: Amount) => providerUsd
  return {
    run: supplierUsd,
    sums: [total, ...parts].map(amount),
    jobs: items.map(amount),
    file: file.text.match(/"usd":[^,}]+/g),
  }
}
export const hiddenAmounts = {
  ...{ run: null, sums: [null, null], jobs: [null], file: ['"usd":null'] },
}
