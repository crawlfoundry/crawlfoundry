import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SpeedReading, speedState, speedValue } from '@crawlfoundry/contracts/chrome-speed'
import { ProviderError } from '@crawlfoundry/core'
import { chromeHistory } from '@crawlfoundry/core/chrome-ux'
import { probeProvider } from '@crawlfoundry/core/provider-settings'
import {
  speedChange,
  speedCourse,
  speedDays,
  speedOf,
  speedPlace,
} from '@crawlfoundry/contracts/chrome-speed'
import { speedText } from '../../apps/web/src/chrome-speed-data.ts'
import { roundTicks } from '../../apps/web/src/competitors-data.ts'
import { chromeKey, chromeReport, refusal } from '../chrome-ux.ts'

const origin = 'https://garten.example'
const newest = '2026-12-19'
const report = (sites = {}) =>
  chromeReport(
    { [origin]: { ALL: { lcp: [2900, null, 2400], cls: [0.2, null, 0.05] } }, ...sites },
    newest,
  )
const issue = (expected: string) => (error: unknown) =>
  error instanceof ProviderError && error.issue === expected

await test('forty weeks of one address come in one free request with the key in a header', async () => {
  const { send, calls } = report()
  const found = await chromeHistory(send, chromeKey, { origin }, 'all')
  assert.deepEqual(found, {
    empty: false,
    // The middle week had too few visits. It is a gap and no zero.
    weeks: [
      { from: '2026-11-08', to: '2026-12-05', metrics: { lcp: [2900, 800, 50], cls: [0.2, 800, 50] } },
      { from: '2026-11-22', to: '2026-12-19', metrics: { lcp: [2400, 800, 50], cls: [0.05, 800, 50] } },
    ],
  })
  const [call] = calls
  assert.equal(call?.request.url, 'https://chromeuxreport.googleapis.com/v1/records:queryHistoryRecord')
  assert.ok(!JSON.stringify([call.request.url, call.request.body]).includes(chromeKey))
  assert.deepEqual(JSON.parse(call.request.body ?? ''), {
    origin,
    metrics: [
      'largest_contentful_paint',
      'interaction_to_next_paint',
      'cumulative_layout_shift',
      'first_contentful_paint',
      'experimental_time_to_first_byte',
    ],
    collectionPeriodCount: 40,
  })
})
await test('kinds of devices and pages are asked apart', async () => {
  const page = origin + '/beet?art=rose'
  const { send, calls } = report({ [page]: { PHONE: { lcp: [1800] } } })
  const found = await chromeHistory(send, chromeKey, { url: page }, 'phone')
  assert.equal(found?.weeks.length, 1)
  assert.partialDeepStrictEqual(JSON.parse(calls[0]?.request.body ?? ''), {
    url: page,
    formFactor: 'PHONE',
  })
})
await test('too few visits are no failure, and a week without values is not today', async () => {
  const { send } = report({ 'https://leer.example': { ALL: { lcp: [2100, null] } } })
  assert.equal(await chromeHistory(send, chromeKey, { origin: 'https://klein.example' }, 'all'), null)
  const ended = await chromeHistory(send, chromeKey, { origin: 'https://leer.example' }, 'all')
  assert.deepEqual([ended?.empty, ended?.weeks.length], [true, 1])
})
await test('a wrong key, a used-up quota and a broken answer keep their reason', async () => {
  const api = report()
  await assert.rejects(chromeHistory(api.send, 'wrong-key-0000000', { origin }, 'all'), issue('setup'))
  for (const [error, expected] of [
    [refusal(429, 'RESOURCE_EXHAUSTED', 'Quota exceeded'), 'quota'],
    [refusal(403, 'PERMISSION_DENIED', 'Forbidden'), 'access'],
    [refusal(503, 'UNAVAILABLE', 'Down'), 'unavailable'],
  ] as const) {
    api.fail(error)
    await assert.rejects(chromeHistory(api.send, chromeKey, { origin }, 'all'), issue(expected))
  }
  const broken = () => Promise.resolve('{"record":{}}')
  await assert.rejects(chromeHistory(broken, chromeKey, { origin }, 'all'), issue('invalid'))
})
await test('the operator tests the key with one free question', async () => {
  const { send, calls } = chromeReport({ 'https://web.dev': { ALL: { lcp: [1200] } } }, newest)
  const profile = (key: string) => ({ ai: {}, chrome: { key } })
  assert.equal(await probeProvider('crux', profile(chromeKey), send), 'ok')
  assert.equal(await probeProvider('crux', profile('wrong-key-0000000'), send), 'auth')
  assert.equal(calls.length, 2)
  // Microsoft offers no such question, so nothing is sent.
  const bing = { ai: {}, bing: { clientId: 'client-for-tests', clientSecret: 'secret-for-tests' } }
  assert.equal(await probeProvider('bing', bing, send), 'invalid')
  assert.equal(calls.length, 2)
})
await test('a reading says what is missing instead of zero', () => {
  const reading = (value: object) =>
    SpeedReading.parse({
      ...{ device: 'all', origin: null, checkedAt: 1, reason: null, weeks: [] },
      ...value,
    })
  const week = { from: '2026-11-22', to: newest, metrics: { inp: [240, 700, null] } }
  assert.equal(speedState(false, undefined), 'not_set_up')
  assert.equal(speedState(true, undefined), 'never_read')
  assert.equal(speedState(true, reading({ reason: 'empty' })), 'too_few_visits')
  assert.equal(speedState(true, reading({ reason: 'quota' })), 'failed')
  // Older weeks stay when the last request failed.
  assert.equal(speedState(true, reading({ reason: 'quota', weeks: [week] })), 'measured')
  const [newestWeek] = reading({ weeks: [week] }).weeks
  assert.deepEqual(speedValue(newestWeek, 'inp'), { p75: 240, rating: 'medium', good: 0.7, poor: null })
  assert.equal(speedValue(newestWeek, 'lcp'), null)
})
await test('a missing week stays a gap in the course', () => {
  const week = (to: string, lcp: number) => ({
    from: to,
    to,
    metrics: { lcp: [lcp, null, null] as never },
  })
  const weeks = [week('2026-12-19', 2400), week('2026-12-05', 2900)]
  const days = speedDays(weeks.map(({ to }) => to))
  assert.deepEqual(days, ['2026-12-05', '2026-12-12', '2026-12-19'])
  const course = speedCourse(days, speedOf(weeks, 'lcp'))
  assert.deepEqual(course, [2900, null, 2400])
  assert.equal(speedChange(course), -500)
  assert.equal(speedChange([null, 2400]), null)
  assert.deepEqual(speedDays([]), [])
  // No more weeks than the course has room for, counted back from the newest one.
  assert.deepEqual(speedDays(['2026-12-19', '2025-01-04'], 2), ['2026-12-12', '2026-12-19'])
})

await test('the place among competitors counts websites with a value, equal ones share it', () => {
  const place = (...values: (number | null)[]) =>
    speedPlace(values.map((value, i) => ({ own: i === 0, value })))
  assert.deepEqual(place(2400, 1900, 2400, null), { place: 2, of: 3 })
  assert.equal(place(2400), null)
  assert.equal(place(null, 1900, 2100), null)
})

await test('the axis of a chart names round values around the course', () => {
  assert.deepEqual(roundTicks([2100, 2500, 4300], 100), [2000, 2500, 3000, 3500, 4000, 4500])
  assert.deepEqual(roundTicks([200], 10), [200, 210])
  assert.deepEqual(roundTicks([], 100), [0, 100])
})

await test('a rounded loading time never hides that a limit is passed', () => {
  assert.equal(speedText('lcp', 2440, 'de'), '2,4\u00a0s')
  assert.equal(speedText('lcp', 2504, 'de'), '2,504\u00a0s')
  assert.equal(speedText('lcp', 2540, 'en'), '2.54\u00a0s')
  assert.equal(speedText('inp', 186.4, 'de'), '186\u00a0ms')
  assert.equal(speedText('cls', 0.1, 'de'), '0,10')
})
