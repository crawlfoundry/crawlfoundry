import assert from 'node:assert/strict'
import { z } from 'zod'
import { ProviderResponse, type ProviderRequest, type Transport } from '@crawlfoundry/core/providers'

// Simulated provider protocols shared by API and browser tests.
const now = Date.parse('2026-05-01T12:00:00Z')
// Reports end yesterday, the last complete day.
const last = '2026-04-30'
const token = 'secret-test-token'
const account = '0123456789abcdef'.repeat(2)
const host = 'garten.example'
const sibling = 'www.' + host
const other = 'radhaus.example'
const sensitive = /secret-test-token|private|217\.0\.|@|[?#]utm/
const path = '/rosen?utm=private#footer'

function matomoResponse(request: ProviderRequest, moved: boolean) {
  assert.equal(request.url, 'https://matomo.example/stats/index.php')
  assert.equal(request.method, 'POST')
  const form = new URLSearchParams(request.body)
  assert.equal(form.get('token_auth'), token)
  assert.equal(form.get('method'), 'API.getBulkRequest')
  const rows = []
  for (const [key, params] of form) {
    if (!key.startsWith('urls[')) continue
    const input = new URLSearchParams(params)
    const method = input.get('method')
    assert.ok(method)
    if (method === 'SitesManager.getSitesWithAtLeastViewAccess') {
      assert.equal(input.get('filter_column'), 'main_url')
      assert.equal(input.get('filter_pattern'), '^https?://garten\\.example([/:]|$)')
      rows.push([
        { idsite: '17', main_url: 'https://' + (moved ? sibling : host), name: 'private' },
        { idsite: 19, main_url: 'https://' + sibling },
        { idsite: 18, main_url: 'https://somewhere.example' },
      ])
      continue
    }
    assert.equal(input.get('idSite'), '17')
    const [address, referrers] = input.get('segment')?.split(';') ?? []
    assert.equal(address, 'pageUrl=^https://' + host + '/,pageUrl=^http://' + host + '/')
    const end = input.get('date')?.split(',')[1] ?? ''
    const prior = !!end && end < last
    const values = {
      nb_visits: '4',
      nb_pageviews: 8,
      bounce_count: 1,
      sum_visit_length: 300,
      sum_daily_nb_uniq_visitors: 4,
    }
    if (referrers) {
      assert.ok(referrers.split(',').includes('referrerName==' + encodeURIComponent('Meta AI')))
      if (method === 'API.get')
        rows.push(
          input.get('period') === 'range' ? { nb_visits: prior ? 2 : 5 } : { [end]: { nb_visits: 5 } },
        )
      else if (method === 'Referrers.getAll')
        rows.push([
          { label: 'ChatGPT', nb_visits: prior ? 1 : 3 },
          { label: 'perplexity.ai', nb_visits: 1 },
          { label: 'private', nb_visits: 1 },
        ])
      else
        rows.push([
          { url: path, entry_nb_visits: prior ? 2 : 4 },
          { url: '/' + token, entry_nb_visits: 1 },
        ])
      continue
    }
    switch (method) {
      case 'API.get':
        if (input.get('date') === 'today') rows.push({ nb_visits: 4, nb_actions: 9 })
        else if (input.get('period') === 'range')
          rows.push(prior ? { ...values, nb_uniq_visitors: 3 } : values)
        else rows.push({ [end]: { ...values, nb_uniq_visitors: 3 } })
        break
      case 'UserCountry.getCountry':
        rows.push([{ label: 'Germany', code: 'de', nb_visits: prior ? 1 : 2 }])
        break
      case 'Actions.getPageUrls':
        rows.push([
          { label: 'private', url: 'https://' + host + path, nb_visits: 3 },
          { url: '/private/key', nb_visits: 1 },
          { url: 'https://' + other + '/private', nb_visits: 1 },
          { url: 'https://' + sibling + '/sibling', nb_visits: 1 },
          { url: '/' + token, nb_visits: 1 },
          { url: '/%73ecret-test-token', nb_visits: 1 },
          { url: '/visitor/217.0.0.1', nb_visits: 1 },
          { url: '/same?tag=a', nb_visits: 1 },
          { url: '/same?tag=b', nb_visits: 1 },
        ])
        break
      case 'Actions.getEntryPageUrls':
        rows.push([{ url: path, entry_nb_visits: 1 }])
        break
      case 'UserLanguage.getLanguageCode':
        rows.push({ result: 'error', message: 'Plugin disabled' })
        break
      case 'Live.getCounters':
        rows.push([{ visitors: 2, actions: 3 }])
        break
      case 'Live.getLastVisitsDetails':
        rows.push([
          {
            lastActionTimestamp: now / 1000 - 60,
            visitorId: 'private',
            userId: 'private',
            visitIp: '217.0.0.1',
            city: 'private',
            deviceType: 'Desktop',
            browserName: 'Firefox',
            referrerName: 'https://example.org/private?utm=private',
            actionDetails: [
              { type: 'action', url: path, timestamp: now / 1000 - 60 },
              { type: 'action', url: 'https://' + sibling + '/sibling', timestamp: now / 1000 - 30 },
              { type: 'event', url: '/private' },
            ],
          },
        ])
        break
      default:
        rows.push([])
    }
  }
  assert.ok(rows.length > 0 && rows.length <= 5)
  return rows
}

function plausibleResponse(request: ProviderRequest, moved: boolean) {
  assert.equal(request.method, 'POST')
  assert.equal(request.url, 'https://plausible.io/api/v2/query')
  const payload = z
    .object({
      site_id: z.string(),
      filters: z.unknown(),
      metrics: z.array(z.string()),
      dimensions: z.array(z.string()).optional(),
      date_range: z.union([z.literal('day'), z.array(z.string())]),
      pagination: z.object({ limit: z.number(), offset: z.number() }).optional(),
    })
    .parse(JSON.parse(request.body ?? ''))
  assert.equal(payload.site_id, host)
  const [hostname, source, ...others] = z.array(z.unknown()).parse(payload.filters)
  assert.deepEqual([hostname, others], [['is', 'event:hostname', [host]], []])
  const end = payload.date_range[1] ?? ''
  const prior = !!end && end < last
  const dimension = payload.dimensions?.[0]
  const totals = [prior ? 2 : 3, 4, 8, 25, 75]
  const group = (value: string) => ({ dimensions: [value], metrics: [prior ? 1 : 2] })
  function rows() {
    if (source) {
      assert.deepEqual(payload.metrics, ['visits'])
      const [operator, field, names] = z
        .tuple([z.string(), z.string(), z.array(z.string())])
        .parse(source)
      assert.deepEqual([operator, field], ['is', 'visit:source'])
      assert.ok(names.includes('ChatGPT') && names.includes('chatgpt.com'))
      const row = (value: string, count: number) => ({ dimensions: [value], metrics: [count] })
      if (dimension === 'time:day') return [row(end, 5)]
      if (dimension === 'visit:source')
        return prior
          ? [row('ChatGPT', 2)]
          : [row('ChatGPT', 3), row('Perplexity', 1), row('chatgpt.com', 1)]
      assert.equal(dimension, 'visit:entry_page')
      return [row(path, prior ? 2 : 4), row('/' + token, 1)]
    }
    switch (dimension) {
      case 'time:day':
        assert.deepEqual(payload.pagination, {
          limit: 1 + (Date.parse(end) - Date.parse(payload.date_range[0] ?? '')) / 86400000,
          offset: 0,
        })
        return [{ dimensions: [end], metrics: totals }]
      case 'event:page':
        return [
          group(path),
          group('/login/private'),
          group('/private@example.com'),
          group('https://' + other + '/path'),
          group('https://' + sibling + '/sibling'),
        ]
      case 'visit:country':
        return [group('de')]
      case 'visit:source':
        return [group('Google'), group('private campaign'), group(token)]
      case 'visit:channel':
        throw new ProviderResponse(400)
      case undefined:
        return [{ dimensions: [], metrics: payload.metrics.length === 1 ? [2] : totals }]
      default:
        return []
    }
  }
  return { query: { ...payload, site_id: moved ? sibling : host }, results: rows() }
}

function cloudflareResponse(request: ProviderRequest, moved: boolean) {
  if (request.url === 'https://api.cloudflare.com/client/v4/accounts?per_page=5')
    return { success: true, result: [{ id: account }] }
  assert.equal(request.url, 'https://api.cloudflare.com/client/v4/graphql')
  assert.equal(request.method, 'POST')
  const { query } = z.object({ query: z.string() }).parse(JSON.parse(request.body ?? ''))
  assert.ok(query.includes('accountTag:"' + account + '"'))
  assert.ok(query.includes('requestHost:"' + host + '"'))
  assert.ok(!query.includes(sibling))
  assert.ok(query.includes('bot:0'))
  const end = /datetime_lt:"([0-9-]+)T/.exec(query)?.[1] ?? ''
  const prior = !!end && end < '2026-04-30'
  const entry = (value: string, count: number) => ({ dimensions: { value }, count })
  const metrics = { count: prior ? 4 : 8, sum: { visits: prior ? 1 : 3 } }
  function rows() {
    if (query.includes('hosts:')) return { hosts: [entry(moved ? sibling : host, 8)] }
    if (query.includes('totals:')) {
      const start = /datetime_geq:"([0-9-]+)T/.exec(query)?.[1] ?? ''
      // Whole days: the filter ends at midnight after the last day of the window.
      assert.ok(query.includes('datetime_lt:"' + end + 'T00:00:00Z"'))
      assert.ok(query.includes('limit:' + (Date.parse(end) - Date.parse(start)) / 86400000 + ',filter:'))
      const day = new Date(Date.parse(end) - 86400000).toISOString().slice(0, 10)
      return {
        totals: [metrics],
        daily: [{ ...metrics, dimensions: { value: day } }],
      }
    }
    if (query.includes('refererHost_in:')) {
      assert.ok(query.includes('"chatgpt.com","www.chatgpt.com"'))
      const visits = (value: string, n: number) => ({ ...entry(value, n + 1), sum: { visits: n } })
      const day = new Date(Date.parse(end) - 86400000).toISOString().slice(0, 10)
      return {
        sources: prior
          ? [visits('chatgpt.com', 2)]
          : [visits('chatgpt.com', 4), visits('www.perplexity.ai', 1)],
        pages: [visits(path, prior ? 2 : 4), visits('/' + token, 1)],
        days: [visits(day, prior ? 2 : 5)],
      }
    }
    if (query.includes('recent:')) {
      // The running day has its own read, up to the moment of the request.
      assert.match(query, /day:\w+\(limit:1,filter:\{AND:\[\{datetime_geq:"[0-9-]+T00:00:00Z"/)
      return { recent: [{ count: 3 }], day: [metrics], pages: [entry(path, 3)] }
    }
    assert.ok(query.includes('page:'))
    return {
      page: [
        entry(path, prior ? 1 : 2),
        entry('/rosen?other=private', 1),
        entry('/token/private', 2),
        entry('https://' + sibling + '/sibling', 1),
      ],
      country: [entry('DE', 3)],
      browser: [],
      device: [],
      os: [],
      referrer: [entry('foo.example/private?utm=private', 1), entry('217.0.0.1', 1)],
    }
  }
  return { errors: null, data: { viewer: { accounts: [{ accountTag: account, ...rows() }] } } }
}

export function analyticsServices() {
  const state: { fault: 'mismatch' | 'quota' | 'access' | 'invalid' | undefined; requests: number } = {
    fault: undefined,
    requests: 0,
  }
  function respond(request: ProviderRequest) {
    state.requests++
    const { fault } = state
    assert.ok(!request.url.includes(token))
    if (fault === 'invalid') return JSON.stringify({ unexpected: token })
    if (fault === 'access') {
      if (request.url.endsWith('/index.php'))
        return JSON.stringify({ result: 'error', message: 'Rejected token ' + token })
      throw new ProviderResponse(401)
    }
    if (fault === 'quota') {
      if (request.url.endsWith('/graphql'))
        return JSON.stringify({ errors: [{ message: 'rate limited ' + token }] })
      throw new ProviderResponse(429)
    }
    const moved = fault === 'mismatch'
    if (request.url.startsWith('https://matomo.example/'))
      return JSON.stringify(matomoResponse(request, moved))
    assert.equal(request.headers?.authorization, 'Bearer ' + token)
    return JSON.stringify(
      request.url.startsWith('https://plausible.io/')
        ? plausibleResponse(request, moved)
        : cloudflareResponse(request, moved),
    )
  }
  const send: Transport = (request) => Promise.resolve(respond(request))

  const configurations = [
    {
      login: { provider: 'matomo', token, address: 'https://matomo.example/stats/' },
      target: '17',
      metric: 'visits',
    },
    { login: { provider: 'plausible', token }, target: host, metric: 'visitors' },
    { login: { provider: 'cloudflare', token }, target: account + '|' + host, metric: 'views' },
  ] as const

  return {
    providers: { external: true, externalSend: send, now: () => now },
    configurations,
    state,
    sensitive,
    other,
  }
}
