import assert from 'node:assert/strict'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import { ProviderResponse } from '../packages/core/src/providers/provider-http.ts'
import { ProviderError } from '../packages/core/src/fault.ts'

// A stand-in for the second supplier of SEO data. It bills its balance like the real one:
// 10 credits for a keyword, nothing for a refusal.
// The rows follow the examples at seranking.com/api/data/domain-analysis and /backlinks.
export const rankedKeyword = {
  ...{ block_type: null, block_position: 4, keyword: 'garden', position: 4, prev_pos: 6 },
  ...{ volume: 22400, cpc: 0.64, competition: 0.13, url: 'https://garten.example/shop?utm=1' },
  ...{ difficulty: 59, total_sites: null, traffic: 836, traffic_percent: 2.09, price: 535.04 },
  ...{ serp_features: ['sitelinks'], intents: ['I', 'N'] },
}
export const rivalDomain = {
  ...{ domain: 'other.example', common_keywords: 1076, domain_relevance: 10.98 },
  ...{ total_keywords: 2084, missing_keywords: 1008, traffic_sum: 291, price_sum: 68705.61 },
}
export const seRankingKey = 'se-ranking-test-key-0000000000'
export function seRankingStub(unknown: readonly string[] = []) {
  const stub = {
    balance: 5000,
    status: 'active',
    // What happens to the next paid request. vanish: afterwards the balance is silent too.
    next: 'answer' as 'answer' | 'lose' | 'lose_unpaid' | 'vanish' | 'garbled' | number,
    // The balance cannot be read while this is set.
    silent: false,
    requests: [] as ProviderRequest[],
    checks: [] as string[],
    check: (request: ProviderRequest) => {
      assert.equal(request.method, 'GET')
      if (request.url === 'https://api.dataforseo.com/v3/appendix/user_data') {
        stub.checks.push('dataforseo')
        return Promise.resolve('{"status_code":20000}')
      }
      assert.equal(request.url, 'https://api.seranking.com/v1/account/subscription')
      const key = request.headers?.authorization
      assert.ok(key === 'Token ' + seRankingKey || key === 'Token ' + seRankingKey + '1')
      stub.checks.push('seranking')
      return subscription()
    },
    // Keywords it knows around a term, whatever kind of request asks for them.
    ideas: {} as Record<string, object[]>,
    paid: () => stub.requests.filter((r) => !r.url.endsWith('/account/subscription')),
    // What each request for more keywords named: kind, region, term and limit.
    askedIdeas: () =>
      stub.requests.flatMap((r) => {
        const { pathname, searchParams: q } = new URL(r.url)
        const kind = /^\/v1\/keywords\/(similar|related|questions)$/.exec(pathname)?.[1]
        return kind ? [[kind, q.get('source'), q.get('keyword'), Number(q.get('limit'))]] : []
      }),
    asked: () =>
      stub.requests
        .filter((r) => r.method === 'POST')
        .map((r) => (JSON.parse(r.body ?? '{}') as { keywords: string[] }).keywords),
    send: (request: ProviderRequest): Promise<string> => {
      stub.requests.push(request)
      assert.equal(request.headers?.authorization, 'Token ' + seRankingKey)
      const url = new URL(request.url)
      assert.equal(url.origin, 'https://api.seranking.com')
      assert.ok(!request.url.includes(seRankingKey))
      if (url.pathname === '/v1/account/subscription') return subscription()
      if (url.pathname.startsWith('/v1/domain/')) {
        assert.equal(request.method, 'GET')
        assert.ok(url.searchParams.get('domain'))
        assert.match(url.searchParams.get('source') ?? '', /^[a-z]{2}$/)
        const { next } = stub
        stub.next = 'answer'
        if (typeof next === 'number') return Promise.reject(new ProviderResponse(next))
        if (next !== 'lose_unpaid') stub.balance -= 100
        if (next === 'lose' || next === 'lose_unpaid')
          return Promise.reject(new ProviderError('unavailable'))
        if (next === 'garbled') return Promise.resolve('{"organic":{}}')
        const organic = { keywords_count: 21, traffic_sum: 203, price_sum: 33 }
        switch (url.pathname) {
          case '/v1/domain/overview/db':
            return Promise.resolve(
              JSON.stringify({ organic, adv: { keywords_count: 2, traffic_sum: 12 } }),
            )
          case '/v1/domain/keywords':
            assert.equal(url.searchParams.get('limit'), '1000')
            return Promise.resolve(JSON.stringify([rankedKeyword]))
          case '/v1/domain/competitors':
            return Promise.resolve(JSON.stringify([rivalDomain]))
          case '/v1/domain/overview/history':
            return Promise.resolve(
              JSON.stringify([
                { ...organic, year: 2026, month: 1 },
                { ...organic, year: 2025, month: 11 },
              ]),
            )
          default:
            assert.fail('Unexpected domain request')
        }
      }
      if (url.pathname !== '/v1/keywords/export' && url.pathname.startsWith('/v1/keywords/')) {
        assert.equal(request.method, 'GET')
        assert.match(url.pathname, /^\/v1\/keywords\/(similar|related|questions)$/)
        const { next } = stub
        stub.next = 'answer'
        const rows = (stub.ideas[url.searchParams.get('keyword') ?? ''] ?? []).slice(
          0,
          Number(url.searchParams.get('limit')),
        )
        if (typeof next === 'number') return Promise.reject(new ProviderResponse(next))
        if (next !== 'lose_unpaid') stub.balance -= rows.length * 10
        if (next === 'lose' || next === 'lose_unpaid')
          return Promise.reject(new ProviderError('unavailable'))
        if (next === 'garbled') return Promise.resolve('<html>')
        return Promise.resolve(JSON.stringify({ total: rows.length, keywords: rows }))
      }
      const { next } = stub
      stub.next = 'answer'
      if (typeof next === 'number') return Promise.reject(new ProviderResponse(next))
      const report = url.pathname.startsWith('/v1/backlinks/') ? backlinkAnswer(url) : null
      if (report) assert.equal(request.method, 'GET')
      else assert.equal(url.pathname, '/v1/keywords/export')
      const { keywords } = JSON.parse(request.body ?? '{}') as { keywords: string[] }
      if (next !== 'lose_unpaid') stub.balance -= report?.units ?? keywords.length * 10
      if (next === 'vanish') stub.silent = true
      if (next === 'lose' || next === 'lose_unpaid' || next === 'vanish')
        return Promise.reject(new ProviderError('unavailable'))
      if (next === 'garbled') return Promise.resolve('<html>')
      if (report) return Promise.resolve(JSON.stringify(report.body))
      return Promise.resolve(
        JSON.stringify(
          keywords.map((keyword, i) =>
            unknown.includes(keyword)
              ? { is_data_found: false, keyword }
              : {
                  ...{ is_data_found: true, keyword, volume: 900 + i, cpc: 1.2, competition: 0.41 },
                  ...{ difficulty: 35, intents: ['L', 'C'] },
                  history_trend: { '2026-11-01': 900, '2026-10-01': 800 },
                },
          ),
        ),
      )
    },
  }
  function subscription(): Promise<string> {
    if (stub.silent) return Promise.reject(new ProviderError('unavailable'))
    const info = { status: stub.status, units_limit: 250000, units_left: stub.balance }
    return Promise.resolve(JSON.stringify({ subscription_info: info }))
  }
  return stub
}

function backlinkAnswer(url: URL) {
  const target = url.searchParams.get('target')
  assert.ok(target)
  assert.equal(url.searchParams.get('mode'), 'domain')
  const limit = Number(url.searchParams.get('limit'))
  switch (url.pathname) {
    case '/v1/backlinks/summary':
      return {
        units: 100,
        body: {
          summary: [
            { target, backlinks: 12000, refdomains: 3, inlink_rank: 24, domain_inlink_rank: 68 },
          ],
        },
      }
    case '/v1/backlinks/all': {
      assert.equal(url.searchParams.get('order_by'), 'domain_inlink_rank')
      assert.ok(limit > 0 && limit <= 10000)
      const backlinks = Array.from({ length: limit }, (_, i) => ({
        url_from: 'https://ref.example/' + i,
        url_to: 'https://' + target + '/',
        ...{ title: 'Garden links', anchor: 'Shop', alt: '', nofollow: i % 2 === 1, image: false },
        ...{ image_source: '', inlink_rank: 37, domain_inlink_rank: 77 },
        ...{ first_seen: '2021-11-05', last_visited: '2023-06-01' },
      }))
      return { units: limit, body: { backlinks } }
    }
    case '/v1/backlinks/refdomains':
      assert.ok(limit > 0 && limit <= 10000)
      return {
        units: 1,
        body: {
          refdomains: [
            {
              ...{ refdomain: 'ref.example', backlinks: 12, dofollow_backlinks: 6 },
              ...{ first_seen: '2019-02-22', domain_inlink_rank: 90 },
            },
          ],
        },
      }
    case '/v1/backlinks/anchors':
      assert.ok(limit > 0 && limit <= 10000)
      return { units: 1, body: { anchors: [{ anchor: 'Shop', backlinks: 10 }] } }
    case '/v1/backlinks/history/count': {
      const date = url.searchParams.get('date_to')
      return { units: 11, body: { new_lost_backlinks_count: [{ date, new: 2, lost: 1 }] } }
    }
    default:
      throw new Error('Unexpected backlink endpoint')
  }
}
