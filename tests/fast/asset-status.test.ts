import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { AuditJobInput } from '@crawlfoundry/contracts/audit'
import type { AssetProof } from '@crawlfoundry/contracts/page-relations'
import type { CrawlData } from '@crawlfoundry/contracts/evidence'
import {
  assetRequestLimit,
  assetRequestWindow,
  type FetchJob,
  type FetchPage,
} from '@crawlfoundry/contracts/fetch'
import { forgedAssets, type AuditTarget } from '@crawlfoundry/core/worker'
import { samples } from '@crawlfoundry/worker/sample'

type Reply = Awaited<ReturnType<FetchPage>>
const target = {
  organizationId: OrganizationId.parse(randomUUID()),
  workspaceId: WorkspaceId.parse(randomUUID()),
  domain: 'shop.de',
  accessRevision: 'd'.repeat(64),
  origin: 'https://shop.de',
  sampleTitle: null,
  sampleDescription: null,
  approvalId: null,
  publicApprovalId: randomUUID(),
} satisfies AuditTarget
const withAssets = AuditJobInput.parse({ mode: 'http', pageLimit: 5, assets: true })
const plain = AuditJobInput.parse({ mode: 'http', pageLimit: 5 })
const ok = (path: string, status = 200, redirects = 0, html = ''): Reply => ({
  ok: true,
  path,
  status,
  redirects,
  html,
})
// The gateway marks every status-only reply to an asset request.
const file = (path: string, status = 200): Reply => ({
  ok: true,
  path,
  status,
  redirects: 0,
  html: '',
  asset: true,
})
const image = (path: string) => '<img src="' + path + '" alt="Bild" width="10" height="10">'
const page = (title: string, body: string) =>
  '<html lang="de"><title>' + title + '</title><h1>' + title + '</h1>' + body

function site(pages: Record<string, string>, assets: Record<string, Reply> = {}, hook?: () => void) {
  const requests: FetchJob[] = []
  const fetch: FetchPage = (job) => {
    requests.push(job)
    if (job.resource === 'asset') {
      hook?.()
      return Promise.resolve(assets[job.path] ?? file(job.path))
    }
    const html = pages[job.path]
    return Promise.resolve(html ? ok(job.path, 200, 0, html) : ok(job.path, 404))
  }
  return {
    fetch,
    assetRequests: () => requests.filter((r) => r.resource === 'asset').map((r) => r.path),
  }
}
async function run(fetch: FetchPage, input = withAssets, canFetch = () => Promise.resolve(true)) {
  const signal = new AbortController().signal
  return samples(undefined, fetch).run(randomUUID(), input, signal, target, canFetch)
}
function statuses(details: CrawlData) {
  const found = new Map<string, number | null | undefined>()
  for (const page of details.pages)
    for (const asset of page.facts?.relations?.assets ?? []) {
      assert.ok(!found.has(asset.path) || found.get(asset.path) === asset.httpStatus)
      found.set(asset.path, asset.httpStatus)
    }
  return found
}
function detailsOf(result: Awaited<ReturnType<typeof run>>) {
  assert.ok(result && 'details' in result && result.details)
  return result.details
}

const pages = {
  '/': page(
    'Start',
    image('/a.png') +
      '<script src="/app.js"></script><link rel="stylesheet" href="/s.css">' +
      image('/c.png') +
      '<a href="/garten/">Garten</a>',
  ),
  '/garten/': page('Garten', image('/a.png') + image('/d.png') + '<a href="/">Start</a>'),
}
const replies: Record<string, Reply> = {
  '/a.png': file('/a.png'),
  '/app.js': ok('/neu.js', 200, 1),
  '/s.css': { ok: false, reason: 'robots' },
  '/c.png': file('/c.png', 404),
  // An exact reply without the asset marker is not a resource status.
  '/d.png': ok('/d.png'),
}

await test('records only exact, marked, unredirected statuses once per file without changing findings', async () => {
  const checked = site(pages, replies)
  const result = await run(checked.fetch)
  const details = detailsOf(result)
  assert.deepEqual(checked.assetRequests().sort(), ['/a.png', '/app.js', '/c.png', '/d.png', '/s.css'])
  assert.deepEqual(
    statuses(details),
    new Map<string, number | null>([
      ['/a.png', 200],
      ['/app.js', null],
      ['/s.css', null],
      ['/c.png', 404],
      ['/d.png', null],
    ]),
  )
  const before = await run(site(pages, replies).fetch, plain)
  assert.ok(result && before && 'metrics' in result && 'metrics' in before)
  assert.deepEqual(result.metrics, before.metrics)
  assert.deepEqual(
    details.pages.map((p) => p.issues),
    detailsOf(before).pages.map((p) => p.issues),
  )
  assert.equal(forgedAssets(withAssets, details), false)
})

await test('leaves the evidence unchanged and requests nothing without the option', async () => {
  const checked = site(pages, replies)
  const details = detailsOf(await run(checked.fetch, plain))
  assert.deepEqual(checked.assetRequests(), [])
  for (const status of statuses(details).values()) assert.equal(status, undefined)
  for (const p of details.pages)
    for (const asset of p.facts?.relations?.assets ?? []) assert.ok(!('httpStatus' in asset))
})

await test('requests at most the shared limit of distinct files and keeps the rest unknown', async () => {
  // Five pages with 50 images, 50 scripts and 50 stylesheets each: 750 files, 500 checked.
  const files = (prefix: string) =>
    Array.from({ length: 50 }, (_, n) => image('/' + prefix + n + '.png')).join('') +
    Array.from({ length: 50 }, (_, n) => '<script src="/' + prefix + n + '.js"></script>').join('') +
    Array.from({ length: 50 }, (_, n) => '<link rel="stylesheet" href="/' + prefix + n + '.css">').join(
      '',
    )
  const names = ['a', 'b', 'c', 'd', 'e']
  const many = Object.fromEntries(
    names.map((name, i) => [
      i ? '/' + name + '/' : '/',
      page(name, files(name) + names.map((n, j) => (j ? '<a href="/' + n + '/">x</a>' : '')).join('')),
    ]),
  )
  const checked = site(many)
  const details = detailsOf(await run(checked.fetch))
  assert.equal(assetRequestLimit, 500)
  assert.equal(checked.assetRequests().length, assetRequestLimit)
  assert.equal(new Set(checked.assetRequests()).size, assetRequestLimit)
  const values = [...statuses(details).values()]
  assert.equal(values.length, 750)
  assert.equal(values.filter((v) => v === 200).length, assetRequestLimit)
  assert.equal(values.filter((v) => v === null).length, 750 - assetRequestLimit)
  assert.equal(forgedAssets(withAssets, details), false)
})

await test('a revoked permission ends the run as denied and stops all requests', async () => {
  let allowed = true
  const checked = site(pages, replies, () => (allowed = false))
  const result = await run(checked.fetch, withAssets, () => Promise.resolve(allowed))
  assert.ok(result && 'failure' in result)
  assert.equal(result.failure, 'denied')
  assert.equal(checked.assetRequests().length, 1)
})

await test('an interrupted resource or five unanswered files stop further requests and leave them unknown', async () => {
  const checked = site(pages, { '/a.png': { ok: false, reason: 'interrupted' } })
  const details = detailsOf(await run(checked.fetch))
  assert.equal(checked.assetRequests().length, 1)
  for (const status of statuses(details).values()) assert.equal(status, null)
  // A single slow file stays unknown and the next files are still checked.
  const slow = site(pages, { '/a.png': { ok: false, reason: 'unreachable' } })
  const measured = statuses(detailsOf(await run(slow.fetch)))
  assert.equal(slow.assetRequests().length, 5)
  assert.equal(measured.get('/a.png'), null)
  assert.equal(measured.get('/c.png'), 200)
  for (const reason of ['busy', 'unreachable'] as const) {
    const files = Array.from({ length: 8 }, (_, n) => '/x' + n + '.png')
    const gone = site(
      { '/': page('Start', files.map(image).join('')) },
      Object.fromEntries(files.map((path) => [path, { ok: false, reason }])),
    )
    const result = statuses(detailsOf(await run(gone.fetch)))
    assert.equal(gone.assetRequests().length, 5)
    for (const status of result.values()) assert.equal(status, null)
  }
})

await test('the end of the resource window leaves the rest unknown without failing the run', async (t) => {
  let started = false
  // Jumps the clock past the shared window after the first request instead of waiting.
  const checked = site(pages, replies, () => {
    if (started) return
    started = true
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() + assetRequestWindow })
  })
  const details = detailsOf(await run(checked.fetch))
  assert.deepEqual(checked.assetRequests(), ['/a.png'])
  const values = statuses(details)
  assert.equal(values.get('/a.png'), 200)
  for (const [path, status] of values) if (path !== '/a.png') assert.equal(status, null)
})

await test('cancellation during the resource checks is not hidden', async () => {
  const controller = new AbortController()
  const checked = site(pages, replies, () => controller.abort())
  const source = samples(undefined, checked.fetch)
  await assert.rejects(
    source.run(randomUUID(), withAssets, controller.signal, target, () => Promise.resolve(true)),
  )
  assert.equal(checked.assetRequests().length, 1)
})

await test('laboratory profiles never check resources', async () => {
  const checked = site(pages, replies)
  const lab = {
    ...target,
    domain: 'shop.test',
    origin: 'https://shop.test',
    approvalId: randomUUID(),
    publicApprovalId: null,
  } as AuditTarget
  const result = await samples(undefined, checked.fetch).run(
    randomUUID(),
    withAssets,
    new AbortController().signal,
    lab,
    () => Promise.resolve(true),
  )
  assert.deepEqual(result && 'failure' in result && result.failure, 'denied')
  assert.equal(checked.assetRequests().length, 0)
})

await test('requests each decoded NFC file once and keeps other spellings unknown', async () => {
  // Upper and lower case escapes and a decomposed accent name the same file.
  const spellings = ['/caf%C3%A9.png', '/caf%c3%a9.png', '/cafe\u0301.png']
  const cafe = { '/': page('Start', spellings.map(image).join('')) }
  const checked = site(cafe)
  const result = await run(checked.fetch)
  const details = detailsOf(result)
  assert.deepEqual(checked.assetRequests(), ['/caf%C3%A9.png'])
  assert.deepEqual(
    statuses(details),
    new Map<string, number | null>([
      ['/caf%C3%A9.png', 200],
      ['/caf%c3%a9.png', null],
      ['/cafe%CC%81.png', null],
    ]),
  )
  const before = await run(site(cafe).fetch, plain)
  assert.ok(result && before && 'metrics' in result && 'metrics' in before)
  assert.deepEqual(result.metrics, before.metrics)
  assert.equal(forgedAssets(withAssets, details), false)
  const edit = (change: (assets: AssetProof[], start: CrawlData['pages'][number]) => void) => {
    const copy = structuredClone(details)
    const start = copy.pages.find((p) => p.path === '/')
    assert.ok(start)
    change(
      copy.pages.flatMap((p) => p.facts?.relations?.assets ?? []),
      start,
    )
    return copy
  }
  // A second reply for the same file is forged.
  const twice = edit((assets) => {
    for (const asset of assets) if (asset.path === '/caf%c3%a9.png') asset.httpStatus = 200
  })
  assert.equal(forgedAssets(withAssets, twice), true)
  // A visited page under another spelling admits no extra request.
  const alias = edit((_, start) => Object.assign(start, { path: '/cafe%CC%81.png', status: 200 }))
  assert.equal(forgedAssets(withAssets, alias), true)
  // An exact page status takes precedence and the other spellings stay unknown.
  const exact = edit((_, start) => Object.assign(start, { path: '/caf%C3%A9.png', status: 200 }))
  assert.equal(forgedAssets(withAssets, exact), false)
})

await test('the completion check rejects forged or inconsistent resource statuses', async () => {
  const details = detailsOf(await run(site(pages, replies).fetch))
  const edit = (change: (assets: AssetProof[], copy: CrawlData) => void) => {
    const copy = structuredClone(details)
    const assets = copy.pages.flatMap((p) => p.facts?.relations?.assets ?? [])
    change(assets, copy)
    return copy
  }
  // A measured page of the same path must agree with the stored resource status.
  const measured = (status: number) =>
    edit((_, copy) => {
      const garten = copy.pages.find((p) => p.path === '/garten/')
      if (garten) Object.assign(garten, { path: '/c.png', status })
    })
  assert.equal(forgedAssets(withAssets, measured(200)), true)
  assert.equal(forgedAssets(withAssets, measured(404)), false)
  assert.equal(forgedAssets(plain, details), true)
  assert.equal(forgedAssets({ ...withAssets, render: true }, details), true)
  const excluded = AuditJobInput.parse({ ...withAssets, scope: { exclude: ['/a.png'] } })
  assert.equal(forgedAssets(excluded, details), true)
  assert.equal(
    forgedAssets(
      withAssets,
      edit((assets) => {
        const first = assets.find((a) => a.path === '/a.png')
        if (first) first.httpStatus = 404
      }),
    ),
    true,
  )
  assert.equal(
    forgedAssets(
      withAssets,
      edit((assets) => {
        const style = assets.find((a) => a.path === '/s.css')
        if (style) Object.assign(style, { path: '/garten/', httpStatus: 200 })
      }),
    ),
    true,
  )
  // Unknown values and older evidence without the field stay valid.
  assert.equal(
    forgedAssets(
      withAssets,
      edit((assets) => assets.forEach((a) => (a.httpStatus = null))),
    ),
    false,
  )
  assert.equal(
    forgedAssets(
      withAssets,
      edit((assets) => assets.forEach((a) => delete a.httpStatus)),
    ),
    false,
  )
})
