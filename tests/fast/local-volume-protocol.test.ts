import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalize } from '@crawlfoundry/contracts/keywords'
import { localVolumePhrase, localVolumeSigns } from '@crawlfoundry/contracts/local-volume'
import { apiRoot } from '../../packages/core/src/providers/dataforseo-products.ts'
import { simulateLocalVolume } from '../../packages/core/src/providers/local-volume.ts'
import {
  localVolumeBody,
  localVolumeReceipt,
  readLocalVolume,
} from '../../packages/core/src/providers/local-volume-protocol.ts'
import { asJson } from '../../packages/core/src/providers/provider-http.ts'

const id = '7a7f0c0e-6f0b-4b7e-9d0c-5d1f5a1c2b3d'
const supplier = '12241459-1535-0216-0000-3a2b1c0d9e8f'
const phrases = ['zahnarzt münchen', 'c++ kurs', 'notdienst'].map((phrase) => ({
  key: normalize(phrase),
  phrase,
}))
const request = { id, locationCode: 1004234, language: 'de', phrases }
const data = {
  api: 'keywords_data',
  function: 'search_volume',
  se: 'google_ads',
  location_code: 1004234,
  language_code: 'de',
  keywords: phrases.map((item) => item.phrase),
  tag: id,
}
const months = [
  { year: 2026, month: 11, search_volume: 1300 },
  { year: 2026, month: 10, search_volume: 1000 },
]
const line = (keyword: string, more: object = {}) => ({
  keyword,
  spell: null,
  location_code: 1004234,
  language_code: 'de',
  search_partners: false,
  competition: 'HIGH',
  competition_index: 71,
  search_volume: 1200,
  cpc: 4.27,
  monthly_searches: months,
  ...more,
})
type Reply = { status?: number; code?: number; cost?: number; total?: number; sent?: object }
const answer = (result: unknown, reply: Reply = {}) => {
  const { status = 20000, code = 20000, cost = 0.09, sent } = reply
  const task = { id: supplier, status_code: status, cost, data: { ...data, ...sent }, result }
  return JSON.stringify({ status_code: code, cost: reply.total ?? cost, tasks: [task] })
}
const read = (raw: string) => readLocalVolume(raw, request)

await test('one task carries the place, the language and the order number', () => {
  assert.deepEqual(localVolumeBody(request), [
    {
      location_code: 1004234,
      language_code: 'de',
      keywords: ['zahnarzt münchen', 'c++ kurs', 'notdienst'],
      tag: id,
    },
  ])
})

// Google Ads answers a "%" with 40501 and prices nothing. Real answer of 25 December 2026.
await test('no encoded sign leaves, and the played supplier refuses one like the real one', async () => {
  const sent = localVolumeBody(request)
  assert.ok(sent[0]?.keywords.every((keyword) => !localVolumeSigns.test(keyword)))
  const ask = async (keywords: string[]) => {
    const raw = await simulateLocalVolume()({
      method: 'POST',
      url: apiRoot + 'keywords_data/google_ads/search_volume/live',
      ...asJson([{ ...sent[0], keywords }]),
    })
    return readLocalVolume(raw, request)
  }
  assert.equal((await ask(sent[0]?.keywords ?? [])).state, 'answered')
  assert.deepEqual(await ask(['zahnarzt', 'c%2B%2B kurs']), { state: 'refused', reason: 'rejected' })
})

await test('a plus that comes back as a space still finds its keyword, unless another one has that name', () => {
  const keysOf = (phrases: string[], names: string[]) => {
    const asked = { ...request, phrases: phrases.map((phrase) => ({ key: normalize(phrase), phrase })) }
    const found = readLocalVolume(answer(names.map((name) => line(name))), asked)
    assert.ok(found.state === 'answered')
    return found.rows.map((row) => row.key)
  }
  assert.deepEqual(keysOf(['C++ Kurs'], ['c++ kurs']), ['c++ kurs'])
  assert.deepEqual(keysOf(['C++ Kurs'], ['c   kurs']), ['c++ kurs'])
  assert.deepEqual(keysOf(['C++ Kurs', 'c kurs'], ['c++ kurs', 'c kurs']), ['c++ kurs', 'c kurs'])
  // Two keywords could be meant. No value is better than a wrong one.
  assert.deepEqual(keysOf(['C++ Kurs', 'C+ Kurs'], ['c kurs']), ['c kurs'])
})

await test('a figure, zero and no figure stay apart, a missing keyword has no row', () => {
  const found = read(
    answer([
      line('zahnarzt münchen'),
      line('c++ kurs', { search_volume: 0, monthly_searches: null, cpc: null }),
      line('fremd', { search_volume: null, competition_index: null, monthly_searches: null }),
    ]),
  )
  assert.ok(found.state === 'answered')
  assert.deepEqual(found.receipt, { taskId: supplier, externalUsd: '0.09' })
  assert.deepEqual(found.rows, [
    {
      key: 'zahnarzt münchen',
      volume: 1200,
      competition: 71,
      cpc: 427,
      trend: [
        { month: '2026-10-01', volume: 1000 },
        { month: '2026-11-01', volume: 1300 },
      ],
      spelled: null,
    },
    { key: 'c++ kurs', volume: 0, competition: 71, cpc: null, trend: [], spelled: null },
    // Foreign and repeated rows reach the database, which leaves them out and counts them.
    { key: 'fremd', volume: null, competition: null, cpc: null, trend: [], spelled: null },
  ])
  const none = read(answer(null, { status: 40102 }))
  assert.ok(none.state === 'answered')
  assert.deepEqual(none.rows, [])
})

await test('a corrected spelling is kept, a repeated month removes only the course', () => {
  const found = read(
    answer([
      line('zahnarzt münchen', { spell: 'zahnärzte münchen' }),
      line('notdienst', { spell: 'Notdienst', monthly_searches: [months[0], months[0]] }),
    ]),
  )
  assert.ok(found.state === 'answered')
  assert.deepEqual(
    found.rows.map((row) => [row.spelled, row.volume, row.trend.length]),
    [
      ['zahnärzte münchen', 1200, 2],
      [null, 1200, 0],
    ],
  )
})

await test('another order, place, language or amount is never taken over', () => {
  const rows = [line('notdienst')]
  for (const raw of [
    answer(rows, { sent: { tag: 'other' } }),
    answer(rows, { sent: { location_code: 1004235 } }),
    answer(rows, { sent: { language_code: 'en' } }),
    answer(rows, { total: 0.18 }),
    answer(rows, { status: 50000 }),
    answer(rows).replace('"cost":0.09', '"cost":"0.09"'),
    '<html>502</html>',
    '{}',
  ])
    assert.deepEqual(read(raw), { state: 'unclear' })
})

await test('a paid answer in an unknown shape keeps its receipt', () => {
  const paid = { state: 'unreadable', receipt: { taskId: supplier, externalUsd: '0.09' } }
  assert.deepEqual(read(answer([{ keyword: 'notdienst' }])), paid)
  assert.deepEqual(read(answer([line('notdienst', { location_code: 1 })])), paid)
  assert.deepEqual(read(answer([line('notdienst', { keyword: 7 })])), paid)
  assert.deepEqual(read(answer({ rows: [] })), paid)
  assert.deepEqual(read(answer(undefined)), paid)
})

await test('one unusable row never costs the other keywords', () => {
  const empty = { location_code: null, language_code: null, search_volume: null }
  const found = read(
    answer([
      line('zahnarzt münchen'),
      line('notdienst', { ...empty, competition_index: null, cpc: null, monthly_searches: null }),
      line('c++ kurs', { search_volume: 'many' }),
      line('zahnarzt\0', {}),
      // Half a pair breaks the storage of all the others.
      line('zahnarzt \ud83d', {}),
      { keyword: null },
    ]),
  )
  assert.ok(found.state === 'answered')
  assert.deepEqual(
    found.rows.map((row) => [row.key, row.volume, row.unread]),
    [
      ['zahnarzt münchen', 1200, undefined],
      // Google names no figure for it, which is an answer.
      ['notdienst', null, undefined],
      ['c++ kurs', null, true],
    ],
  )
})

await test('a key that changes when it is normalized again still gets its value', () => {
  // Lower case comes after NFKC, so a second pass can join a letter and its mark.
  const key = 'h\u0331'
  const found = readLocalVolume(answer([line(key)]), {
    ...request,
    phrases: [{ key, phrase: 'H\u0331' }],
  })
  assert.ok(found.state === 'answered')
  assert.deepEqual(
    found.rows.map((row) => row.key),
    [key],
  )
})

await test('only a stated cost of zero proves that nothing was bought', () => {
  const refused = (status: number, more: object = {}) => read(answer(null, { status, cost: 0, ...more }))
  for (const status of [40202, 40209, 50000])
    assert.deepEqual(refused(status), { state: 'refused', reason: 'busy' })
  assert.deepEqual(refused(40210), { state: 'refused', reason: 'balance' })
  assert.deepEqual(refused(40104), { state: 'refused', reason: 'account' })
  assert.deepEqual(refused(40501), { state: 'refused', reason: 'rejected' })
  assert.deepEqual(refused(40202, { cost: 0.09 }), { state: 'unclear' })
  assert.deepEqual(refused(40202, { total: 0.09 }), { state: 'unclear' })
  assert.deepEqual(read('{"status_code":40202}'), { state: 'unclear' })
  assert.deepEqual(read('{"status_code":40202,"cost":0,"tasks":null}'), {
    state: 'refused',
    reason: 'busy',
  })
})

await test('a receipt fits by order, place, language and number of keywords', () => {
  const order = { id, locationCode: 1004234, language: 'de', ordered: 3 }
  assert.equal(localVolumeReceipt(data, order), true)
  assert.equal(localVolumeReceipt(data, { ...order, ordered: 2 }), false)
  assert.equal(localVolumeReceipt(data, { ...order, locationCode: 1 }), false)
  assert.equal(localVolumeReceipt({ ...data, tag: 'other' }, order), false)
  assert.equal(localVolumeReceipt({ ...data, function: 'keywords_for_site' }, order), false)
})

await test('keywords that would fail the whole order are kept out of it', () => {
  for (const phrase of [
    'zahnarzt münchen',
    "women's shoes",
    'c++',
    'c#',
    'wfx e46',
    'iphoneケース',
    'a'.repeat(80),
    'c++ ' + 'a'.repeat(76),
    'eins zwei drei vier fünf sechs sieben acht neun zehn',
  ])
    assert.equal(localVolumePhrase(phrase), true, phrase)
  for (const phrase of [
    'zahnarzt, münchen',
    'zahnarzt 🦷',
    'was kostet das?',
    // Harmless once normalized, but sent as written.
    'wiesen™ schuhe',
    '𝐳𝐚𝐡𝐧𝐚𝐫𝐳𝐭 münchen',
    '100% baumwolle',
    'a'.repeat(81),
    'eins zwei drei vier fünf sechs sieben acht neun zehn elf',
  ])
    assert.equal(localVolumePhrase(phrase), false, phrase)
})
