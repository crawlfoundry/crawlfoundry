import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { HttpsBinding, PublicHttpsBinding, type FetchPage } from '@crawlfoundry/contracts/fetch'
import { serveBridge } from '@crawlfoundry/worker/bridge'
import { checkBrowser, localFetch } from '@crawlfoundry/worker/fetch-client'
import { siteGateway, type SiteNotice } from '@crawlfoundry/worker/gateway'
import { selectPublicAddress, systemResolver } from '@crawlfoundry/worker/targets'
import { samples } from '@crawlfoundry/worker/sample'

// No public traffic. Synthetic DNS and HTTPS only, plus the private worker socket.
const domain = 'garden.auditfixture'
const origin = 'https://' + domain
const ip = '93.184.216.10'
const identity = HttpsBinding.parse({
  organizationId: randomUUID(),
  workspaceId: randomUUID(),
  approvalId: randomUUID(),
})
const binding = PublicHttpsBinding.parse({ ...identity, kind: 'public' })
const job = { run: randomUUID(), origin, path: '/', binding }
const contact = 'crawler@operator.auditfixture'
const own = ['93.184.216.12']
const isolated = () => undefined
const allow = () => Promise.resolve(true)
const denied = { ok: false, reason: 'denied' }
const never = () => assert.fail('Unexpected outbound request')
async function socket() {
  if (process.platform === 'win32') return '\\\\.\\pipe\\cf-' + randomUUID()
  await mkdir('.agent-work/staging', { recursive: true })
  return resolve('.agent-work/staging/' + randomUUID() + '.sock')
}

await test('a site crawl connects only to public addresses outside the installation', () => {
  assert.equal(selectPublicAddress(own, [ip, '2606:2800:220:1:248:1893:25c8:1946']), ip)
  for (const answers of [
    [],
    ['10.0.0.1'],
    ['127.0.0.1'],
    ['169.254.169.254'],
    ['100.64.0.1'],
    ['192.168.1.1'],
    ['0.0.0.0'],
    [ip, '172.16.0.1'],
    [ip, '::ffff:169.254.169.254'],
    [ip, '::1'],
    [ip, 'fd00::1'],
    [ip, ...own],
    ['2606:2800:220:1:248:1893:25c8:1946'],
    Array<string>(17).fill(ip),
  ])
    assert.throws(() => selectPublicAddress(own, answers), /address/, answers.join(','))
})

await test('the service entry needs a contact and its own isolation', () => {
  assert.throws(() => siteGateway({ own }))
  assert.throws(() => siteGateway({ contact, own }, { isolated: () => assert.fail('isolation') }))
})

await test('only a public job binding of a public HTTPS origin reaches DNS', async () => {
  const service = siteGateway({ contact, own }, { isolated, resolve: never, send: never })
  const signal = AbortSignal.timeout(3000)
  for (const candidate of [
    { ...job, binding: undefined },
    { ...job, binding: identity },
    { ...job, origin: 'https://garden.example' },
    { ...job, origin: 'https://localhost' },
    { ...job, origin: 'http://' + domain },
    { ...job, origin: 'https://10.0.0.1' },
    { ...job, path: '/crawl-foundry-verification.txt' },
  ])
    assert.deepEqual(await service.fetchPage(candidate as never, signal, allow), denied)
  assert.deepEqual(await service.fetchPage(job, signal), denied)
  assert.deepEqual(await service.fetchPage(job, signal, () => Promise.resolve(false)), denied)
})

await test('private DNS answers and foreign redirects never receive a request', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const home = 'https://' + domain
  for (const [answers, location, reason, notice] of [
    [['10.0.0.1'], undefined, 'dns', { code: 'dns_private', origin: home }],
    [['169.254.169.254'], undefined, 'dns', { code: 'dns_private', origin: home }],
    [[ip, '127.0.0.1'], undefined, 'dns', { code: 'dns_private', origin: home }],
    [
      [ip],
      'https://other.auditfixture/',
      'redirect',
      { code: 'redirect_away', origin: 'https://other.auditfixture' },
    ],
    [[ip], 'http://' + domain + '/', 'redirect', { code: 'redirect_away', origin: 'http://' + domain }],
    [
      [ip],
      '//169.254.169.254/',
      'redirect',
      { code: 'redirect_away', origin: 'https://169.254.169.254' },
    ],
  ] as const) {
    const calls: string[] = []
    const reported: SiteNotice[] = []
    const service = siteGateway(
      { contact, own },
      {
        explain: (line) => void reported.push(line),
        isolated,
        resolve: () => Promise.resolve([...answers]),
        send: (url, address, policy) => {
          calls.push(address + ' ' + url.href)
          now += 1001
          return Promise.resolve(
            policy
              ? { status: 404, body: '' }
              : location
                ? { status: 302, location, body: 'private' }
                : { status: 200, body: '<title>x</title>' },
          )
        },
      },
    )
    assert.deepEqual(await service.fetchPage(job, AbortSignal.timeout(3000), allow), {
      ok: false,
      reason,
    })
    assert.deepEqual(reported, [notice])
    for (const call of calls) assert.ok(call.startsWith(ip + ' ' + origin + '/'), call)
  }
})

await test('websites of different workspaces crawl in parallel with the operator contact', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const seen: string[] = []
  const route = await socket()
  const service = siteGateway(
    { contact, own },
    {
      isolated,
      resolve: () => Promise.resolve([ip]),
      send: (url, address, policy, _signal, sent) => {
        assert.equal(address, ip)
        assert.equal(sent, contact)
        seen.push(url.href)
        now += 1001
        return Promise.resolve(
          policy ? { status: 404, body: '' } : { status: 200, body: '<title>Garden</title>' },
        )
      },
    },
  )
  await using bridge = await serveBridge(route, service)
  assert.ok(bridge.listening)
  assert.equal(await checkBrowser(route), 'public')
  const fetch = localFetch(route)
  const other = 'https://shop.auditfixture'
  const [first, second] = await Promise.all([
    fetch(job, AbortSignal.timeout(8000), allow),
    fetch({ ...job, run: randomUUID(), origin: other }, AbortSignal.timeout(8000), allow),
  ])
  assert.equal(first.ok, true)
  assert.equal(second.ok, true)
  assert.ok(seen.includes(origin + '/'))
  assert.ok(seen.includes(other + '/'))
})

await test('the system resolver answers without the bundled DNS configuration', async () => {
  const answers = await systemResolver()('localhost', AbortSignal.timeout(3000))
  assert.ok(answers.length > 0)
  assert.throws(() => selectPublicAddress(own, answers), /address/)
})

await test('a website that redirects to its www name is crawled there and other links skip', async () => {
  const pages: Record<string, string> = {
    '/': '<title>Start</title><main><a href="/a">A</a><a href="/go">Instagram</a></main>',
    '/a': '<title>A</title><main><a href="/">Start</a></main>',
  }
  const asked: string[] = []
  const fetch: FetchPage = ({ origin: from, path }) => {
    asked.push(from + path)
    if (from === origin) return Promise.resolve({ ok: false, reason: 'redirect' })
    if (path === '/go') return Promise.resolve({ ok: false, reason: 'redirect' })
    const html = pages[path]
    return Promise.resolve(
      html === undefined
        ? { ok: true, path, status: 404, html: '', redirects: 0 }
        : { ok: true, path, status: 200, html, redirects: 0 },
    )
  }
  const target = {
    organizationId: identity.organizationId,
    workspaceId: identity.workspaceId,
    publicApprovalId: binding.approvalId,
    approvalId: null,
    domain,
    origin,
    accessRevision: 'b'.repeat(64),
    sampleTitle: null,
    sampleDescription: null,
  }
  const result = await samples(undefined, fetch).run(
    randomUUID(),
    { mode: 'http', pageLimit: 25 },
    AbortSignal.timeout(8000),
    target,
    allow,
  )
  assert.ok(result && 'details' in result && result.details, JSON.stringify(result))
  assert.deepEqual(result.details.pages.map(({ path }) => path).sort(), ['/', '/a'])
  assert.ok(asked.includes('https://www.' + domain + '/a'))
})
