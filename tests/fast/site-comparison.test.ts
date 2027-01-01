// Pages of the website beside pages of its competitors: what is counted on a page, how it is
// judged and what the pages of a website say together.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  comparedSite,
  ComparedMeasure,
  rateMeasure,
  type ComparedFacts,
} from '@crawlfoundry/contracts/site-comparison'
import { comparedPage } from '@crawlfoundry/core/site-comparisons'

const origin = 'https://garten.auditfixture'
const page = (html: string, more: object = {}) =>
  comparedPage({ ok: true, path: '/', status: 200, redirects: 0, elapsed: 90, html, ...more }, origin)
const good = `<!doctype html><html lang="de"><head><title>Gartenhaus kaufen</title>
  <meta name="description" content="Gartenhäuser aus Holz"><link rel="stylesheet" href="/a.css">
  <script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"G"}</script>
  <script src="/a.js"></script></head><body><h1>Gartenhaus</h1><p>Holz für den Garten</p>
  <img src="/a.jpg" alt="Haus"><img src="/b.jpg" alt="">
  <a href="/lauben">Lauben</a><a href="/lauben#oben">Lauben</a><a href="/saunen?farbe=rot">Rot</a>
  <a href="https://10.0.0.1/admin">Intern</a><a href="https://fremd.auditfixture/">Fremd</a>
  <a href="/">Start</a><a href="/prospekt.pdf">Prospekt</a></body></html>`
const rated = (facts: ComparedFacts) =>
  Object.fromEntries(ComparedMeasure.options.map((measure) => [measure, rateMeasure(facts, measure)]))

await test('a page is counted from its HTML alone', () => {
  const { facts, empty, links } = page(good, { response: { ttfb: 240, transferred: 900 } })
  assert.equal(empty, false)
  assert.partialDeepStrictEqual(facts, {
    ...{ ms: 240, scripts: 1, styles: 1, images: 2, missingAlt: 0, titles: 1, descriptions: 1 },
    ...{ headings: 1, structured: 1, noindex: false, rules: [] },
  })
  assert.equal(facts.bytes, Buffer.byteLength(good))
  assert.deepEqual(rated(facts), {
    ...{ response: 'good', size: 'good', files: null, title: 'good', description: 'good' },
    ...{ heading: 'good', structured: 'good', images: 'good', index: 'good' },
  })
  // Only addresses of the same website that the crawler may open, each once.
  assert.deepEqual(links, ['/lauben'])
})
await test('only rules of the audit judge a page', () => {
  const { facts } = page(
    `<title></title><meta name="robots" content="noindex"><h1>Eins</h1><h1>Zwei</h1><p>Text</p>
     <img src="/a.jpg"><!--${'x'.repeat(500_000)}-->`,
    { response: { ttfb: 1900, transferred: 1 } },
  )
  assert.deepEqual(rated(facts), {
    ...{ response: 'poor', size: 'medium', files: null, title: 'poor', description: 'medium' },
    // Structured data is a chance and no duty.
    ...{ heading: 'medium', structured: null, images: 'medium', index: 'medium' },
  })
  // One slow answer is rated on the shown scale, but is no finding of the audit.
  assert.ok(!facts.rules.some((rule) => rule.startsWith('response_')))
  for (const [ms, rating] of [
    [800, 'good'],
    [801, 'medium'],
    [1800, 'medium'],
    [1801, 'poor'],
    [null, null],
  ] as const)
    assert.equal(rateMeasure({ ...facts, ms }, 'response'), rating)
  // Without a measured first byte the whole answer counts, never a zero.
  assert.equal(page(good).facts.ms, 90)
  assert.equal(page(good, { elapsed: undefined }).facts.ms, null)
  // Scripts probably write a page without a word.
  assert.equal(page('<title>App</title><div id="root"></div><script src="/a.js"></script>').empty, true)
})
await test('a base address of another website brings no foreign links', () => {
  const { links } = page(
    '<base href="https://10.0.0.1/"><p>Text</p><a href="admin">A</a><a href="//169.254.169.254/x">B</a>',
  )
  assert.deepEqual(links, [])
})
await test('the pages of a website are summed up', () => {
  const base = page(good).facts
  const read = (change: Partial<ComparedFacts>) => ({
    ...{ state: 'read' as const, reason: null, facts: { ...base, ...change } },
  })
  const robots = { state: 'unreachable' as const, reason: 'robots' as const, facts: null }
  const site = comparedSite({ host: 'garten.auditfixture', own: true }, [
    read({ ms: 200, bytes: 1000 }),
    read({ ms: 900, bytes: 3000, titles: 0, rules: ['response_slow', 'title_missing'] }),
    read({ ms: 400, bytes: 2000, rules: ['alt_missing'] }),
    robots,
  ])
  assert.deepEqual([site.total, site.done, site.read, site.reason], [4, 4, 3, null])
  assert.deepEqual(site.measures.response, { value: 400, rating: 'good', good: 2, medium: 1, poor: 0 })
  assert.deepEqual(site.measures.files, { value: 4, rating: null, good: 0, medium: 0, poor: 0 })
  assert.deepEqual(site.measures.title, { value: 2, rating: 'poor', good: 2, medium: 0, poor: 1 })
  assert.deepEqual(site.pages, { good: 1, medium: 1, poor: 1 })
  assert.deepEqual(site.findings, [
    { rule: 'title_missing', severity: 'error', pages: 1 },
    { rule: 'response_slow', severity: 'warning', pages: 1 },
    { rule: 'alt_missing', severity: 'warning', pages: 1 },
  ])
  const none = comparedSite({ host: 'b.auditfixture', own: false }, [robots])
  assert.deepEqual(
    [none.reason, none.measures.title.value, none.measures.title.rating],
    ['robots', null, null],
  )
  // Nobody knows yet why, as long as pages are waiting.
  const waiting = { state: 'waiting' as const, reason: null, facts: null }
  assert.equal(comparedSite({ host: 'b.auditfixture', own: false }, [robots, waiting]).reason, null)
})
