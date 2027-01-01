import assert from 'node:assert/strict'
import { test } from 'node:test'
import vm from 'node:vm'
import { aiCampaigns, aiService } from '@crawlfoundry/contracts/ai-services'
import { label } from '../../packages/core/src/providers/external-analytics.ts'
import { trackingScript } from '../../apps/server/src/tracker.ts'

await test('an AI service is known by host, campaign value and the name a tool reports', () => {
  for (const [value, id] of [
    ['https://chatgpt.com/', 'chatgpt'],
    ['chatgpt.com', 'chatgpt'],
    ['www.perplexity.ai', 'perplexity'],
    ['Microsoft Copilot', 'copilot'],
    ['gemini.google.com', 'gemini'],
  ] as const)
    assert.equal(aiService(value)?.id, id, value)
  for (const value of ['google.com', 'notchatgpt.com', 'chatgpt.com.evil.example', 'constructor', ''])
    assert.equal(aiService(value), undefined, value)
})

await test('analytics tools keep the names of AI services and still drop free campaign values', () => {
  for (const name of [
    'ChatGPT',
    'Perplexity',
    'Claude',
    'Gemini',
    'Copilot',
    'Grok',
    'DeepSeek',
    'Mistral',
  ])
    assert.equal(label('referrer', name, 'garten.example', 'token'), name)
  assert.equal(label('referrer', 'Kunde Gartenprobe', 'garten.example', 'token'), undefined)
})

function firstView(address: string, referrer: string) {
  const url = new URL(address)
  class Script {
    nonce = ''
    src = 'https://foundry.example/script'
    dataset = {
      websiteId: 'site',
      cfHost: url.hostname,
      crawlFoundryVerification: 'proof',
      cfConsent: 'granted',
    }
  }
  const window: Record<string, unknown> = { addEventListener() {}, setInterval: () => 1 }
  vm.runInNewContext(trackingScript, {
    window,
    location: url,
    navigator: {},
    URL,
    URLSearchParams,
    AbortController,
    HTMLScriptElement: Script,
    CustomEvent: class {},
    requestAnimationFrame() {},
    clearInterval() {},
    document: {
      currentScript: new Script(),
      addEventListener() {},
      createElement: () => new Script(),
      head: { appendChild() {} },
    },
  })
  const send = window.crawlFoundrySend as (type: string, data: object) => Record<string, unknown>
  return send('event', { website: 'site', url: address, referrer })
}

await test('own tracking turns only known utm_source values into a referrer', () => {
  const page = 'https://garten.example/ratgeber'
  assert.equal(firstView(page + '?utm_source=chatgpt.com', '').referrer, 'https://chatgpt.com')
  assert.equal(firstView(page + '?utm_source=Perplexity', '').referrer, aiCampaigns.perplexity)
  for (const query of ['', '?utm_source=kunde-4711', '?utm_source=constructor', '?utm_source=__proto__'])
    assert.equal('referrer' in firstView(page + query, ''), false, query)
  // A real referrer wins, and a click inside the website is no new arrival.
  assert.equal(
    firstView(page + '?utm_source=chatgpt.com', 'https://www.bing.com/x').referrer,
    'https://www.bing.com',
  )
  assert.equal('referrer' in firstView(page + '?utm_source=chatgpt.com', page), false)
  assert.equal(JSON.stringify(firstView(page + '?utm_source=chatgpt.com', '')).includes('utm'), false)
})
