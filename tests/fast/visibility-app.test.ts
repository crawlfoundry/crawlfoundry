// Orders for answers from the apps: what leaves, which receipt counts and what an answer becomes.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { appProviders, appSpeaks } from '@crawlfoundry/contracts/visibility'
import type { CheckRelay } from '../../packages/core/src/connect-relay/checks.ts'
import { appOffer, appSupplier } from '../../packages/core/src/providers/visibility-app.ts'
import { appPrices, appService } from '../visibility-apps.ts'

const allow = () => Promise.resolve(true)
const login = { login: 'test@example.org', password: 'simulation-only' }
const ask = (text = 'Wer baut Hochbeete?') => ({
  answer: randomUUID(),
  text,
  market: 'DE' as const,
  language: 'de' as const,
})
function supplier() {
  const service = appService()
  return { ...service, ...appSupplier(login, service.send) }
}

await test('Connect retries free app refusals and only fetches after an uncertain send', async () => {
  const order = { operation: randomUUID(), part: 1, usd: '0.0024', maximumCents: 1, priceVersion: 2 }
  const account = { ...login, login: 'connect.' + randomUUID() }
  const actions: string[] = []
  const unreachable = () => Promise.reject(new Error('offline'))
  const client: CheckRelay = { open: unreachable, part: unreachable }
  const supplier = appSupplier(account, undefined, order, () => client)
  const questions = [ask()]
  const submit = () => supplier.submit('chatgpt_app', 'priority', questions, allow)
  const collect = () => supplier.collect('chatgpt_app', 'priority', questions)
  const retry = { state: 'refused', http: 429 }
  const unclear = { state: 'unclear' }
  let answer: CheckRelay['part'] = unreachable
  client.part = (call) => {
    actions.push(call.action)
    return answer(call)
  }
  assert.deepEqual(await submit(), retry)
  for (const reason of ['busy', 'supplier', 'link', 'balance'] as const) {
    client.open = () => Promise.resolve({ state: 'refused', reason })
    const http = reason === 'link' ? 403 : reason === 'balance' ? 402 : 429
    assert.deepEqual(await submit(), { state: 'refused', http })
  }
  assert.deepEqual(actions, [])
  client.open = () => Promise.resolve({ state: 'open' })
  assert.deepEqual(await submit(), unclear)
  assert.deepEqual(await collect(), unclear)
  answer = () => Promise.resolve({ state: 'failed' })
  assert.deepEqual(await collect(), unclear)
  answer = () => Promise.resolve({ state: 'failed', free: true })
  assert.deepEqual(await collect(), retry)
  assert.deepEqual(actions, ['send', 'fetch', 'fetch', 'fetch'])
  assert.deepEqual(await submit(), retry)
  for (const reason of ['busy', 'supplier'] as const) {
    answer = () => Promise.resolve({ state: 'refused', reason })
    assert.deepEqual(await submit(), retry)
    assert.deepEqual(await collect(), retry)
  }
})

await test('an order carries queue, tag and the encoded question', async () => {
  const s = supplier()
  const questions = [ask('100 % C++?'), ask()]
  const result = await s.submit('chatgpt_app', 'priority', questions)
  assert.equal(result.state, 'receipt')
  assert.deepEqual(s.sent, [
    [
      {
        keyword: '100 %25 C%2B%2B?',
        location_code: 2276,
        language_code: 'de',
        priority: 2,
        tag: questions[0]!.answer,
        force_web_search: false,
      },
      {
        keyword: 'Wer baut Hochbeete?',
        location_code: 2276,
        language_code: 'de',
        priority: 2,
        tag: questions[1]!.answer,
        force_web_search: false,
      },
    ],
  ])
  assert.deepEqual(
    result.tasks.map((task) => [task.answer, task.usd, task.missing]),
    questions.map((q) => [q.answer, '0.0024', []]),
  )
  await s.submit('gemini_app', 'standard', [ask()])
  assert.equal(s.sent[1]?.[0]?.priority, 1)
  assert.equal(s.sent[1][0].force_web_search, undefined)
})

await test('a receipt that differs in any field leaves the whole order unclear', async () => {
  const data = (change: object) => (row: Record<string, unknown>, i: number) =>
    i ? row : { ...row, data: { ...(row.data as object), ...change } }
  const without = (key: string) => data({ [key]: undefined })
  const wrong = [
    { api: 'serp' },
    { se: 'gemini' },
    { function: 'llm_responses' },
    { keyword: 'Etwas anderes' },
    { location_code: 2840 },
    { language_code: 'en' },
    { priority: 2 },
    { force_web_search: true },
    { tag: randomUUID() },
  ].map(data)
  const missing = ['api', 'se', 'function', 'keyword', 'location_code', 'language_code'].map(without)
  const dearer = (row: Record<string, unknown>) => ({ ...row, cost: 0.0024 })
  for (const receipt of [...wrong, ...missing, dearer]) {
    const s = supplier()
    s.state.receipt = receipt
    assert.equal((await s.submit('chatgpt_app', 'standard', [ask(), ask()])).state, 'unclear')
    assert.equal(s.sent.length, 1)
  }
  const s = supplier()
  s.state.lost = true
  assert.equal((await s.submit('chatgpt_app', 'standard', [ask()])).state, 'unclear')
  assert.equal(s.sent.length, 1)
})

await test('fields the supplier does not repeat are noted, a missing tag needs matching questions', async () => {
  const s = supplier()
  const questions = [ask('Erste Frage?'), ask('Zweite Frage?')]
  const drop = (keys: string[]) => (row: Record<string, unknown>) => ({
    ...row,
    data: Object.fromEntries(Object.entries(row.data as object).filter(([key]) => !keys.includes(key))),
  })
  s.state.receipt = drop(['priority', 'force_web_search', 'tag'])
  const result = await s.submit('chatgpt_app', 'standard', questions)
  assert.equal(result.state, 'receipt')
  assert.deepEqual(
    result.tasks.map((task) => [task.answer, task.missing]),
    questions.map((q) => [q.answer, ['priority', 'force_web_search']]),
  )
  s.state.receipt = (row, i) =>
    drop(['tag'])(i ? row : { ...row, data: { ...(row.data as object), keyword: 'Fremd' } })
  assert.equal((await s.submit('chatgpt_app', 'standard', questions)).state, 'unclear')
})

await test('single and whole refusals name the reason and cost nothing', async () => {
  const s = supplier()
  s.state.receipt = (row, i) => (i ? row : { ...row, status_code: 40501, cost: 0 })
  const result = await s.submit('chatgpt_app', 'standard', [ask(), ask()])
  assert.equal(result.state, 'receipt')
  assert.partialDeepStrictEqual(result.tasks[0], { code: 40501, http: 400 })
  assert.equal(result.tasks[1]?.usd, '0.0012')
  for (const [code, http] of [
    [40100, 401],
    [40200, 402],
    [40202, 429],
  ] as const) {
    s.state.refused = code
    const result = await s.submit('chatgpt_app', 'standard', [ask()])
    assert.deepEqual(result, { state: 'refused', http, code })
  }
})

await test('an answer is read, cut to the limits and never invented', async () => {
  const s = supplier()
  const question = ask()
  const result = await s.submit('chatgpt_app', 'standard', [question])
  assert.equal(result.state, 'receipt')
  const ordered = { ...question, providerId: result.tasks[0]!.id! }
  const read = () => s.read('chatgpt_app', 'standard', ordered, allow)
  s.state.ready = false
  assert.deepEqual(await read(), { state: 'pending' })
  s.state.ready = true
  assert.partialDeepStrictEqual(await read(), {
    state: 'complete',
    issue: null,
    answer: {
      response: 'GartenHaus baut Hochbeete.',
      citations: ['https://garten.example/a'],
      followUps: ['hochbeet test'],
      receipt: { provider: 'chatgpt_app', model: 'gpt-app', observedAt: Date.UTC(2026, 11, 24, 10) },
    },
  })
  s.state.answer = (row) => ({
    ...row,
    markdown: 'a'.repeat(50_000),
    sources: Array.from({ length: 60 }, (_, i) => ({ url: `https://garten.example/${i}` })),
  })
  const long = await read()
  assert.ok(long.state === 'complete' && long.answer.response)
  assert.equal(long.answer.response.length, 48_000)
  assert.equal(long.answer.citations?.length, 50)
  assert.deepEqual(long.answer.receipt.shortened, ['response', 'citations'])
  s.state.answer = (row) => ({ ...row, markdown: null })
  assert.partialDeepStrictEqual(await read(), { state: 'complete', issue: 'empty' })
  for (const result of [{ broken: true }, { markdown: 42 }]) {
    s.state.answer = () => result
    assert.partialDeepStrictEqual(await read(), { state: 'complete', issue: 'invalid' })
  }
})

await test('a lost order is found by its own tag only', async () => {
  const s = supplier()
  const question = ask()
  s.state.lost = true
  await s.submit('chatgpt_app', 'standard', [question])
  s.state.foreign = [
    { id: randomUUID(), tag: randomUUID() },
    { id: randomUUID(), tag: 'fremd' },
  ]
  const found = await s.find('chatgpt_app', [question.answer], allow)
  assert.deepEqual(
    found.map((row) => row.answer),
    [question.answer],
  )
  // Two orders under one tag prove nothing.
  s.state.foreign = [{ id: randomUUID(), tag: question.answer }]
  assert.deepEqual(await s.find('chatgpt_app', [question.answer], allow), [])
})

await test('only the known price of both queues allows an order', async () => {
  const s = supplier()
  const covers = () => s.covers('chatgpt_app', 'standard', allow)
  assert.equal(await covers(), null)
  s.state.prices = () => appPrices(0.0013)
  assert.equal(await covers(), 'rates')
  s.state.prices = () => appPrices(0.0012, 0.003)
  assert.equal(await covers(), 'rates')
  s.state.prices = () => appPrices(0.0012, 0.0024, 0.1)
  assert.equal(await covers(), 'balance')
  s.state.prices = () => JSON.stringify({ status_code: 20000, tasks: [] })
  assert.notEqual(await covers(), null)
  assert.equal(s.sent.length, 0)
})

await test('each queue has its own price and profile, German is closed for the Gemini app', () => {
  const account = {
    hash: 'a'.repeat(64),
    eurPerUsd: '1',
    priceVersion: 1,
    validUntil: null,
    binding: {},
  }
  const offer = (queue: 'standard' | 'priority') =>
    appOffer(account, 'chatgpt_app', queue, { channel: 'selfhost', priceVersion: 1 })
  assert.equal(offer('standard').maximumUsd, '0.0012')
  assert.equal(offer('priority').maximumUsd, '0.0024')
  assert.notEqual(offer('standard').profile, offer('priority').profile)
  assert.equal(offer('standard').profile, offer('standard').profile)
  assert.deepEqual(
    appProviders.map((app) => [appSpeaks(app, 'de'), appSpeaks(app, 'en')]),
    [
      [true, true],
      [false, true],
    ],
  )
})
