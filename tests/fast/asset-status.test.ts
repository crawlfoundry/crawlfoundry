import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { AuditJobInput } from '@crawlfoundry/contracts/audit'
import { assetIssue, type AssetProof } from '@crawlfoundry/contracts/page-relations'
import { largeAssetBytes, type CrawlData } from '@crawlfoundry/contracts/evidence'
import {
  assetRequestLimit,
  assetRequestWindow,
  type FetchJob,
  type FetchPage,
} from '@crawlfoundry/contracts/fetch'
import { check, forgedAssets, type AuditTarget, type JournalEntry } from '@crawlfoundry/core/worker'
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

await test('records only exact, marked, unredirected statuses and reports a 404 image once', async () => {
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
  assert.deepEqual(result.metrics, { ...before.metrics, findingCount: before.metrics.findingCount + 1 })
  assert.deepEqual(
    details.pages.map((p) => p.issues),
    detailsOf(before).pages.map((p) =>
      p.path === '/' ? [...p.issues, { rule: 'asset_broken', severity: 'error' }] : p.issues,
    ),
  )
  const home = details.pages.find((p) => p.path === '/')?.facts
  assert.ok(home)
  assert.deepEqual(check(home, 13), detailsOf(before).pages.find((p) => p.path === '/')?.issues)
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

await test('only large local files with a successful response produce a size warning', async () => {
  const sized = (path: string, assetBytes: number): Reply => ({
    ok: true,
    path,
    status: 200,
    redirects: 0,
    html: '',
    asset: true,
    assetBytes,
  })
  const checked = site(
    {
      '/': page(
        'Home',
        image('https://other.de/foreign.png') +
          image('/move.png') +
          image('/exact.png') +
          '<script src="/big.js"></script>',
      ),
    },
    {
      '/big.js': sized('/big.js', largeAssetBytes + 1),
      '/move.png': file('/move.png', 302),
      '/exact.png': sized('/exact.png', largeAssetBytes),
    },
  )
  const details = detailsOf(await run(checked.fetch))
  const home = details.pages[0]
  assert.deepEqual(checked.assetRequests().sort(), ['/big.js', '/exact.png', '/move.png'])
  assert.deepEqual(
    home?.issues.filter((i) => i.rule.startsWith('asset_')),
    [{ rule: 'asset_large', severity: 'warning' }],
  )
  const facts = home?.facts
  assert.ok(facts)
  assert.ok(!check(facts, 13).some((i) => i.rule.startsWith('asset_')))
  const files = facts.relations?.assets
  const script = files?.find((f) => f.path === '/big.js')
  assert.ok(script)
  assert.equal(script.bytes, largeAssetBytes + 1)
  script.bytes = largeAssetBytes
  assert.ok(!check(facts).some((i) => i.rule.startsWith('asset_')))
  const redirect = files?.find((f) => f.path === '/move.png')
  assert.ok(redirect)
  redirect.bytes = largeAssetBytes + 1
  assert.equal(forgedAssets(withAssets, details), true)
})

await test('one file request supplies all four warnings and never turns unknown into a pass', async () => {
  const delivery = { type: 'html', cache: false, ttfb: 801 } as const
  const checked = site(
    { '/': page('Home', image('/a.png') + image('/a.png') + image('/other.png')) },
    {
      '/a.png': {
        ok: true,
        path: '/a.png',
        status: 200,
        redirects: 0,
        html: '',
        asset: true,
        assetBytes: 0,
        delivery,
      },
    },
  )
  const details = detailsOf(await run(checked.fetch))
  const facts = details.pages[0]?.facts
  const [file, unknown] = facts?.relations?.assets ?? []
  assert.ok(facts && file && unknown)
  assert.deepEqual(checked.assetRequests().sort(), ['/a.png', '/other.png'])
  assert.deepEqual(file.delivery, delivery)
  assert.equal(forgedAssets(withAssets, details), false)
  const rules = ['asset_empty', 'asset_type', 'asset_cache', 'asset_slow'] as const
  assert.deepEqual(
    check(facts).filter((i) => i.rule.startsWith('asset_')),
    rules.map((rule) => ({ rule, severity: 'warning' })),
  )
  assert.ok(!check(facts, 13).some((i) => i.rule.startsWith('asset_')))
  for (const rule of rules) {
    assert.equal(assetIssue(rule, unknown), undefined)
    for (const httpStatus of [null, 204, 301, 403, 404, 429, 503])
      assert.equal(assetIssue(rule, { ...file, httpStatus }), undefined)
  }
  file.bytes = 1
  file.delivery = { type: 'image', cache: true, ttfb: 800 }
  for (const rule of rules) assert.equal(assetIssue(rule, file), false)
  assert.ok(!check(facts).some((i) => i.rule.startsWith('asset_')))
  file.delivery = { cache: true }
  assert.equal(assetIssue('asset_type', file), undefined)
  assert.equal(assetIssue('asset_slow', file), undefined)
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
  const filesSkipped = details.pages.flatMap((p) => p.facts?.relations?.assets ?? [])
  assert.equal(filesSkipped.filter((f) => f.unchecked === 'limit').length, 250)
  assert.ok(details.pages.every((p) => !p.issues.some((i) => i.rule.startsWith('asset_'))))
  assert.equal(forgedAssets(withAssets, details), false)
})

await test('a restarted worker replays finished pages and skips a file already admitted', async () => {
  const entries: JournalEntry[] = []
  const effect = randomUUID()
  const input = AuditJobInput.parse({ ...withAssets, pageLimit: 30 })
  const stop = new AbortController()
  const recorded: string[] = []
  const original = site(pages)
  const fetch: FetchPage = async (job, signal) => {
    if (job.resource !== 'asset') return original.fetch(job, signal)
    if (recorded.includes(job.path)) return { ok: false, reason: 'unsupported' }
    recorded.push(job.path)
    if (recorded.length === 1) stop.abort()
    return file(job.path)
  }
  const attempt = (signal: AbortSignal) =>
    samples(undefined, fetch).run(
      effect,
      input,
      signal,
      target,
      () => Promise.resolve(true),
      undefined,
      {
        stopAt: Date.now() + 60000,
        journal: {
          replay: entries.slice(),
          record: (seq, entry) => {
            assert.equal(entries[seq], undefined)
            entries[seq] = entry
            return Promise.resolve(true)
          },
        },
      },
    )
  await assert.rejects(attempt(stop.signal), { name: 'AbortError' })
  assert.ok(entries.length >= 2)
  const resumed = detailsOf(await attempt(new AbortController().signal))
  assert.deepEqual(
    resumed.pages.map((p) => p.path),
    ['/', '/garten/'],
  )
  assert.equal(statuses(resumed).get('/a.png'), null)
  assert.equal(statuses(resumed).get('/d.png'), 200)
  assert.equal(recorded.length, 5)
})

await test('access restrictions are not broken files', async () => {
  const source = site(
    { '/': page('Home', image('/a.png') + image('/b.png')) },
    {
      '/a.png': file('/a.png', 401),
      '/b.png': file('/b.png', 403),
    },
  )
  const details = detailsOf(await run(source.fetch))
  assert.deepEqual([...statuses(details).values()], [401, 403])
  assert.ok(!details.pages[0]?.issues.some((issue) => issue.rule === 'asset_broken'))
})

await test('a file pause ends before the next request, without retrying the 429', async () => {
  const calls: number[] = []
  const source = site(
    { '/': page('Home', image('/a.png') + image('/b.png')) },
    {
      '/a.png': { ok: false, reason: 'throttled', retryAfter: 30, status: 429 },
    },
    () => calls.push(performance.now()),
  )
  const details = detailsOf(await run(source.fetch))
  assert.deepEqual(source.assetRequests(), ['/a.png', '/b.png'])
  assert.ok(calls[1]! - calls[0]! >= 25)
  assert.equal(details.pages[0]?.facts?.relations?.assets?.[0]?.unchecked, 'throttled')
  assert.equal(statuses(details).get('/b.png'), 200)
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
  for (const path of ['/a.png', '/c.png', '/s.css']) {
    const inconsistent = edit((assets) => {
      const file = assets.find((item) => item.path === path)
      assert.ok(file)
      file.delivery = { cache: false }
    })
    assert.equal(forgedAssets(withAssets, inconsistent), true, path)
  }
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
      edit((assets) =>
        assets.forEach((a) => {
          delete a.httpStatus
          delete a.unchecked
        }),
      ),
    ),
    false,
  )
})

await test('image candidates have their own status despite a working placeholder', async () => {
  const checked = site(
    {
      '/': page(
        'Home',
        '<picture><source srcset="/wide.jpg 2x">' +
          '<img src="/ok.jpg" srcset="/small.jpg 1x" data-src="/full.jpg"></picture>',
      ),
    },
    {
      '/wide.jpg': file('/wide.jpg', 404),
      '/small.jpg': file('/small.jpg', 404),
      '/full.jpg': {
        ok: true,
        path: '/full.jpg',
        status: 200,
        redirects: 0,
        html: '',
        asset: true,
        delivery: { type: 'html', cache: true },
      },
    },
  )
  const details = detailsOf(await run(checked.fetch))
  assert.equal(checked.assetRequests()[0], '/ok.jpg')
  assert.equal(statuses(details).get('/wide.jpg'), 404)
  assert.equal(statuses(details).get('/small.jpg'), 404)
  const home = details.pages[0]
  assert.ok(home)
  assert.ok(home.issues.some((i) => i.rule === 'asset_broken'))
  assert.ok(home.issues.some((i) => i.rule === 'asset_type'))
  assert.equal(forgedAssets(withAssets, details), false)
})

await test('a cut image query cannot borrow the bare file size, cache or status', async () => {
  const checked = site({ '/': page('Home', image('/bild.jpg?w=80')) })
  const details = detailsOf(await run(checked.fetch))
  assert.deepEqual(checked.assetRequests(), [])
  const item = details.pages[0]?.facts?.relations?.assets?.[0]
  assert.ok(item?.variant)
  assert.equal(item.httpStatus, null)
  for (const rule of ['asset_large', 'asset_empty', 'asset_cache'] as const)
    assert.equal(assetIssue(rule, item), undefined)
  assert.equal(forgedAssets(withAssets, details), false)
})

await test('an external base does not remove a broken absolute image', async () => {
  const checked = site(
    {
      '/':
        '<base href="https://other.example/">' + image('https://shop.de/bild.jpg') + image('local.jpg'),
    },
    { '/bild.jpg': file('/bild.jpg', 404) },
  )
  const details = detailsOf(await run(checked.fetch))
  assert.deepEqual(checked.assetRequests(), ['/bild.jpg'])
  assert.equal(statuses(details).get('/bild.jpg'), 404)
  // The base sends local.jpg to the other host, so no file of this site is missing.
  assert.equal(details.pages[0]?.facts?.technical?.assetsIncomplete, undefined)
  // An address nobody can resolve leaves the relative file open.
  const long = '<base href="/' + 'a'.repeat(2100) + '/">'
  const open = site({ '/': long + image('https://shop.de/bild.jpg') + image('local.jpg') })
  const cut = detailsOf(await run(open.fetch))
  assert.equal(cut.pages[0]?.facts?.technical?.assetsIncomplete, true)
})
