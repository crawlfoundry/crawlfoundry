// A purchase compares the account of its offer with the account in use. An account that only
// was loaded again must stay the same one, or every purchase would be refused.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { checkAccount } from '@crawlfoundry/core/check-account'
import { cloudCard, cloudMarket } from '@crawlfoundry/core/cloud-metrics'
import { MarketSupplier } from '@crawlfoundry/core/market-supplier'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'

const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const ids = {
  organizationId: randomUUID(),
  workspaceId: randomUUID(),
  customerId: randomUUID(),
  grantId: randomUUID(),
  keepCopy: true,
}
const terms = { validUntil: Date.now() + 3600000, priceVersion: 1, dailyBudgetCents: 500 }
const login = 'measure@example.org'
const origin = 'https://cloud.example.org'
const epoch = randomUUID()
const card = {
  origin,
  epoch,
  approvedLoginHash: hash(login),
  connectLoginHash: hash('relay@example.org'),
  priceVersion: 2,
  riskLimitCents: 100,
  validUntil: terms.validUntil,
  eurPerUsd: '1',
}
const hosted = (raw: unknown, account?: { login: string; password: string }) =>
  cloudMarket(
    cloudCard(raw, origin, epoch),
    account,
  )({
    org: ids.organizationId,
    site: ids.workspaceId,
    customer: ids.customerId,
  })
// Everything is read from its stored form, as after a restart.
const sources: Record<string, { stored: object; load: (raw: unknown) => MarketSupplier }> = {
  played: {
    stored: {
      ...ids,
      ...terms,
      origin: 'https://market.example.test',
      bearer: 'x'.repeat(40),
      simulated: true,
      marketLinks: { maximumCents: 10, rows: 100 },
    },
    load: (raw) => MarketSupplier.parse(raw),
  },
  file: {
    stored: {
      ...ids,
      ...terms,
      provider: 'dataforseo',
      login,
      password: 'not-real',
      eurPerUsd: '1',
      marketLinks: { rows: 100 },
    },
    load: (raw) => productionSupplier.parse(raw),
  },
  cloud: { stored: card, load: (raw) => hosted(raw) },
}

for (const [name, { stored, load }] of Object.entries(sources))
  await test(`${name}: loading the same account again keeps its scope`, (context) => {
    const text = JSON.stringify(stored)
    const read = () => checkAccount(load(JSON.parse(text)), true)?.scope
    const scope = read()
    assert.match(scope ?? '', /^[a-f0-9]{64}$/)
    context.mock.timers.enable({ apis: ['Date'], now: Date.now() + 240000 })
    assert.equal(read(), scope)
  })

await test('cloud: web server and worker name the same account, a new tariff keeps it', () => {
  const scope = checkAccount(hosted(card), true)?.scope
  assert.ok(scope)
  assert.equal(checkAccount(hosted(card, { login, password: 'not-real' }), true)?.scope, scope)
  assert.equal(checkAccount(hosted({ ...card, priceVersion: 3 }), true)?.scope, scope)
  const other = { ...card, approvedLoginHash: hash('other@example.org') }
  assert.notEqual(checkAccount(hosted(other), true)?.scope, scope)
})

await test('a linked account is scoped to its installation and never passes the signing key to direct adapters', () => {
  const account = randomUUID()
  const source = MarketSupplier.parse({
    ...sources.file!.load(sources.file!.stored),
    account,
    dataforseo: {
      login: 'connect.' + account,
      password: 'sealed-test-value',
      keywords: false,
      eurPerUsd: '1',
    },
  })
  const linked = checkAccount(source, true)
  assert.ok(linked?.relay && linked.ai && linked.links)
  assert.equal(
    linked.scope,
    hash(JSON.stringify(['dataforseo/installation/v1', account, 'connect.' + account])),
  )
  assert.equal(
    checkAccount(MarketSupplier.parse({ ...source, organizationId: randomUUID() }), false)?.scope,
    linked.scope,
  )
  assert.equal(checkAccount(source, false)?.ai, false)
  assert.equal(checkAccount({ ...source, account: randomUUID() }, true), undefined)
  assert.equal(JSON.stringify(linked).includes('sealed-test-value'), false)
})
