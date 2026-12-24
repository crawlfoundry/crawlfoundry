import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import {
  Observations,
  RenderFacts,
  RenderReason,
  RenderSummary,
  Rule,
  ruleLevel,
  ruleVersion,
} from '@crawlfoundry/contracts/evidence'
import { auditPageLimit, ownedPageLimit } from '@crawlfoundry/contracts/audit'
import { ruleGuidance } from '@crawlfoundry/contracts/audit-export'
import { analyze, check } from '../../packages/core/src/rules.ts'
import {
  RenderPlanner,
  compareRender,
  pathPattern,
  quickReasons,
  rawSignals,
  similarity,
} from '../../packages/core/src/render-sampling.ts'
import { files } from '../../packages/database/src/history.ts'

const origin = 'https://render.auditfixture'
const eleven = Rule.options.slice(
  Rule.options.indexOf('rendered_content_delta'),
  Rule.options.indexOf('http_redirect_missing'),
)
const migration = (name: string) =>
  readFile(new URL('../../packages/database/migrations/' + name, import.meta.url), 'utf8')

// Two templates: an article with sidebar and a product grid. Text differs per page.
const article = (n: number) =>
  `<html><head><title>Artikel ${n}</title></head><body><header class="site-header"><nav class="main-nav"><ul><li><a href="/">Start</a></li></ul></nav></header>` +
  `<main class="article"><article class="post post-${n}"><h1>Artikel ${n}</h1><section class="post-body"><p>${'Wort '.repeat(200 + n)}</p></section></article>` +
  `<aside class="sidebar"><div class="widget"><h3>Mehr</h3></div></aside></main><footer class="site-footer"><div class="legal"></div></footer></body></html>`
const product = (n: number) =>
  `<html><head><title>Produkt ${n}</title></head><body><div class="shop-shell"><div class="toolbar"><form class="search"><input></form></div>` +
  `<section class="grid"><div class="tile"><figure class="media"></figure><h2>Produkt ${n}</h2><table class="specs"><tr><td>x</td></tr></table></div></section>` +
  `<div class="cart"><button class="buy">Kaufen</button></div></div></body></html>`

await test('path patterns keep language and section, replace slugs and ids', () => {
  assert.equal(pathPattern('/'), '/')
  assert.equal(pathPattern('/kontakt'), '/*')
  assert.equal(pathPattern('/kontakt/'), '/*/')
  assert.equal(pathPattern('/blog/mein-artikel/'), '/blog/*/')
  assert.equal(pathPattern('/blog/2024/12/titel'), '/blog/*/*/*')
  assert.equal(pathPattern('/de/blog/titel'), '/de/blog/*')
  assert.equal(pathPattern('/en/about'), '/en/*')
  assert.equal(pathPattern('/p123/item?x=1'), '/*/*')
  assert.equal(pathPattern('/shop/42'), '/shop/*')
})

await test('skeletons group pages of one template and part different templates', () => {
  const a1 = rawSignals(article(1))
  const a2 = rawSignals(article(7))
  const p1 = rawSignals(product(1))
  assert.ok(similarity(a1.skeleton, a2.skeleton) >= 0.9)
  assert.ok(similarity(a1.skeleton, p1.skeleton) < 0.7)
  // The text does not change the skeleton.
  assert.deepEqual(rawSignals(article(1)).skeleton, rawSignals(article(1)).skeleton)
  assert.ok(a1.words > 200)
})

await test('quick rules render app shells, noscript hints and empty framework pages', () => {
  const shell = rawSignals(
    '<html><body><div id="root"></div><script src="/app.js"></script></body></html>',
  )
  assert.deepEqual(quickReasons(shell), ['shell', 'script_only'])
  const noscript = rawSignals(
    '<html><body><noscript>Please enable JavaScript to use this app.</noscript><main>' +
      'Text '.repeat(100) +
      '</main></body></html>',
  )
  assert.deepEqual(quickReasons(noscript), ['noscript'])
  const next = rawSignals(
    '<html><body><div id="__next"><p>Lade</p></div><script id="__NEXT_DATA__" type="application/json">{}</script><script src="/_next/static/a.js"></script></body></html>',
  )
  assert.ok(quickReasons(next).includes('framework'))
  // A server rendered framework page with content needs no quick render.
  const ssr = rawSignals(
    '<html><body><div id="__next"><main>' +
      'Inhalt '.repeat(300) +
      '</main></div><script src="/_next/static/a.js"></script></body></html>',
  )
  assert.deepEqual(quickReasons(ssr), [])
  assert.deepEqual(quickReasons(rawSignals(article(1))), [])
})

const view = (html: string, path = '/a') => {
  const r = analyze(html, origin, path)
  return { facts: r.facts, links: r.links.map((l) => l.path) }
}
await test('the comparison keeps only differing rendered values and names why they matter', () => {
  const raw = view(article(1))
  assert.deepEqual(compareRender(raw, view(article(1))), { facts: {}, reasons: [], added: [] })
  // JavaScript adds a noindex, a canonical, links and a large text block.
  const rendered = view(
    article(1)
      .replace(
        '</head>',
        '<meta name="robots" content="noindex"><link rel="canonical" href="/b"></head>',
      )
      .replace(
        '</main>',
        '<div>' +
          'Neu '.repeat(400) +
          '</div><a href="/x1">x</a><a href="/x2">x</a><a href="/x3">x</a><a href="/x4">x</a></main>',
      ),
  )
  const delta = compareRender(raw, rendered)
  assert.deepEqual(delta.reasons.toSorted(), ['canonical', 'content', 'links', 'robots'])
  assert.equal(delta.facts.noindex, true)
  assert.equal(delta.facts.canonical, 'internal')
  assert.equal(delta.facts.canonicalPath, '/b')
  assert.equal(delta.added.length, 4)
  // Small text changes such as a date or counter are noise.
  const small = compareRender(raw, view(article(1).replace('</main>', '<p>Heute 17.12.</p></main>')))
  assert.deepEqual(small.reasons, [])
  assert.ok(small.facts.words)
  assert.ok(RenderFacts.safeParse({ why: 'sample', ...delta.facts }).success)
})

const equal = { failed: false, reasons: [] as RenderReason[] }
function crawl(
  planner: RenderPlanner,
  pages: [string, string][],
  outcome: (path: string) => typeof equal,
) {
  const rendered: string[] = []
  for (const [path, html] of pages) {
    const signals = rawSignals(html)
    planner.observe(path, signals)
    const why = planner.want(path, signals)
    if (!why) continue
    rendered.push(path)
    planner.record(path, outcome(path))
  }
  for (const path of planner.finish()) {
    if (!planner.catchUp(path)) continue
    rendered.push(path)
    planner.record(path, outcome(path))
  }
  return rendered
}

await test('three samples decide a template, a difference renders all of its pages', () => {
  const pages: [string, string][] = [
    ...Array.from({ length: 20 }, (_, i) => ['/blog/p' + i, article(i)] as [string, string]),
    ...Array.from({ length: 20 }, (_, i) => ['/shop/p' + i, product(i)] as [string, string]),
  ]
  const planner = new RenderPlanner({ mode: 'auto', seed: 'run-a' })
  // Products are filled by JavaScript, articles are not.
  const rendered = crawl(planner, pages, (path) =>
    path.startsWith('/shop') ? { failed: false, reasons: ['content'] } : equal,
  )
  const summary = RenderSummary.parse(planner.summary(undefined, 1234))
  assert.equal(summary.groups, 2)
  const shop = summary.list.find((g) => g.pattern === '/shop/*')
  const blog = summary.list.find((g) => g.pattern === '/blog/*')
  assert.equal(shop?.decision, 'render')
  assert.equal(shop?.rendered, 20)
  assert.deepEqual(shop?.reasons, ['content'])
  assert.equal(blog?.decision, 'html')
  // Three samples plus a deterministic control share of the rest.
  assert.equal(blog?.rendered, 3 + summary.control)
  assert.ok(summary.control <= 4)
  assert.equal(summary.rendered + summary.skipped, 40)
  // The same seed and order decide the same pages.
  assert.deepEqual(
    crawl(new RenderPlanner({ mode: 'auto', seed: 'run-a' }), pages, (p) =>
      p.startsWith('/shop') ? { failed: false, reasons: ['content'] } : equal,
    ),
    rendered,
  )
})

await test('two templates under one path pattern are decided apart', () => {
  const pages: [string, string][] = Array.from({ length: 12 }, (_, i) => [
    '/p' + i,
    i % 2 ? article(i) : product(i),
  ])
  const planner = new RenderPlanner({ mode: 'auto', seed: 'run-b' })
  crawl(planner, pages, (path) =>
    Number(path.slice(2)) % 2 ? equal : { failed: false, reasons: ['links'] },
  )
  const summary = planner.summary(undefined, 0)
  assert.equal(summary.groups, 2)
  assert.deepEqual(summary.list.map((g) => [g.pattern, g.decision, g.pages]).toSorted(), [
    ['/*', 'html', 6],
    ['/*', 'render', 6],
  ])
})

await test('a single deviating page is caught only by the control sample, deterministically', () => {
  const pages: [string, string][] = Array.from({ length: 200 }, (_, i) => ['/blog/p' + i, article(i)])
  const odd = (seed: string) => {
    const planner = new RenderPlanner({ mode: 'auto', seed })
    const rendered = crawl(planner, pages, (path) =>
      path === '/blog/p150' ? { failed: false, reasons: ['content'] } : equal,
    )
    return { rendered, summary: planner.summary(undefined, 0) }
  }
  const runs = Array.from({ length: 40 }, (_, i) => odd('seed-' + i))
  for (const { rendered, summary } of runs) {
    const hit = rendered.includes('/blog/p150')
    assert.equal(summary.controlHits, hit ? 1 : 0)
    // A control hit renders the rest of the template after the crawl.
    if (hit) assert.equal(summary.list[0]?.decision, 'render')
    else assert.equal(summary.list[0]?.decision, 'html')
  }
  // About five percent of the pages per run, so some runs catch it and most do not.
  const caught = runs.filter((r) => r.rendered.includes('/blog/p150')).length
  assert.ok(caught > 0 && caught < 10, String(caught))
})

await test('the control sample spreads over neighbouring paths of one run', () => {
  const planner = new RenderPlanner({ mode: 'auto', seed: 'spread' })
  const paths = Array.from({ length: 1000 }, (_, i) => '/blog/p' + i)
  for (const [i, path] of paths.entries()) {
    planner.observe(path, rawSignals(article(i)))
    planner.want(path, rawSignals(article(i)))
  }
  for (const path of paths.slice(0, 3)) planner.record(path, equal)
  const late = planner.finish().length
  assert.ok(late >= 30 && late <= 75, String(late))
})

await test('a template that closes after its pages were crawled still gets its control sample', () => {
  const planner = new RenderPlanner({ mode: 'auto', seed: 'late' })
  const paths = Array.from({ length: 200 }, (_, i) => '/blog/p' + i)
  // Parallel crawling: every page arrives before the first sample answers.
  const wanted = paths.filter((path, i) => {
    planner.observe(path, rawSignals(article(i)))
    return planner.want(path, rawSignals(article(i)))
  })
  assert.equal(wanted.length, 3)
  for (const path of wanted) planner.record(path, equal)
  const late = planner.finish()
  assert.ok(late.length >= 3 && late.length <= 20, String(late.length))
  assert.deepEqual(planner.finish(), late)
  const [first, ...rest] = late
  assert.ok(first)
  assert.equal(planner.catchUp(first), 'control')
  planner.record(first, { failed: false, reasons: ['content'] })
  for (const path of rest) planner.cancel(path)
  // The hit renders the rest of the template in the next round.
  assert.equal(planner.group(first)?.decision, 'render')
  assert.equal(planner.finish().length, 200 - wanted.length - 1)
  assert.equal(planner.summary(undefined, 0).controlHits, 1)
})

await test('quick rules, failures, cancellations and mode all', () => {
  const shell = '<html><body><div id="app"></div><script src="/a.js"></script></body></html>'
  const planner = new RenderPlanner({ mode: 'auto', seed: 's' })
  planner.observe('/app/1', rawSignals(shell))
  assert.equal(planner.want('/app/1', rawSignals(shell)), 'quick')
  planner.record('/app/1', { failed: false, reasons: ['content'] })
  assert.equal(planner.group('/app/1')?.decision, 'render')
  // An unchanged quick page is one sample: its template closes as HTML, never open.
  const lone = new RenderPlanner({ mode: 'auto', seed: 's' })
  lone.observe('/lone', rawSignals(shell))
  assert.equal(lone.want('/lone', rawSignals(shell)), 'quick')
  lone.record('/lone', { failed: false, reasons: [] })
  assert.deepEqual(lone.finish(), [])
  assert.equal(lone.summary(undefined, 0).list[0]?.decision, 'html')
  // Failed samples close the template as failed, its pages keep the raw HTML.
  const failing = new RenderPlanner({ mode: 'auto', seed: 's' })
  crawl(
    failing,
    Array.from({ length: 6 }, (_, i) => ['/x/' + i, article(i)]),
    () => ({ failed: true, reasons: [] }),
  )
  const failed = failing.summary(undefined, 0)
  assert.equal(failed.list[0]?.decision, 'failed')
  assert.equal(failed.failed, 3)
  // A sample handed out but cancelled by the budget is asked again.
  const open = new RenderPlanner({ mode: 'auto', seed: 's' })
  open.observe('/y/1', rawSignals(article(1)))
  assert.equal(open.want('/y/1', rawSignals(article(1))), 'sample')
  open.cancel('/y/1')
  const partial = RenderSummary.parse(open.summary('time', 10))
  assert.equal(partial.state, 'partial')
  assert.equal(partial.list[0]?.decision, 'open')
  assert.equal(partial.skipped, 1)
  // 'all' renders every page and never samples.
  const all = new RenderPlanner({ mode: 'all', seed: 's' })
  const every = crawl(
    all,
    Array.from({ length: 5 }, (_, i) => ['/z/' + i, article(i)]),
    () => equal,
  )
  assert.equal(every.length, 5)
  assert.deepEqual(all.summary(undefined, 0).list[0]?.reasons, ['all'])
})

const base = Observations.parse(analyze(article(1), origin, '/a').facts)
const rules = (render: unknown, version = ruleVersion) =>
  check(Observations.parse({ ...base, render }), version)
    .map((i) => i.rule)
    .filter((rule) => eleven.includes(rule))
await test('rule set 11 judges only rendered pages and never older runs', () => {
  assert.ok(ruleVersion >= 11)
  assert.deepEqual(eleven, [
    'rendered_content_delta',
    'rendered_metadata_delta',
    'rendered_links_delta',
    'render_script_error',
    'render_resource_blocked',
  ])
  assert.deepEqual(rules(undefined), [])
  assert.deepEqual(rules({ why: 'sample' }), [])
  const words = (base.content?.words ?? 0) + 300
  assert.deepEqual(rules({ why: 'template', words }), ['rendered_content_delta'])
  assert.deepEqual(rules({ why: 'template', words }, 10), [])
  assert.deepEqual(rules({ why: 'sample', noindex: true }), ['rendered_metadata_delta'])
  assert.deepEqual(rules({ why: 'sample', title: 'Anders' }), ['rendered_metadata_delta'])
  assert.deepEqual(rules({ why: 'sample', redirect: true }), ['rendered_metadata_delta'])
  assert.deepEqual(rules({ why: 'sample', links: 20, added: 5 }), ['rendered_links_delta'])
  assert.deepEqual(rules({ why: 'sample', links: 200, added: 5 }), [])
  assert.deepEqual(rules({ why: 'sample', errors: 1, hydration: 2 }), ['render_script_error'])
  // A failed render judges only the scripts robots.txt blocks.
  assert.deepEqual(rules({ why: 'sample', failure: 'timeout', blocked: 2, errors: 3 }), [
    'render_resource_blocked',
  ])
  for (const rule of eleven) {
    assert.ok(ruleGuidance[rule][0] && ruleGuidance[rule][1], rule)
    assert.equal(ruleLevel(rule), 'warning', rule)
  }
})

await test('rule set 11 is registered: comparisons, proofs, fixes and migration order', async () => {
  const sql = await migration('rule_set_eleven.sql')
  const matches = /FUNCTION data\.rule_matches[\s\S]*?\$\$;/.exec(sql)?.[0] ?? ''
  const groups = [
    ...matches.matchAll(/earlier IN \(([\d,]+)\) AND later IN \([\d,]+\) AND k IN \(([^)]*)\)/g),
  ]
  const withEleven = new Set(
    groups.filter((g) => g[1]?.split(',').includes('11')).flatMap((g) => g[2]?.match(/[a-z_]+/g) ?? []),
  )
  // Every earlier rule compares with rule set 11, the new ones only among themselves.
  assert.deepEqual(
    [...withEleven].toSorted(),
    // Rule set 12 adds rules from http_redirect_missing on (site-hosts.test.ts).
    Rule.options.slice(0, Rule.options.indexOf('rendered_content_delta')).toSorted(),
  )
  assert.match(sql, /data\.rule_matches\(\(value->>'ruleVersion'\)::int,11,/)
  assert.doesNotMatch(sql, /FUNCTION data\.notice_rules/)
  const proof = /FUNCTION data\.page_observation\([\s\S]*?\$\$;/.exec(sql)?.[0] ?? ''
  const settled = /FUNCTION data\.rule_settled[\s\S]*?\$\$;/.exec(sql)?.[0] ?? ''
  for (const rule of eleven) {
    assert.ok(proof.includes("'" + rule + "'"), rule)
    assert.ok(settled.includes("'" + rule + "'"), rule)
  }
  const at = files.indexOf('render_sampling.sql')
  assert.deepEqual(files.slice(at, at + 2), ['render_sampling.sql', 'rule_set_eleven.sql'])
  assert.ok(files.indexOf('audit_notice_phase.sql') < files.indexOf('render_sampling.sql'))
})

await test('the interactive check keeps the automation branch and allows only all or off', async () => {
  const latest = await migration('render_sampling.sql')
  const before = await migration('automation_audit.sql')
  const branch = (sql: string) =>
    /IF app\.config\('automation_run'\) IS NOT NULL THEN[\s\S]*?RETURN NULL;\r?\n END IF;/
      .exec(sql)?.[0]
      .replaceAll('\r\n', '\n')
  assert.ok(branch(before))
  assert.equal(branch(latest), branch(before))
  assert.match(latest, /NEW\.input->'rendering' IN \('"all"'::jsonb,'"off"'::jsonb\)/)
  assert.match(
    latest,
    /'rendering'\] OR \(session_user='cf_app' AND app\.config\('credential'\) IS NULL/,
  )
  assert.match(latest, /WHEN \(NEW\.input \?\| ARRAY\[[^\]]*'rendering'\]/)
  assert.match(latest, /::int<=50 ELSE false END/)
  // The summary bounds match the contract.
  assert.match(latest, /jsonb_array_length\(doc->'list'\)>40/)
  for (const reason of RenderReason.options) assert.ok(latest.includes('"' + reason + '"'), reason)
  assert.equal(auditPageLimit, 5000)
  assert.equal(ownedPageLimit, 10_000)
  const base = new RenderPlanner({ mode: 'auto', seed: 'x' }).summary(undefined, 0)
  const valid = (pages: number) => RenderSummary.safeParse({ ...base, pages, skipped: pages }).success
  // Results include verified sites. Admission still enforces the lower limit for other sources.
  assert.ok(valid(auditPageLimit + 1))
  assert.ok(valid(ownedPageLimit))
  assert.ok(!valid(ownedPageLimit + 1))
})
