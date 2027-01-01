import { createHash } from 'node:crypto'
import { z } from 'zod'
import { ProviderResponse, type Transport, type ProviderOptions } from '@crawlfoundry/core/providers'
import type { GoogleVisits, Question } from './google-visits.ts'

const scope = {
  gsc: 'https://www.googleapis.com/auth/webmasters.readonly',
  ga4: 'https://www.googleapis.com/auth/analytics.readonly',
}
const access = 'fixture-access'
const credentials = {
  clientId: 'example.apps.googleusercontent.com',
  clientSecret: 'fixture-client',
  testing: true,
}

export function googleFixture() {
  const calls: string[] = []
  const filters: { dimension: string; expression: string; operator: string }[][] = []
  const state: {
    empty: boolean
    badScope: boolean
    jointScope?: string
    analyticsDown?: boolean
    // The Analytics properties of this sign-in instead of the usual one.
    analytics?: string[]
    down: boolean
    noRefresh: boolean
    hold?: () => Promise<void>
    beforeSearch?: () => Promise<void>
    inspectionVerdict?: string
    beforeInspection?: () => Promise<void>
    related?: boolean
    query?: string
    daily?: boolean
    dayPosition?: number
    queryClicks?: number
    challenge?: string
    redirect?: string
    grant?: string
    // Further Search Console accounts by the suffix of their code, for example
    // fixture-gsc-b. A number is the status of a refusal with an optional reason.
    accounts?: Record<string, { sites: string[] } | { refuse: number; reason?: string }>
    expired?: Set<string>
    // Every visit of a website instead of a few fixed sums.
    visits?: GoogleVisits
  } = { empty: false, badScope: false, down: false, noRefresh: false }
  const property = 'sc-domain:garten.example'
  const url = 'https://garten.example/rosen'
  const map = 'https://garten.example/sitemap.xml'
  const send: Transport = async ({ url: address, headers, body }) => {
    const endpoint = new URL(address)
    calls.push(endpoint.pathname)
    if (endpoint.origin === 'https://oauth2.googleapis.com' && endpoint.pathname === '/revoke') {
      if (endpoint.search || !new URLSearchParams(body).has('token')) throw new ProviderResponse(400)
      return '{}'
    }
    if (endpoint.origin === 'https://oauth2.googleapis.com' && endpoint.pathname === '/token') {
      const params = new URLSearchParams(body)
      if (
        params.get('client_secret') !== credentials.clientSecret ||
        params.get('client_id') !== credentials.clientId
      )
        throw new ProviderResponse(400)
      if (state.down) throw new ProviderResponse(400)
      const begin = params.get('grant_type') === 'authorization_code'
      if (begin) {
        state.challenge = createHash('sha256')
          .update(params.get('code_verifier') ?? '')
          .digest('base64url')
        state.redirect = params.get('redirect_uri') ?? ''
      }
      const value = begin ? params.get('code') : params.get('refresh_token')
      if (value === (begin ? 'fixture-both' : 'private-both'))
        return JSON.stringify({
          token_type: 'Bearer',
          access_token: access,
          scope: state.jointScope ?? scope.ga4 + ' ' + scope.gsc,
          expires_in: 3600,
          ...(begin && { refresh_token: 'private-both' }),
        })
      const extra = /^(?:fixture|private)-gsc-([a-z]+)$/.exec(value ?? '')?.[1]
      if (extra && !begin && state.expired?.has(extra)) throw new ProviderResponse(400)
      const kind = extra
        ? 'gsc'
        : value === (begin ? 'fixture-ga4' : 'private-ga4')
          ? 'ga4'
          : value === (begin ? 'fixture-gsc' : 'private-gsc')
            ? 'gsc'
            : null
      if (!kind) throw new ProviderResponse(400)
      if (state.hold) await state.hold()
      return JSON.stringify({
        token_type: 'Bearer',
        scope: state.badScope ? 'https://www.googleapis.com/auth/drive' : scope[kind],
        access_token: access + (extra ? '-' + extra : ''),
        expires_in: 3600,
        ...(begin && !state.noRefresh
          ? { refresh_token: 'private-' + kind + (extra ? '-' + extra : '') }
          : {}),
      })
    }
    const path = endpoint.pathname
    const named = /^Bearer fixture-access-([a-z]+)$/.exec(headers?.authorization ?? '')?.[1]
    if (!named && headers?.authorization !== 'Bearer ' + access) throw new ProviderResponse(401)
    if (named && path === '/webmasters/v3/sites') {
      const account = state.accounts?.[named]
      if (!account) return '{}'
      if ('refuse' in account)
        throw new ProviderResponse(
          account.refuse,
          JSON.stringify({ error: { code: account.refuse, errors: [{ reason: account.reason }] } }),
        )
      return JSON.stringify({
        siteEntry: account.sites.map((siteUrl) => ({ siteUrl, permissionLevel: 'siteOwner' })),
      })
    }
    if (path === '/webmasters/v3/sites')
      return JSON.stringify({
        siteEntry: [
          { siteUrl: property, permissionLevel: 'siteFullUser' },
          { siteUrl: 'https://garten.example/', permissionLevel: 'siteOwner' },
          { siteUrl: 'sc-domain:other.example', permissionLevel: 'siteOwner' },
        ],
      })
    if (path.endsWith('/sitemaps'))
      return JSON.stringify({
        sitemap: [
          {
            path: map,
            errors: '0',
            warnings: '3',
            isPending: false,
            lastSubmitted: '2026-03-03T11:00:00Z',
            contents: [{ type: 'web', submitted: '18' }],
          },
        ],
      })
    if (path.endsWith('/searchAnalytics/query')) {
      await state.beforeSearch?.()
      if (state.empty) return '{}'
      const input = z
        .object({
          dimensions: z.array(z.string()),
          scope: z.string().optional(),
          startDate: z.string().optional(),
          endDate: z.string(),
          type: z.string(),
          dimensionFilterGroups: z.array(
            z.object({
              filters: z.array(
                z.object({ dimension: z.string(), operator: z.string(), expression: z.string() }),
              ),
            }),
          ),
        })
        .parse(JSON.parse(body ?? '{}'))
      if (input.type !== 'web') return '{}'
      const match = input.dimensionFilterGroups[0]?.filters ?? []
      filters.push(match)
      if (input.scope === 'generativeAi') {
        const first = Date.parse(input.startDate ?? input.endDate)
        const length = 1 + (Date.parse(input.endDate) - first) / 86400000
        const rows = Array.from({ length }, (_, i) => {
          const day = first / 86400000 + i
          return {
            keys: [new Date(day * 86400000).toISOString().slice(0, 10)],
            clicks: day % 8 === 0 ? 1 : 0,
            impressions: 1 + ((day * 3) % 4),
          }
        })
        if (input.dimensions[0] === 'date') return JSON.stringify({ rows })
        const clicks = rows.reduce((sum, row) => sum + row.clicks, 0)
        const impressions = rows.reduce((sum, row) => sum + row.impressions, 0)
        const other = Math.floor(impressions * 0.28)
        const otherClicks = Math.floor(clicks / 3)
        return JSON.stringify({
          rows: [
            { keys: [url], clicks: clicks - otherClicks, impressions: impressions - other },
            { keys: ['https://garten.example/stauden'], clicks: otherClicks, impressions: other },
          ],
        })
      }
      const clicks = match.length > 1 ? (state.queryClicks ?? 7) : 19
      const labels: Record<string, string> = {
        date: input.endDate,
        page: url,
        query: state.query ?? 'rosen pflegen',
        device: 'MOBILE',
        country: 'deu',
        searchAppearance: 'RICH_RESULTS',
      }
      return JSON.stringify({
        rows: [
          ...(state.daily && input.dimensions[0] === 'date'
            ? Array.from({ length: 6 }, (_, d) => ({
                keys: [
                  new Date(Date.parse(input.endDate) - (6 - d) * 86400000).toISOString().slice(0, 10),
                  ...input.dimensions.slice(1).map((name) => labels[name]),
                ],
                clicks: 0,
                impressions: 0,
                position: 0,
                ctr: 0,
                // Search Console never answers with a day before the asked window.
              })).filter((row) => !input.startDate || (row.keys[0] ?? '') >= input.startDate)
            : []),
          ...(input.dimensions.join() === 'query,page'
            ? [
                ...(state.related
                  ? [
                      {
                        keys: ['Wie lange dauert die Blüte?', url],
                        clicks: 4,
                        impressions: 82,
                        position: 5.4,
                      },
                      { keys: ['Dünger im Frühjahr', url], clicks: 1, impressions: 49, position: 8.1 },
                      {
                        keys: ['Andere Seite', url + '/fremd'],
                        clicks: 2,
                        impressions: 220,
                        position: 4.5,
                      },
                      { keys: ['Ohne aktuelle Daten', url], clicks: 0, impressions: 0, position: 0 },
                    ]
                  : []),
                { keys: ['private@visitor.example', url], clicks: 0, impressions: 1, position: 18 },
                {
                  keys: ['fremder Zugriff', 'https://other.example/'],
                  clicks: 1,
                  impressions: 2,
                  position: 4,
                },
                {
                  keys: ['nicht für den Bericht', url + '?s=private'],
                  clicks: 1,
                  impressions: 2,
                  position: 4,
                },
              ]
            : []),
          {
            keys: input.dimensions.map((d) => labels[d]),
            clicks,
            impressions: 210,
            ctr: clicks / 210,
            position: input.dimensions[0] === 'date' ? (state.dayPosition ?? 4.7) : 4.7,
          },
        ],
        responseAggregationType: 'byPage',
      })
    }
    if (path.endsWith('index:inspect')) {
      await state.beforeInspection?.()
      return JSON.stringify({
        inspectionResult: {
          indexStatusResult: {
            verdict: state.inspectionVerdict ?? 'PASS',
            coverageState:
              state.inspectionVerdict === 'NEUTRAL'
                ? 'Derzeit nicht indexiert'
                : 'Gecrawlt und indexiert',
            pageFetchState: 'SUCCESSFUL',
            robotsTxtState: 'ALLOWED',
            indexingState: 'INDEXING_ALLOWED',
            lastCrawlTime: '2026-03-03T11:00:00Z',
            googleCanonical: url,
            referringUrls: ['https://other.example/private'],
            sitemap: [map],
          },
        },
      })
    }
    if (state.analyticsDown && path.endsWith('/accountSummaries')) throw new ProviderResponse(503)
    if (path.endsWith('/accountSummaries'))
      return JSON.stringify({
        accountSummaries: [
          {
            propertySummaries: (state.analytics ?? ['42']).map((id) => ({
              property: 'properties/' + id,
              displayName: 'Garten Analytics',
            })),
          },
        ],
      })
    if (path.endsWith('/dataStreams'))
      return JSON.stringify({
        dataStreams: [
          {
            name: path.slice(path.indexOf('properties/')) + '/1122',
            type: 'WEB_DATA_STREAM',
            webStreamData: { defaultUri: 'https://garten.example' },
          },
        ],
      })
    if (path.endsWith(':runRealtimeReport')) return '{}'
    if (path.endsWith('/keyEvents')) {
      if (state.visits?.refused) throw new ProviderResponse(403)
      return JSON.stringify(state.visits?.keyEvents ?? {})
    }
    if (path.endsWith(':batchRunReports') && state.visits) {
      const { requests } = JSON.parse(body ?? '{}') as { requests: Question[] }
      return JSON.stringify({ reports: requests.map(state.visits.answer) })
    }
    if (path.endsWith(':batchRunReports')) {
      const batch = z
        .object({ requests: z.array(z.object({ dimensions: z.array(z.unknown()).optional() })) })
        .parse(JSON.parse(body ?? '{}'))
      return JSON.stringify({
        reports: batch.requests.map((q) =>
          q.dimensions?.length
            ? { rows: [] }
            : { rows: [{ metricValues: ['16', '22', '37', '0.2', '47'].map((value) => ({ value })) }] },
        ),
      })
    }
    throw new ProviderResponse(404)
  }
  const providers: ProviderOptions = {
    google: credentials,
    external: true,
    externalSend: send,
    now: () => Date.parse('2026-11-18T16:00:00Z'),
  }
  return { providers, state, calls, property, url, map, scope, filters }
}
