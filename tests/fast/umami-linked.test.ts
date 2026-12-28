import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { TrafficReport } from '@crawlfoundry/contracts/monitoring'
import {
  adapters,
  ProviderResponse,
  searchConsole,
  sealLinkedUmami,
  type Transport,
} from '@crawlfoundry/core/providers'
import { readLinkedUmami } from '../../tools/developer-link.ts'
import { analyticsFixture } from '../tracking.ts'

await test('a linked Umami site can predate its registration but never a reset or workspace boundary', async () => {
  const { providers, remote } = analyticsFixture()
  const transport = providers.externalSend
  assert.ok(transport)
  const now = Date.parse('2026-03-31T12:23:45Z')
  const identity = {
    actor: 'reader',
    customer: randomUUID(),
    org: OrganizationId.parse(randomUUID()),
    site: WorkspaceId.parse(randomUUID()),
    domain: 'garten.example',
  }
  let reset = false,
    calls = 0
  const send: Transport = async (input) => {
    const url = new URL(input.url)
    calls++
    assert.equal(url.origin, 'https://metrics.example')
    assert.equal(input.headers?.authorization, 'Bearer test-session')
    if (url.pathname === '/api/websites/' + remote)
      return JSON.stringify({
        id: remote,
        domain: identity.domain,
        createdAt: '2026-03-26T00:00:00Z',
        resetAt: reset ? '2026-03-28T00:00:00Z' : null,
      })
    if (url.pathname.endsWith('/performance/stats')) throw new ProviderResponse(404)
    if (url.pathname === '/api/reports/performance') {
      assert.ok(input.body)
      assert.equal(input.method ?? 'POST', 'POST')
      const body: unknown = JSON.parse(input.body)
      assert.ok(body && typeof body === 'object' && 'websiteId' in body && 'filters' in body)
      assert.equal(body.websiteId, remote)
      assert.ok(
        JSON.stringify(body.filters) === '{}' || JSON.stringify(body.filters) === '{"path":"eq./see"}',
      )
      return JSON.stringify({
        summary: {
          count: 100,
          lcp: { p75: 932 },
          inp: { p75: 80 },
          cls: { p75: 0 },
          fcp: { p75: 800 },
          ttfb: { p75: 90 },
        },
        devices: [{ name: 'mobile', p75: 0, count: 8 }],
        pages: [{ name: '/see' }],
        chart: [{ t: '2026-03-29 00:00:00', p75: 0 }],
      })
    }
    if (url.searchParams.get('type') === 'event')
      return JSON.stringify([
        { x: 'signup', y: 3 },
        { x: 'unsafe?token=private', y: 2 },
      ])
    return transport(input)
  }
  const binding = {
    address: 'https://metrics.example',
    scriptOrigin: 'https://source.example',
    id: remote,
    workspaceId: identity.site,
    domain: identity.domain,
    token: 'test-session',
  }
  // A second workspace of the same instance has its own binding and site.
  const other = { site: WorkspaceId.parse(randomUUID()), domain: 'other.example' }
  const otherSite = randomUUID()
  const neighbour = { ...binding, id: otherSite, workspaceId: other.site, domain: other.domain }
  assert.throws(() => adapters({ ...providers, linkedUmami: [binding, { ...binding, id: otherSite }] }))
  const api = adapters({
    ...providers,
    linkedUmami: [binding, neighbour],
    externalSend: send,
    now: () => now,
  })
  const request = {
    identity,
    target: remote,
    login: { provider: 'umami', auth: { kind: 'linked' } },
  } as const
  const restricted = adapters({ linkedUmami: [binding], externalSend: send, now: () => now })
  const otherLogin = { provider: 'umami', auth: { kind: 'cloud', token: 'unrelated' } } as const
  await assert.rejects(restricted.candidates(otherLogin, identity))
  await assert.rejects(restricted.read({ ...request, login: otherLogin }))
  await assert.rejects(restricted.read({ ...request, target: otherSite }))
  await assert.rejects(restricted.read({ ...request, identity: { ...identity, ...other } }))
  await assert.rejects(
    api.read({ ...request, identity: { ...identity, site: WorkspaceId.parse(randomUUID()) } }),
  )
  await assert.rejects(api.read({ ...request, identity: { ...identity, domain: 'foreign.example' } }))
  await assert.rejects(api.read({ ...request, target: randomUUID() }))
  await assert.rejects(api.read({ ...request, target: otherSite }))
  await assert.rejects(api.read({ ...request, identity: { ...identity, ...other } }))
  await assert.rejects(
    api.candidates(request.login, { ...identity, site: WorkspaceId.parse(randomUUID()) }),
  )
  assert.equal(calls, 0)
  assert.equal(api.linkedSite(identity), remote)
  assert.equal(api.linkedSite(other), otherSite)
  const proof = 'a'.repeat(64)
  const url = binding.scriptOrigin + '/api/website-analytics/script'
  let html = `<script src="${url}" data-website-id="${remote}" data-cf-host="${identity.domain}" data-cf-audit-verification="${proof}" integrity="sha384-fixture"></script>`
  const linked = adapters({
    ...providers,
    linkedUmami: [binding],
    externalSend: () => Promise.resolve(html),
  })
  const check = () =>
    linked.check(request, { url: url.replace('/script', '/managed/script'), proof }, () =>
      Promise.resolve(true),
    )
  assert.equal(await check(), 'script')
  html = html.replace('/script', '/managed/script')
  assert.equal(await check(), 'missing')
  assert.equal(api.linkedSite({ site: other.site, domain: identity.domain }), undefined)
  const data = TrafficReport.parse(await api.read(request))
  assert.deepEqual(await restricted.candidates(request.login, identity), [
    { id: remote, name: identity.domain, domain: identity.domain },
  ])
  assert.deepEqual(TrafficReport.parse(await restricted.read(request)), data)
  assert.equal(data.current.availableFrom, undefined)
  assert.deepEqual(data.current.period, { from: '2026-03-01', to: '2026-03-30' })
  assert.equal(data.previous?.days.length, 30)
  assert.equal(data.current.days[0]?.visits, 2)
  assert.equal(data.vitals?.lcp, 932)
  assert.equal(data.vitals?.details?.cls?.daily?.at(-2)?.p75, 0)
  assert.equal(data.vitals?.details?.lcp?.devices?.[0]?.count, null)
  assert.equal(data.vitals?.count, null)
  assert.equal(data.byPage?.[0]?.views, 6)
  assert.equal(data.events?.[0]?.name, 'signup')
  assert.doesNotMatch(JSON.stringify(data), /test-session|token=/)
  assert.equal((await api.vitals(request, now, '/see'))?.lcp, 932)
  reset = true
  const limited = TrafficReport.parse(await api.read(request))
  assert.equal(limited.current.availableFrom, '2026-03-28')
  assert.equal(limited.previous, null)
  assert.equal(limited.current.days[0]?.views, null)
})

await test('a readable property need not establish Google site ownership', async () => {
  const target = 'https://garten.example/'
  let role = 'siteFullUser'
  const api = searchConsole('test-token', () =>
    Promise.resolve(JSON.stringify({ siteEntry: [{ siteUrl: target, permissionLevel: role }] })),
  )
  assert.equal((await api.sites('garten.example')).length, 1)
  assert.equal(await api.owner(target, 'garten.example'), false)
  role = 'siteOwner'
  assert.equal(await api.owner(target, 'garten.example'), true)
  assert.equal(await api.owner(target, 'other.example'), false)
  assert.equal(await api.owner(target + 'path/', 'garten.example'), false)
})

await test('developer bindings keep the original file and reject a file under a foreign workspace', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cf-linked-'))
  try {
    const key = randomBytes(32)
    const site = (domain: string) => ({
      address: 'https://metrics.example',
      scriptOrigin: 'https://source.example',
      id: randomUUID(),
      workspaceId: randomUUID(),
      domain,
      token: 'test-session',
    })
    assert.deepEqual(await readLinkedUmami(dir, key), [])
    const first = site('garten.example'),
      second = site('other.example')
    await writeFile(join(dir, 'umami.enc'), sealLinkedUmami(key, first))
    await mkdir(join(dir, 'umami'))
    await writeFile(join(dir, 'umami', second.workspaceId + '.enc'), sealLinkedUmami(key, second))
    assert.deepEqual(
      (await readLinkedUmami(dir, key)).map((s) => s.workspaceId),
      [first.workspaceId, second.workspaceId],
    )
    await writeFile(join(dir, 'umami', randomUUID() + '.enc'), sealLinkedUmami(key, site('x.example')))
    await assert.rejects(readLinkedUmami(dir, key))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
