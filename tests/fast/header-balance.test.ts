import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HeaderBalance } from '@crawlfoundry/contracts/funds'
import { rememberedBalance } from '../../packages/core/src/header-balance.ts'
import {
  accountBalance,
  accountPace,
  later,
} from '../../packages/core/src/providers/dataforseo-client.ts'
import { balanceAmount, balanceLabel } from '../../apps/web/src/header-balance-data.ts'
import { translator } from '../../apps/web/src/messages.ts'
import { priceReply } from '../dataforseo-rates.ts'

const id = '00000000-0000-4000-8000-000000000001'
const checkedAt = new Date(2026, 11, 23, 11, 42).getTime()
const parse = (balance: unknown) => HeaderBalance.parse({ organizationId: id, balance }).balance
const plain = (text: string | null) => text?.replaceAll('\u00a0', ' ') ?? null

await test('every source shows euros and an unknown balance never reads as zero', () => {
  const de = translator('de')
  const wallet = parse({ source: 'wallet', availableCents: 124950 })
  assert.equal(plain(balanceAmount(wallet, 'de')), '1.249,50 €')
  assert.equal(plain(balanceLabel(wallet, de, 'de')), 'Guthaben · Verfügbar 1.249,50 €')
  const connect = parse({ source: 'connect', availableCents: 0, checkedAt })
  assert.equal(plain(balanceLabel(connect, de, 'de')), 'Guthaben · Verfügbar 0,00 € · Stand 11:42')
  // Cut, not rounded: 1,148.139 USD must not show as more than is left.
  const account = { source: 'supplier', amountUsd: '1148.139', checkedAt }
  const supplier = parse({ ...account, eurPerUsd: '0.921' })
  assert.equal(plain(balanceAmount(supplier, 'de')), '1.057,43 €')
  assert.equal(plain(balanceAmount(supplier, 'en')), '€1,057.43')
  assert.equal(
    plain(balanceLabel(supplier, de, 'de')),
    'Guthaben · Beim Datenanbieter 1.057,43 € · 1.148,13 USD · 1 USD = 0,921 EUR · Stand 11:42',
  )
  // Without a rate only the tip names the dollars.
  const unrated = parse({ ...account, eurPerUsd: null })
  assert.equal(balanceAmount(unrated, 'de'), null)
  assert.equal(
    plain(balanceLabel(unrated, de, 'de')),
    'Guthaben · Beim Datenanbieter 1.148,13 USD · Stand 11:42',
  )
  for (const [reason, text] of [
    ['none', 'Guthaben'],
    ['unavailable', 'Guthaben · Derzeit nicht abrufbar'],
    ['setup', 'Guthaben · Noch kein Datenanbieter eingerichtet'],
  ]) {
    const balance = parse({ source: 'unknown', reason })
    assert.equal(balanceAmount(balance, 'de'), null)
    assert.equal(balanceLabel(balance, de, 'de'), text)
  }
  assert.equal(balanceAmount(undefined, 'de'), null)
  assert.throws(() => parse({ source: 'supplier', availableCents: 100, checkedAt }))
  assert.throws(() => parse({ source: 'unknown', reason: 'none', availableCents: 0 }))
})

const login = { login: 'user@example.org', password: 'simulation-only' }
await test('the account read is free, returns only the balance and gives way to purchase checks', async () => {
  const calls: string[] = []
  const send = (reply: string) => (request: { method?: string; url: string }) => {
    calls.push(request.method + ' ' + request.url)
    return Promise.resolve(reply)
  }
  assert.equal(await accountBalance(login, send(priceReply(48.139))), '48.139')
  assert.deepEqual(calls, ['GET https://api.dataforseo.com/v3/appendix/user_data'])
  // A price list of a new shape does not matter here. A refused login or an unclear amount does.
  await assert.rejects(
    accountBalance(login, send(priceReply().replace('"balance":10', '"balance":"10"'))),
  )
  await assert.rejects(accountBalance(login, send('{"status_code":40100,"cost":0,"tasks":[]}')))
  const { perMinute } = accountPace
  accountPace.perMinute = 0
  try {
    assert.equal(await accountBalance(login, send(priceReply())), later)
    assert.equal(calls.length, 3)
  } finally {
    accountPace.perMinute = perMinute
  }
})

await test('one read serves parallel requests, stays for minutes and never crosses accounts', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: checkedAt })
  const pace = { refresh: 300_000, deferred: 60_000, keep: 3_600_000, wait: 20 }
  const remembered = rememberedBalance<string>(pace)
  const answers: (string | typeof later | null)[] = ['10', '9', null, later, '8']
  let reads = 0
  const read = () => {
    reads++
    const next = answers.shift()
    return next === undefined ? Promise.reject(new Error('offline')) : Promise.resolve(next)
  }
  const value = async (key = 'a') => (await remembered(key, read))?.value
  assert.deepEqual(await Promise.all([value(), value(), value()]), ['10', '10', '10'])
  assert.equal(reads, 1)
  t.mock.timers.tick(299_999)
  assert.equal(await value(), '10')
  assert.equal(reads, 1)
  // Due: the known amount answers at once and the new one follows.
  t.mock.timers.tick(1)
  assert.equal(await value(), '10')
  await new Promise(setImmediate)
  assert.equal(await value(), '9')
  assert.equal(reads, 2)
  // An unreadable answer keeps the last amount with its own time.
  t.mock.timers.tick(300_000)
  await value()
  await new Promise(setImmediate)
  assert.deepEqual(await remembered('a', read), { value: '9', checkedAt: checkedAt + 300_000 })
  assert.equal(reads, 3)
  // A read that gave way to purchases returns after a minute instead of five.
  t.mock.timers.tick(300_000)
  await value()
  await new Promise(setImmediate)
  t.mock.timers.tick(60_000)
  await value()
  await new Promise(setImmediate)
  assert.equal(await value(), '8')
  assert.equal(reads, 5)
  // Another account never shows the previous amount, not even while it fails.
  assert.equal(await value('b'), undefined)
  assert.equal(await value('b'), undefined)
  assert.equal(reads, 6)
  // An amount expires when the provider stays away.
  const lasting = rememberedBalance<string>(pace)
  assert.equal((await lasting('a', () => Promise.resolve('5')))?.value, '5')
  t.mock.timers.tick(3_600_000)
  assert.equal(await lasting('a', () => Promise.reject(new Error('offline'))), undefined)
})

await test('a slow provider does not hold the header', async () => {
  const pending = Promise.withResolvers<string>()
  const remembered = rememberedBalance<string>({ refresh: 60_000, deferred: 1, keep: 60_000, wait: 20 })
  assert.equal(await remembered('a', () => pending.promise), undefined)
  pending.resolve('7')
  await new Promise(setImmediate)
  assert.equal((await remembered('a', () => pending.promise))?.value, '7')
})
