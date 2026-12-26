// The overview of the admin area only calls well what the server has confirmed.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ConnectView } from '@crawlfoundry/contracts/connect-installation'
import type { MailSettings } from '@crawlfoundry/contracts/mail'
import type { ProviderSetting } from '@crawlfoundry/contracts/provider-settings'
import { adminChecks, mailState, marketDown, providerState } from '../../apps/web/src/admin-checks.ts'

const now = 1_800_000_000_000
const healthy = {
  backupAt: now - 5000,
  verifiedAt: now - 4000,
  worker: true,
  browser: true,
  events: [],
}
const mail: MailSettings = {
  configured: false,
  version: 0,
  host: null,
  port: null,
  security: null,
  username: null,
  sender: null,
  passwordSet: false,
  test: null,
}
const provider = (change: Partial<ProviderSetting> = {}): ProviderSetting => ({
  kind: 'dataforseo',
  version: 1,
  settings: { dailyLimitCents: 500, monthlyLimitCents: 5000 },
  secretSet: true,
  hint: null,
  updatedAt: now,
  priceVersion: null,
  validUntil: null,
  testedAt: now,
  testOutcome: 'ok',
  usage: { dayCents: 0, monthCents: 0 },
  ...change,
})
const read = (items: ProviderSetting[] = []) => ({ items, fallback: [] })
const ids = (input: Parameters<typeof adminChecks>[0]) =>
  adminChecks(input, now).problems.map((problem) => problem.id)

await test('a source that could not be read is neither a problem nor healthy', () => {
  const all = adminChecks({ status: healthy, providers: read(), mail }, now)
  assert.deepEqual([all.complete, all.problems.length], [true, 0])
  const none = adminChecks({ status: undefined, providers: undefined, mail: undefined }, now)
  assert.equal(none.complete, false)
  for (const check of [none.services, none.backup, none.providers, none.mail])
    assert.deepEqual(check, { state: 'adUnread', tone: 'amber' })
})

await test('urgent problems come first and a silent worker hides its follow-up', () => {
  const status = { ...healthy, backupAt: null, verifiedAt: null, worker: false, browser: false }
  assert.deepEqual(ids({ status, providers: read(), mail }), ['worker', 'backup'])
  assert.deepEqual(ids({ status: { ...healthy, browser: false }, providers: read(), mail }), ['browser'])
  const failed = { ...healthy, events: [{ event: 'backup_failed' as const, at: now, by: null }] }
  assert.deepEqual(ids({ status: failed, providers: read(), mail }), ['backup'])
})

await test('a stopped purchase service counts once an account for SEO data exists', () => {
  const market = (state: 'ready' | 'stopped' | 'missing', items = [provider()]) => ({
    ...read(items),
    market: state,
  })
  for (const state of ['stopped', 'missing'] as const) {
    const checks = adminChecks({ status: healthy, providers: market(state), mail }, now)
    assert.deepEqual(
      checks.problems.map(({ id, tone }) => [id, tone]),
      [['market', 'red']],
    )
    assert.equal(checks.providers.state, 'adDisturbed')
    assert.deepEqual(ids({ status: healthy, providers: market(state, []), mail }), [])
  }
  assert.equal(marketDown({ ...market('stopped', []), fallback: ['dataforseo'] }), 'stopped')
  assert.equal(marketDown(market('ready')), undefined)
  // Local development does not report the service.
  assert.equal(marketDown(read([provider()])), undefined)
  assert.equal(providerState(provider(), false, 'stopped').state, 'adMarketOff')
})

await test('providers report a refused access and a reached limit, never a deliberate stop', () => {
  const stop = provider({ settings: { dailyLimitCents: 0, monthlyLimitCents: 0 } })
  assert.equal(providerState(stop, false).tone, 'teal')
  const full = provider({ usage: { dayCents: 500, monthCents: 600 } })
  assert.deepEqual(ids({ status: healthy, providers: read([full]), mail }), ['dataforseo-limit'])
  const refused = provider({ testOutcome: 'auth' })
  assert.deepEqual(ids({ status: healthy, providers: read([refused]), mail }), ['dataforseo'])
  assert.equal(providerState(undefined, true).state, 'prvFile')
  assert.equal(mailState(mail).state, 'prvOff')
})

await test('a stopped balance names its own reason and never asks for money without need', () => {
  const connect = (link: Partial<NonNullable<ConnectView['link']>>): ConnectView => ({
    at: now,
    available: true,
    reachable: true,
    attempt: null,
    link: {
      id: '00000000-0000-4000-8000-000000000001',
      payer: 'Studio Nord',
      state: 'active',
      ended: null,
      since: now,
      contactAt: now,
      availableCents: 0,
      stopped: null,
      fundsUrl: null,
      monthlyLimit: 10000,
      payerLimit: 10000,
      products: [],
      ...link,
    },
    monthCents: 0,
    waiting: 0,
    organizations: [],
    uses: {},
    sources: {
      data: { source: 'connect', revision: 1, login: null },
      answers: { source: 'own_key', revision: 0, stored: false },
    },
  })
  const title = (link: Parameters<typeof connect>[0]) =>
    adminChecks({ status: healthy, providers: read(), mail, connect: connect(link) }, now).problems.map(
      (problem) => problem.title,
    )
  assert.deepEqual(title({ stopped: 'held' }), ['cnHeld'])
  assert.deepEqual(title({ stopped: 'debt' }), ['cnDebt'])
  assert.deepEqual(title({ stopped: 'balance' }), ['cnEmpty'])
  assert.deepEqual(title({ stopped: 'month', availableCents: 5000 }), ['cnMonthFull'])
  // Nobody here can end a break in sales, and an ended connection buys nothing.
  assert.deepEqual(title({ stopped: 'sales' }), [])
  assert.deepEqual(title({ state: 'ended', ended: 'payer' }), [])
  // The state of the connection comes before the balance.
  assert.deepEqual(title({ state: 'paused', stopped: 'held' }), ['cnPaused'])
})
