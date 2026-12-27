import { z } from 'zod'
import { shortText } from './documents.ts'
import { WorkspaceId, OrganizationId } from './access.ts'
import { Sitemap } from './monitoring.ts'
import { SourceFailure } from './sources.ts'
import { PagePath } from './fetch.ts'
import { propertyPage } from './analytics.ts'
import { WebsiteDomain } from './settings.ts'

export const GoogleProvider = z.enum(['gsc', 'ga4'])
export type GoogleProvider = z.infer<typeof GoogleProvider>
// Bing signs in through the same stored requests and accounts (bing.ts).
export const LoginPurpose = z.enum([...GoogleProvider.options, 'bing'])
export type LoginPurpose = z.infer<typeof LoginPurpose>
export const GoogleDraft = z.strictObject({
  provider: GoogleProvider,
  label: shortText(100),
  shared: z.boolean(),
})
export const GoogleProviders = z
  .array(GoogleProvider)
  .min(1)
  .max(2)
  .refine((items) => new Set(items).size === items.length)
// A renewal keeps the existing account IDs, names and sharing.
export const GoogleRequest = z.union([
  GoogleDraft,
  GoogleDraft.omit({ provider: true }).extend({ providers: GoogleProviders }),
  z.strictObject({ provider: GoogleProvider, renew: z.uuid() }),
])
export type GoogleRequest = z.infer<typeof GoogleRequest>
export const OAuthStart = z.strictObject({
  providers: GoogleProviders.optional(),
  url: z.url().refine((value) => {
    const u = new URL(value)
    return (
      u.origin === 'https://accounts.google.com' &&
      u.pathname === '/o/oauth2/v2/auth' &&
      !u.username &&
      !u.password &&
      !u.hash
    )
  }),
})
export const GoogleAccount = z.strictObject({
  id: z.uuid(),
  label: shortText(100),
  shared: z.boolean(),
  own: z.boolean(),
  inUse: z.boolean(),
  createdAt: z.int().positive(),
})
export const AccountList = z.strictObject({
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
  provider: GoogleProvider,
  callback: z.url().optional(),
  configured: z.boolean(),
  testing: z.boolean(),
  operator: z.boolean(),
  owner: z.boolean(),
  accounts: z.array(GoogleAccount).max(100),
})
export type AccountList = z.infer<typeof AccountList>
export const Forget = z.strictObject({ provider: GoogleProvider, account: z.uuid() })
export type Forget = z.infer<typeof Forget>
export const GoogleChange = GoogleDraft.extend({ account: z.uuid() })
export type GoogleChange = z.infer<typeof GoogleChange>

// What a Search Console property covers of one website. A part never stands for
// the whole website. Null: the property belongs to another website.
export const PropertyReach = z.enum(['domain', 'https', 'http', 'part'])
export type PropertyReach = z.infer<typeof PropertyReach>
export function propertyReach(property: string, domain: string): PropertyReach | null {
  if (property.startsWith('sc-domain:')) {
    const host = WebsiteDomain.safeParse(property.slice(10)).data
    return host && (host === domain || domain.endsWith('.' + host)) ? 'domain' : null
  }
  const url = URL.parse(property)
  if (!url || url.hostname !== domain) return null
  if (url.pathname !== '/') return 'part'
  return url.protocol === 'https:' ? 'https' : 'http'
}
export const GoogleFind = z.strictObject({ provider: GoogleProvider, fresh: z.boolean() })
export type GoogleFind = z.infer<typeof GoogleFind>
// `reach` is null for Google Analytics, whose web stream names the exact host.
export const GoogleMatch = z.strictObject({
  account: z.uuid(),
  target: shortText(500),
  name: shortText(500),
  reach: PropertyReach.nullable(),
})
export type GoogleMatch = z.infer<typeof GoogleMatch>
export const GoogleFound = AccountList.extend({
  // The account this website reads with, if this person may use it.
  current: z.uuid().nullable(),
  // Best match first.
  matches: z.array(GoogleMatch).max(1000),
  failures: z.array(z.strictObject({ account: z.uuid(), issue: SourceFailure })).max(100),
})
export type GoogleFound = z.infer<typeof GoogleFound>
export const GoogleChoicesRequest = GoogleFind.omit({ provider: true })
export type GoogleChoicesRequest = z.infer<typeof GoogleChoicesRequest>
const SourceChoices = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), found: GoogleFound, suggestion: GoogleMatch.nullable() }),
  z.strictObject({ ok: z.literal(false), issue: SourceFailure }),
])
export const GoogleChoices = z.strictObject({ gsc: SourceChoices, ga4: SourceChoices })
export type GoogleChoices = z.infer<typeof GoogleChoices>
export const Inspect = z.strictObject({
  source: z.uuid(),
  remember: z.literal(true).optional(),
  paths: z
    .array(z.url().max(1100))
    .min(1)
    .max(3)
    .refine((a) => a.length === new Set(a).size),
  language: z.enum(['de', 'en']),
})
export type Inspect = z.infer<typeof Inspect>
export const Inspection = z.strictObject({
  url: z.url().max(1100),
  verdict: shortText(40).nullable(),
  coverage: shortText(300).nullable(),
  robots: shortText(120).nullable(),
  indexing: shortText(120).nullable(),
  fetch: shortText(120).nullable(),
  crawledAt: z.int().positive().nullable(),
  userCanonical: shortText(1100).nullable(),
  googleCanonical: shortText(1100).nullable(),
  richResults: shortText(80).nullable(),
  richIssues: z
    .array(
      z.strictObject({
        category: shortText(100),
        item: shortText(160).nullable(),
        severity: z.enum(['WARNING', 'ERROR']),
        message: shortText(300),
      }),
    )
    .max(30)
    .optional(),
  amp: shortText(80).nullable(),
  referring: z.array(shortText(1100)).max(10),
  sitemaps: z.array(shortText(1100)).max(10),
})
export type Inspection = z.infer<typeof Inspection>
export const InspectionResult = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), items: z.array(Inspection).max(3), at: z.int().positive() }),
  z.strictObject({ ok: z.literal(false), issue: SourceFailure }),
])
export type InspectionResult = z.infer<typeof InspectionResult>

export const GoogleConfig = z.strictObject({
  clientId: z.string().regex(/^[A-Za-z0-9._-]{1,200}\.apps\.googleusercontent\.com$/),
  clientSecret: z
    .string()
    .min(1)
    .max(512)
    .regex(/^[!-~]+$/),
  testing: z.boolean(),
})
export type GoogleConfig = z.infer<typeof GoogleConfig>

// Check raw input before URL can remove fragments, whitespace or dot segments.
export function publicInspectionPage(value: string, domain: string, property: string) {
  if (
    !/^https?:\/\/[^/]/i.test(value) ||
    /[?#@\\\s\p{Cc}]/u.test(value) ||
    /\/(?:\.|%2e){1,2}(?:\/|$)/i.test(value)
  )
    return null
  const url = URL.parse(value)
  return url &&
    url.href.length <= 1100 &&
    url.hostname === domain &&
    propertyPage(property, url.href) &&
    PagePath.safeParse(url.pathname).success
    ? url.href
    : null
}
const code = z
  .string()
  .regex(/^[A-Z][A-Z_0-9]{0,119}$/)
  .nullable()
const address = z.url().max(1100)
export const IndexObservation = z.strictObject({
  verdict: code,
  robots: code,
  indexing: code,
  fetch: code,
  crawledAt: z.int().positive().nullable(),
  googleCanonical: address.nullable(),
  userCanonical: address.nullable(),
  // The number of the status (index-monitor.ts). Checks before 2026-12-25 have none.
  state: z.int().min(1).max(12).optional(),
})
export type IndexObservation = z.infer<typeof IndexObservation>
const ms = z.int().positive()
export const SavedInspection = z
  .strictObject({
    url: address,
    checkedAt: ms,
    current: IndexObservation,
    previousAt: ms.nullable(),
    previous: IndexObservation.nullable(),
    attemptedAt: ms,
    failure: SourceFailure.nullable(),
  })
  .refine(
    (row) =>
      (row.previous === null) === (row.previousAt === null) &&
      (!row.previousAt || row.previousAt < row.checkedAt) &&
      row.checkedAt <= row.attemptedAt,
  )
export type SavedInspection = z.infer<typeof SavedInspection>
export const HistoryRequest = z.strictObject({ source: z.uuid() })
export type HistoryRequest = z.infer<typeof HistoryRequest>
export const SitemapResult = HistoryRequest.extend({
  workspaceId: WorkspaceId,
  at: z.int().positive(),
  result: z.discriminatedUnion('ok', [
    z.strictObject({ ok: z.literal(true), items: z.array(Sitemap).max(100) }),
    z.strictObject({ ok: z.literal(false), issue: SourceFailure }),
  ]),
})
export type SitemapResult = z.infer<typeof SitemapResult>
export const InspectionHistory = HistoryRequest.extend({
  workspaceId: WorkspaceId,
  items: z.array(SavedInspection).max(200),
})
export type InspectionHistory = z.infer<typeof InspectionHistory>
