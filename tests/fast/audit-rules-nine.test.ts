import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import {
  Rule as Rules,
  Observations,
  ruleLevel,
  ruleSeverity,
  shortContentWords,
  slowResponseMs,
  type Rule,
} from '@crawlfoundry/contracts/evidence'
import { ruleText } from '@crawlfoundry/contracts/audit-export'
import { analyze, check, type AnalyzeOptions } from '../../packages/core/src/rules.ts'

// Rule set 9 ends where rule set 10 begins (audit-rules-ten.test.ts).
const nine = Rules.options.slice(
  Rules.options.indexOf('hsts_missing'),
  Rules.options.indexOf('external_link_broken'),
)
const ten = Rules.options.slice(Rules.options.indexOf('external_link_broken'))
const words = (n: number) => '<p>' + 'Garten '.repeat(n) + '</p>'
// An indexable page with every protection and enough text. Rule set 9 finds nothing.
function page(body = words(400), extra = '') {
  const html =
    '<html lang="de"><head><title>Gartenstudio Hamburg Beratung</title>' +
    '<meta name="description" content="Gartenplanung und Pflege in Hamburg mit Beratung vor Ort und festen Preisen.">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<link rel="canonical" href="https://studio.example/a">' +
    extra +
    '</head><body><h1>Gartenstudio</h1><main>' +
    body +
    '<a href="/b">Leistungen</a></main></body></html>'
  const { facts } = analyze(html, 'https://studio.example', '/a')
  assert.ok(facts.technical)
  facts.technical.headers = 31
  facts.technical.response = { ttfb: 120, transferred: 1000 }
  return Observations.parse(facts)
}
const found = (f: Observations, version?: number) =>
  check(f, version)
    .map((i) => i.rule)
    .filter((rule) => nine.includes(rule))
const only = (f: Observations, ...rules: Rule[]) => assert.deepEqual(found(f), rules)
const edit = (change: (f: Observations) => void, base = page()) => {
  const copy = structuredClone(base)
  change(copy)
  return Observations.parse(copy)
}

await test('a protected, fast and linked page with enough text has no rule set 9 finding', () => {
  only(page())
})

await test('HSTS and the other security headers come from the stored header mask', () => {
  only(
    edit((f) => void (f.technical!.headers = 31 - 1)),
    'hsts_missing',
  )
  for (const bit of [2, 4, 16])
    only(
      edit((f) => void (f.technical!.headers = 31 - bit)),
      'security_headers',
    )
  // Framing needs X-Frame-Options or frame-ancestors in the CSP.
  only(
    edit((f) => void (f.technical!.headers = 31 - 8)),
    'security_headers',
  )
  only(
    edit((f) => {
      f.technical!.headers = 31 - 8
      f.technical!.response!.csp = "default-src 'self'; frame-ancestors 'none'"
    }),
  )
  // Without a recorded mask (older run, upload) nothing is claimed.
  only(edit((f) => void delete f.technical!.headers))
})

await test('the first byte sets one of two answer time rules', () => {
  const at = (ttfb: number, previous = ttfb) =>
    edit((f) => {
      f.technical!.response!.ttfb = ttfb
      f.technical!.previousTtfb = previous
    })
  only(edit((f) => void (f.technical!.response!.ttfb = slowResponseMs.error + 1)))
  only(at(slowResponseMs.error + 1, slowResponseMs.warning))
  only(at(slowResponseMs.error + 1, slowResponseMs.warning + 1), 'response_slow')
  only(at(slowResponseMs.warning))
  only(at(slowResponseMs.warning + 1), 'response_slow')
  only(at(slowResponseMs.error), 'response_slow')
  only(at(slowResponseMs.error + 1), 'response_very_slow')
  only(edit((f) => void delete f.technical!.response))
  assert.equal(ruleSeverity('response_very_slow'), 'error')
  assert.equal(ruleLevel('response_slow'), 'warning')
})

await test('a missing viewport is reported', () => {
  only(
    edit((f) => void (f.technical!.viewport = false)),
    'viewport_missing',
  )
})

await test('only an indexable page outside complete sitemaps misses the sitemap', () => {
  only(
    edit((f) => void (f.unlisted = true)),
    'sitemap_missing',
  )
  only(
    edit((f) => {
      f.unlisted = true
      f.noindex = true
    }),
  )
  only(
    edit((f) => {
      f.unlisted = true
      f.technical!.canonical = 'internal'
      f.technical!.canonicalPath = '/b'
    }),
  )
})

await test('a dead end needs the complete link list of an unscoped run', () => {
  const html = (links: string) =>
    '<html lang="de"><title>Ende</title><meta name="viewport" content="width=device-width"><h1>Ende</h1><main>' +
    words(400) +
    links +
    '</main></html>'
  const facts = (links: string, scope?: AnalyzeOptions['scope']) => {
    const value = analyze(html(links), 'https://studio.example', '/end', scope && { scope }).facts
    value.technical!.headers = 31
    return value
  }
  assert.equal(facts('').links?.none, true)
  assert.equal(facts('<a href="/end">Hier</a><a href="#top">Oben</a>').links?.none, true)
  assert.equal(facts('<a href="/next">Weiter</a>').links?.none, undefined)
  assert.equal(facts('', { include: ['/end'] }).links?.none, undefined)
  assert.ok(found(facts('')).includes('links_dead_end'))
  assert.ok(!found(facts('<a href="/next">Weiter</a>')).includes('links_dead_end'))
  only(
    edit((f) => {
      f.links = { ...f.links, none: true }
      f.noindex = true
    }),
  )
})

await test('little text and text only after JavaScript', () => {
  only(page(words(shortContentWords)))
  only(page(words(shortContentWords - 10)), 'content_short')
  // Thin main text below 150 words stays content_thin alone.
  assert.deepEqual(found(page(words(40))), [])
  assert.ok(check(page(words(40))).some((i) => i.rule === 'content_thin'))
  const scripted = edit((f) => {
    f.content!.words = 0
    f.technical!.scripts = 1
  })
  only(scripted, 'content_script_only')
  only(edit((f) => void (f.noindex = true), scripted))
  // Rule set 9 left a page that fell back from rendering unjudged. Rule set 10 judges
  // the delivered HTML, as the fallback run already did when it stored its issues.
  const fallback = edit((f) => void (f.renderFailure = 'timeout'), scripted)
  assert.deepEqual(found(fallback, 9), [])
  only(fallback, 'content_script_only')
})

await test('older rule sets never apply rule set 9', () => {
  const all = edit((f) => {
    f.technical!.headers = 0
    f.technical!.viewport = false
    f.technical!.response!.ttfb = 5000
    f.unlisted = true
  })
  assert.ok(found(all).length >= 4)
  assert.deepEqual(found(all, 8), [])
})

await test('rule set 9 is registered for exports, levels and comparisons', async () => {
  for (const rule of nine) assert.ok(ruleText(rule).title && ruleText(rule).fix, rule)
  const sql = await readFile(
    new URL('../../packages/database/migrations/rule_set_nine.sql', import.meta.url),
    'utf8',
  )
  const matches = /FUNCTION data\.rule_matches[\s\S]*?\$\$;/.exec(sql)?.[0] ?? ''
  const groups = [
    ...matches.matchAll(/earlier IN \(([\d,]+)\) AND later IN \([\d,]+\) AND k IN \(([^)]*)\)/g),
  ]
  const withNine = new Set(
    groups.filter((g) => g[1]?.split(',').includes('9')).flatMap((g) => g[2]?.match(/[a-z_]+/g) ?? []),
  )
  // Every earlier rule compares with rule set 9, no new rule compares with an older run.
  assert.deepEqual(
    [...withNine].toSorted(),
    Rules.options.filter((rule) => !nine.includes(rule) && !ten.includes(rule)).toSorted(),
  )
  assert.match(sql, /data\.rule_matches\(\(value->>'ruleVersion'\)::int,9,/)
  const proof = /FUNCTION data\.page_observation\([\s\S]*?\$\$;/.exec(sql)?.[0] ?? ''
  for (const rule of nine) assert.ok(proof.includes("'" + rule + "'"), rule)
  assert.match(sql, /DELETE FROM jobs\.crawl_pulse c WHERE NOT EXISTS/)
})
