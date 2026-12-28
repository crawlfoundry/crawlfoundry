import { z } from 'zod'
import {
  bingSignIn,
  type BingDay,
  type BingLinkedPage,
  type BingRow,
} from '@crawlfoundry/contracts/bing'
import { ProviderError } from '../fault.ts'
import { bareHost, ownAddress } from '../own-address.ts'
import { ProviderResponse, SignInError, result, type Transport } from './provider-http.ts'

// Bing Webmaster Tools. Sign-in: https://learn.microsoft.com/en-us/bingwebmaster/oauth2
// Methods: https://learn.microsoft.com/en-us/dotnet/api/microsoft.bing.webmaster.api.interfaces.iwebmasterapi
export type BingApp = { clientId: string; clientSecret: string }
export const bingToken = 'https://www.bing.com/webmasters/oauth/token'
const bearer = z.string().regex(/^[!-~]{1,8192}$/)
const Tokens = z.object({
  access_token: bearer,
  refresh_token: bearer.optional(),
  scope: z.string().optional(),
})
export function bingAuth({ clientId, clientSecret }: BingApp, redirect: string) {
  const start = (state: string) =>
    bingSignIn +
    '?' +
    new URLSearchParams({
      ...{ response_type: 'code', client_id: clientId, redirect_uri: redirect },
      ...{ scope: 'webmaster.read', state },
    }).toString()
  async function exchange(send: Transport, grant: Record<string, string>) {
    const form = { ...grant, client_id: clientId, client_secret: clientSecret }
    try {
      return await result(
        send,
        {
          url: bingToken,
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams(form).toString(),
        },
        Tokens,
      )
    } catch (error) {
      if (!(error instanceof ProviderResponse)) throw error
      if (error.clientRefused) throw new SignInError('invalid_client')
      if (error.oauth === 'redirect_uri_mismatch') throw new SignInError('redirect_mismatch')
      if (error.oauth === 'invalid_grant') throw new SignInError('grant_expired')
      if (error.oauth === 'invalid_scope') throw new SignInError('missing_scope')
      // A used or withdrawn grant. Only a new sign-in helps.
      if (error.status === 400) throw new ProviderError('access')
      throw error
    }
  }
  async function complete(send: Transport, code: string) {
    const grant = await exchange(send, {
      ...{ grant_type: 'authorization_code', code, redirect_uri: redirect },
    })
    if (grant.scope !== undefined && grant.scope.trim() !== 'webmaster.read')
      throw new SignInError('missing_scope')
    if (!grant.refresh_token) throw new SignInError('missing_refresh')
    return { refresh: grant.refresh_token, access: grant.access_token }
  }
  const access = async (send: Transport, refresh: unknown) =>
    (
      await exchange(send, {
        grant_type: 'refresh_token',
        refresh_token: bearer.parse(refresh),
      })
    ).access_token
  return { start, complete, access }
}

function ask<T>(
  send: Transport,
  token: string,
  method: string,
  schema: { parse: (value: unknown) => T },
  values: Record<string, string> = {},
) {
  const url = new URL('https://ssl.bing.com/webmaster/api.svc/json/' + method)
  for (const [name, value] of Object.entries(values)) url.searchParams.set(name, value)
  return result(
    send,
    { url: url.href, headers: { authorization: 'Bearer ' + token } },
    { parse: (value) => schema.parse(z.object({ d: z.unknown() }).parse(value).d) },
  )
}

// The spelling Bing uses for this website: verified, the whole host, https before http and
// the exact host before its twin with or without www.
export async function bingSite(send: Transport, token: string, domain: string) {
  const sites = await ask(
    send,
    token,
    'GetUserSites',
    z.array(z.object({ Url: z.string(), IsVerified: z.boolean() })),
  )
  const weight = ({ protocol, hostname }: URL) =>
    (hostname === domain ? 2 : 0) + (protocol === 'https:' ? 1 : 0)
  const [best] = sites
    .flatMap(({ Url, IsVerified }) => {
      const url = IsVerified ? URL.parse(Url) : null
      return url && url.pathname === '/' && bareHost(url.hostname) === bareHost(domain)
        ? [{ url, address: Url }]
        : []
    })
    .sort((a, b) => weight(b.url) - weight(a.url))
  return best?.address ?? null
}

// "/Date(1316156400000-0700)/" is the start of a day at Bing.
const BingDate = z.string().transform((raw, context) => {
  const [, time, sign, hours, minutes] =
    /^\/Date\((\d{1,14})(?:([+-])(\d\d)(\d\d))?\)\/$/.exec(raw) ?? []
  if (!time) {
    context.addIssue({ code: 'custom', message: 'date' })
    return z.NEVER
  }
  const shift = (Number(hours ?? 0) * 60 + Number(minutes ?? 0)) * 60000 * (sign === '-' ? -1 : 1)
  return new Date(Number(time) + shift).toISOString().slice(0, 10)
})
const amount = z.number().transform((value) => Math.max(0, Math.round(value)))
const Traffic = z.array(z.object({ Date: BingDate, Clicks: amount, Impressions: amount }))
const Crawls = z.array(
  z.object({
    ...{ Date: BingDate, InIndex: amount, InLinks: amount },
    ...{ CrawledPages: amount, CrawlErrors: amount, BlockedByRobotsTxt: amount },
  }),
)
// Pages use the same shape with the address in Query.
const Stats = z.array(
  z.object({
    ...{ Query: z.string(), Date: BingDate, Clicks: amount, Impressions: amount },
    AvgImpressionPosition: z.number(),
  }),
)
const LinkCounts = z.object({
  Links: z.array(z.object({ Url: z.string(), Count: amount })).nullable(),
  TotalPages: z.number(),
})
const LinkDetails = z.object({
  Details: z.array(z.object({ Url: z.string(), AnchorText: z.string().nullable() })).nullable(),
})

function ownPath(domain: string, address: string) {
  try {
    return ownAddress(domain, address, 'page').path
  } catch {
    // Foreign hosts and addresses with secrets are not stored.
    return null
  }
}
const heaviest = (a: BingRow, b: BingRow) => b.clicks - a.clicks || b.impressions - a.impressions
const weekly = 1000
function rowsOf(kind: BingRow['kind'], found: z.output<typeof Stats>, domain: string) {
  const weeks = new Map<string, Map<string, BingRow>>()
  const weights = new Map<BingRow, number>()
  for (const { Query, Date: week, Clicks, Impressions, AvgImpressionPosition: place } of found) {
    const name = kind === 'page' ? ownPath(domain, Query) : Query.trim()
    if (!name || Buffer.byteLength(name) > 2000) continue
    const rows = weeks.get(week) ?? new Map<string, BingRow>()
    weeks.set(week, rows)
    const row: BingRow = rows.get(name) ?? {
      ...{ kind, week, name, clicks: 0, impressions: 0, position: null },
    }
    // Two spellings of one page become one row with the place weighted by impressions.
    if (place > 0) {
      const before = weights.get(row) ?? 0
      const weight = Math.max(1, Impressions)
      row.position = ((row.position ?? 0) * before + place * weight) / (before + weight)
      weights.set(row, before + weight)
    }
    row.clicks += Clicks
    row.impressions += Impressions
    rows.set(name, row)
  }
  return [...weeks.values()].flatMap((rows) => [...rows.values()].sort(heaviest).slice(0, weekly))
}

// A failed request must not release the report's lease while another request
// in the same group still awaits permission or a response.
async function complete<const T extends readonly Promise<unknown>[]>(pending: T) {
  try {
    return await Promise.all(pending)
  } catch (error) {
    await Promise.allSettled(pending)
    throw error
  }
}

async function linksOf(send: Transport, token: string, siteUrl: string, domain: string) {
  const pages = new Map<string, BingLinkedPage & { address: string }>()
  for (let page = 0, last = 1; page < last; page++) {
    const { Links, TotalPages } = await ask(send, token, 'GetLinkCounts', LinkCounts, {
      ...{ siteUrl, page: String(page) },
    })
    last = Math.min(TotalPages, 10)
    for (const { Url, Count } of Links ?? []) {
      const path = ownPath(domain, Url)
      if (!path) continue
      const links = Count + (pages.get(path)?.links ?? 0)
      pages.set(path, { path, links, from: [], address: Url })
    }
  }
  const sorted = [...pages.values()].sort((a, b) => b.links - a.links).slice(0, 5000)
  // Linking pages only where they matter most. Each costs a request of its own.
  await complete(
    sorted.slice(0, 10).map(async (entry) => {
      const { Details } = await ask(send, token, 'GetUrlLinks', LinkDetails, {
        ...{ siteUrl, link: entry.address, page: '0' },
      })
      entry.from = (Details ?? [])
        .filter(({ Url }) => /^https?:\/\//.test(Url) && Url.length <= 2000)
        .slice(0, 100)
        .map(({ Url, AnchorText }) => ({ url: Url, anchor: (AnchorText ?? '').trim().slice(0, 300) }))
    }),
  )
  return sorted.map(({ path, links, from }): BingLinkedPage => ({ path, links, from }))
}

export async function bingReport(send: Transport, token: string, siteUrl: string, domain: string) {
  const [traffic, crawls, queries, pages] = await complete([
    ask(send, token, 'GetRankAndTrafficStats', Traffic, { siteUrl }),
    ask(send, token, 'GetCrawlStats', Crawls, { siteUrl }),
    ask(send, token, 'GetQueryStats', Stats, { siteUrl }),
    ask(send, token, 'GetPageStats', Stats, { siteUrl }),
  ])
  const days = new Map<string, BingDay>()
  const on = (day: string, values: Partial<BingDay>) =>
    days.set(day, {
      ...{ day, clicks: null, impressions: null, indexed: null, links: null },
      ...{ crawled: null, errors: null, blocked: null, ...days.get(day), ...values },
    })
  for (const { Date: day, Clicks: clicks, Impressions: impressions } of traffic)
    on(day, { clicks, impressions })
  for (const row of crawls)
    on(row.Date, {
      ...{ indexed: row.InIndex, links: row.InLinks, crawled: row.CrawledPages },
      ...{ errors: row.CrawlErrors, blocked: row.BlockedByRobotsTxt },
    })
  return {
    days: [...days.values()],
    rows: [...rowsOf('query', queries, domain), ...rowsOf('page', pages, domain)],
    // Links are an addition. Without them the figures are still worth storing.
    links: await linksOf(send, token, siteUrl, domain).catch(() => null),
  }
}
