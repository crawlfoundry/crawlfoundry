import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { collect } from '@crawlfoundry/core/worker'
import { exportBytes } from '@crawlfoundry/contracts/audit'
import { checkGap } from '@crawlfoundry/contracts/audit-export'
import { Observations, StructuredFacts } from '@crawlfoundry/contracts/evidence'

const block = (content: string) =>
  '<script type="Application/LD+JSON; charset=utf-8">' + content + '</script>'
async function capture(html: string) {
  const run = await collect(
    'https://studio.example',
    randomUUID(),
    1,
    () => Promise.resolve({ ok: true, status: 200, path: '/', html, redirects: 0 }),
    new AbortController().signal,
  )
  assert.ok(run.ok)
  const facts = run.details.pages[0]?.facts
  assert.ok(facts?.structured)
  assert.doesNotMatch(JSON.stringify(facts), /private-value|ignored-script|hidden.example|custom-class/i)
  return facts
}

await test('JSON-LD keeps only allowlisted labels and counts from arrays, nested objects and graphs', async () => {
  const html =
    '<script>ignored-script</script><template>' +
    block('{"@type":"WebPage"}') +
    '</template>' +
    block(
      JSON.stringify([
        {
          '@context': { '@type': 'Article', link: 'https://hidden.example' },
          '@graph': [
            {
              '@type': ['Product', 'https://schema.org/Offer'],
              name: 'private-value',
              review: { '@type': 'schema:Review' },
            },
            { '@type': 'custom-class' },
            { '@type': 'Product' },
          ],
        },
      ]),
    ) +
    block('{bad json') +
    block('{"name":"private-value"}')
  const facts = await capture(html)
  assert.deepEqual(facts.structured, {
    blocks: 3,
    entities: 4,
    malformed: 1,
    untyped: 1,
    skipped: 0,
    unknown: 1,
    types: ['Offer', 'Product', 'Review'],
    counts: { Offer: 1, Product: 2, Review: 1 },
    profiles: { version: 1, checked: 0, limited: 2, affected: 0, hints: {} },
  })
  assert.equal(
    StructuredFacts.safeParse({ ...facts.structured, counts: { Offer: 1, Product: 2 } }).success,
    false,
  )
  assert.equal(
    StructuredFacts.safeParse({ ...facts.structured, types: ['custom-class'] }).success,
    false,
  )
  const legacy = { ...facts }
  delete legacy.structured
  assert.equal(Observations.parse(legacy).structured, undefined)
  assert.equal((await capture('<html lang="en"></html>')).structured?.blocks, 0)
})
await test('JSON-LD limits do not turn oversized or excessively nested blocks into missing markup', async () => {
  const html =
    block('['.repeat(9000) + '{}'.repeat(1) + ']'.repeat(9000)) +
    block('"' + 'a'.repeat(140000) + '"') +
    block('{"@type":"Person"}')
  const deep = await capture(html)
  assert.equal(deep.structured?.skipped, 3)
  assert.equal(deep.structured?.malformed, 0)
  const many = await capture(block('{"@type":"Person"}').repeat(66))
  assert.equal(many.structured?.entities, 64)
  assert.equal(many.structured?.skipped, 2)
  const large = await capture(block('"' + 'a'.repeat(140000) + '"') + block('{"@type":"Person"}'))
  assert.equal(large.structured?.skipped, 1)
  assert.deepEqual(large.structured?.types, ['Person'])
})

await test('anonymous products survive unrelated syntax errors and a skipped 65th block stays unchecked', async () => {
  const product = block('{"@context":"https://schema.org","@type":"Product"}')
  const broken = block('{bad json')
  const mixed = await capture(product + broken)
  assert.equal(mixed.structured?.malformed, 1)
  assert.deepEqual(mixed.structured?.profiles, {
    version: 1,
    checked: 1,
    limited: 0,
    affected: 1,
    hints: { 'Product.name': 1, 'Product.offers': 1 },
  })
  const limited = await capture(product.repeat(64) + broken)
  assert.equal(limited.structured?.skipped, 1)
  assert.equal(limited.structured?.malformed, 0)
  assert.equal(limited.structured?.profiles?.checked, 64)
  assert.equal(checkGap('jsonld_malformed', { status: 200, issues: [], facts: limited }), 'sample')
  assert.equal(checkGap('structured_fields', { status: 200, issues: [], facts: limited }), 'sample')
  const open = await capture(
    block('{"@context":"https://schema.org","@type":"Product","offers":{"@id":"#open"}}') + broken,
  )
  assert.equal(open.structured?.profiles?.limited, 1)
  assert.deepEqual(open.structured?.profiles?.hints, { 'Product.name': 1 })
})

await test('only root and graph descriptions without a type after merging IDs count', async () => {
  const result = await capture(
    block('{"author":{"@type":"Person"}}') +
      block('{"@id":"#p","name":"Shoe"}') +
      block('{"@id":"#p","@type":"Product"}') +
      block('{"@graph":[{"name":"Shop"},{"@type":"Place"},{"@id":"#open"}]}'),
  )
  assert.equal(result.structured?.untyped, 2)
  assert.equal((await capture(block('{"@id":"#open"}'))).structured?.untyped, 0)
})

async function fields(...graph: unknown[]) {
  const facts = await capture(
    block(JSON.stringify({ '@context': 'https://schema.org', '@graph': graph })),
  )
  return StructuredFacts.parse(facts.structured).profiles
}
await test('product checks merge local IDs, keep each offer paired with its own price, and accept a zero amount', async () => {
  const result = await fields(
    { '@id': '#private-value', '@type': 'Product', offers: [{ '@id': '#free' }, { '@id': '#other' }] },
    { '@id': '#private-value', name: 'private-value' },
    { '@id': '#free', '@type': 'Offer', price: 0, priceCurrency: 'EUR' },
    { '@id': '#other', '@type': 'Offer', price: '12.40' },
    {
      '@type': 'Product',
      name: 'private-value',
      offers: { '@type': 'AggregateOffer', lowPrice: '0', priceCurrency: 'EUR' },
    },
    {
      '@type': 'Product',
      name: 'private-value',
      offers: { '@type': 'Offer', priceSpecification: { price: 1, priceCurrency: 'EUR' } },
    },
    { '@type': 'Product', name: 'private-value', aggregateRating: { ratingValue: 5 } },
    { '@type': 'Product', name: ' ', offers: [] },
    { '@type': 'Product', name: 'private-value', offers: [{ priceCurrency: 'EUR' }, { price: '1' }] },
  )
  assert.deepEqual(result, {
    version: 1,
    checked: 6,
    limited: 0,
    affected: 4,
    hints: {
      'Product.offers.priceCurrency': 2,
      'Product.offers.price': 1,
      'Product.name': 1,
      'Product.offers': 2,
    },
  })
})
await test('breadcrumb checks inspect individual entries, accept a named nested item and allow an omitted terminal item', async () => {
  const result = await fields(
    {
      '@type': 'BreadcrumbList',
      itemListElement: [
        { position: 1, item: { '@id': 'https://hidden.example', name: 'private-value' } },
        { position: '2', name: 'Now' },
      ],
    },
    {
      '@type': 'BreadcrumbList',
      itemListElement: [
        { position: 1, name: 'First' },
        { position: 1, item: '/middle' },
        { position: 3, name: 'Final' },
      ],
    },
    { '@type': 'BreadcrumbList', itemListElement: [] },
    {
      '@type': 'BreadcrumbList',
      itemListElement: [
        { position: 1, name: 'First' },
        { position: 2, name: 'Last' },
      ],
    },
  )
  assert.deepEqual(result, {
    version: 1,
    checked: 4,
    affected: 3,
    limited: 0,
    hints: {
      'BreadcrumbList.item': 1,
      'BreadcrumbList.name': 1,
      'BreadcrumbList.position': 1,
      'BreadcrumbList.itemListElement': 1,
    },
  })
})
await test('local profiles count calendar, video, recipe and business fields independently, including mixed types', async () => {
  const result = await fields(
    {
      '@type': 'Event',
      name: 'private-value',
      eventStatus: 'https://schema.org/EventRescheduled',
      startDate: '2026-02-29',
    },
    { '@type': 'Event', name: 'private-value', startDate: '2028-02-29', location: { name: 'Here' } },
    { '@type': 'Event', startDate: '2026-05-04T20:00:00+02:00', location: { name: 'Here' } },
    {
      '@type': ['Recipe', 'VideoObject'],
      name: 'private-value',
      image: [{ '@type': 'ImageObject', url: 'https://hidden.example' }],
      uploadDate: '2026-01-01',
    },
    {
      '@type': 'VideoObject',
      thumbnailUrl: ['https://hidden.example'],
      name: 'private-value',
      uploadDate: '2026-05-04T20:00:00Z',
    },
    { '@type': 'LocalBusiness', name: 'Shop', address: {} },
    { '@type': 'Article', headline: 'private-value' },
    { '@type': 'FAQPage' },
  )
  assert.deepEqual(result, {
    version: 1,
    checked: 7,
    affected: 5,
    limited: 0,
    hints: {
      'Event.name': 1,
      'Event.startDate': 1,
      'Event.location': 3,
      'Event.previousStartDate': 1,
      'VideoObject.thumbnailUrl': 1,
      'VideoObject.uploadDate': 1,
      'LocalBusiness.address': 1,
    },
  })
})
await test('unresolved, ambiguous or incomplete field data stays inconclusive without exposing raw properties', async () => {
  const result = await fields(
    { '@type': 'Product', offers: { '@id': '#absent' } },
    { '@context': 'https://hidden.example', '@type': 'Recipe' },
    { '@id': '#private-value', '@type': 'Event', name: 'A' },
    { '@id': '#private-value', '@type': 'Event', name: 'B' },
    { '@type': 'Product', '@id': '#ghost' },
    { '@type': 'Recipe', image: { '@id': '#private-picture' } },
  )
  assert.deepEqual(result, {
    version: 1,
    checked: 0,
    limited: 5,
    affected: 2,
    hints: { 'Recipe.name': 1, 'Product.name': 1 },
  })
  const bad = await capture(
    block('{"@context":"https://schema.org","@type":"Product","name":"private-value"}') + block('{bad}'),
  )
  assert.deepEqual(bad.structured?.profiles, {
    version: 1,
    checked: 1,
    limited: 0,
    affected: 1,
    hints: { 'Product.offers': 1 },
  })
  assert.equal(
    StructuredFacts.safeParse({
      ...bad.structured,
      profiles: { ...result, limited: 0, hints: { 'Product.name': 1 } },
    }).success,
    false,
  )
  const good = await capture(
    block('{"@context":"https://schema.org","@type":"Recipe","image":"image.jpg"}'),
  )
  assert.ok(StructuredFacts.safeParse(good.structured).success)
  for (const hints of [
    { 'Product.name': 1 },
    { 'Recipe.name': 0 },
    { 'Recipe.name': 2 },
    { 'private-value': 1 },
  ])
    assert.equal(
      StructuredFacts.safeParse({
        ...good.structured,
        profiles: { ...good.structured?.profiles, hints },
      }).success,
      false,
    )
})
await test('a cycle cannot confirm a review, mixed offers keep provable hints, and localised names are text', async () => {
  const result = await fields(
    { '@type': 'Product', '@id': '#p', name: 'Shop', review: { '@id': '#p' } },
    {
      '@type': 'Product',
      name: [{ '@value': 'Shoe', '@language': 'en' }],
      offers: [{ price: 10 }, { '@id': '#absent' }],
    },
    { '@type': 'Product', name: ['Schuh'], offers: [{ '@id': '#absent' }, { price: 0 }] },
    {
      '@type': 'Product',
      name: 'Shoe',
      offers: { priceSpecification: [{ price: 10 }, { '@id': '#absent' }] },
    },
    {
      '@type': 'Product',
      name: [{ '@value': 'Sale', '@language': 'de' }],
      offers: { price: 10, priceCurrency: 'EUR' },
    },
    { '@type': 'Recipe', name: 'Suppe', image: { '@id': '#missing' } },
  )
  assert.deepEqual(result, {
    version: 1,
    checked: 1,
    limited: 5,
    affected: 3,
    hints: { 'Product.offers.priceCurrency': 3 },
  })
})
await test('a review needs a rating, currencies must exist and offer ranges cannot be reversed', async () => {
  const product = { '@type': 'Product', name: 'Shoe' }
  const aggregate = { '@type': 'AggregateOffer', priceCurrency: 'EUR', lowPrice: '30' }
  const result = await fields(
    { ...product, review: 'Beliebiger Bewertungstext' },
    { ...product, aggregateRating: { ratingValue: 6, ratingCount: 2 } },
    { ...product, review: { author: { name: 'Alex' }, reviewRating: { ratingValue: 4 } } },
    { ...product, aggregateRating: { ratingValue: 9, bestRating: 10, reviewCount: 2 } },
    { ...product, offers: { price: 5, priceCurrency: 'ZZZ' } },
    { ...product, offers: { ...aggregate, highPrice: '20' } },
    { ...product, offers: { ...aggregate, highPrice: '30' } },
  )
  assert.equal(result?.checked, 7)
  assert.equal(result?.affected, 4)
  assert.deepEqual(result?.hints, {
    'Product.offers': 2,
    'Product.offers.priceCurrency': 1,
    'Product.offers.price': 1,
  })
})

await test('positions 1 and 3 have a gap, only a valid sequence determines the terminal link', async () => {
  const trail = (...itemListElement: unknown[]) => ({ '@type': 'BreadcrumbList', itemListElement })
  const first = { position: 1, name: 'A', item: '/a' }
  const last = { position: 2, name: 'B' }
  const third = { position: 3, name: 'C' }
  const result = await fields(
    trail(first, { ...third, item: '/c' }),
    trail(first, third),
    trail(last, first),
    trail(last, { position: 1, name: 'A' }),
  )
  assert.deepEqual(result?.hints, { 'BreadcrumbList.position': 2, 'BreadcrumbList.item': 1 })
  assert.equal(result?.affected, 3)
})

await test('descriptions alone cannot identify venues or addresses, local references can', async () => {
  const event = { '@type': 'Event', name: 'Night', startDate: '2027-01-01' }
  const business = { '@type': 'LocalBusiness', name: 'Shop' }
  const description = { description: 'Here' }
  const address = { '@id': '#there' }
  const result = await fields(
    { ...event, location: description },
    { ...business, address: description },
    { ...event, location: { '@type': 'VirtualLocation', url: 'https://hidden.example' } },
    { ...event, location: { '@id': '#hall' } },
    { '@id': '#hall', '@type': 'Place', name: 'Hall', address },
    { ...business, address },
    { ...address, '@type': 'PostalAddress', streetAddress: 'Main 1', addressLocality: 'Berlin' },
    { ...event, location: { '@id': '#absent' } },
  )
  assert.deepEqual(result?.hints, { 'Event.location': 1, 'LocalBusiness.address': 1 })
  assert.equal(result?.checked, 5)
  assert.equal(result?.limited, 1)
})

await test('image and thumbnail require a usable local or web address', async () => {
  const item = { '@type': ['Recipe', 'VideoObject'], name: 'Soup', uploadDate: '2026-03-01T10:00:00Z' }
  const image = { '@id': '#picture' }
  const result = await fields(
    { ...item, image: 'kein Bild', thumbnailUrl: 'kein Bild' },
    { ...item, image, thumbnailUrl: '/thumb.jpg' },
    { ...image, '@type': 'ImageObject', contentUrl: 'https://hidden.example/p.jpg' },
    { ...item, image: 'image.jpg', thumbnailUrl: { '@id': '#absent' } },
  )
  assert.deepEqual(result?.hints, { 'Recipe.image': 1, 'VideoObject.thumbnailUrl': 1 })
  assert.equal(result?.checked, 5)
  assert.equal(result?.limited, 1)
})

await test('a shared offer with an oversized currency is inspected within the same page budget', async () => {
  const facts = await capture(
    block(
      JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'Offer',
        '@id': '#a',
        price: 1,
        priceCurrency: ' '.repeat(100000),
      }),
    ) +
      block(
        JSON.stringify({
          '@context': 'https://schema.org',
          '@type': 'Product',
          name: 'Shoe',
          offers: Array.from({ length: 5000 }, () => ({ '@id': '#a' })),
        }),
      ),
  )
  assert.deepEqual(facts.structured?.profiles, {
    version: 1,
    checked: 1,
    limited: 0,
    affected: 1,
    hints: { 'Product.offers.priceCurrency': 1 },
  })
})
await test('a robots parameter is not an indexing or link directive', async () => {
  for (const content of [
    'index, follow, max-image-preview:none',
    'max-image-preview: none',
    'max-image-preview : NONE, follow',
    'NoArchive, max-image-preview:none',
  ]) {
    const facts = await capture('<meta name="robots" content="' + content + '">')
    assert.equal(facts.noindex, false)
    assert.equal(facts.technical?.nofollow, false)
  }
  const both = await capture('<meta name="robots" content="NOINDEX, nofollow">')
  assert.equal(both.noindex, true)
  assert.equal(both.technical?.nofollow, true)
})

await test('technical HTML observations keep bounded counts without external, sensitive or private attributes', async () => {
  const title = 'Ä🎨 '.repeat(205).trim()
  const facts = await capture(
    '<html lang="dE-latN-at"><title>' +
      title +
      '</title>' +
      '<meta name="description" content="Ein Test"><meta name="robots" content="none"><meta name="viewport" content="width=device-width">' +
      '<base href="/shop/"><link rel="canonical" href="bikes/#red"><link rel="stylesheet" href="style.css">' +
      '<link rel="alternate" hreflang="de" href="https://studio.example/"><link rel="alternate" hreflang="de" href="https://studio.example/duplicate/">' +
      '<link rel="alternate" hreflang="x-default" href="https://studio.example/"><link rel="alternate" hreflang="en-US" href="https://hidden.example">' +
      '<link rel="alternate" hreflang="private-value" href="/"><link rel="alternate" hreflang="FR">' +
      '<script src="https://hidden.example"></script><img alt="" width="1" height="1" loading="lazy">' +
      '<img src="private-value" width="0" height="99"><img alt="private-value">',
  )
  assert.deepEqual(facts.technical, {
    canonical: 'internal',
    canonicalPath: '/shop/bikes/',
    lang: 'de-Latn-AT',
    alternates: 2,
    defaultAlternate: true,
    // Rule set 10: de names two different URLs.
    duplicateAlternates: 1,
    invalidAlternates: 2,
    nofollow: true,
    robots: { meta: { noindex: true, nofollow: true } },
    viewport: true,
    // The private address is left out, so the file list has a gap.
    assetsIncomplete: true,
    images: 3,
    emptyAlt: 1,
    unsizedImages: 2,
    lazyImages: 1,
    scripts: 1,
    stylesheets: 1,
    titleChars: [...title].length,
    descriptionChars: 8,
    // Rule set 5: the delivered size and the language link back to the page itself.
    bytes: facts.technical?.bytes,
    selfAlternate: true,
    // The crawl records the response time of every measured page.
    elapsed: facts.technical?.elapsed,
  })
  assert.ok((facts.technical?.bytes ?? 0) > [...title].length)
  assert.ok(Number.isInteger(facts.technical?.elapsed) && (facts.technical?.elapsed ?? -1) >= 0)
  assert.equal(facts.noindex, true)
  assert.equal(facts.missingAlt, 1)
  assert.ok(facts.title && facts.title.length <= 160 && facts.title.length > 155)
  const old = { ...facts }
  delete old.technical
  assert.equal(Observations.parse(old).technical, undefined)
  assert.equal(
    Observations.safeParse({ ...facts, technical: { ...facts.technical, canonicalPath: '/login/' } })
      .success,
    false,
  )
  assert.equal(
    Observations.safeParse({ ...facts, technical: { ...facts.technical, images: 1 } }).success,
    false,
  )
})
await test('canonical classification handles conflicting, missing and restricted target URLs', async () => {
  for (const [href, expected] of [
    ['/', 'self'],
    ['https://studio.example/#content', 'self'],
    ['https://hidden.example/', 'external'],
    ['/private/reset', 'unresolved'],
    ['/shop?key=private-value', 'unresolved'],
    ['data:text/html,private-value', 'unresolved'],
    ['', 'unresolved'],
    ['https://private-value@hidden.example', 'unresolved'],
  ] as const) {
    const facts = await capture(
      '<html lang="en-x-private-value"><link rel="canonical" href="' + href + '">',
    )
    assert.equal(facts.technical?.canonical, expected)
    assert.equal(facts.technical?.canonicalPath, null)
    assert.equal(facts.technical?.lang, null)
  }
  assert.equal(
    (await capture('<link rel="canonical" href="/"><link rel="canonical" href="/other">')).technical
      ?.canonical,
    'multiple',
  )
  assert.equal((await capture('<link rel="canonical" href="/">'.repeat(2))).technical?.canonical, 'self')
  assert.equal((await capture('<html></html>')).technical?.canonical, 'none')
})

await test('technical and content details stay compact on a bounded capture of 100 pages and 10,000 links', async () => {
  const menu = Array.from(
    { length: 100 },
    (_, i) => '<a href="' + (i ? '/news/' + i + '/' : '/') + '">Article ' + i + '</a>',
  ).join('')
  const body =
    '<html lang="en"><title>Article</title><link rel="canonical" href="/"><meta name="viewport" content="width=device-width">' +
    '<meta name="description" content="Example">' +
    block('{"@type":"Article","name":"private-value"}') +
    '<nav>' +
    menu +
    '</nav>' +
    '<main><h1>Title</h1><p>Unveröffentlichter Prüfbericht für morgen.</p><img alt="" loading="lazy"></main>'
  const run = await collect(
    'https://studio.example',
    randomUUID(),
    100,
    ({ path }) => Promise.resolve({ ok: true, status: 200, path, html: body, redirects: 0 }),
    new AbortController().signal,
  )
  assert.ok(run.ok)
  assert.equal(run.coverage, 'complete')
  assert.equal(run.details.links.length, 10000)
  assert.equal(run.details.pages.length, 100)
  const record = JSON.stringify(run.details)
  assert.ok(Buffer.byteLength(record) < exportBytes * 0.8)
  assert.doesNotMatch(record, /private-value|Unveröffentlicht/)
  const sample = run.details.pages[50]?.facts
  assert.equal(sample?.content?.paragraphWords, 4)
  assert.equal(sample?.technical?.canonicalPath, '/')
  assert.deepEqual(sample?.structured?.types, ['Article'])
})
