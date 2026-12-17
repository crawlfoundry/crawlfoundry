import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AssetPath, PageRelations, ProofPath } from '@crawlfoundry/contracts/page-relations'
import type { CrawlScope } from '@crawlfoundry/contracts/fetch'
import { collect } from '@crawlfoundry/core/worker'

async function read(pages: Record<string, string | 404 | { redirect: string }>, scope?: CrawlScope) {
  const result = await collect(
    'https://studio.example',
    randomUUID(),
    100,
    ({ path }) => {
      const item = pages[path]
      assert.ok(item !== undefined, 'proof must not cause another request')
      return Promise.resolve({
        ok: true,
        path: typeof item === 'object' ? item.redirect : path,
        redirects: typeof item === 'object' ? 1 : 0,
        status: item === 404 ? 404 : 200,
        html: typeof item === 'string' ? item : '',
      })
    },
    new AbortController().signal,
    scope ? { scope } : Object.keys(pages),
  )
  assert.ok(result.ok)
  return result.details.pages
}

function alternate(lang: string, path: string) {
  return '<link rel="alternate" hreflang="' + lang + '" href="' + path + '">'
}

await test('local language evidence distinguishes unresolved targets from measured failures and missing return links', async () => {
  const [page] = await read({
    '/':
      alternate('es', '/missing') +
      alternate('pt', '/absent') +
      alternate('en', '/gone') +
      alternate('de', '/old') +
      alternate('fr', '/fr') +
      alternate('it', '/it'),
    '/gone': 404,
    '/fr': '<meta name="robots" content="noindex">',
    '/old': { redirect: '/fr' },
    '/it': '',
  })
  const r = page?.facts?.relations
  assert.deepEqual(r?.hreflang, { checked: 2, missing: 2 })
  assert.equal(r?.invalidTargets, 3)
  assert.equal(r?.openTargets, 2)
  assert.deepEqual(r?.alternates, [
    { lang: 'en', path: '/gone', state: 'broken' },
    { lang: 'de', path: '/old', state: 'redirect' },
    { lang: 'fr', path: '/fr', state: 'noindex', missingReturn: true },
    { lang: 'it', path: '/it', state: 'missing' },
    // Rule set 7 lists every alternate, unmeasured ones after the failures.
    { lang: 'es', path: '/missing', state: 'open' },
    { lang: 'pt', path: '/absent', state: 'open' },
  ])
})

await test('duplicate evidence uses complete substantial body text, omits private text and limits peer examples', async () => {
  const main = '<main><p>' + 'personal-detail '.repeat(100) + '</p></main>'
  const title = '<title>Shared</title>'
  const pages = await read({
    '/': title + main,
    '/two': title + main.replaceAll(' ', '\n'),
    '/three': main + '<aside>Other</aside>',
    '/four': main,
    '/five': main,
    '/six': main,
    '/other': main.replace('</p>', '!</p>'),
    '/tiny': 'Short',
    '/tiny2': 'Short',
  })
  const r = pages[0]?.facts?.relations
  assert.equal(r?.title, 1)
  assert.equal(r?.content, 5)
  assert.equal(r?.peers?.length, 4)
  assert.deepEqual(r?.peers?.[0], { path: '/two', fields: ['title', 'content'] })
  assert.ok(pages.slice(-3).every((page) => !page.facts?.relations?.content))
  assert.doesNotMatch(JSON.stringify(pages), /personal-detail|[a-f0-9]{64}/)
})

await test('asset and language samples obey include and exclude paths, redact alt text, and omit private locations', async () => {
  const [page] = await read(
    {
      '/':
        '<link rel="canonical" href="/other/page">' +
        alternate('es', '/other/es') +
        alternate('en', '/docs/en') +
        '<link rel="stylesheet" href="/docs/a.css"><script src="/docs/a.js"></script>' +
        '<img src="/docs/a.png" alt="personal-detail" width="100" height="80" loading="lazy">' +
        '<img src="/other/p.png"><img src="/docs/restricted/h.png"><img src="https://else.example/b.png">' +
        '<img src="/docs/a.png?q=private"><img src="/docs/admin/p.png"><img src="/docs/b.png">',
    },
    { include: ['/docs'], exclude: ['/docs/restricted'] },
  )
  assert.equal(page?.facts?.technical?.canonicalPath, null)
  const r = page?.facts?.relations
  assert.deepEqual(r?.alternates, [{ lang: 'en', path: '/docs/en', state: 'open' }])
  assert.deepEqual(r?.assets, [
    { kind: 'style', path: '/docs/a.css' },
    { kind: 'script', path: '/docs/a.js' },
    // The cache query is cut, so ?q=private is the same file. Its missing alt text wins.
    { kind: 'image', path: '/docs/a.png', alt: 'missing', width: null, height: null, lazy: false },
    { kind: 'image', path: '/docs/b.png', alt: 'missing', width: null, height: null, lazy: false },
  ])
  assert.doesNotMatch(
    JSON.stringify(page),
    /personal-detail|other|restricted|else\.example|private|admin/,
  )
})

await test('new asset evidence omits decoded private, token, session and key parts but still counts the files', async () => {
  const sensitive = [
    '/shop/private-value',
    '/img/Private-Value.png',
    '/img/%70rivate.png',
    '/img/a%2DToken.png',
    '/img/access_token~1.png',
    '/img/apiKey.png',
    '/img/x.SECRET.png',
    '/img/reset.Password.png',
    '/files/credentials.png',
  ]
  const [page] = await read({
    '/':
      '<link rel="canonical" href="/private-offers/">' +
      sensitive.map((src) => '<img src="' + src + '">').join('') +
      '<script src="/js/SESSION_ID.js"></script><script src="/js/sessionId.js"></script>' +
      '<link rel="stylesheet" href="/css/api-key.css"><link rel="stylesheet" href="/css/privacy.css">' +
      '<script src="/js/tokenizer.js"></script>' +
      '<img src="/img/monkey.png" alt="" width="4" height="3"><img src="/img/keyboard-layout.png">',
    '/private-offers/': '',
  })
  const technical = page?.facts?.technical
  assert.equal(technical?.canonicalPath, '/private-offers/')
  assert.equal(technical?.images, sensitive.length + 2)
  assert.equal(technical?.scripts, 3)
  assert.equal(technical?.stylesheets, 2)
  const r = page?.facts?.relations
  assert.deepEqual(r?.assets, [
    { kind: 'style', path: '/css/privacy.css' },
    { kind: 'script', path: '/js/tokenizer.js' },
    { kind: 'image', path: '/img/monkey.png', alt: 'empty', width: 4, height: 3, lazy: false },
    {
      kind: 'image',
      path: '/img/keyboard-layout.png',
      alt: 'missing',
      width: null,
      height: null,
      lazy: false,
    },
  ])
  assert.doesNotMatch(
    JSON.stringify(r),
    /private|secret|password|credential|session|api-?key|access_token|%70|%2d/i,
  )
})

await test('asset paths reject sensitive parts in any case or encoding and keep ordinary resources', () => {
  for (const path of [
    '/shop/private-value',
    '/img/Session-Data.css',
    '/js/auth.Token.js',
    '/img/JWT_1.png',
    '/k/Secret~Key.png',
    '/img/%73ession.png',
    '/img/a%5Fpasswd.png',
    '/img/refreshToken.png',
    '/img/x-SIGNATURE.png',
  ]) {
    assert.equal(AssetPath.safeParse(path).success, false, path)
  }
  for (const path of [
    '/css/site.min.css',
    '/img/monkey.png',
    '/js/tokenizer.js',
    '/img/privacy-hero.webp',
    '/fonts/keyboard.woff2',
    '/shop/bikes/red-1.jpg',
  ]) {
    assert.equal(AssetPath.safeParse(path).success, true, path)
  }
  // Page navigation evidence keeps its existing rule.
  assert.equal(ProofPath.safeParse('/private-offers/').success, true)
  assert.equal(AssetPath.safeParse('/private-offers/').success, false)
})

await test('legacy observations remain readable and invalid evidence is rejected', () => {
  assert.ok(PageRelations.safeParse({ title: 2, hreflang: { checked: 2, missing: 1 } }).success)
  for (const path of [
    '/admin/a.png',
    '/.env',
    '/docs/%2ehidden/a.png',
    'https://else.example/a.png',
    '/a.png?email',
    '/' + 'a/'.repeat(80),
  ]) {
    assert.equal(PageRelations.safeParse({ assets: [{ kind: 'style', path }] }).success, false)
  }
  // Rule set 7: 50 per kind. A 51st script is refused even beside other kinds.
  const scripts = (n: number) => Array.from({ length: n }, () => ({ kind: 'script', path: '/a.js' }))
  const styles = Array.from({ length: 50 }, () => ({ kind: 'style', path: '/a.css' }))
  assert.ok(PageRelations.safeParse({ assets: [...scripts(50), ...styles] }).success)
  assert.equal(PageRelations.safeParse({ assets: scripts(51) }).success, false)
  assert.ok(PageRelations.safeParse({ alternates: [{ path: '/', lang: 'de', state: 'self' }] }).success)
  assert.ok(PageRelations.safeParse({ alternates: [{ path: '/en', lang: 'en', state: 'ok' }] }).success)
})
