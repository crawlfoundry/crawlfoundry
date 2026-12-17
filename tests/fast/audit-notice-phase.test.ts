import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { Rule, ruleLevel } from '@crawlfoundry/contracts/evidence'
import {
  FetchJob,
  PublicHttpsBinding,
  externalLink,
  linkPath,
  type FetchPage,
  type Fetched,
} from '@crawlfoundry/contracts/fetch'
import { CrawlLive, CrawlPulse } from '@crawlfoundry/contracts/audit-crawl-log'
import { levelCounts, ruleComparable } from '@crawlfoundry/contracts/audit-stats'
import { collect } from '../../packages/core/src/crawl.ts'
import { externalStatus } from '../../apps/worker/src/external-links.ts'

const migrations = new URL('../../packages/database/migrations/', import.meta.url)
const sql = (name: string) => readFile(new URL(name, migrations), 'utf8')

await test('external targets keep their query, ports and credentials stay out', () => {
  const origin = 'https://shop.auditfixture'
  const target = 'https://partner.auditfixture/produkt?url=https%3A%2F%2Fx.auditfixture%2F&token=a1'
  assert.equal(
    linkPath(target, 'https://partner.auditfixture'),
    '/produkt?url=https%3A%2F%2Fx.auditfixture%2F&token=a1',
  )
  assert.equal(externalLink(target, origin, '/')?.url, target)
  // Tracking and session parameters never make a second target.
  assert.equal(
    linkPath('https://partner.auditfixture/a?utm_source=x&id=5&sid=9', 'https://partner.auditfixture'),
    '/a?id=5',
  )
  assert.equal(
    linkPath('https://partner.auditfixture/a?utm_source=x', 'https://partner.auditfixture'),
    '/a',
  )
  // The proof never carries the query.
  assert.equal(externalLink(target, origin, '/')?.proof, 'https://partner.auditfixture/produkt')
  assert.equal(externalLink('https://partner.auditfixture:8443/x?a=1', origin, '/')?.url, undefined)
  assert.equal(externalLink('https://user:pw@partner.auditfixture/x?a=1', origin, '/'), undefined)
  assert.equal(linkPath('https://other.auditfixture/x?a=1', 'https://partner.auditfixture'), undefined)
  assert.equal(linkPath('https://partner.auditfixture/x\\y', 'https://partner.auditfixture'), undefined)
  const binding = PublicHttpsBinding.parse({
    organizationId: randomUUID(),
    workspaceId: randomUUID(),
    approvalId: randomUUID(),
    kind: 'public',
  })
  const job = {
    run: randomUUID(),
    origin: 'https://partner.auditfixture',
    resource: 'link' as const,
    binding,
  }
  assert.equal(
    FetchJob.safeParse({ ...job, path: '/produkt?token=a1&url=https%3A%2F%2Fx' }).success,
    true,
  )
  assert.equal(FetchJob.safeParse({ ...job, path: '/produkt?utm_source=x' }).success, false)
  // A page job still refuses a query it cannot name.
  assert.equal(
    FetchJob.safeParse({ run: job.run, origin: job.origin, path: '/p?url=https%3A%2F%2Fx', binding })
      .success,
    false,
  )
})

await test('the external link check reports its own progress after the crawl', async () => {
  const origin = 'https://shop.auditfixture'
  const links = Array.from(
    { length: 12 },
    (_, i) => `https://host${i % 6}.auditfixture/ziel-${i}?q=${i}`,
  )
  const html =
    '<!doctype html><html lang="de"><head><title>Start</title></head><body><main>' +
    links.map((href) => '<a href="' + href + '">Ziel</a>').join('') +
    '</main></body></html>'
  const crawled = await collect(
    origin,
    randomUUID(),
    1,
    ({ path }) => Promise.resolve({ ok: true, path, status: 200, redirects: 0, html }),
    AbortSignal.timeout(5000),
  )
  assert.ok(crawled.ok)
  const requested: string[] = []
  const fetch: FetchPage = (job) => {
    requested.push(job.origin + job.path)
    return Promise.resolve({
      ok: true,
      path: job.path,
      status: 200,
      redirects: 0,
      link: true,
    } as Fetched)
  }
  const steps: [number, number][] = []
  const checked = await externalStatus(
    randomUUID(),
    crawled.details,
    crawled.external,
    fetch,
    AbortSignal.timeout(5000),
    undefined,
    (done, total) => steps.push([done, total]),
  )
  assert.deepEqual(requested.toSorted(), links.toSorted())
  assert.deepEqual(steps[0], [0, 12])
  assert.deepEqual(steps.at(-1), [12, 12])
  assert.ok(steps.every(([done, total], i) => total === 12 && done >= (steps[i - 1]?.[0] ?? 0)))
  assert.equal(checked.pages[0]?.facts?.external?.checked, 12)
})

await test('the live state carries the external phase', () => {
  const pulse = {
    v: 1,
    at: 1_800_000_000_000,
    active: [],
    concurrency: { current: 0, maximum: 4, limited: null },
    outcomes: { ok: 3, redirected: 0, errors: 0, failed: 0 },
    series: [],
    external: { checked: 4, total: 9 },
  }
  assert.deepEqual(CrawlPulse.parse(pulse).external, { checked: 4, total: 9 })
  assert.equal(CrawlPulse.parse({ ...pulse, external: undefined }).external, undefined)
  assert.equal(
    CrawlPulse.shape.external.safeParse({ checked: 10, total: 9 }).success,
    false,
    'checked never exceeds total',
  )
  assert.equal(CrawlLive.shape.external.safeParse({ checked: 0, total: 0 }).success, true)
  assert.equal(CrawlLive.shape.external.safeParse(undefined).success, true)
})

await test('rule comparison mirrors the latest data.rule_matches', async () => {
  const history = await readFile(
    new URL('../../packages/database/src/history.ts', import.meta.url),
    'utf8',
  )
  const files = [...history.matchAll(/'([a-z0-9_]+\.sql)'/g)].map((m) => m[1] ?? '')
  let body = ''
  for (const file of files) {
    const text = await sql(file)
    body = /FUNCTION data\.rule_matches[\s\S]*?\$\$;/.exec(text)?.[0] ?? body
  }
  assert.ok(body)
  const groups = [
    ...body.matchAll(
      /earlier IN \(([\d,]+)\) AND later IN \(([\d,]+)\) AND k(?: IN \(([^)]*)\)|='([a-z_]+)')/g,
    ),
  ].map((g) => ({
    earlier: (g[1] ?? '').split(',').map(Number),
    later: (g[2] ?? '').split(',').map(Number),
    rules: g[3]?.match(/[a-z_]+/g) ?? [g[4] ?? ''],
  }))
  const versions = [...new Set(groups.flatMap((g) => [...g.earlier, ...g.later]))]
  const matches = (earlier: number, later: number, rule: string) =>
    earlier === later ||
    groups.some((g) => g.earlier.includes(earlier) && g.later.includes(later) && g.rules.includes(rule))
  for (const rule of Rule.options)
    for (const earlier of versions)
      for (const later of versions)
        assert.equal(
          ruleComparable(earlier, later, rule),
          matches(earlier, later, rule),
          `${rule} ${earlier}→${later}`,
        )
  assert.equal(ruleComparable(null, 10, 'title_missing'), false)
})

await test('notices count apart from warnings and errors', () => {
  const notice = Rule.options.find((rule) => ruleLevel(rule) === 'info')
  const warning = Rule.options.find((rule) => ruleLevel(rule) === 'warning')
  const error = Rule.options.find((rule) => ruleLevel(rule) === 'error')
  assert.ok(notice && warning && error)
  const rules = { [notice]: 3, [warning]: 5, [error]: 2, retired_rule: 7 }
  assert.deepEqual(levelCounts(rules), { error: 2, warning: 5, notice: 3 })
  assert.deepEqual(
    levelCounts(rules, (rule) => rule !== warning),
    { error: 2, warning: 0, notice: 3 },
  )
})

await test('a page that left a rule scope is never fixed', async () => {
  const ten = await sql('rule_set_ten.sql')
  const settled = /FUNCTION data\.rule_settled[\s\S]*?\$\$;/.exec(ten)?.[0] ?? ''
  const phase = await sql('audit_notice_phase.sql')
  const scope = /FUNCTION data\.rule_left_scope[\s\S]*?\$\$;/.exec(phase)?.[0] ?? ''
  const list = (text: string) =>
    [...text.matchAll(/WHEN (?:k|prior->>'rule') (?:IN \(([^)]*)\)|='([a-z_]+)')/g)].map((m) =>
      (m[1]?.match(/[a-z_]+/g) ?? [m[2] ?? '']).toSorted(),
    )
  assert.ok(list(scope).length > 0)
  for (const rules of list(scope))
    assert.ok(
      list(settled).some((other) => other.join() === rules.join()),
      rules.join() + ' matches data.rule_settled',
    )
  assert.match(phase, /data\.rule_left_scope\(/)
  assert.match(phase, /FUNCTION data\.insight_rule_changes/)
})
