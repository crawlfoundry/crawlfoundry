import { ProviderResponse, type ProviderRequest, type Transport } from '@crawlfoundry/core/providers'
import { ProviderError } from '@crawlfoundry/core'

// Bing Webmaster Tools in memory: the sign-in and the JSON methods with their documented
// answers. https://learn.microsoft.com/en-us/bingwebmaster/oauth2
export const bingApp = { clientId: 'fixture-client', clientSecret: 'fixture-client-secret' }
const day = (at: string) => `/Date(${Date.parse(at + 'T07:00:00Z')}-0700)/`
const refused = (code: number) =>
  new ProviderResponse(400, JSON.stringify({ ErrorCode: code, Message: 'Refused' }))
type Site = { Url: string; IsVerified: boolean }

export function bingWorld() {
  const calls: { method: string; siteUrl: string | null; request: ProviderRequest }[] = []
  // Signed-in Microsoft accounts by the code of their sign-in.
  const accounts = new Map<string, Site[]>([
    [
      'one',
      [
        { Url: 'http://garten.example/', IsVerified: true },
        { Url: 'https://www.garten.example/', IsVerified: true },
        { Url: 'https://garten.example/', IsVerified: false },
        { Url: 'https://garten.example/blog/', IsVerified: true },
        { Url: 'https://fremd.example/', IsVerified: true },
      ],
    ],
    ['empty', [{ Url: 'https://fremd.example/', IsVerified: true }]],
  ])
  const revoked = new Set<string>()
  const state: { refuse?: number; down?: string; during?: () => Promise<void> } = {}
  const query = (Query: string, date: string, Clicks: number, Impressions: number, place: number) => ({
    ...{ __type: 'QueryStats:#Microsoft.Bing.Webmaster.Api', Query, Date: day(date) },
    ...{ Clicks, Impressions, AvgClickPosition: place, AvgImpressionPosition: place },
  })
  const answers: Record<string, unknown> = {
    GetRankAndTrafficStats: ['2026-12-19', '2026-12-20'].map((date, i) => ({
      ...{ Date: day(date), Clicks: 3 + i, Impressions: 40 + i },
    })),
    GetCrawlStats: [
      {
        ...{ Date: day('2026-12-20'), InIndex: 120, InLinks: 34, CrawledPages: 50, CrawlErrors: 2 },
        ...{ BlockedByRobotsTxt: 1, Code2xx: 47, ContainsMalware: 0 },
      },
    ],
    GetQueryStats: [
      query('rosen schneiden', '2026-12-18', 5, 100, 4),
      query('beet anlegen', '2026-12-18', 1, 30, 9),
      query('rosen schneiden', '2026-12-11', 2, 80, 6),
    ],
    GetPageStats: [
      query('https://www.garten.example/rosen', '2026-12-18', 4, 90, 3),
      query('http://garten.example/rosen', '2026-12-18', 1, 10, 13),
      query('https://garten.example/konto?token=geheim', '2026-12-18', 1, 5, 1),
      query('https://fremd.example/', '2026-12-18', 9, 99, 1),
    ],
    GetLinkCounts: { Links: [{ Count: 14, Url: 'https://garten.example/rosen' }], TotalPages: 1 },
    GetUrlLinks: {
      Details: [{ AnchorText: 'Rosen', Url: 'https://verein.example/tipps' }],
      TotalPages: 1,
    },
  }
  async function answer(request: ProviderRequest) {
    const url = new URL(request.url)
    const method = url.pathname.split('/').at(-1) ?? ''
    calls.push({ method, siteUrl: url.searchParams.get('siteUrl'), request })
    await state.during?.()
    if (url.href === 'https://www.bing.com/webmasters/oauth/token') {
      const form = new URLSearchParams(request.body)
      const own =
        form.get('client_id') === bingApp.clientId && form.get('client_secret') === bingApp.clientSecret
      const start = form.get('grant_type') === 'authorization_code'
      const name = start ? form.get('code') : form.get('refresh_token')?.replace('refresh-', '')
      if (!own) throw new ProviderResponse(400, '{"error":"invalid_client"}')
      if (!name || !accounts.has(name) || (!start && revoked.has(name)))
        throw new ProviderResponse(400, '{"error":"invalid_grant"}')
      return JSON.stringify({
        ...{ access_token: 'access-' + name, token_type: 'bearer', expires_in: 3599 },
        ...(start && { refresh_token: 'refresh-' + name }),
      })
    }
    if (!url.href.startsWith('https://ssl.bing.com/webmaster/api.svc/json/'))
      throw new ProviderError('setup')
    const sites = accounts.get(request.headers?.authorization?.replace('Bearer access-', '') ?? '')
    if (!sites) throw refused(3)
    if (state.refuse) throw refused(state.refuse)
    if (state.down === method) throw new ProviderError('unavailable')
    if (method === 'GetUserSites') return JSON.stringify({ d: sites })
    if (!sites.some(({ Url }) => Url === url.searchParams.get('siteUrl'))) throw refused(14)
    return JSON.stringify({ d: answers[method] })
  }
  const send: Transport = (request) => answer(request)
  return { send, calls, accounts, revoked, state, answers }
}
