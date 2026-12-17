import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import {
  Rule as Rules,
  largeHtmlBytes,
  repeatedLinkMinimum,
  ruleCategory,
  ruleVersion,
  ruleLevel,
  ruleSeverity,
  type Observations,
  type Rule,
} from '@crawlfoundry/contracts/evidence'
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
    return {
      rules: page.issues.map((i) => i.rule),
      relations: page.facts?.relations,
      links: page.facts?.links,
    }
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
  assert.match(sql, /data\.rule_matches\(\(value->>'ruleVersion'\)::int,4,/)
  const template = await readFile(
    new URL('../../packages/database/migrations/audit_rule_template.sql', import.meta.url),
    'utf8',
  )
  assert.equal(ruleVersion, 13)
  // Rule set 9 adds rules from hsts_missing on (rule_set_nine.sql, audit-rules-nine.test.ts),
  // rule set 10 from external_link_broken on (rule_set_ten.sql, audit-rules-ten.test.ts),
  // rule set 11 from rendered_content_delta on (rule_set_eleven.sql, render-sampling.test.ts),
  // rule set 12 from http_redirect_missing on (rule_set_twelve.sql, site-hosts.test.ts),
  // rule set 13 from device_content_delta on (rule_set_thirteen.sql, device-crawl.test.ts).
  const before = Rules.options.slice(0, Rules.options.indexOf('hsts_missing'))
  assert.match(template, new RegExp("\\{content,words\\}'\\)::integer>=" + thinContentWords + '\\b'))
  assert.match(template, /data\.rule_matches\(\(value->>'ruleVersion'\)::int,6,/)
  // Rule set 6 changes the link target counts and the thin threshold only.
  const changed = ['link_broken', 'link_redirect', 'link_noindex', 'link_canonical', 'link_nofollow']
  const comparable = /earlier IN \(5,6\) AND later IN \(5,6\) AND k IN \(([^)]*)\)/
    .exec(template)?.[1]
    ?.match(/[a-z_]+/g)
  assert.deepEqual(
    comparable?.toSorted(),
    before
      .slice(before.indexOf('title_long'))
      .filter((rule) => !changed.includes(rule))
      .toSorted(),
  )
  // Rule sets 7 and 8 only widen what is crawled and kept as proof. Every rule stays
  // comparable with rule set 6, so a rerun shows no artificial new findings.
  const lenient = await readFile(
    new URL('../../packages/database/migrations/crawl_query.sql', import.meta.url),
    'utf8',
  )
  assert.match(lenient, /data\.rule_matches\(\(value->>'ruleVersion'\)::int,8,/)
  const body = /FUNCTION data\.rule_matches[\s\S]*?\$\$;/.exec(lenient)?.[0] ?? ''
  const groups = [
    ...body.matchAll(
      /earlier IN \(([\d,]+)\) AND later IN \([\d,]+\) AND k (?:IN \(([^)]*)\)|='([a-z_]+)')/g,
    ),
  ]
  const withSeven = new Set(
    groups
      .filter((g) => ['6', '7', '8'].every((version) => g[1]?.split(',').includes(version)))
      .flatMap((g) => (g[2] ?? g[3] ?? '').match(/[a-z_]+/g) ?? []),
  )
  assert.deepEqual([...withSeven].toSorted(), [...before].toSorted())
  const depth = await readFile(
    new URL('../../packages/database/migrations/audit_rule_depth.sql', import.meta.url),
    'utf8',
  )
  assert.match(depth, /data\.rule_matches\(\(value->>'ruleVersion'\)::int,5,/)
  // Every earlier rule has a stored proof count and the same severity in SQL.
  for (const rule of before) assert.ok(depth.includes("'" + rule + "'"), rule)
  const errors = /'severity',CASE WHEN rule IN \(([^)]*)\)/.exec(depth)?.[1]?.match(/[a-z_]+/g)
  assert.deepEqual(
    errors?.toSorted(),
    before.filter((rule) => ruleSeverity(rule) === 'error').toSorted(),
  )
})

await test('rule set 5 links, anchors and security come from the fetched pages only', async () => {
  const link = (path: string, text: string, extra = '') =>
    '<a href="' + path + '"' + extra + '>' + text + '</a>'
  const body = (inner: string) =>
    '<main><p>' + 'Garten '.repeat(contentWordMinimum) + inner + '</p></main>'
  const read = await audit({
    '/':
      head(
        'Gartenstudio Start',
        '<nav>' + link('/gone', 'Archiv') + link('/old', 'Alt') + link('/hidden', 'Intern') + '</nav>',
      ) +
      body(
        link('/a', 'Fahrräder') +
          link('/b', 'Fahrräder') +
          link('/copy', 'Kopie') +
          link('/a', 'Mehr') +
          link('/a', '', ' rel="nofollow"') +
          link('javascript:void(0)', 'Menü') +
          '<img src="http://cdn.example/a.png" alt="Bild" width="2" height="2">' +
          '<form action="http://forms.example/send"></form>',
      ),
    '/a': head('Fahrräder im Überblick') + body(link('/', 'Startseite')),
    '/b': head('Zubehör und Ersatzteile') + body(''),
    '/gone': 404,
    '/old': { redirect: '/a', hops: 1 },
    '/hidden': head('Intern', '<meta name="robots" content="noindex">'),
    '/copy': head('Kopie', '<link rel="canonical" href="/a">'),
    '/orphan': head('Nicht verlinkt') + body(link('/', 'Startseite')),
    '/large': head('Große Seite') + '<p>' + link('/a', 'Räder') + 'a'.repeat(largeHtmlBytes) + '</p>',
  })
  const home = read('/').rules
  for (const rule of [
    'link_broken',
    'link_redirect',
    'link_noindex',
    'link_canonical',
    'link_nofollow',
    'anchor_empty',
    'anchor_generic',
    'anchor_conflict',
    'mixed_content',
    'form_insecure',
    'link_script',
    'title_heading_same',
    'canonical_missing',
  ] as const)
    assert.ok(has(home, rule), rule)
  // The start page has no incoming count. Each other page counts distinct sources.
  assert.ok(!has(home, 'links_orphan'))
  assert.ok(has(read('/orphan').rules, 'links_orphan'))
  assert.ok(has(read('/b').rules, 'links_weak'))
  assert.ok(!has(read('/a').rules, 'links_weak'))
  // A content link exists on every page except /b, which has enough text to expect one.
  assert.ok(has(read('/b').rules, 'link_body_missing'))
  assert.ok(!has(read('/a').rules, 'link_body_missing'))
  assert.ok(has(read('/large').rules, 'html_large'))
  assert.ok(!has(read('/hidden').rules, 'links_orphan'))
  assert.equal(ruleSeverity('link_broken'), 'error')
  assert.equal(ruleLevel('anchor_generic'), 'info')
  assert.equal(ruleSeverity('anchor_generic'), 'warning')
  assert.equal(ruleCategory('mixed_content'), 'security')
})

await test('rule set 5 metadata, sitemap and markup checks use stored observations', () => {
  const base: Observations = {
    titles: 1,
    title: 'Kurz',
    headings: 1,
    descriptions: 1,
    description: 'Kurz',
    language: true,
    missingAlt: 0,
    noindex: true,
    canonicals: 1,
    fromSitemap: true,
    technical: {
      canonical: 'internal',
      canonicalPath: '/main',
      lang: 'de',
      alternates: 2,
      invalidAlternates: 1,
      defaultAlternate: false,
      nofollow: true,
      viewport: true,
      images: 1,
      emptyAlt: 0,
      unsizedImages: 1,
      lazyImages: 0,
      scripts: 0,
      stylesheets: 0,
      titleChars: 4,
      descriptionChars: 4,
      bytes: 1000,
      encoding: true,
    },
    structured: {
      blocks: 1,
      malformed: 0,
      untyped: 1,
      skipped: 0,
      entities: 1,
      unknown: 0,
      types: ['Product'],
      profiles: { version: 1, checked: 1, limited: 0, affected: 1, hints: { 'Product.offers': 1 } },
    },
  }
  const rules = (facts: Observations, version?: number) => check(facts, version).map((i) => i.rule)
  assert.deepEqual(rules(base), [
    'noindex',
    'title_short',
    'description_short',
    'text_encoding',
    'robots_nofollow',
    'hreflang_invalid',
    'hreflang_self',
    'sitemap_noindex',
    'sitemap_canonical',
    'image_unsized',
    'structured_fields',
    'structured_untyped',
    // Rule set 10: two languages without an x-default alternate.
    'hreflang_default',
  ])
  const long = { ...base, technical: { ...base.technical!, titleChars: 61, descriptionChars: 161 } }
  assert.ok(rules(long).includes('title_long') && rules(long).includes('description_long'))
  // Older captures never report a rule of set 5.
  assert.deepEqual(rules(base, 4), ['noindex'])
})

await test('rule set 6 counts a repeated link once and content links per page', async () => {
  const link = (path: string, text: string, extra = '') =>
    '<a href="' + path + '"' + extra + '>' + text + '</a>'
  // Navigation and footer on every page, plus a cookie notice that is plain content.
  const frame =
    '<nav>' +
    link('/old', 'Alt') +
    link('/partner', 'Partner', ' rel="nofollow"') +
    '</nav>' +
    '<div class="consent">' +
    link('/cookies', 'Cookie-Einstellungen') +
    '</div>' +
    '<footer>' +
    link('/cancel', 'Vertrag kündigen') +
    '</footer>'
  const page = (title: string, inner = '') =>
    head(title, frame) + '<main><p>' + 'Garten '.repeat(contentWordMinimum) + inner + '</p></main>'
  const hidden = head('Intern', '<meta name="robots" content="noindex">')
  const read = await audit({
    '/': page('Gartenstudio Start', link('/a', 'Fahrräder')),
    '/a': page('Fahrräder im Überblick', link('/intern', 'Intern')),
    '/b': page('Zubehör und Ersatzteile', link('/intern', 'Intern')),
    '/c': page('Werkstatt und Service'),
    '/d': page('Kontakt und Anfahrt'),
    '/new': page('Neue Adresse'),
    '/old': { redirect: '/new', hops: 1 },
    '/partner': page('Partner und Marken'),
    '/cookies': hidden,
    '/cancel': hidden,
    '/intern': hidden,
  })
  const home = read('/')
  for (const rule of ['link_noindex', 'link_redirect', 'link_nofollow'] as const)
    assert.ok(has(home.rules, rule), rule)
  assert.equal(home.links?.noindex, 2)
  assert.deepEqual(home.links?.repeated, [
    { path: '/old', pages: 7, states: ['redirect'] },
    { path: '/partner', pages: 7, states: ['nofollow'] },
    { path: '/cookies', pages: 7, states: ['noindex'] },
    { path: '/cancel', pages: 7, states: ['noindex'] },
  ])
  // Other pages carry the same links but are not reported again.
  for (const path of ['/c', '/d', '/new']) {
    const other = read(path)
    for (const rule of ['link_noindex', 'link_redirect', 'link_nofollow'] as const)
      assert.ok(!has(other.rules, rule), path + ' ' + rule)
    assert.equal(other.links?.repeated, undefined)
  }
  // A content link on fewer than three pages counts on each of them.
  assert.ok(repeatedLinkMinimum > 2)
  for (const path of ['/a', '/b']) {
    const other = read(path)
    assert.ok(has(other.rules, 'link_noindex'), path)
    assert.equal(other.links?.noindex, 1)
    assert.ok(!has(other.rules, 'link_redirect'), path)
  }
  // Incoming links still count every page that carries the template.
  assert.equal(read('/new').links?.incoming, 6)
})

await test('rule set 6 reports main text below 150 words, older captures keep 50', async () => {
  assert.equal(thinContentWords, 150)
  const read = await audit({
    '/': head('Start') + words(thinContentWords),
    '/short': head('Kurz') + words(thinContentWords - 1),
    '/medium': head('Mittel') + words(80),
  })
  assert.ok(!has(read('/').rules, 'content_thin'))
  assert.ok(has(read('/short').rules, 'content_thin'))
  assert.ok(has(read('/medium').rules, 'content_thin'))
  // A queued capture of rule set 5 is rechecked with its own threshold.
  const facts: Observations = {
    titles: 1,
    title: 'Mittel',
    headings: 1,
    descriptions: 1,
    description: 'Mittel',
    language: true,
    missingAlt: 0,
    noindex: false,
    canonicals: 0,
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
      titleChars: 6,
      descriptionChars: 6,
    },
    content: {
      words: 80,
      sentences: 1,
      paragraphs: 1,
      longestParagraph: 80,
      subheadings: 0,
      lists: 0,
      main: true,
    },
  }
  const thin = (version: number) =>
    has(
      check(facts, version).map((i) => i.rule),
      'content_thin',
    )
  assert.equal(thin(6), true)
  assert.equal(thin(5), false)
  assert.equal(thin(4), false)
})

await test('coverage is partial only when the page limit, run time or an abort cut the run', async () => {
  const pages: Record<string, string> = {
    '/': head('Start', '<a href="/a">A</a><a href="/b">B</a><a href="/blocked">C</a>'),
    '/a': head('Seite A'),
    '/b': head('Seite B'),
  }
  const fetch = ({ path }: { path: string }) =>
    Promise.resolve(
      pages[path] === undefined
        ? ({ ok: false, reason: 'robots' } as const)
        : { ok: true as const, path, redirects: 0, status: 200, html: pages[path] },
    )
  const small = await collect(
    'https://studio.example',
    randomUUID(),
    100,
    fetch,
    new AbortController().signal,
    {},
  )
  assert.ok(small.ok)
  assert.equal(small.details.pages.length, 3)
  // A site below the page limit with a skipped path is still complete.
  assert.equal(small.crawl.stop, 'skipped')
  assert.equal(small.coverage, 'complete')
  const cut = await collect(
    'https://studio.example',
    randomUUID(),
    2,
    fetch,
    new AbortController().signal,
    {},
  )
  assert.ok(cut.ok)
  assert.equal(cut.crawl.stop, 'limit')
  assert.equal(cut.coverage, 'partial')
  const late = await collect(
    'https://studio.example',
    randomUUID(),
    100,
    fetch,
    new AbortController().signal,
    {
      stopAt: Date.now() - 1,
    },
  )
  assert.ok(late.ok)
  assert.equal(late.crawl.stop, 'time')
  assert.equal(late.coverage, 'partial')
})
