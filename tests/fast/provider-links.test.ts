import assert from 'node:assert/strict'
import test from 'node:test'
import { ProviderKind } from '@crawlfoundry/contracts/provider-settings'
import {
  accessPage,
  answerAccount,
  googlePages,
  marketAccount,
  pageWords,
  paymentLinks,
  providerLinks,
  serviceLinks,
  type LinkPage,
  type ProviderPages,
} from '../../apps/web/src/provider-links.ts'
import { messages } from '../../apps/web/src/messages.ts'
import { problemPage } from '../../apps/web/src/provider-problem.ts'

const hosts = {
  dataforseo: ['app.dataforseo.com'],
  seranking: ['online.seranking.com'],
  openai: ['platform.openai.com'],
  gemini: ['aistudio.google.com'],
  anthropic: ['platform.claude.com'],
  perplexity: ['console.perplexity.ai'],
  openrouter: ['openrouter.ai'],
  crux: ['console.cloud.google.com'],
  bing: ['www.bing.com'],
  google: ['console.cloud.google.com', 'myaccount.google.com'],
  searchConsole: ['search.google.com'],
  analytics: ['analytics.google.com'],
  cloudflare: ['dash.cloudflare.com'],
  umami: ['cloud.umami.is'],
  plausible: ['plausible.io'],
  github: ['github.com'],
  'polar test': ['sandbox.polar.sh'],
  'polar live': ['polar.sh'],
  'stripe test': ['dashboard.stripe.com'],
  'stripe live': ['dashboard.stripe.com'],
}
const payments = Object.entries(paymentLinks).flatMap(([provider, modes]) =>
  Object.entries<ProviderPages>(modes).map(([mode, pages]) => [provider + ' ' + mode, pages] as const),
)
const all: (readonly [string, ProviderPages | null])[] = [
  ...Object.entries<ProviderPages | null>(providerLinks),
  ...Object.entries<ProviderPages>(serviceLinks),
  ...payments,
]
// Cloudflare fills in its own form. The link holds this fixed right to read and nothing else.
const readOnly = {
  permissionGroupKeys: '[{"key":"account_analytics","type":"read"}]',
  accountId: '*',
  zoneId: 'all',
  name: 'Crawl Foundry',
}
const isPage = (key: string): key is LinkPage => Object.hasOwn(pageWords, key)
const pagesOf = (pages: ProviderPages) => Object.entries(pages).filter(([key]) => key !== 'name')

await test('only an identified direct order links to the account that refused it', () => {
  assert.deepEqual(marketAccount({ failure: 'account', supplier: 'dataforseo' }), {
    supplier: 'dataforseo',
    need: 'access',
  })
  assert.deepEqual(marketAccount({ reason: 'refused', supplier: 'seranking' }), {
    supplier: 'seranking',
    need: 'access',
  })
  assert.deepEqual(marketAccount({ reason: 'balance', supplier: 'seranking' }), {
    supplier: 'seranking',
    need: 'credits',
  })
  assert.equal(marketAccount({ failure: 'balance' }), undefined)
  assert.equal(marketAccount({ failure: 'busy', supplier: 'dataforseo' }), undefined)
  for (const channel of ['cloud', 'connect'])
    assert.equal(marketAccount({ channel, reason: 'balance', supplier: 'seranking' }), undefined)
})

await test('every provider with an account leads to its access', () => {
  for (const kind of ProviderKind.options) {
    const pages: ProviderPages | null = providerLinks[kind]
    // Google completes searches without an account.
    if (kind === 'autocomplete') assert.equal(pages, null)
    else assert.ok(pages && accessPage(pages), kind)
  }
  for (const [name, pages] of payments) assert.equal(accessPage(pages), 'key', name)
})

await test('every address is encrypted, free of data and at the host of its provider', () => {
  assert.deepEqual(
    all.flatMap(([name, pages]) => (pages ? [name] : [])),
    Object.keys(hosts),
  )
  for (const [name, pages] of all)
    for (const [page, address] of pagesOf(pages ?? { name: '' })) {
      const url = new URL(address)
      const at = name + ' ' + page
      assert.ok(isPage(page), at)
      assert.equal(url.protocol, 'https:', at)
      assert.ok(hosts[name as keyof typeof hosts].includes(url.host), at + ' ' + url.host)
      assert.equal(url.username + url.password + url.hash, '', at)
      assert.deepEqual(
        Object.fromEntries(url.searchParams),
        at === 'cloudflare token' ? readOnly : {},
        at,
      )
      const [german, english] = messages[pageWords[page]]
      assert.ok(german.includes('{name}') && english.includes('{name}'), at)
    }
})

await test('test and live accounts for payments never share an address', () => {
  for (const { test: trial, live } of Object.values(paymentLinks)) {
    const real = new Set<string>(pagesOf(live).map(([, address]) => address))
    for (const [page, address] of pagesOf(trial)) assert.ok(!real.has(address), page)
  }
  for (const [page, address] of pagesOf(paymentLinks.stripe.test))
    assert.match(new URL(address).pathname, /^\/test(?:\/|$)/, page)
})

await test('a refused answer leads to the account it was asked with', () => {
  const of = (
    providers: Parameters<typeof answerAccount>[0]['providers'],
    reason: 'balance' | 'empty',
  ) => answerAccount({ providers, reason })
  assert.deepEqual(of(['openrouter'], 'balance'), { supplier: 'openrouter', need: 'credits' })
  assert.deepEqual(of(['google_ai_mode', 'chatgpt_app'], 'balance'), {
    supplier: 'dataforseo',
    need: 'credits',
  })
  // Two accounts, no account and a reason that nobody settles there.
  assert.equal(of(['openai', 'gemini'], 'balance'), undefined)
  assert.equal(of(['local'], 'balance'), undefined)
  assert.equal(of(['openai'], 'empty'), undefined)
  for (const page of Object.values(googlePages)) assert.ok(providerLinks.google[page])
})

await test('an empty account links to its credit, else to the account itself', () => {
  assert.deepEqual(problemPage(providerLinks.openrouter, 'balance'), {
    page: 'credits',
    words: 'lkCredits',
  })
  assert.deepEqual(problemPage(providerLinks.dataforseo, 'balance'), {
    page: 'access',
    words: 'lkAccount',
  })
  assert.deepEqual(problemPage(providerLinks.openrouter, 'key_limit'), {
    page: 'key',
    words: 'lkAccount',
  })
  // The link to a new key stands at the field already.
  assert.equal(problemPage(providerLinks.openrouter, 'invalid_key'), undefined)
  assert.equal(problemPage(providerLinks.openrouter, 'unavailable'), undefined)
  assert.equal(problemPage(providerLinks.autocomplete, 'balance'), undefined)
})
