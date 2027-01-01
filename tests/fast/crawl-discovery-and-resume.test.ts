import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { analyze, collect, type JournalEntry } from '@crawlfoundry/core/worker'
import { readResponse } from '@crawlfoundry/worker/gateway'
import { sitemapDiscovery } from '../../apps/worker/src/sitemap.ts'
import { message } from './gateway-message.ts'

const origin = 'https://garten.auditfixture'

async function sitemapRun(home: number) {
  const run = randomUUID()
  const signal = AbortSignal.timeout(5000)
  const children = ['/a', '/b', '/c']
    .map((path) => `<sitemap><loc>${origin}${path}.xml</loc></sitemap>`)
    .join('')
  const fetch: FetchPage = ({ path, resource }) => {
    const status = path === '/' ? home : 200
    let html = status === 200 ? '<title>Garten</title>' : ''
    if (resource === 'robots') html = ''
    if (resource === 'sitemap')
      html =
        path === '/sitemap.xml'
          ? `<sitemapindex>${children}</sitemapindex>`
          : `<urlset><url><loc>${origin}${path.slice(0, -4)}</loc></url></urlset>`
    return Promise.resolve({ ok: true, path, status, redirects: 0, html })
  }
  const result = await collect(origin, run, 25, fetch, signal, {
    mode: 'sitemap',
    sitemap: sitemapDiscovery(origin, run, 25, fetch, signal),
  })
  assert.ok(result.ok)
  assert.equal(result.details.pages[0]?.status, home)
  return result
}

await test('Nach 401 und 404 auf der Startseite folgen die Sitemap-Seiten', async () => {
  for (const status of [404, 401]) {
    const result = await sitemapRun(status)
    assert.deepEqual(
      result.details.pages.map((page) => page.path),
      ['/', '/a', '/b', '/c'],
      `Nach HTTP ${status} auf / fehlen Sitemap-Seiten im Bericht`,
    )
  }
})

await test('Nach einer erreichbaren Startseite folgen alle drei Kinddateien', async () => {
  const result = await sitemapRun(200)
  assert.equal(result.coverage, 'complete')
  assert.deepEqual(
    result.details.pages.map((page) => page.path),
    ['/', '/a', '/b', '/c'],
  )
})

async function checkEncoding(type: string) {
  const html =
    '<html><head><meta name="description" content="charset=windows-1252">' +
    '<meta charset="utf-8"><title>Grüße aus Köln</title></head>' +
    '<body><a href="/küche">Küche</a></body></html>'
  const response = await readResponse(message(type, html), false)
  const { facts, links, issues } = analyze(response.body, origin, '/')
  assert.deepEqual(
    [facts.title, links[0]?.path, issues.some((issue) => issue.rule === 'text_encoding')],
    ['Grüße aus Köln', '/k%C3%BCche', false],
    'Die Beschreibung darf weder Titel noch Link verfälschen oder einen Zeichensatzfehler auslösen',
  )
}

await test('Die Beschreibung legt den Zeichensatz nicht fest', () => checkEncoding('text/html'))
await test('Der Zeichensatz der Antwort hat Vorrang', () => checkEncoding('text/html; charset=utf-8'))

await test('Nur die Zeichensatzangabe im passenden Meta-Element zählt', async () => {
  const declaration =
    '<script>const text = "<meta charset=utf-8>"</script><meta data-charset="utf-8">' +
    '<meta content="text/html; charset=windows-1252" http-equiv="Content-Type">'
  const bytes = Buffer.concat([Buffer.from(declaration), Buffer.from([0x80])])
  assert.match((await readResponse(message('text/html', bytes), false)).body, /€$/)
})

// Stop just after the third durable entry. Only the last request may be repeated.
async function listRun(kind: 'plain' | 'robots' | 'once' | 'twice', interrupt: boolean, legacy = false) {
  const run = randomUUID()
  const urls = ['/a', '/b', '/c', '/d']
  const requested: string[] = []
  const saved: JournalEntry[] = []
  const limited = new Set<string>()
  if (kind === 'once' || kind === 'twice') limited.add('/b')
  if (kind === 'twice') limited.add('/d')
  const fetch: FetchPage = ({ path }) => {
    requested.push(path)
    if (path === '/b' && kind === 'robots') return Promise.resolve({ ok: false, reason: 'robots' })
    if (limited.delete(path))
      return Promise.resolve({ ok: false, reason: 'throttled', retryAfter: 10, status: 429 })
    return Promise.resolve({ ok: true, status: 404, path, redirects: 0, html: '' })
  }
  const crawl = (stop?: AbortController) =>
    collect(origin, run, 100, fetch, stop?.signal ?? AbortSignal.timeout(5000), {
      mode: 'list',
      urls,
      parallel: 2,
      // Scale the wait and its budget together. One pause exhausts this mode.
      pauseBudget: 10,
      journal: {
        replay: saved.slice(),
        record: (seq, entry) => {
          saved[seq] = structuredClone(entry)
          if (seq === 2) stop?.abort()
          return Promise.resolve(true)
        },
      },
    })
  if (interrupt) {
    await assert.rejects(crawl(new AbortController()), { name: 'AbortError' })
    assert.equal(saved.length, 3)
    if (legacy) for (const entry of saved) delete entry.throttle
    requested.length = 0
  }
  const result = await crawl()
  assert.ok(result.ok)
  return { requested, report: result.crawl }
}

async function checkRequests(blocked: boolean) {
  const { requested, report } = await listRun(blocked ? 'robots' : 'plain', true)
  assert.equal(report.blocked, blocked ? 1 : 0)
  assert.deepEqual(requested, ['/d'], 'Nur /d ist offen, auch die Ablehnung für /b ist gespeichert')
}

await test('Eine gespeicherte robots.txt-Ablehnung bleibt gültig', () => checkRequests(true))
await test('Eine gespeicherte Antwort wird nicht wiederholt', () => checkRequests(false))

await test('Alte Einträge behalten Abrufe, aber belegen keine verbleibende Wartezeit', async () => {
  const { requested, report } = await listRun('twice', true, true)
  assert.deepEqual(requested, ['/d'])
  assert.deepEqual([report.paused, report.throttled, report.stop], [null, null, 'throttled'])
})

async function checkPause(interrupt: boolean) {
  const { report } = await listRun('once', interrupt)
  assert.equal(report.log[1]?.[3], 2)
  assert.deepEqual(
    [report.throttled, report.paused],
    [1, 10],
    'Die erste 429-Antwort und ihre zehn Millisekunden Pause zählen für den gesamten Lauf',
  )
}

await test('Ein Neustart erhält die gemessene Drosselung', () => checkPause(true))
await test('Ohne Neustart zählen alle Pausen', () => checkPause(false))

async function checkBudget(interrupt: boolean) {
  const { report } = await listRun('twice', interrupt)
  assert.equal(report.stop, 'throttled', 'Nach der Pause für /b bleibt keine zweite Pause für /d')
}

await test('Ein Neustart erneuert das Pausenbudget nicht', () => checkBudget(true))
await test('Ohne Neustart gilt das Pausenbudget einmal', () => checkBudget(false))
