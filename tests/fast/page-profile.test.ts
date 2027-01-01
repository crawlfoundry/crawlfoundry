import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pageKind } from '../../packages/core/src/page-kind.ts'
import { commonTopics, missingTopics, pageProfile } from '../../packages/core/src/page-profile.ts'

const url = 'https://www.garten.example/haus'
const html = `<title>Gartenhaus</title><nav><a href="/start">Start</a></nav><main>
  <h1>Gartenhaus <em>bauen</em></h1><p>Ein Fundament trägt das Haus. Das Fundament braucht Zeit.</p>
  <h2><a href="/genehmigung">Genehmigung</a></h2><p>Mehr dazu auf <a href="https://shop.garten.example/">der Seite</a>
  und bei <a href="https://amt.example/">dem Amt</a>.</p></main>`

await test('a profile counts destinations independently of their descriptions', () => {
  const page =
    '<a href="/news">News <object><a href="https://shop.example/">Shop</a></object></a>' +
    '<a href="/contact"></a><a href="/contact">Contact</a><a href="mailto:info@example.org">Mail</a>'
  const found = pageProfile(page, url)
  assert.deepEqual([found.internalLinks, found.externalLinks], [3, 1])
})

await test('a heading keeps the labels of consecutive links', () => {
  const found = pageProfile('<h1><a href="/a">Roses</a> and <a href="/b">lilies</a></h1>', url)
  assert.deepEqual(found.outline, [{ level: 1, text: 'Roses and lilies' }])
  assert.equal(found.internalLinks, 2)
})

await test('a page becomes counts, headings and words, never its text', () => {
  const found = pageProfile(html, url)
  assert.deepEqual(
    [found.title, found.headings, found.internalLinks, found.externalLinks],
    ['Gartenhaus', 2, 3, 1],
  )
  assert.deepEqual(found.outline, [
    { level: 1, text: 'Gartenhaus bauen' },
    { level: 2, text: 'Genehmigung' },
  ])
  // Words of headings count, others need three mentions. Filler words never do.
  assert.deepEqual(found.terms.slice(0, found.topical).sort(), ['bauen', 'gartenhaus', 'genehmigung'])
  assert.ok(found.terms.includes('fundament') && !found.terms.includes('mehr'))
  assert.ok(found.words > 20 && found.words < 30)
  assert.deepEqual([found.kind, found.sign], ['other', 'none'])
})

await test('a topic counts once at least half of the pages have it', () => {
  const page = (...terms: string[]) => ({ terms, topical: terms.length })
  const others = [page('fundament', 'holz'), page('fundamente', 'dach'), page('holz'), page('zaun')]
  const common = commonTopics(others)
  assert.deepEqual(missingTopics(page('hölzer', 'holz'), common), [{ word: 'fundament', pages: 2 }])
  // A word a page only mentions is no topic of it, but nothing it lacks either.
  assert.deepEqual(commonTopics([...others, { terms: ['zaun', 'dach'], topical: 0 }]), [])
  assert.deepEqual(missingTopics(page('zaun', 'fundament', 'holz'), common), [])
  // Two pages that agree prove nothing.
  assert.deepEqual(commonTopics(others.slice(0, 2)), [])
})

await test('the kind of a page is read from its signs, never guessed', () => {
  const at = (path: string, body: string, head = '') =>
    Object.values(
      pageKind(`<head>${head}</head><body>${body}</body>`, 'https://www.garten.example' + path),
    )
  const data = (value: unknown) => `<script type="application/ld+json">${JSON.stringify(value)}</script>`
  const prices = (count: number) => '<div class="card"><span>49,90 €</span></div>'.repeat(count)
  const published = '<meta property="article:published_time" content="2026-11-02T08:00:00Z">'

  // The start of a website or of one of its languages.
  assert.deepEqual(at('/', data({ '@type': 'Product' })), ['home', 'root_address'])
  assert.deepEqual(at('/de-ch/', ''), ['home', 'root_address'])
  assert.deepEqual(at('/index.html', ''), ['home', 'root_address'])

  // Structured data about the page itself.
  assert.deepEqual(at('/hochbeet', data({ '@type': 'Product' })), ['offer', 'product_data'])
  assert.deepEqual(
    at(
      '/hochbeete',
      data({
        '@type': 'ItemList',
        itemListElement: [{ '@type': 'ListItem', item: { '@type': 'Product' } }],
      }),
    ),
    ['offer', 'product_data'],
  )
  assert.deepEqual(
    at('/hochbeet', data({ '@graph': [{ '@type': 'WebPage' }, { '@type': ['BlogPosting', 'Thing'] }] })),
    ['guide', 'article_data'],
  )
  assert.deepEqual(at('/hochbeet', '<div itemscope itemtype="https://schema.org/Product"></div>'), [
    'offer',
    'product_data',
  ])
  assert.deepEqual(at('/hochbeet', '', '<meta property="og:type" content="product">'), [
    ...['offer', 'product_data'],
  ])
  // A product an article only mentions is not what it is about.
  assert.deepEqual(
    at('/hochbeet', data({ '@type': 'Article', mentions: [{ '@type': 'Product' }] }) + prices(20)),
    ['guide', 'article_data'],
  )
  // Broken or endless data says nothing.
  assert.deepEqual(at('/x', '<script type="application/ld+json">{"@type":</script>'), ['other', 'none'])

  // What a visitor sees.
  assert.deepEqual(at('/hochbeet', prices(1) + '<button>In den Warenkorb</button>'), [
    ...['offer', 'cart_button'],
  ])
  assert.deepEqual(at('/hochbeete', prices(12)), ['offer', 'price_list'])
  assert.deepEqual(at('/hochbeet', '', published), ['guide', 'publish_date'])
  // Few prices, a table of costs or a cart in the menu prove nothing.
  assert.deepEqual(at('/hochbeet', prices(11)), ['other', 'none'])
  assert.deepEqual(at('/kosten', `<table><tr>${'<td>49,90 €</td>'.repeat(20)}</tr></table>`), [
    ...['other', 'none'],
  ])
  assert.deepEqual(at('/hochbeet', `<header>${prices(20)}<button>In den Warenkorb</button></header>`), [
    'other',
    'none',
  ])

  // The address, as long as it says one thing.
  assert.deepEqual(at('/ratgeber/hochbeet', ''), ['guide', 'path_words'])
  assert.deepEqual(at('/produkte/hochbeet', ''), ['offer', 'path_words'])
  assert.deepEqual(at('/shop/ratgeber/hochbeet', ''), ['other', 'mixed'])
  assert.deepEqual(at('/hochbeet-ratgeber', ''), ['other', 'none'])

  // Signs against each other stay undecided.
  assert.deepEqual(at('/x', data([{ '@type': 'Product' }, { '@type': 'Article' }])), ['other', 'mixed'])
  assert.deepEqual(at('/x', prices(12), published), ['other', 'mixed'])
  assert.deepEqual(at('/ratgeber/hochbeet', data({ '@type': 'Product' })), ['other', 'mixed'])
  assert.deepEqual(at('/x', '', '<meta property="og:type" content="article">'), ['other', 'none'])
})
