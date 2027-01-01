import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import {
  Rule as Rules,
  largeHtmlBytes,
  pageLinkLimit,
  repeatedLinkMinimum,
  ruleCategory,
  ruleComparable,
  ruleVersion,
  ruleLevel,
  ruleSeverity,
  type Observations,
  type Rule,
} from '@crawlfoundry/contracts/evidence'
import { contentWordMinimum, thinContentWords } from '@crawlfoundry/contracts/page-relations'
import { foldWhitespace } from '@crawlfoundry/contracts/whitespace'
import { collect } from '@crawlfoundry/core/worker'
import { pageLabels, parse } from '../../packages/core/src/page-parser.ts'
import { pageLinks } from '../../packages/core/src/link-checks.ts'
import { analyze, check } from '../../packages/core/src/rules.ts'

await test('headings and links share the text available on a page', () => {
  const root = parse('<h1>Shop <a href="/new">News</a></h1><a href="/more">More</a>').childNodes[0]
  assert.ok(root && 'tagName' in root)
  const body = root.childNodes.find((node) => 'tagName' in node && node.tagName === 'body')
  assert.ok(body && 'tagName' in body)
  const [heading, more] = body.childNodes
  assert.ok(heading && 'tagName' in heading && more && 'tagName' in more)
  const news = heading.childNodes[1]
  assert.ok(news && 'tagName' in news)
  const audit = pageLabels('audit', 11)
  assert.equal(audit.collect(news), 'News')
  assert.equal(audit.collect(heading), 'Shop Ne')
  assert.equal(audit.collect(more), '')
  const monitor = pageLabels('monitor', 6)
  assert.equal(monitor.collect(news), 'News')
  assert.equal(monitor.collect(more), 'Mo')
})

await test('decorative links do not need a name, visible links do', () => {
  for (const [url, rule] of [
    ['/inside', 'anchor_empty'],
    ['https://outside.example/', 'external_anchor_empty'],
  ] as const) {
    const reported = (hidden: string) =>
      analyze(
        '<a href="' + url + '" aria-hidden="' + hidden + '"></a>',
        'https://studio.example',
        '/',
      ).issues.some((issue) => issue.rule === rule)
    assert.equal(reported('true'), false)
    assert.equal(reported('false'), true)
  }
})

await test('language versions and trailing slash variants do not invent findings', async () => {
  const read = await audit({
    '/': '<html lang="de"><h1>Studio</h1><a href="/info">Info</a></html>',
    '/info': null,
    '/info/': '<html lang="en"><h1>Studio</h1></html>',
    '/extra': '<html lang="de"><h1>Studio</h1></html>',
  })
  assert.ok(read('/').rules.includes('heading_duplicate'))
  assert.ok(!read('/info/').rules.includes('heading_duplicate'))
  assert.equal(read('/info/').links?.incoming, 1)
  assert.ok(!read('/extra').links?.incoming)
})

await test('article text keeps emoji and joins spaces across lines', () => {
  const prefix = 'Rose '.repeat(6553) + 'ab'
  assert.equal(foldWhitespace(prefix + '🌹\u2003\nRose', 'line'), prefix + '🌹 Rose')
  assert.equal(foldWhitespace(prefix + '\u00a0\nRose'), prefix + ' Rose')
  assert.equal(foldWhitespace(prefix + '\u{E0001}\tRose', 'excerpt'), prefix + ' Rose')
})

await test('an article directory keeps its heading and link captions', () => {
  const site = 'https://studio.example'
  const title = 'Growing roses, planting bulbs and keeping your garden in bloom from spring to autumn'
  const captions = Array.from(
    { length: 20_001 },
    (_, i) => 'Article ' + String(i).padStart(5, '0') + ' - ' + title,
  )
  assert.equal(captions[0]?.length, 100)
  const entries = captions.map((text, i) => '<a href="/news/' + i + '">' + text + '</a>')
  const page = '<h1>All articles</h1>' + entries.join('')
  const { facts, issues, links } = analyze(page, site, '/')
  assert.equal(facts.headings, 1)
  assert.equal(
    issues.some(({ rule }) => rule === 'heading_missing'),
    false,
  )
  assert.deepEqual(
    links.map((link) => link.anchor),
    captions.slice(0, pageLinkLimit),
  )
  const monitored = pageLinks(page, site)
  assert.deepEqual(
    monitored.map((link) => link.anchor),
    captions,
  )
})

await test('an indented caption keeps its last word', () => {
  const page = '<a href="/p"><span>New</span>' + ' '.repeat(490) + '<b>Running shoes</b></a>'
  assert.equal(analyze(page, 'https://studio.example', '/').links[0]?.anchor, 'New Running shoes')
})

await test('extra spaces in a long article keep the same content and topics', () => {
  const article = 'Roses grow in sunny gardens. '.repeat(1200)
  const read = (text: string) =>
    analyze('<main><p>' + text + 'Contact garden@example.org</p></main>', 'https://studio.example', '/')
      .signals
  const plain = read(article)
  const wrapped = read(article.replaceAll(' ', '   '))
  assert.ok(plain.content)
  assert.equal(wrapped.content, plain.content)
  assert.equal(wrapped.profile, plain.profile)
})

await test('a legacy catalogue keeps the text of its colored paragraphs', () => {
  const page = Array.from(
    { length: 200 },
    (_, i) => '<p><font color="#' + String(i).padStart(6, '0') + '">Rose',
  ).join('')
  assert.equal(analyze(page, 'https://studio.example', '/').facts.content?.words, 200)
})

await test('Googlebot restrictions preserve their source and leave general rules separate', () => {
  const header = { noindex: false, nofollow: true, googlebot: { noindex: true, nofollow: false } }
  const { facts } = analyze('<meta name="googlebot" content="none">', 'https://studio.example', '/', {
    robots: header,
  })
  assert.equal(facts.noindex, false)
  assert.equal(facts.technical?.nofollow, true)
  const google = { noindex: true, nofollow: false }
  const headerOnly = analyze('', 'https://studio.example', '/', {
    robots: { noindex: false, nofollow: false, googlebot: google },
  }).facts
  assert.ok(check(headerOnly).some((issue) => issue.rule === 'noindex'))
  assert.deepEqual(headerOnly.technical?.robots, {
    header: { noindex: false, nofollow: false, googlebot: google },
  })
  assert.deepEqual(facts.technical?.robots?.header, header)
  assert.deepEqual(facts.technical?.robots?.meta?.googlebot, { noindex: true, nofollow: true })
  for (const rule of ['noindex', 'robots_nofollow'])
    assert.ok(check(facts).some((issue) => issue.rule === rule))
})

await test('headings, text and robot directives keep their meaning across inline formatting', () => {
  const paragraph = 'Water the roses in the evening. '.repeat(120)
  const { facts } = analyze(
    '<meta name="robots" content="max-image-preview  :  none, nofollow">' +
      '<h1>Planting <em>roses</em></h1><p class="guide" lang="en">' +
      paragraph +
      '</p>',
    'https://studio.example',
    '/',
  )
  assert.equal(facts.noindex, false)
  assert.equal(facts.technical?.nofollow, true)
  assert.equal(facts.headings, 1)
  assert.equal(facts.content?.words, 722)
})

await test('links in a footer keep their placement inside navigation', () => {
  const page = '<footer><nav><a href="/news">News</a><a href="/shop">Shop</a></nav></footer>'
  const { links } = analyze(page, 'https://studio.example', '/')
  assert.deepEqual(
    links.map((link) => link.placement),
    ['footer', 'footer'],
  )
})

await test('50,001 simple images stay a lower bound and the next page is still reported', async () => {
  const result = await collect(
    'https://studio.example',
    randomUUID(),
    2,
    ({ path }) =>
      Promise.resolve({
        ok: true,
        path,
        status: 200,
        redirects: 0,
        html: path === '/' ? '<img>'.repeat(50_001) + '<a href="/next">Next</a>' : '<title>Next</title>',
      }),
    new AbortController().signal,
  )
  assert.ok(result.ok)
  const [large, next] = result.details.pages
  assert.equal(large?.facts?.technical?.images, 50_000)
  assert.equal(large?.facts?.technical?.unsizedImages, 50_000)
  assert.deepEqual(large?.facts?.technical?.clipped, ['images', 'unsizedImages'])
  assert.equal(large?.facts?.missingAlt, 50_001)
  assert.ok(large?.issues.some((issue) => issue.rule === 'alt_missing'))
  assert.equal(next?.facts?.title, 'Next')
  assert.equal(next?.facts?.technical?.clipped, undefined)
})

// null is a page robots.txt keeps closed.
type Item = string | 404 | null | { redirect: string; hops: number }
function html(item: Item | undefined) {
  return typeof item === 'string' ? item : ''
}
async function audit(pages: Record<string, Item>) {
  const result = await collect(
    'https://studio.example',
    randomUUID(),
    100,
    ({ path }) => {
      const item = pages[path]
      assert.ok(item !== undefined, 'rules must not request additional pages')
      if (item === null) return Promise.resolve({ ok: false, reason: 'robots' })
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
  '">' +
  extra +
  '<h1>' +
  title +
  '</h1>'
const words = (n: number, word = 'Garten') => '<main><p>' + (word + ' ').repeat(n) + '</p></main>'

await test('measured canonical and language targets become findings, unmeasured ones do not', async () => {
  const alternate = (lang: string, path: string) =>
    '<link rel="alternate" hreflang="' +
    lang +
    '" href="' +
    new URL(path, 'https://studio.example').href +
    '">'
  const read = await audit({
    '/': head('Start', '<link rel="canonical" href="/gone">'),
    '/gone': 404,
    '/de': head('Deutsch', alternate('de', '/de') + alternate('en', '/en') + alternate('fr', '/fr')),
    '/en': head('English', alternate('en', '/en') + alternate('de', '/de')),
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
  assert.equal(ruleVersion, 16)
  for (const rule of Rules.options) {
    assert.equal(ruleComparable(14, 15, rule), false, rule)
    assert.equal(ruleComparable(15, 14, rule), false, rule)
    assert.equal(ruleComparable(15, 15, rule), true, rule)
    assert.equal(ruleComparable(15, 16, rule), false, rule)
    assert.equal(ruleComparable(16, 15, rule), false, rule)
    assert.equal(ruleComparable(16, 16, rule), true, rule)
  }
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
  assert.ok(cut.details.pages.every((page) => page.facts?.links?.incoming === undefined))
  assert.ok(cut.details.pages.every((page) => !page.issues.some((i) => i.rule === 'links_orphan')))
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

const inspectPage = (source: string) => analyze(source, 'https://studio.example', '/')

await test('only values in the head count and whitespace takes one character', () => {
  const misplaced = '<body><title>Shop</title><meta name="description" content="Shop">'
  const body = inspectPage(misplaced).facts
  assert.deepEqual([body.titles, body.descriptions], [0, 0])
  assert.equal(body.technical?.misplacedTitles, 1)
  assert.equal(body.technical?.misplacedDescriptions, 1)
  const value = 'Mein' + ' '.repeat(70) + 'Shop'
  const { facts, issues } = inspectPage(
    '<head><title>' +
      value +
      '</title><meta name="description" content="' +
      value +
      '"></head>' +
      misplaced,
  )
  assert.deepEqual([facts.titles, facts.descriptions], [1, 1])
  assert.deepEqual([facts.technical?.titleChars, facts.technical?.descriptionChars], [9, 9])
  for (const rule of ['title_short', 'description_short']) assert.ok(issues.some((i) => i.rule === rule))
})

await test('headings prefer readable text and share local names with anchors', () => {
  const page = inspectPage(
    '<h1 aria-label="Andere">Blumen</h1><h2 aria-labelledby="label"></h2>' +
      '<a href="/beet" aria-label="Zum Beet"><b aria-hidden="true">+</b></a>' +
      '<span id="label" hidden>Beete</span>',
  )
  assert.equal(page.facts.heading, 'Blumen')
  assert.equal(page.facts.content?.subheadings, 1)
  assert.ok(page.links[0])
  assert.equal(page.links[0].emptyAnchor, undefined)
  for (const html of ['<h1></h1>', '<h1 aria-label=" "></h1>', '<h1 hidden aria-label="Beet"></h1>'])
    assert.ok(check(inspectPage(html).facts).some(({ rule }) => rule === 'heading_missing'))
})

await test('hidden headings and clipped text do not prove equality', () => {
  const hidden = '<section hidden><h1>Hidden</h1></section>'
  assert.equal(inspectPage(hidden).facts.headings, 0)
  assert.equal(inspectPage('<h1 style="display:none">Shop</h1>').facts.headings, 0)
  const page = inspectPage(
    '<title>Shop</title>' + hidden + '<h1>Shop<span aria-hidden="true">!</span></h1>',
  )
  assert.equal(page.facts.headings, 1)
  assert.equal(page.facts.technical?.titleHeading, true)
  const prefix = 'A'.repeat(20_000)
  const cut = inspectPage('<title>' + prefix + '</title><h1>' + prefix + 'B</h1>')
  assert.equal(cut.facts.technical?.titleHeading, undefined)
  assert.equal(cut.signals.h1, undefined)
})

await test('Shop on two languages or reciprocal pages is distinct, article headers matter', async () => {
  const shop = (lang: string, extra = '') =>
    '<html lang="' +
    lang +
    '"><title>Shop</title><meta name="description" content="Shop">' +
    extra +
    '<h1>Shop</h1>'
  const article = (title: string) =>
    '<article><header>' + title + '</header><p>' + 'Wort '.repeat(100) + '</p></article>'
  const read = await audit({
    '/': shop('de') + article('Rot'),
    '/en': shop('en') + article('Blue'),
    '/1': shop('de', '<link rel="next" href="/2">') + article('Grün'),
    '/2': shop('de', '<link rel="prev" href="/1">') + article('Blau'),
  })
  for (const path of ['/', '/en', '/1', '/2'])
    assert.ok(!read(path).rules.some((r) => r.endsWith('_duplicate')))
  assert.ok(inspectPage(article('Rot')).signals.content)
})

await test('Chinese prose without spaces is not thin, uncertain counts stay neutral', () => {
  const paragraph = '<main>' + '这是一篇关于城市花园和植物生长的文章。'.repeat(120) + '</main>'
  for (const lang of ['zh', '']) {
    const { facts, issues } = inspectPage('<html lang="' + lang + '">' + paragraph)
    assert.ok((facts.content?.words ?? 0) > 300)
    assert.ok(!issues.some((i) => i.rule === 'content_short' || i.rule === 'content_thin'))
  }
  assert.equal(inspectPage('<main>城市花园</main>').facts.content?.uncertainWords, true)
})

await test('a statistics script proves only its presence, inline apps also count', () => {
  for (const script of ['<script src="/stats.js"></script>', '<script>startApp()</script>']) {
    const page = inspectPage('<main></main>' + script)
    assert.equal(page.facts.technical?.scripts, 1)
    assert.ok(page.issues.some((i) => i.rule === 'content_script_only'))
    assert.equal(page.facts.render, undefined)
  }
  assert.equal(inspectPage('<script type="application/json">{}</script>').facts.technical?.scripts, 0)
})

await test('abc is no refresh and initial-scale=1 declares no width', () => {
  const { facts } = inspectPage(
    '<meta http-equiv="refresh" content="abc"><meta name="viewport" content="initial-scale=1">',
  )
  assert.equal(facts.technical?.refresh, undefined)
  assert.equal(facts.technical?.invalidRefresh, true)
  assert.equal(facts.technical?.viewport, true)
  assert.equal(facts.technical?.viewportFixed, undefined)
  assert.equal(facts.technical?.viewportWidth, 'missing')
})

await test('a redirect back to the source counts without creating an incoming source', async () => {
  const read = await audit({
    '/': '<a href="/a">A</a>',
    '/a': '<a href="/b">B</a>',
    '/b': { redirect: '/a', hops: 1 },
  })
  assert.equal(read('/a').links?.redirected, 1)
  assert.equal(read('/a').links?.incoming, 1)
})

await test('a later nofollow on the same menu target survives grouping', async () => {
  const menu = (rel = '') => '<nav><a href="/shop" ' + rel + '>Shop</a></nav>'
  const read = await audit({ '/': menu(), '/two': menu('rel="nofollow"'), '/shop': menu() })
  assert.equal(read('/').links?.nofollow, undefined)
  assert.equal(read('/two').links?.nofollow, 1)
  assert.equal(read('/two').links?.nofollowOccurrences, 1)
})

await test('empty links need readable references and long labels compare before clipping', () => {
  const prefix = 'Eine ausführliche Seite '.repeat(10).slice(0, 160)
  const page = inspectPage(
    '<a href="/a" aria-labelledby="unknown"></a>' +
      '<a href="https://other.example/a" aria-labelledby="unknown"></a>' +
      '<a href="/b" aria-labelledby="name"></a><span id="name">Shop</span>' +
      '<a href="/c" aria-label="Alle Schuhe">Hier</a>' +
      '<a href="/d">' +
      prefix +
      'links</a><a href="/e">' +
      prefix +
      'rechts</a>',
  )
  assert.equal(page.facts.links?.empty, 1)
  assert.equal(page.facts.external?.empty, 1)
  assert.equal(page.facts.links?.generic, undefined)
  assert.equal(page.facts.links?.conflicts, undefined)
  assert.equal(page.links[2]?.anchor, 'Hier')
  assert.equal(page.links[3]?.anchor, page.links[4]?.anchor)
})

await test('article headers are content, self links do not lead onward and image maps do', () => {
  const article = inspectPage('<article><header><a href="/shop">Shop</a></header></article>')
  assert.equal(article.links[0]?.placement, 'content')
  const self = inspectPage(words(100) + '<a href="/">Start</a>')
  assert.equal(self.facts.links?.self, 1)
  assert.ok(self.issues.some((i) => i.rule === 'link_body_missing'))
  const map = inspectPage('<map><area href="/shop" alt="Shop"></map>')
  assert.equal(map.facts.links?.none, undefined)
  assert.equal(map.links[0]?.anchor, 'Shop')
  const click = inspectPage('<a onclick="location.href=\'/shop\'">Shop</a>')
  assert.equal(click.facts.technical?.clickLinks, 1)
  assert.ok(click.issues.some((i) => i.rule === 'link_script'))
  assert.deepEqual(click.links, [])
})

await test('a shared co.uk suffix neither proves ownership nor authorizes a request', () => {
  const page = analyze('<a href="http://dev.b.co.uk">B</a>', 'https://shop.a.co.uk', '/')
  assert.equal(page.facts.external?.insecure, 1)
  assert.equal(page.facts.external?.environment, undefined)
  assert.equal(page.facts.links?.http, undefined)
  assert.deepEqual(page.signals.external, [])
  assert.deepEqual(page.signals.http, [])
})

await test('media choices, posters and submit overrides use the effective base', () => {
  const { facts } = inspectPage(
    '<base href="http://studio.example/"><img srcset="http://other.example/x.jpg 2x">' +
      '<video poster="http://other.example/poster.jpg"></video><img src="local.jpg">' +
      '<form action="https://studio.example/"><button formaction="http://other.example/order"></button>' +
      '<input type="submit" formaction="order"></form>',
  )
  assert.equal(facts.technical?.mixed, 3)
  assert.equal(facts.technical?.forms, 2)
  const orphan = inspectPage('<button formaction="http://other.example/order">Order</button>')
  assert.equal(orphan.facts.technical?.forms, undefined)
})

await test('fallback alt and picture source sizes are checked separately', () => {
  const { facts, signals } = inspectPage(
    '<body><noscript><img src="/fallback.jpg"></noscript><picture>' +
      '<source srcset="/wide.jpg" width="800" height="400">' +
      '<img src="/square.jpg" alt="" width="400" height="400"></picture>',
  )
  assert.equal(facts.technical?.fallbackImages, 1)
  assert.equal(facts.missingAlt, 1)
  assert.equal(facts.technical?.unsizedImages, 1)
  assert.equal(facts.technical?.emptyAlt, 1)
  const wide = signals.assets.find((file) => file.path === '/wide.jpg')
  assert.ok(wide?.kind === 'image' && wide.candidate)
  assert.deepEqual([wide.width, wide.height], [800, 400])
})
