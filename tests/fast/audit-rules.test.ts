import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { ruleSeverity, type Rule } from '@crawlfoundry/contracts/evidence'
import { contentWordMinimum, thinContentWords } from '@crawlfoundry/contracts/page-relations'
import { collect } from '@crawlfoundry/core/worker'
import { check } from '../../packages/core/src/rules.ts'

type Item = string | 404 | { redirect: string; hops: number }
const html = (item: Item | undefined) => (typeof item === 'string' ? item : '')
async function audit(pages: Record<string, Item>) {
  const result = await collect(
    'https://studio.example',
    randomUUID(),
    100,
    ({ path }) => {
      const item = pages[path]
      assert.ok(item !== undefined, 'rules must not request additional pages')
      return Promise.resolve({
        ok: true,
        path: typeof item === 'object' ? item.redirect : path,
        redirects: typeof item === 'object' ? item.hops : 0,
        status: item === 404 ? 404 : 200,
        html: typeof item === 'object' ? html(pages[item.redirect]) : html(item),
      })
    },
    new AbortController().signal,
    Object.keys(pages),
  )
  assert.ok(result.ok)
  // The worker accepts a capture only if every finding follows from the stored observations.
  for (const page of result.details.pages)
    if (page.facts) assert.deepEqual(page.issues, check(page.facts))
  return (path: string) => {
    const page = result.details.pages.find((p) => p.path === path)
    assert.ok(page, path)
    return { rules: page.issues.map((i) => i.rule), relations: page.facts?.relations }
  }
}
const has = (rules: Rule[], rule: Rule) => rules.includes(rule)
const head = (title: string, extra = '') =>
  '<html lang="de"><title>' +
  title +
  '</title><meta name="description" content="' +
  title +
  '"><h1>' +
  title +
  '</h1>' +
  extra
const words = (n: number, word = 'Garten') => '<main><p>' + (word + ' ').repeat(n) + '</p></main>'

await test('measured canonical and language targets become findings, unmeasured ones do not', async () => {
  const alternate = (lang: string, path: string) =>
    '<link rel="alternate" hreflang="' + lang + '" href="' + path + '">'
  const read = await audit({
    '/': head('Start', '<link rel="canonical" href="/gone">'),
    '/gone': 404,
    '/de': head('Deutsch', alternate('en', '/en') + alternate('fr', '/fr')),
    '/en': head('English', alternate('de', '/de')),
    '/fr': head('Français'),
    '/open': head('Open', '<link rel="canonical" href="/never">' + alternate('it', '/unknown')),
    '/foreign': head('Foreign', alternate('es', 'https://other.example/es')),
    '/broken-language': head('Broken', alternate('pt', '/gone')),
  })
  assert.ok(has(read('/').rules, 'canonical_target'))
  assert.equal(ruleSeverity('canonical_target'), 'error')
  const de = read('/de')
  assert.ok(has(de.rules, 'hreflang_return'))
  assert.ok(!has(de.rules, 'hreflang_target'))
  assert.equal(de.relations?.unverified, undefined)
  assert.ok(!has(read('/en').rules, 'hreflang_return'))
  assert.ok(has(read('/broken-language').rules, 'hreflang_target'))
  // A target that was never fetched is neither a failure nor a pass.
  const open = read('/open')
  assert.deepEqual(
    open.rules.filter((r) => ['canonical_target', 'hreflang_target', 'hreflang_return'].includes(r)),
    [],
  )
  assert.equal(open.relations?.unverified, true)
  assert.equal(read('/foreign').relations?.unverified, true)
})

await test('duplicates compare only indexable pages and substantial main text', async () => {
  const text = words(contentWordMinimum)
  const read = await audit({
    '/': head('Same') + text,
    '/two': head('Same') + text,
    '/variant': head('Same', '<link rel="canonical" href="/">') + text,
    '/unlisted': head('Same', '<meta name="robots" content="noindex">') + text,
    '/short': head('Short') + words(contentWordMinimum - 1),
    '/short2': head('Short') + words(contentWordMinimum - 1),
  })
  for (const rule of [
    'title_duplicate',
    'description_duplicate',
    'heading_duplicate',
    'content_duplicate',
  ] as const)
    assert.ok(has(read('/').rules, rule), rule)
  assert.equal(read('/').relations?.title, 1)
  assert.deepEqual(read('/').relations?.peers?.[0], {
    path: '/two',
    fields: ['title', 'description', 'h1', 'content'],
  })
  assert.ok(!read('/variant').rules.some((r) => r.endsWith('_duplicate')))
  assert.ok(!read('/unlisted').rules.some((r) => r.endsWith('_duplicate')))
  assert.ok(has(read('/short').rules, 'title_duplicate'))
  assert.ok(!has(read('/short').rules, 'content_duplicate'))
})

await test('redirect chains, meta refresh and thin main content need a suitable basis', async () => {
  const read = await audit({
    '/': head('Start') + words(thinContentWords),
    '/old': { redirect: '/new', hops: 2 },
    '/moved': { redirect: '/new', hops: 1 },
    '/new': head('New') + words(thinContentWords),
    '/single': { redirect: '/target', hops: 1 },
    '/target': head('Target') + words(thinContentWords),
    '/refresh': head('Refresh', '<meta http-equiv="Refresh" content="0; url=/">') + words(80),
    '/noscript': head('Noscript', '<noscript><meta http-equiv="refresh" content="0"></noscript>'),
    '/thin': head('Thin') + words(3),
    '/empty': head('Empty') + '<main></main>',
    '/shell': head('Shell') + '<main></main><script src="/app.js"></script>',
    '/layout': head('Layout') + '<div>Two words</div>',
    '/hidden': head('Hidden', '<meta name="robots" content="noindex">') + words(3),
  })
  const target = read('/new')
  assert.ok(has(target.rules, 'redirect_chain'))
  assert.equal(target.relations?.chains, 1)
  assert.deepEqual(target.relations?.redirects, [
    { path: '/old', hops: 2 },
    { path: '/moved', hops: 1 },
  ])
  assert.ok(!has(read('/target').rules, 'redirect_chain'))
  assert.deepEqual(read('/target').relations?.redirects, [{ path: '/single', hops: 1 }])
  assert.ok(has(read('/refresh').rules, 'meta_refresh'))
  assert.ok(!has(read('/noscript').rules, 'meta_refresh'))
  assert.ok(!has(read('/').rules, 'content_thin'))
  assert.ok(has(read('/thin').rules, 'content_thin'))
  assert.ok(has(read('/empty').rules, 'content_thin'))
  // A script may fill an empty main area. Without a main area there is no basis.
  assert.ok(!has(read('/shell').rules, 'content_thin'))
  assert.ok(!has(read('/layout').rules, 'content_thin'))
  assert.ok(!has(read('/hidden').rules, 'content_thin'))
})

await test('historical rule versions never report rules they did not measure', async () => {
  const read = await audit({
    '/': head('Same', '<meta http-equiv="refresh" content="5">') + words(3),
    '/two': head('Same'),
  })
  assert.ok(has(read('/').rules, 'title_duplicate'))
  const facts = {
    titles: 1,
    title: 'Same',
    headings: 1,
    descriptions: 1,
    description: 'Same',
    language: true,
    missingAlt: 0,
    noindex: false,
    canonicals: 0,
    relations: { title: 1, h1: 1, description: 1, chains: 1 },
    technical: {
      canonical: 'none',
      canonicalPath: null,
      lang: 'de',
      alternates: 0,
      invalidAlternates: 0,
      defaultAlternate: false,
      nofollow: false,
      viewport: true,
      images: 0,
      emptyAlt: 0,
      unsizedImages: 0,
      lazyImages: 0,
      scripts: 0,
      stylesheets: 0,
      titleChars: 4,
      descriptionChars: 4,
      refresh: true,
    },
    content: {
      words: 3,
      sentences: 1,
      paragraphs: 1,
      longestParagraph: 3,
      subheadings: 0,
      lists: 0,
      main: true,
    },
  } as const
  assert.deepEqual(check(facts, 3), [])
  assert.deepEqual(check(facts, 2), [])
  assert.deepEqual(
    check(facts, 4).map((i) => i.rule),
    [
      'title_duplicate',
      'description_duplicate',
      'heading_duplicate',
      'redirect_chain',
      'meta_refresh',
      'content_thin',
    ],
  )
})

await test('the recheck uses the same thresholds as the parser', async () => {
  const sql = await readFile(
    new URL('../../packages/database/migrations/audit_rules.sql', import.meta.url),
    'utf8',
  )
  assert.match(sql, new RegExp("\\{content,words\\}'\\)::integer>=" + contentWordMinimum + '\\b'))
  assert.match(sql, new RegExp("\\{content,words\\}'\\)::integer>=" + thinContentWords + '\\b'))
  assert.match(sql, /data\.rule_matches\(\(value->>'ruleVersion'\)::int,4,/)
})
