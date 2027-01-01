import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { UrlId } from '@crawlfoundry/contracts/access'
import { blockingFiles, labWorking } from '@crawlfoundry/contracts/audit-performance'
import { auditPerformance as perf } from '@crawlfoundry/core'

const origin = 'https://garten.example'

await test('resource counts continue after an incomplete picture description', () => {
  const rest =
    '<script src="/shop.js"></script><link rel="stylesheet" href="/shop.css">' +
    '<img src="/blue"><img src="/green"><iframe src="/sizes"></iframe>'
  for (const alt of ['alt="Monitor 27""', "alt='it's'", 'alt=2<3']) {
    const result = perf.pageResources('<img ' + alt + '>' + rest, origin)
    assert.deepEqual([result.scripts, result.stylesheets, result.images, result.iframes], [1, 1, 2, 1])
  }
})

await test('resource counts include embedded images and the following file', () => {
  const image = 'data:image/png;base64,' + 'AQID'.repeat(16_384)
  const result = perf.pageResources('<img src="' + image + '"><img src="/cover.png">', origin)
  assert.equal(result.images, 2)
  assert.equal(result.thirdParty, 0)
})

await test('resource counts keep quoted attributes together', () => {
  const page = '<style>@font-face {font-family:book}</style><img alt="Books > guides" src="/a.png">'
  const result = perf.pageResources(page, origin)
  assert.deepEqual([result.inlineStyles, result.fonts, result.images], [1, 1, 1])
})

await test('resource counts read the head without executing anything', () => {
  const html =
    '<html><head><script src="/a.js"></script><script src="/b.js" defer></script>' +
    '<script type="module" src="/m.js"></script><script type="application/ld+json">{}</script>' +
    '<script>var x = "<img src=/fake.png>"</script>' +
    '<link rel="stylesheet" href="/s.css"><link rel="stylesheet" href="/p.css" media="print">' +
    '<link rel="stylesheet" href="https://cdn.other.example/x.css">' +
    '<link rel="preload" as="font" href="/f.woff2" crossorigin><style>@font-face{font-family:a}</style>' +
    '<!-- <script src="/hidden.js"></script> --></head>' +
    '<body><script src="/late.js"></script><img src="/a.png"><img src="https://img.other.example/b.png">' +
    '<iframe src="https://video.other.example/"></iframe><link rel="stylesheet" href="/body.css"></body></html>'
  assert.deepEqual(perf.pageResources(html, origin), {
    scripts: 4,
    inlineScripts: 1,
    stylesheets: 4,
    inlineStyles: 1,
    images: 2,
    fonts: 2,
    iframes: 1,
    thirdParty: 3,
    blockingScripts: 1,
    blockingStyles: 2,
    preloads: 1,
  })
})

await test('a sample takes the homepage, then one page per type from the largest type', () => {
  const paths = ['/', '/blog/a', '/blog/b', '/blog/c', '/kontakt', '/shop/x/y', '/impressum', '/blog/d']
  assert.equal(perf.templateOf('/'), '/')
  assert.equal(perf.templateOf('/kontakt'), '/*')
  assert.equal(perf.templateOf('/blog/a'), '/blog/*')
  assert.equal(perf.templateOf('/2024/05/x'), '/:n/*/*')
  assert.deepEqual(perf.labSample(paths, 4), ['/', '/blog/a', '/kontakt', '/shop/x/y'])
  assert.deepEqual(perf.labSample(paths, 6), [
    '/',
    '/blog/a',
    '/kontakt',
    '/shop/x/y',
    '/blog/b',
    '/impressum',
  ])
  assert.equal(perf.labSample(paths, 100).length, paths.length)
})

await test('scores follow the Lighthouse curves with four weights', () => {
  assert.equal(Math.round(perf.curveScore('lcp', 4000) * 100), 50)
  assert.equal(Math.round(perf.curveScore('lcp', 2500) * 100), 90)
  assert.equal(Math.round(perf.curveScore('tbt', 200) * 100), 90)
  assert.equal(perf.labScore({ fcp: 1000, lcp: 1200, tbt: 0, cls: 0 }), 100)
  assert.ok(perf.labScore({ fcp: 6000, lcp: 12000, tbt: 3000, cls: 0.8 }) < 10)
  // A page without LCP is scored on the remaining metrics only.
  assert.equal(perf.labScore({ fcp: 1000, lcp: null, tbt: 0, cls: 0 }), 100)
})

await test('CLS, TBT and TTI are computed from observer entries', () => {
  // Two session windows: 0.1+0.05 and, after a gap above 1 s, 0.2.
  assert.equal(
    perf.cumulativeShift([
      [100, 0.1],
      [600, 0.05],
      [3000, 0.2],
    ]),
    0.2,
  )
  assert.equal(
    perf.cumulativeShift([
      [100, 0.1],
      [600, 0.05],
      [1200, 0.1],
    ]),
    0.25,
  )
  // Only time after FCP and above 50 ms per task counts.
  assert.equal(
    perf.blockingTime(
      [
        [0, 200],
        [1500, 120],
        [2000, 40],
      ],
      1000,
      10_000,
    ),
    70,
  )
  assert.equal(perf.blockingTime([[900, 200]], 1000, 10_000), 50)
  const tasks: [number, number][] = [
    [1200, 300],
    [4000, 100],
  ]
  // Not yet observed long enough.
  assert.equal(perf.interactiveAt(1000, tasks, [], 8000), undefined)
  assert.equal(perf.interactiveAt(1000, tasks, [], 9200), 4100)
  // Three requests in flight keep the network busy until 6000.
  const busy: [number, number][] = [
    [4000, 6000],
    [4000, 6000],
    [4000, 6000],
  ]
  assert.equal(perf.interactiveAt(1000, tasks, busy, 10_000), undefined)
  assert.equal(perf.interactiveAt(1000, [...tasks, [6000, 60]], busy, 12_000), 6060)
})

await test('distributions keep five buckets with median and p75', () => {
  const d = perf.distribution([100, 300, 700, 1500, 2500, null], [200, 500, 1000, 2000])
  assert.deepEqual(d, {
    bounds: [200, 500, 1000, 2000],
    counts: [1, 1, 1, 1, 1],
    median: 700,
    p75: 1500,
    measured: 5,
  })
  assert.equal(perf.distribution([], [1, 2, 3, 4]).median, null)
})

await test('only waiting and running lab states keep requests open', () => {
  const states = ['pending', 'queued', 'running', 'measured', 'failed'] as const
  assert.deepEqual(states.map(labWorking), [true, true, true, false, false])
})

await test('blocking files count distinct pages and the longest delay on each page', () => {
  const page = (path: string | null, times: number[]) => ({
    urlId: UrlId.parse(randomUUID()),
    detail: {
      diagnostics: {
        renderBlocking: times.map((ms) => ({ path, ms, bytes: 42, type: 'script' as const })),
        cache: [],
        images: [],
      },
    },
  })
  const rows = blockingFiles([page('/a.js', [1, 120]), page('/a.js', [200]), page(null, [30])])
  assert.deepEqual(
    rows.map((r) => [r.path, r.pages, r.median]),
    [
      ['/a.js', 2, 120],
      ['', 1, 30],
    ],
  )
})

await test('an external base makes a relative script foreign and template images are inert', () => {
  const counts = perf.pageResources(
    '<base href="https://cdn.example/"><script src="shop.js"></script><template><img src="/a.png"></template>',
    origin,
  )
  assert.deepEqual([counts.scripts, counts.thirdParty, counts.images], [1, 1, 0])
})
