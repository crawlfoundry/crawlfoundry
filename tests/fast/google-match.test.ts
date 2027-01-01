import assert from 'node:assert/strict'
import { test } from 'node:test'
import { propertyReach, type GoogleFound } from '@crawlfoundry/contracts/google'
import { ProviderResponse } from '@crawlfoundry/core/providers'
import { accountName, freeName, preselected } from '../../apps/web/src/google-match.ts'

await test('a property only counts for the hosts and pages it really covers', () => {
  const rows: [string, string, ReturnType<typeof propertyReach>][] = [
    ['sc-domain:x-werk1.example', 'www.x-werk1.example', 'domain'],
    ['sc-domain:x-werk1.example', 'x-werk1.example', 'domain'],
    ['sc-domain:x-werk1.example', 'shop.x-werk1.example', 'domain'],
    ['sc-domain:www.x-werk1.example', 'x-werk1.example', null],
    ['sc-domain:werk1.example', 'x-werk1.example', null],
    ['sc-domain:bücher.example', 'www.xn--bcher-kva.example', 'domain'],
    ['sc-domain:xn--bcher-kva.example', 'xn--bcher-kva.example', 'domain'],
    ['https://bücher.example/', 'xn--bcher-kva.example', 'https'],
    ['https://www.x-werk1.example/', 'www.x-werk1.example', 'https'],
    ['https://www.x-werk1.example/', 'x-werk1.example', null],
    ['https://x-werk1.example/', 'www.x-werk1.example', null],
    ['http://www.x-werk1.example/', 'www.x-werk1.example', 'http'],
    ['https://www.x-werk1.example/shop/', 'www.x-werk1.example', 'part'],
    ['kein Eintrag', 'x-werk1.example', null],
  ]
  for (const [property, domain, reach] of rows)
    assert.equal(propertyReach(property, domain), reach, property + ' für ' + domain)
})

const [a, b] = ['3f4b0b8e-0c53-4d0b-9d53-0c53d0b9d501', '3f4b0b8e-0c53-4d0b-9d53-0c53d0b9d502'] as const
const found = (matches: GoogleFound['matches'], current: string | null = null) =>
  ({ matches, current }) as GoogleFound
const domain = { target: 'sc-domain:x.de', name: 'sc-domain:x.de', reach: 'domain' as const }

await test('the best property is preselected, a part or an ambiguous choice never is', () => {
  const part = {
    account: a,
    target: 'https://x.de/shop/',
    name: 'https://x.de/shop/',
    reach: 'part' as const,
  }
  assert.equal(preselected(found([part])), undefined)
  assert.equal(preselected(found([{ ...domain, account: b }, part]))?.account, b)
  // The account that just signed in goes first, for the same property only.
  const both = found([
    { ...domain, account: a },
    { ...domain, account: b },
  ])
  assert.equal(preselected(both, undefined, b)?.account, b)
  // Two Analytics properties for one host cannot be told apart.
  const stream = { account: a, target: '42', name: 'Shop', reach: null }
  assert.equal(preselected(found([stream]))?.target, '42')
  assert.equal(preselected(found([stream, { ...stream, target: '43' }])), undefined)
})
await test('a replacement keeps the property and leaves the account in use alone', () => {
  const both = found(
    [
      { ...domain, account: a },
      { ...domain, account: b },
    ],
    a,
  )
  assert.equal(preselected(both, domain.target)?.account, b)
  assert.equal(preselected(found([{ ...domain, account: a }], a), domain.target), undefined)
  assert.equal(preselected(both, 'https://x.de/'), undefined)
})
await test('accounts carry a readable name without a date unless two share it', () => {
  const account = (id: string, label: string) => ({
    id,
    label,
    shared: false,
    own: true,
    inUse: false,
    createdAt: Date.UTC(2026, 11, 15),
  })
  const list = [account(a, 'Google-Konto von Mia'), account(b, 'Agentur')]
  assert.equal(accountName(list[0]!, list, 'de'), 'Google-Konto von Mia')
  assert.match(accountName(list[0]!, [list[0]!, account(b, list[0]!.label)], 'de'), / · 15\.12\.2026$/)
  assert.equal(freeName('Google-Konto von Mia', list), 'Google-Konto von Mia 2')
  assert.ok(freeName('x'.repeat(400), []).length <= 100)
})
await test('a refusal by Google names a used quota or a disabled API, not lost access', () => {
  const issue = (body: unknown, status = 403) => new ProviderResponse(status, JSON.stringify(body)).issue
  assert.equal(issue({ error: { errors: [{ reason: 'quotaExceeded' }] } }), 'quota')
  assert.equal(issue({ error: { errors: [{ reason: 'userRateLimitExceeded' }] } }), 'quota')
  assert.equal(issue({ error: { status: 'RESOURCE_EXHAUSTED' } }), 'quota')
  assert.equal(issue({ error: { errors: [{ reason: 'accessNotConfigured' }] } }), 'setup')
  assert.equal(issue({ error: { details: [{ reason: 'SERVICE_DISABLED' }] } }), 'setup')
  assert.equal(issue({ error: { errors: [{ reason: 'forbidden' }] } }), 'access')
  assert.equal(issue({ error: { errors: 'x' } }), 'access')
  assert.equal(new ProviderResponse(403).issue, 'access')
  assert.equal(new ProviderResponse(429).issue, 'quota')
})
