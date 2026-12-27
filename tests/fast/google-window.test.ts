import assert from 'node:assert/strict'
import { test } from 'node:test'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import type {
  AccountList,
  GoogleChoices,
  GoogleMatch,
  GoogleProvider,
} from '@crawlfoundry/contracts/google'
import type { Connection, Provider, SourceFailure } from '@crawlfoundry/contracts/sources'
import { answeredVisit, rememberedVisit, type ConnectVisit } from '../../apps/web/src/connect-visit.ts'
import { googleRow, returnedAccount, type GoogleService } from '../../apps/web/src/google-rows.ts'

const [a, b, c] = [1, 2, 3].map((n) => '3f4b0b8e-0c53-4d0b-9d53-0c53d0b9d50' + n) as [
  string,
  string,
  string,
]
const account = (id: string, own = true, label = 'Konto') => ({
  ...{ id, label, own, shared: !own, inUse: false, createdAt: 1 },
})
const list = (provider: GoogleProvider, accounts: AccountList['accounts']): AccountList => ({
  ...{ workspaceId: WorkspaceId.parse(a), organizationId: OrganizationId.parse(b), provider },
  ...{ configured: true, testing: false, operator: false, owner: true, accounts },
})
const service = (
  provider: GoogleProvider,
  accounts: AccountList['accounts'],
  source: { provider: Provider; target?: string; restored?: boolean } | null = null,
): GoogleService => ({
  provider,
  list: list(provider, accounts),
  source: source && ({ id: c, label: 'garten.example', restored: false, ...source } as Connection),
})
const match = (id: string, target: string): GoogleMatch => ({
  ...{ account: id, target, name: target, reach: 'domain' },
})
const read = (
  accounts: AccountList['accounts'],
  matches: GoogleMatch[],
  extra: {
    current?: string
    suggestion?: GoogleMatch
    failures?: { account: string; issue: SourceFailure }[]
  } = {},
): GoogleChoices['gsc'] => ({
  ok: true,
  found: {
    ...list('gsc', accounts),
    ...{ matches, current: extra.current ?? null, failures: extra.failures ?? [] },
  },
  suggestion: extra.suggestion ?? null,
})

await test('every answer of Google leads to one state of the row', () => {
  const own = [account(a)]
  const domain = match(a, 'sc-domain:garten.example')
  const row = (choice?: GoogleChoices['gsc'], accounts = own) =>
    googleRow(service('gsc', accounts), choice)
  assert.deepEqual(row(), { state: 'searching' })
  const ready = row(read(own, [domain], { suggestion: domain }))
  assert.equal(ready.state === 'choose' && ready.best, domain)
  // Without a suggestion nothing is chosen for anybody.
  const open = row(read(own, [domain, match(a, 'https://garten.example/')]))
  assert.equal(open.state === 'choose' && open.best, undefined)
  const states = [
    [row(read([], []), []), 'missing'],
    [row(read(own, [])), 'none'],
    [row(read(own, [], { failures: [{ account: a, issue: 'access' }] })), 'expired'],
    [row(read(own, [], { failures: [{ account: a, issue: 'quota' }] })), 'failed'],
    [row({ ok: false, issue: 'unavailable' }), 'failed'],
  ] as const
  for (const [shown, state] of states) assert.equal(shown.state, state)
  // Somebody else has to renew their own access.
  const foreign = [account(b, false)]
  const lost = row(read(foreign, [], { failures: [{ account: b, issue: 'access' }] }), foreign)
  assert.deepEqual(lost, { state: 'expired', account: undefined })
})

await test('a connected service stays, a lost one is connected to the same property again', () => {
  const own = [account(a)]
  const domain = match(a, 'sc-domain:garten.example')
  const source = { provider: 'gsc' as const, target: domain.target }
  assert.deepEqual(googleRow(service('gsc', own, source), undefined), {
    ...{ state: 'linked', name: 'garten.example' },
  })
  assert.deepEqual(googleRow(service('ga4', own, { provider: 'matomo' }), undefined), {
    ...{ state: 'taken', by: 'matomo' },
  })
  const again = googleRow(
    service('gsc', own, { ...source, restored: true }),
    read(own, [domain, match(a, 'https://garten.example/')]),
  )
  assert.equal(again.state === 'choose' && again.replace, c)
  assert.deepEqual(again.state === 'choose' && again.matches, [domain])
})

await test('the account that just signed in is preferred for both services', () => {
  const services = [
    service('gsc', [account(a, true, 'Konto'), account(b, true, 'Konto 2')]),
    service('ga4', [account(c, true, 'Konto 2')]),
  ]
  assert.equal(returnedAccount(services, 'gsc', b), b)
  assert.equal(returnedAccount(services, 'ga4', b), c)
  assert.equal(returnedAccount(services, 'ga4', a), undefined)
  assert.equal(returnedAccount(services, 'gsc'), undefined)
})

await test('an answer of Google belongs to the view, the person and the website that asked', () => {
  const site = WorkspaceId.parse(a)
  const started: ConnectVisit = {
    ...{ person: 'robin', site, service: 'google', provider: 'ga4', change: false, probe: false },
    ...{ path: '/uebersicht', search: { site, tab: 'ziele' }, away: true },
  }
  const here = { person: 'robin', site, path: '/uebersicht', search: { site, tab: 'google' } } as const
  const answer = { google: 'partial', missing: 'gsc' } as const
  assert.deepEqual(answeredVisit(started, answer, here), { ...started, away: false, answer })
  // The same answer stays the same window until the address is clean.
  const open = { ...started, away: false, answer }
  assert.equal(answeredVisit(open, answer, here), open)
  // Another person, another website or a sign-in from another tab stays where the server led.
  for (const [visit, place] of [
    [started, { ...here, person: 'kim' }],
    [started, { ...here, site: WorkspaceId.parse(b) }],
    [undefined, here],
  ] as const) {
    const next = answeredVisit(visit, answer, place)
    assert.deepEqual([next?.provider, next?.search.tab, next?.person], ['gsc', 'google', place.person])
  }
  assert.equal(answeredVisit(undefined, answer, { ...here, path: '/content' }), undefined)
  const bing = answeredVisit(undefined, { bing: 'missing' }, here)
  assert.deepEqual([bing?.service, bing?.answer], ['bing', { bing: 'missing' }])

  // A reload keeps the window. Going back from the page of Google does not open it again.
  assert.deepEqual(rememberedVisit(JSON.stringify(open), false), open)
  assert.equal(rememberedVisit(JSON.stringify(started), false), undefined)
  assert.deepEqual(rememberedVisit(JSON.stringify(started), true), started)
  for (const broken of [null, '', '{', '{"person":"robin"}'])
    assert.equal(rememberedVisit(broken, true), undefined)
})
