import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { AgentModelPrice } from '@crawlfoundry/contracts/agent-model-catalog'
import type { Answer } from '@crawlfoundry/contracts/content-comparison'
import type { contentComparison } from '@crawlfoundry/database'
import {
  checkedRows,
  comparisonAnswer,
  comparisonRequestBytes,
  comparisonTopics,
  evaluateComparison,
  groupQuestions,
  selectPassages,
  type ComparisonInput,
  type ComparisonModel,
} from '../../packages/core/src/content-comparison-topics.ts'
import { topicCounts } from '../../packages/core/src/comparison-fit.ts'
import { priceProof } from '../../packages/core/src/agent-model-catalog.ts'
import { ComparisonRequest, comparisonSize } from '../../packages/core/src/comparison-plan.ts'
import { processComparisonText } from '../../packages/core/src/comparison-text.ts'
import { digest } from '../../packages/core/src/digest.ts'
import { textInputTokens } from '../../packages/core/src/connect-relay/texts.ts'
import { estimateTokens, modelTimeoutMs } from '../../packages/core/src/providers/agent-models.ts'
import { readPageText } from '../../packages/core/src/page-reading.ts'
import { labText, passagesOf } from '../../packages/core/src/passages.ts'
import { quoteOf } from '../../packages/core/src/quotes.ts'

const price = 'Was kostet die Lieferung?'
const duration = 'Wie lange dauert die Lieferung?'
const amount = 'Die Lieferung kostet 30 Euro.'
const time = 'Die Lieferung dauert 3 Tage.'
function page(host: string, text: string, place: number | null = 1): contentComparison.WorkPage {
  const id = randomUUID()
  const url = 'https://' + host + '/lieferung'
  return {
    id,
    host,
    url,
    urlKey: id,
    place,
    role: place === null ? 'own' : 'result',
    facts: { title: 'Lieferung', headings: [], kind: 'offer' },
    reason: null,
    whole: true,
    attempts: 1,
    state: 'ready',
    leaseUntil: null,
    readAt: 1,
    passages: passagesOf({ key: id, version: '1', text }),
  }
}
function input(...pages: contentComparison.WorkPage[]): ComparisonInput {
  return { phrase: 'Lieferung', language: 'de', questions: [price], answers: [], asOf: 1, pages }
}
const answer: Answer = {
  provider: 'openai',
  state: 'stored',
  text: amount,
  noOverview: false,
  reason: null,
  mentionedAt: null,
  measuredAt: 1,
  sources: [],
}

await test('empty, navigation only and refused pages provide no evidence', () => {
  const url = 'https://store.example/shop'
  for (const html of [
    '',
    '<nav>Die Lieferung kostet 20 Euro.</nav>',
    '<div role="navigation">Die Lieferung dauert 2 Tage.</div>',
    '<main><footer>Nur im Menü</footer></main>',
  ])
    assert.deepEqual(readPageText(html, url), { ok: false, reason: 'empty' })
  for (const meta of [
    'name="robots" content="nosnippet"',
    'name="robots" content="noindex"',
    'name="robots" content="noai"',
    'name="tdm-reservation" content="1"',
    'name="content-signal" content="ai-input=no"',
  ])
    assert.deepEqual(readPageText('<meta ' + meta + '><p>Text</p>', url), {
      ok: false,
      reason: 'opt_out',
    })
  const result = readPageText('<nav>Nur im Menü</nav><p>Ja.</p>', url)
  assert.ok(result.ok)
  assert.equal(result.text, 'Ja.')
  assert.equal(quoteOf('source', result.passages[0]!, 'Nur im Menü'), undefined)
})

await test('short answers, FAQ headings, directories, products, table rows and cuts', () => {
  const url = 'https://store.example/'
  const faq = readPageText(
    '<details><summary>' + price + '</summary><p>30 Euro.</p></details>',
    url + 'faq',
  )
  assert.ok(faq.ok)
  assert.deepEqual(faq.passages[0]?.headings, [price])
  assert.equal(faq.passages[0]?.text, '30 Euro.')
  const directory = readPageText(
    '<ul><li><a href="/a">Köln</a></li><li><a href="/b">Berlin</a></li></ul>',
    url + 'liste',
  )
  assert.ok(directory.ok)
  assert.equal(directory.facts.kind, 'other')
  assert.doesNotMatch(directory.text, /https|\/a/)
  const table = readPageText(
    '<table><tr><th>Lieferung</th><td>12 Euro</td></tr></table>',
    url + 'shop/tasche',
  )
  assert.ok(table.ok)
  assert.equal(table.facts.kind, 'offer')
  assert.match(table.text, /Lieferung.*12 Euro/)
  const huge = readPageText('<main>' + 'Text '.repeat(40000) + '</main>', url)
  assert.ok(huge.ok)
  assert.equal(huge.whole, false)
  assert.ok(
    huge.passages.every(
      (p) => p.text.split(' ').length <= 120 && huge.text.slice(p.from, p.to) === p.text,
    ),
  )
  const other = readPageText('<html lang="en"><p>Delivery</p></html>', url, 'p', 'de')
  assert.ok(other.ok && !other.whole)
})

await test('only exact whole words inside one paragraph survive, with normalized offsets', async () => {
  const text = labText('Grüße aus Köln.'.normalize('NFD') + '\nLiefer\u200bung kostet 30 Euro.')
  const [part] = passagesOf({ key: 'p', text, version: '1' })
  assert.ok(part)
  for (const cut of [
    'Grüß',
    'Köln.\nLieferung',
    'Köln. Lieferung',
    'Lieferung kostet 3 Euro.',
    '0 Euro',
  ])
    assert.equal(quoteOf('a', part, cut), undefined)
  const q = quoteOf('a', part, 'Lieferung kostet 30 Euro.')
  assert.ok(q)
  assert.equal(text.slice(q.start, q.end), q.text)
  const all = Array.from({ length: 80 }, (_, i) => ({ ...part, id: String(i), text: 'Paket ' + i }))
  assert.equal((await selectPassages('Paket', [...all, ...all], false)).length, 12)
  assert.equal((await selectPassages('Paket', [...all, ...all], true)).length, 60)
  assert.equal((await selectPassages('Paket', [part, part], false)).length, 1)
})

await test('word mode counts a host once and keeps incomplete, failed and empty sources unread', async () => {
  const first = page('one.example', '## ' + price + '\n' + amount)
  const second = page('one.example', amount, 2)
  assert.deepEqual((await comparisonTopics(input(first, second))).topics, [])
  const own = page('our.example', 'Nur eine Einleitung.', null)
  own.whole = false
  const failed = page('blocked.example', '', 3)
  failed.state = 'failed'
  failed.reason = 'blocked'
  const result = await comparisonTopics({
    ...input(first, second, own, failed),
    questions: [],
    answers: [
      answer,
      { ...answer, provider: 'google_ai_overview', noOverview: true, text: null, state: 'ready' },
    ],
  })
  const [topic] = result.topics
  assert.ok(topic)
  assert.deepEqual(topicCounts(topic, result.sources), { hosts: 1, answered: 1, read: 1, assistants: 1 })
  assert.deepEqual(
    topic.cells.map((c) => c.level),
    ['answered', 'answered', 'unread', 'unread', 'answered', 'unread'],
  )
  assert.deepEqual(result.drafts, [])
  const cell = topic.cells[4]!
  assert.ok('quote' in cell)
  assert.equal(answer.text!.slice(cell.quote.start, cell.quote.end), cell.quote.text)
})

await test('answer searches, related questions and matching headings share evidence, language and type', async () => {
  const pages = Array.from({ length: 5 }, (_, i) =>
    page('site' + i + '.example', amount + '\n' + time, i + 1),
  )
  const config = {
    ...input(...pages),
    searches: [duration, price, 'How long does delivery take?', 'Was kostet Lieferung 2027?'],
  }
  const result = await comparisonTopics(config)
  assert.equal(result.intent.kind, 'offer')
  assert.deepEqual(
    result.topics.map((q) => q.type),
    ['price', 'duration'],
  )
  assert.equal(result.topics[1]?.cells[0]?.level, 'answered')
  assert.equal((await comparisonTopics({ ...config, pages: pages.slice(0, 4) })).intent.kind, 'mixed')
})

await test('a price without an amount, a denial and a duration without a time span are mentions', async () => {
  for (const [question, text] of [
    [price, 'Die Lieferung kostet nicht 30 Euro.'],
    [price, 'Preise auf Anfrage.'],
    [duration, 'Die Lieferung dauert unterschiedlich lange.'],
  ] as const) {
    const result = await comparisonTopics({
      ...input(page('one.example', text), page('two.example', text, 2)),
      questions: [question],
    })
    assert.deepEqual(
      result.topics[0]?.cells.map((cell) => cell.level),
      ['mentioned', 'mentioned'],
    )
  }
})

await test('model rows cannot borrow a passage, cut negation, invent a value, change language or name a brand', () => {
  const [part, other] = passagesOf({
    key: 'a',
    version: '1',
    text: amount + '\n## Versand\nDie Lieferung kostet nicht 50 Euro.',
  })
  assert.ok(part && other)
  const group = [
    { passage: 1, source: 'a', part },
    { passage: 2, source: 'a', part: other },
  ]
  const row = { passage: 1, question: price, level: 'answered', quote: amount }
  const parse = (...rows: unknown[]) =>
    checkedRows(JSON.stringify(rows), group, { ...input(), brands: ['Beispiel'] })
  for (const change of [
    { passage: 3 },
    { passage: 2 },
    { quote: 'Die Lieferung kostet 4 Euro.' },
    { quote: 'Lieferu' },
    { passage: 2, quote: '50 Euro' },
    { question: 'How much is delivery?' },
    { question: 'Was kostet Beispiel?' },
    { question: 'Was kostet 1 Lieferung?' },
    { question: 'Was kostet example.org?' },
    // Headings that only begin like a question.
    { question: 'Was die Lieferung kostet.?' },
    { question: 'Warum diese Lieferung?' },
    { question: 'Wer hier liefert?' },
    { question: 'Was in eine gute Lieferung gehört?' },
    { question: 'Wie Kunden ihre Lieferung verfolgen?' },
    { extra: true },
  ])
    assert.deepEqual(parse({ ...row, ...change }), [])
  assert.equal(parse(row)[0]?.level, 'answered')
  assert.equal(parse(row, { ...row, level: 'mentioned' })[0]?.level, 'mentioned')
  assert.equal(parse({ ...row, quote: 'Die Lieferung kostet' })[0]?.level, 'mentioned')
})

await test('invalid groups never consume questions, missing numbers stay separate', () => {
  const list = [price, 'Wie teuer ist die Lieferung?', duration].map((question) => ({
    question,
    findings: [],
  }))
  for (const members of [[1, 1], [1, 99], [2], [1, 3]])
    assert.deepEqual(groupQuestions(list, JSON.stringify([{ title: 1, members }])), list)
  const valid = { members: [1, 2], title: 2 }
  assert.deepEqual(groupQuestions(list, JSON.stringify([valid, valid])), [list[1], list[2]])
})

await test('broken model output falls back, keeping storage and the unpaid path closed', async () => {
  const config = input(page('one.example', amount), page('two.example', amount, 2))
  const fail: ComparisonModel = { storage: 'kept', ask: () => assert.fail('unexpected call') }
  const expected = await evaluateComparison(config, fail)
  assert.equal(expected.method, 'words')
  assert.deepEqual(await evaluateComparison({ ...config, method: 'model' }, fail), expected)
  const bad: ComparisonModel = { storage: 'none', ask: () => Promise.resolve('{') }
  assert.deepEqual(await evaluateComparison({ ...config, method: 'model' }, bad), expected)
})

function modelReply(value: unknown) {
  return Promise.resolve(JSON.stringify(value))
}

await test('comparison prices and retention cover the same input and model timeout', async () => {
  assert.equal(estimateTokens(comparisonSize.chars), comparisonRequestBytes + 64)
  assert.equal(textInputTokens(comparisonSize), comparisonRequestBytes + 64)
  const file = new URL(
    '../../packages/database/migrations/content_comparison_purchase.sql',
    import.meta.url,
  )
  const sql = await readFile(file, 'utf8')
  const timeout = Number(/a\.sent_at<=t-(\d+)/.exec(sql)?.[1])
  assert.equal(timeout, 240_000)
  assert.ok(timeout >= modelTimeoutMs + 60_000)
})

await test('long pages share four byte-bounded requests without cutting a passage', async () => {
  const pages = Array.from({ length: 10 }, (_, i) =>
    page(
      'platz' + i + '.example',
      Array.from(
        { length: 12 },
        (_, j) => '## Abschnitt ' + j + '\nSeite ' + i + ' "' + 'ü'.repeat(1050) + '" Ende.',
      ).join('\n'),
      i + 1,
    ),
  )
  const seen = new Map<string, number>()
  const model = 'watcher/' + 'ü'.repeat(170)
  const requests: number[] = []
  const { result } = await evaluateComparison(
    { ...input(...pages), method: 'model' },
    {
      model,
      storage: 'none',
      ask(call, build) {
        const request = build(model)
        assert.ok(Buffer.byteLength(JSON.stringify(request)) <= comparisonRequestBytes)
        requests.push(call)
        const { passages } = JSON.parse(request.messages[1]!.content) as { passages: { text: string }[] }
        assert.ok(passages.length)
        for (const { text } of passages) {
          assert.match(text, /^Seite \d .* Ende\.$/)
          const key = text.slice(0, 7)
          seen.set(key, (seen.get(key) ?? 0) + 1)
        }
        return modelReply([])
      },
    },
  )
  assert.deepEqual(requests, [1, 2, 3, 4])
  assert.equal(seen.size, pages.length)
  assert.ok(Math.max(...seen.values()) - Math.min(...seen.values()) <= 1)
  assert.ok(result.sources.every((source) => !source.whole))
})

await test('an oversized page splits at paragraph boundaries before any content is dropped', async () => {
  const paragraphs = ['Absatz ' + 'ä'.repeat(13000), 'Absatz ' + 'ö'.repeat(13000)]
  const own = page('own.example', paragraphs.join('\n'), null)
  const sent: string[] = []
  await evaluateComparison(
    { ...input(own), method: 'model' },
    {
      storage: 'none',
      ask(_call, build) {
        const request = build('watcher')
        assert.ok(Buffer.byteLength(JSON.stringify(request)) <= comparisonRequestBytes)
        const { passages } = JSON.parse(request.messages[1]!.content) as { passages: { text: string }[] }
        sent.push(...passages.map((p) => p.text))
        return modelReply([])
      },
    },
  )
  assert.deepEqual(sent, paragraphs)
})

await test('only valid comparison replies count, including an explicit empty list', async () => {
  const data = input(page('one.example', amount), page('two.example', amount, 2))
  const row = { passage: 1, question: price, quote: amount, level: 'answered' }
  const calls: number[] = []
  await evaluateComparison(
    { ...data, method: 'model' },
    {
      storage: 'none',
      ask(call, build) {
        calls.push(call)
        const request = build('watcher')
        assert.equal(comparisonAnswer(request, '[]'), '[]')
        for (const bad of ['', 'not JSON', '{}', '[{}]', '[null]'])
          assert.equal(comparisonAnswer(request, bad), null)
        if (call === 1) {
          const valid = JSON.stringify([row])
          assert.equal(comparisonAnswer(request, valid), valid)
          assert.equal(comparisonAnswer(request, JSON.stringify([{ ...row, passage: 7 }])), null)
          // One bad row, a code fence or a cut end never costs the good rows.
          const loose = { ...row, quote: 'A sentence that no page says.' }
          const cut = valid.slice(0, -1) + ',{"passage":2,"question":"Was ko\\"]}'
          for (const text of [
            JSON.stringify([loose, row, { passage: 1 }]),
            '```json\n' + valid + '\n```',
            ...[cut, '```json\n' + cut, valid.slice(0, -1)],
          ])
            assert.equal(comparisonAnswer(request, text), valid)
          assert.equal(comparisonAnswer(request, valid.slice(0, -4)), null)
          return Promise.resolve(valid)
        }
        assert.equal(comparisonAnswer(request, JSON.stringify([row])), null)
        return modelReply([])
      },
    },
  )
  assert.deepEqual(calls, [1, 5])
})

await test('Connect opens the order even on a later call and never sends without confirmation', async () => {
  const model = 'openai/gpt-5.2'
  const price = AgentModelPrice.parse({
    version: 1,
    model,
    release: model,
    route: null,
    steps: [],
    inputUsdPer1M: '1',
    outputUsdPer1M: '2',
    cacheReadUsdPer1M: '0',
    cacheWriteUsdPer1M: '0',
  })
  const ref = randomUUID()
  const plan = {
    way: 'connect',
    price,
    binding: priceProof(price).hash,
    rate: '1',
    maximumCents: 90,
    supplierCents: 90,
    unitUsd: '0.1',
    connect: {
      grantId: randomUUID(),
      priceVersion: 1,
      request: randomUUID(),
      proof: 'proof',
      expiresAt: Date.now() + 60_000,
      usd: '0.6',
    },
  }
  const steps: string[] = []
  await evaluateComparison(
    { ...input(page('test.example', amount)), method: 'model' },
    {
      storage: 'none',
      async ask(_call, build) {
        const request = ComparisonRequest.parse(build(model))
        const hash = digest(JSON.stringify([ref, 2, request]))
        const ticket = { ref, call: 2, hash, at: 1, sent: false, plan, request }
        const db = {
          entry: (run: (tx: unknown) => unknown) =>
            run({
              execute: ({ queryChunks }: { queryChunks: unknown[] }) => {
                const op = queryChunks.find((part) => typeof part === 'string')
                steps.push(String(op))
                return Promise.resolve({ rows: [{ value: op === 'next' ? ticket : true }] })
              },
            }),
        }
        for (const state of ['refused', 'open']) {
          steps.length = 0
          const client = {
            open: () => {
              steps.push('open')
              return Promise.resolve({ state })
            },
            sendText: () => {
              steps.push('sent')
              return Promise.resolve()
            },
            part: () => Promise.resolve({ state: 'pending' }),
          }
          const deps = { connect: { textClient: () => Promise.resolve(client) } }
          await processComparisonText(db as never, deps as never, new AbortController().signal)
          assert.deepEqual(
            steps,
            state === 'open'
              ? ['next', 'current', 'open', 'opened', 'send', 'sent', 'current']
              : ['next', 'current', 'open', 'save'],
          )
        }
        return null
      },
    },
  )
  assert.ok(steps.includes('sent'))
})

await test('only the final own page can supply facts, invalid prose falls back per paragraph', async () => {
  const own = page('mine.example', 'Abholung vor Ort.', null)
  const config = input(page('one.example', amount), page('two.example', amount, 2), own)
  for (const text of [
    'Versand für 30 Euro',
    'Bestes Angebot',
    'Fremdfirma',
    'Wir garantieren die Lieferung.',
  ]) {
    const calls: number[] = []
    const adapter: ComparisonModel = {
      storage: 'none',
      ask: (call, build) => {
        calls.push(call)
        const request = build('watcher')
        assert.equal(request.verifyModel, true)
        assert.deepEqual(request.tools, [])
        const data = request.messages[1]!.content
        if (call === 1)
          return modelReply(
            [1, 2].map((passage) => ({ passage, question: price, quote: amount, level: 'answered' })),
          )
        assert.doesNotMatch(data, /30 Euro|Abholung vor Ort/)
        if (call === 5) return modelReply([{ members: [1], title: 1 }])
        return modelReply([{ topic: 1, parts: [{ text }, { gap: 'Preis' }] }])
      },
    }
    const result = await comparisonTopics({ ...config, method: 'model' }, adapter)
    assert.deepEqual(calls, [1, 5, 6])
    assert.deepEqual(result.drafts, [{ topic: 'q1', parts: [{ gap: 'q1', label: price }] }])
  }
})

await test('the full page still protects a late own answer beyond the model selection', async () => {
  const long = Array.from({ length: 65 }, (_, i) => '## Teil ' + i + '\nEinleitung ' + i + '.').join(
    '\n',
  )
  const own = page('ours.example', long + '\n## Versand\nLieferung | 20 Euro |', null)
  const data = input(page('one.example', amount), page('two.example', amount, 2), own)
  const result = await comparisonTopics(data)
  const cell = result.topics[0]?.cells[2]
  assert.ok(cell && cell.level === 'answered')
  assert.equal(cell.quote.text, 'Lieferung | 20 Euro |')
  assert.deepEqual(result.drafts, [])
  const guarded = page('our.example', 'Einleitung.', null)
  guarded.facts = { title: 'Lieferung und Preise', headings: [], kind: 'guide' }
  const other = await comparisonTopics({ ...data, pages: [...data.pages.slice(0, 2), guarded] })
  assert.equal(other.topics[0]?.cells[2]?.level, 'unread')
  assert.deepEqual(other.drafts, [])
})

await test('a valid fact is filled by number, an unknown fact falls back to the same gap', async () => {
  const item = { fact: randomUUID(), value: 'Die Lieferung kostet 6 Euro.' }
  const data = input(
    page('one.example', amount),
    page('two.example', amount, 2),
    page('our.example', 'Abholung.', null),
  )
  for (const fact of [1, 2]) {
    const model: ComparisonModel = {
      storage: 'none',
      ask: (call, build) => {
        if (call === 1)
          return modelReply(
            [1, 2].map((passage) => ({ passage, question: price, level: 'answered', quote: amount })),
          )
        if (call === 5) return modelReply([])
        const body = build('watcher').messages[1]!.content
        assert.match(body, /6 Euro/)
        assert.doesNotMatch(body, /30 Euro/)
        return modelReply([{ topic: 1, parts: [{ fact }] }])
      },
    }
    const result = await comparisonTopics({ ...data, method: 'model', confirmed: [item] }, model)
    assert.deepEqual(result.drafts[0]?.parts, [fact === 1 ? item : { gap: 'q1', label: price }])
  }
})

await test('no own reading yields no gap even when competitors agree', async () => {
  const result = await comparisonTopics(
    input(page('one.example', amount), page('two.example', amount, 2)),
  )
  assert.equal(result.topics.length, 1)
  assert.deepEqual(result.drafts, [])
})
