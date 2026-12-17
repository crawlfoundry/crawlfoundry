import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { collect } from '@crawlfoundry/core/worker'

async function capture(
  pages: Record<string, string | 404 | { redirect: string }>,
  resolve?: (path: string) => string,
) {
  const result = await collect(
    'https://studio.example',
    randomUUID(),
    100,
    ({ path }) => {
      const item = pages[path]
      assert.ok(item !== undefined, 'relations must never enqueue additional pages')
      return Promise.resolve({
        ok: true,
        path: typeof item === 'object' ? item.redirect : path,
        redirects: typeof item === 'object' ? 1 : 0,
        status: item === 404 ? 404 : 200,
        html: typeof item === 'string' ? item : '',
      })
    },
    new AbortController().signal,
    Object.keys(pages),
    resolve,
  )
  assert.ok(result.ok)
  assert.doesNotMatch(
    JSON.stringify(result.details),
    /internal@example|secret-note|hidden\.example|[a-f0-9]{64}/,
  )
  return (path: string) => result.details.pages.find((p) => p.path === path)?.facts?.relations
}

const canonical = (path: string) => '<link rel="canonical" href="' + path + '">'
const alternate = (lang: string, path: string) =>
  '<link rel="alternate" hreflang="' + lang + '" href="' + path + '">'

await test('canonical checks distinguish a measured failure, redirect and noindex from an unmeasured target', async () => {
  const read = await capture({
    '/': canonical('/error'),
    '/error': 404,
    '/private-target': '<meta name="robots" content="noindex">',
    '/blocked': canonical('/private-target'),
    '/ok': canonical('/'),
    '/old': { redirect: '/ok' },
    '/moved': canonical('/old'),
    '/unchecked': canonical('/missing'),
    '/several': canonical('/error') + canonical('/ok'),
  })
  assert.equal(read('/')?.canonical, 'broken')
  assert.equal(read('/blocked')?.canonical, 'noindex')
  assert.equal(read('/ok')?.canonical, 'ok')
  assert.equal(read('/moved')?.canonical, 'redirect')
  assert.equal(read('/unchecked'), undefined)
  assert.equal(read('/several'), undefined)
})

await test('hreflang compares distinct measured peers, excludes self, external and incomplete targets, and respects export aliases', async () => {
  const read = await capture(
    {
      '/':
        alternate('en', '/en') +
        alternate('en-US', '/en') +
        alternate('fr', '/fr') +
        alternate('de', '/') +
        alternate('es', '/missing') +
        alternate('it', 'https://hidden.example/it') +
        alternate('pt', '/error') +
        alternate('ja', '/large'),
      '/en': alternate('x-default', '/index.html') + canonical('/index.html'),
      '/fr': '',
      '/error': 404,
      // One more than alternateProofLimit (512) leaves the list incomplete.
      '/large': Array.from({ length: 513 }, (_, i) => alternate('es', '/es-' + i)).join(''),
    },
    (path) => (path === '/index.html' ? '/' : path),
  )
  assert.deepEqual(read('/')?.hreflang, { checked: 2, missing: 1 })
  // Rule set 7 keeps the correct pair as 'ok' evidence.
  assert.deepEqual(read('/en'), {
    hreflang: { checked: 1, missing: 0 },
    canonical: 'ok',
    alternates: [{ path: '/', lang: 'x-default', state: 'ok' }],
  })
})

await test('counts compare complete single values without retaining raw headings, sensitive text or fingerprints', async () => {
  const text = 'Common prefix '.repeat(50)
  const shared = '<meta name="description" content="internal@example">'
  const read = await capture({
    '/': '<title>Same  title</title>' + shared + '<h1>secret-note</h1>',
    '/two': '<title>Same title</title>' + shared + '<h1>secret-note</h1>',
    '/three': '<title>Same title</title>' + shared + shared + '<h1>secret-note</h1><h1>Other</h1>',
    '/four': '<title>' + text + 'A</title><h1>' + text + 'A</h1>',
    '/five': '<title>' + text + 'B</title><h1>' + text + 'B</h1>',
  })
  assert.deepEqual(read('/'), {
    title: 2,
    description: 1,
    h1: 1,
    peers: [
      { path: '/two', fields: ['title', 'description', 'h1'] },
      { path: '/three', fields: ['title'] },
    ],
  })
  assert.deepEqual(read('/three'), {
    title: 2,
    peers: [
      { path: '/', fields: ['title'] },
      { path: '/two', fields: ['title'] },
    ],
  })
  assert.equal(read('/four'), undefined)
  assert.equal(read('/five'), undefined)
})
