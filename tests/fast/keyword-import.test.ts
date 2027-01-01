import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  importLimit,
  KeywordId,
  KeywordMatches,
  type KeywordLookup,
  MutationResult,
  normalize,
  type ImportKeywords,
} from '@crawlfoundry/contracts/keywords'
import { lookup } from '../../apps/web/src/keyword-window-adopt.ts'
import {
  hasHead,
  firstCurrency,
  headCurrency,
  importBytes,
  importRows,
  isTable,
  nothingSent,
  readKeywords,
  readLines,
  readRows,
  sendKeywords,
  suggestMapping,
} from '../../apps/web/src/keyword-import.ts'

const defaults = { date: '2026-02-01', currency: 'EUR' } as const
const table = (text: string) => {
  const rows = readRows(text)
  const head = hasHead(rows)
  return readKeywords(head ? rows.slice(1) : rows, suggestMapping(rows, head), defaults)
}
const phrases = (n: number) => Array.from({ length: n }, (_, i) => 'begriff ' + i)

await test('5,000 pasted or listed keywords arrive as one import, up to 10,000 fit', () => {
  assert.equal(importRows, 10000)
  assert.equal(
    readKeywords(readLines(phrases(5000).join('\n')), { keyword: 0 }, defaults).entries.length,
    5000,
  )
  const csv = ['Keyword,Volume', ...phrases(importRows).map((p, i) => p + ',' + i)].join('\r\n')
  assert.ok(csv.length < importBytes)
  assert.equal(table(csv).entries.length, importRows)
})

await test('exports of common tools suggest their columns, in German and English', () => {
  const ahrefs = readRows(
    '#,Keyword,Country,KD,Volume,CPC,Parent Topic\n1,rosen,de,18,2400,"0,45",garten',
  )
  assert.deepEqual(suggestMapping(ahrefs, hasHead(ahrefs)), {
    keyword: 1,
    difficulty: 3,
    volume: 4,
    cpc: 5,
    topic: 6,
  })
  const semrush = readRows(
    'Keyword;Intent;Volume;Keyword Difficulty;CPC (USD)\nrosen;Informational;1.900;32;1,20',
  )
  const mapping = suggestMapping(semrush, true)
  assert.deepEqual(mapping, { keyword: 0, intent: 1, volume: 2, difficulty: 3, cpc: 4 })
  assert.equal(headCurrency('CPC (USD)'), 'USD')
  const value = readKeywords(semrush.slice(1), mapping, { ...defaults, currency: 'USD' }).entries[0]
    ?.metrics?.value
  assert.deepEqual(value, {
    volume: 1900,
    difficulty: 32,
    competition: null,
    cpc: { minor: 120, currency: 'USD' },
    intent: 'informational',
    trend: [],
  })
  const german = readRows('Suchbegriff\tSuchvolumen\tSchwierigkeit\nrosen\t10\t5')
  assert.deepEqual(suggestMapping(german, hasHead(german)), { keyword: 0, volume: 1, difficulty: 2 })
  // Words such as "High" cannot be read as a number, so the column is not suggested.
  const planner = readRows('Keyword\tCompetition\tAvg. monthly searches\nrosen\tHigh\t100')
  assert.deepEqual(suggestMapping(planner, true), { keyword: 0, volume: 2 })
})

await test('the own template still reads, dates and prices included', () => {
  const { entries, refused } = table(
    'keyword,topic,volume,difficulty,competition,cpc_minor,currency,intent,date,trend\n' +
      'Rosen schneiden,Garten,20,18,4,120,CHF,informational,2024-02-01,2024-01=30 2024-02=0\n',
  )
  assert.deepEqual(refused, [])
  assert.deepEqual(entries, [
    {
      phrase: 'Rosen schneiden',
      topic: 'Garten',
      metrics: {
        kind: 'metrics',
        costCents: 0,
        observedAt: Date.UTC(2024, 1, 1),
        source: 'file',
        value: {
          volume: 20,
          difficulty: 18,
          competition: 4,
          cpc: { minor: 120, currency: 'CHF' },
          intent: 'informational',
          trend: [
            { month: '2024-01-01', volume: 30 },
            { month: '2024-02-01', volume: 0 },
          ],
        },
      },
    },
  ])
})

await test('a refused row keeps its line and reason while all others stay', () => {
  const { entries, refused, duplicates } = table(
    [
      'keyword;volume;date',
      'rosen;100;2026-01-01',
      '',
      ';50;2026-01-01',
      'tulpen;viele;2026-01-01',
      '"nelken',
      'rot";5;2026-01-01',
      'dahlien;5;2999-01-01',
      'x'.repeat(181) + ';5;2026-01-01',
      ' ROSEN ;7;2026-01-01',
      'astern;-;',
    ].join('\n'),
  )
  assert.deepEqual(
    entries.map((e) => e.phrase),
    ['rosen', 'astern'],
  )
  assert.equal(entries[1]?.metrics, undefined)
  assert.deepEqual(
    refused.map(({ line, role }) => [line, role]),
    [
      [4, 'keyword'],
      [5, 'volume'],
      [6, 'keyword'],
      [8, 'date'],
      [9, 'keyword'],
    ],
  )
  assert.deepEqual(duplicates, [{ line: 10, text: 'ROSEN', first: 2 }])
})

await test('a duplicate of a refused row still counts', () => {
  const { entries, refused, duplicates } = table('keyword,volume\nrosen,viele\nrosen,5')
  assert.deepEqual([entries.length, refused.length, duplicates.length], [1, 1, 0])
})

await test('a phrase with a comma stays whole in a list, copied cells form a table', () => {
  const [entry] = readKeywords(readLines('rosen, rot\n'), { keyword: 0 }, defaults).entries
  assert.equal(entry?.phrase, 'rosen, rot')
  assert.ok(isTable('rosen\t10'))
  assert.equal(isTable('rosen, rot'), false)
  assert.throws(() => readRows('keyword\n"rosen\ntulpen'), { row: 2 })
})

// Behaves like the server: a request is saved completely and never twice.
const store = () => {
  const saved = new Map<string, KeywordId>()
  const calls: number[] = []
  const send = (input: ImportKeywords) => {
    calls.push(input.entries.length)
    let changed = 0
    const ids = input.entries.map((entry) => {
      const key = normalize(entry.phrase)
      const id = saved.get(key) ?? KeywordId.parse(randomUUID())
      if (!saved.has(key)) changed++
      saved.set(key, id)
      return id
    })
    return Promise.resolve(
      MutationResult.parse({ workspaceId: randomUUID(), ids, changed, costCents: 0 }),
    )
  }
  return { saved, calls, send }
}
const input: ImportKeywords = {
  market: 'DE',
  language: 'de',
  device: 'desktop',
  location: null,
  engine: 'google',
  source: 'csv',
  list: null,
  tracked: false,
  maximumCents: 0,
  entries: phrases(5000).map((phrase) => ({ phrase, topic: null })),
}

await test('the free lookup checks 10,000 phrases in parts and rejects overflow before sending', async () => {
  const calls: number[] = []
  const workspaceId = randomUUID()
  const id = KeywordId.parse(randomUUID())
  const signal = new AbortController().signal
  const { market, language, device, location, engine } = input
  const place = { market, language, device, location, engine }
  const api = {
    lookupKeywords(query: KeywordLookup, current: AbortSignal) {
      assert.equal(current, signal)
      calls.push(query.phrases.length)
      return Promise.resolve(
        KeywordMatches.parse({
          workspaceId,
          ids: query.phrases.map((phrase) => (phrase === 'begriff 9999' ? id : null)),
        }),
      )
    },
  }
  const found = await lookup(api, place, phrases(importRows), signal)
  assert.equal(found.size, 10_000)
  assert.equal(found.get('begriff 9999'), id)
  assert.equal(found.get('begriff 0'), null)
  await assert.rejects(lookup(api, place, phrases(importRows + 1), signal), { code: 'invalid_request' })
  assert.deepEqual(calls, Array(50).fill(importLimit))
})

await test('5,000 keywords go out in full requests and report their progress', async () => {
  const { saved, calls, send } = store()
  const progress: number[] = []
  const done = await sendKeywords(
    send,
    input,
    nothingSent,
    (p) => progress.push(p.count),
    () => false,
  )
  assert.deepEqual(calls, Array(25).fill(importLimit))
  assert.equal(progress.at(-1), 5000)
  assert.deepEqual([done.count, done.changed, done.ids.length, saved.size], [5000, 5000, 5000, 5000])
})

await test('keywords the server leaves out are named across all requests', async () => {
  const { send } = store()
  const done = await sendKeywords(
    async (part) => {
      assert.equal(part.skipRefused, true)
      return { ...(await send(part)), refused: [{ index: 1, reason: 'conflict' }] }
    },
    { ...input, entries: input.entries.slice(0, 400) },
    nothingSent,
    () => undefined,
    () => false,
  )
  assert.deepEqual(done.refused, [
    { phrase: 'begriff 1', reason: 'conflict' },
    { phrase: 'begriff 201', reason: 'conflict' },
  ])
})

await test('a stopped or failed import continues where it was and repeats nothing', async () => {
  const { saved, calls, send } = store()
  let sent = nothingSent
  const track = (next: typeof nothingSent) => {
    sent = next
  }
  await sendKeywords(send, input, sent, track, () => sent.count >= 1000)
  assert.deepEqual([sent.count, saved.size], [1000, 1000])
  // The server saves the next request, its answer gets lost.
  await assert.rejects(
    sendKeywords(
      async (part) => {
        await send(part)
        throw new Error('offline')
      },
      input,
      sent,
      track,
      () => false,
    ),
  )
  assert.deepEqual([sent.count, saved.size], [1000, 1200])
  await sendKeywords(send, input, sent, track, () => false)
  assert.deepEqual([sent.count, saved.size, calls.length], [5000, 5000, 26])
  // Starting over changes nothing.
  const again = await sendKeywords(send, input, nothingSent, track, () => false)
  assert.deepEqual([again.changed, saved.size], [0, 5000])
})

await test('price signs preselect the currency and conflicts refuse only that row', () => {
  const rows = readRows('Keyword;CPC\na;$2\nb;2 USD\nc;£2\nd;2 EUR\ne;2 XYZ').slice(1)
  assert.equal(firstCurrency(rows, 1), 'USD')
  const result = readKeywords(rows, { keyword: 0, cpc: 1 }, { ...defaults, currency: 'USD' })
  assert.deepEqual(
    result.entries.map((row) => row.metrics?.value.cpc),
    [
      { minor: 200, currency: 'USD' },
      { minor: 200, currency: 'USD' },
    ],
  )
  assert.deepEqual(
    result.refused.map((row) => row.line),
    [4, 5, 6],
  )
  assert.equal(table('Keyword;CPC;Currency\na;£2;EUR').refused.length, 1)
})
