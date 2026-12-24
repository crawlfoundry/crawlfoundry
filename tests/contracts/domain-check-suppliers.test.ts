import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { AiCheck, CheckScope, checkModules, checkRowLimit } from '@crawlfoundry/contracts/domain-checks'
import { MarketSupplier } from '../../packages/core/src/providers/market-supplier.ts'
import { checkAccount } from '../../packages/core/src/providers/check-account.ts'
import { nativeMarket } from '../../packages/core/src/providers/dataforseo-market.ts'
import { terms } from '../../packages/core/src/market-plan.ts'
import { aiSteps } from '../../packages/core/src/ai-check-plan.ts'
import { nextRequest, type HeldModules } from '../../packages/core/src/domain-check-plan.ts'
import { askAi } from '../../packages/core/src/providers/ai-check-account.ts'
import { checkResult } from '@crawlfoundry/contracts/domain-check-result'
import { accountFunds } from '../../packages/core/src/providers/dataforseo-client.ts'
import {
  judgementRequest,
  readJudgement,
  readLiveAnswer,
  readStoredAnswers,
  readWebMood,
} from '../../packages/core/src/providers/dataforseo-ai-tools.ts'

const account = checkAccount(
  MarketSupplier.parse({
    organizationId: randomUUID(),
    workspaceId: randomUUID(),
    customerId: randomUUID(),
    grantId: randomUUID(),
    keepCopy: true,
    origin: 'https://market.example.test',
    bearer: 'x'.repeat(40),
    simulated: true,
    validUntil: Date.now() + 3600000,
    priceVersion: 1,
    dailyBudgetCents: 500,
    domainSnapshot: { maximumCents: 10, rows: 100 },
    marketLinks: { maximumCents: 10, rows: 100 },
  }),
  false,
)!
const yes = () => Promise.resolve(true)
const day = new Date().toISOString().slice(0, 10)

await test('the played supplier delivers every link module in the real format', async () => {
  assert.equal(account.simulated, true)
  for (const module of checkModules) {
    const { modules } = CheckScope.parse({
      modules: [{ module, rows: module === 'linkHistory' ? 12 : Math.min(2000, checkRowLimit(module)) }],
    })
    const held: HeldModules = {}
    let committed = 0
    for (let turn = 0; turn < 3; turn++) {
      const next = nextRequest(
        { modules },
        held,
        { committedUsd: String(committed), maximumUsd: '10' },
        account.config.marketLinks?.rows,
      )
      if (!next || 'stop' in next) break
      const { request } = next
      const plain = module === 'links' || module === 'lostLinks'
      const plan = terms(
        {
          selection: {
            kind: 'marketLinks',
            domain: 'kunde.example',
            market: {
              market: 'DE',
              language: 'de',
              device: 'desktop',
              engine: 'google',
              location: null,
            },
            page: 1,
            from: day,
            to: day,
          },
          refresh: true,
          rows: request.rows,
          ...(!plain && { report: { type: module } }),
          ...(request.position && { position: request.position }),
          ...(module === 'lostLinks' && { lost: true as const }),
        },
        account.config,
        day,
      )
      const result = await nativeMarket(
        account.config,
        randomUUID(),
        plan,
        null,
        false,
        yes,
        account.send,
      )
      assert.equal(result.state, 'complete', module + ' ' + JSON.stringify(result).slice(0, 300))
      if (result.state !== 'complete') return
      assert.ok(Number(result.externalUsd) <= Number(request.maximumUsd), module)
      committed += Number(result.externalUsd)
      const before = held[module]
      held[module] = {
        pages: request.page,
        received: (before?.received ?? 0) + (result.list?.received ?? 1),
        total: result.list?.total ?? 1,
        ...(result.list?.token && { token: result.list.token }),
      }
    }
    assert.ok(held[module]?.received, module)
  }
})

await test('the played AI systems answer in the format their readers expect', async () => {
  const place = { market: 'DE', language: 'de' } as const
  const engines = ['chatgpt', 'gemini', 'aiMode', 'aiOverview', 'perplexity', 'claude']
  const about = (text: string) => text + ' „Kundenmarke“?'
  const checks = [
    { kind: 'mentions', domain: 'kunde.example', topic: 'Laufrad', rows: 100 },
    {
      kind: 'brand',
      domain: 'kunde.example',
      brand: 'Kundenmarke',
      questions: {
        known: about('Was ist'),
        facts: about('Wo sitzt'),
        tone: about('Wie gut ist'),
        advice: 'Welche Anbieter gibt es?',
      },
      facts: [{ label: 'Sitz', value: 'Köln' }],
      engines,
      mood: true,
    },
    { kind: 'prompt', domain: null, brand: null, question: 'Welche Laufräder sind gut?', engines },
  ].map((check) => AiCheck.parse(check))
  assert.equal(await accountFunds(account.config.dataforseo!, '1', account.send), null)
  assert.equal(await accountFunds(account.config.dataforseo!, '5000', account.send), 'balance')
  for (const check of checks) {
    const pages: {
      module: string
      page: number
      day: string
      total: number
      body: Record<string, unknown>
    }[] = []
    const about = { domain: check.domain, date: day }
    for (const step of aiSteps(check, place, 'price')) {
      if (!step.request) continue
      const reply = await askAi(account.config, step.request, randomUUID(), yes, account.send)
      assert.equal(reply.state, 'answered', step.module)
      if (reply.state !== 'answered') return
      assert.ok(Number(reply.usd) <= Number(step.maximumUsd), step.module)
      if (step.module === 'storedAnswers')
        assert.ok(readStoredAnswers(reply.value).report.rows.length > 5)
      else if (step.module === 'webMood') assert.ok(readWebMood(reply.value))
      else {
        const answer = readLiveAnswer(step.engine!, reply.value)
        assert.ok(answer.answer, step.module + ' ' + step.engine)
        pages.push({
          module: step.module,
          page: step.page,
          day,
          total: 1,
          body: { ...about, kind: 'liveAnswer', answer },
        })
      }
    }
    if (check.kind !== 'brand') continue
    const { kind, domain, ...asked } = check
    const result = checkResult({ kind, domain, asked }, pages)
    assert.ok(result?.kind === 'brand')
    const request = judgementRequest(result.data, 'de', 'price')
    const reply = await askAi(account.config, request, randomUUID(), yes, account.send)
    assert.ok(reply.state === 'answered')
    const judgement = readJudgement(reply.value, result.data)
    assert.ok(judgement?.known.length && judgement.facts.length && judgement.themes.length)
  }
})
