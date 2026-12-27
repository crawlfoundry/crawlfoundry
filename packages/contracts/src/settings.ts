import { z } from 'zod'
import { WorkspaceId, Revision, Site, OrganizationId } from './access.ts'
import { auditPageLimit, CrawlDefaults } from './fetch.ts'

// A label for a static export. It never authorizes DNS or an HTTP request.
export const WebsiteDomain = z
  .string()
  .trim()
  .min(3)
  .max(253)
  .regex(/^[\p{L}\p{M}\p{N}.-]+$/u)
  .transform((value) => URL.parse('https://' + value)?.hostname ?? '')
  .refine(
    (host) =>
      host.length <= 253 &&
      /\.[a-z][a-z0-9-]*$/.test(host) &&
      !/\.(?:local|localhost|internal|onion)$/.test(host) &&
      host.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)),
  )
export const RegisterSite = z.strictObject({
  organizationId: OrganizationId,
  domain: WebsiteDomain,
  confirmed: z.literal(true),
})
export type RegisterSite = z.infer<typeof RegisterSite>
export const RegisteredSite = RegisterSite.omit({ confirmed: true }).extend({ workspaceId: WorkspaceId })

export const Preferences = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[^\p{Cc}]+$/u)
    .nullable(),
  // Measurement markets. Every value needs a supplier location code in core.
  market: z.enum(['DE', 'AT', 'CH', 'GB', 'US', 'CA', 'AU', 'IE', 'FR', 'ES', 'IT', 'NL', 'BE', 'PT']),
  language: z.enum(['de', 'en']),
  // The defaults of new crawls. Starts without an owner check stay capped.
  pageLimit: z.int().min(1).max(auditPageLimit),
  crawl: CrawlDefaults,
  revision: Revision,
})
export type Preferences = z.infer<typeof Preferences>
// Without `was` any change in between is a conflict. With the values the person saw,
// only a change of the same fields is.
export const PreferencePatch = Preferences.partial()
  .required({ revision: true })
  .extend({ was: Preferences.omit({ revision: true }).partial().optional() })
  .refine((value) => {
    const names = Object.keys(value).filter((key) => key !== 'revision' && key !== 'was')
    return (
      names.length > 0 && (!value.was || names.sort().join() === Object.keys(value.was).sort().join())
    )
  })
export type PreferencePatch = z.infer<typeof PreferencePatch>
export const AddressTiming = z.strictObject({
  lastChangeAt: z.int().positive(),
  nextChangeAt: z.int().positive(),
  correctionUntil: z.int().positive().nullable(),
})
export const Settings = Preferences.extend({
  addressTiming: AddressTiming.nullable().optional(),
  workspaceId: WorkspaceId,
  owner: z.boolean(),
  operator: z.boolean(),
  canManage: z.boolean(),
  // Edit buys single data requests within the member's allowance.
  canBuy: z.boolean(),
  offline: z.boolean(),
})
export type Settings = z.infer<typeof Settings>
export const ClientName = z.string().regex(/^[A-Za-z0-9._-]{1,80}$/)
export const PeriodBinding = z.string().regex(/^[a-f0-9]{64}$/)
const Approvals = z.strictObject({
  googleSearch: PeriodBinding.optional(),
  monitoring: PeriodBinding.optional(),
  visibility: z.literal(true).optional(),
  content: z.literal(true).optional(),
})
export const MeasurementFeature = Approvals.keyof()
export type MeasurementFeature = z.infer<typeof MeasurementFeature>
export function approvedFeatures(approvals: z.infer<typeof Approvals>) {
  return MeasurementFeature.options.filter((name) => approvals[name] !== undefined)
}
export const ReaderLifetime = z.union([z.literal(30), z.literal(90), z.literal(365)])
export type ReaderLifetime = z.infer<typeof ReaderLifetime>
export const AccessRequest = z.strictObject({
  requestId: z.uuid(),
  client: ClientName,
  kind: z.enum(['api', 'mcp']),
  domain: Site.shape.domain,
  scope: z.enum(['audit:read', 'audit:read market:read']),
  measurements: Approvals.refine((value) => approvedFeatures(value).length > 0).optional(),
  // A key stays valid until it is revoked unless the owner picks an end date.
  lifetimeDays: ReaderLifetime.optional(),
  confirmed: z.literal(true),
})
export type AccessRequest = z.infer<typeof AccessRequest>
export const Reader = AccessRequest.omit({
  requestId: true,
  domain: true,
  confirmed: true,
  measurements: true,
  lifetimeDays: true,
}).extend({
  measurements: z.array(MeasurementFeature).min(1).max(4).optional(),
  workspaceId: WorkspaceId,
  id: z.uuid(),
  resource: z.url().max(512),
  // UTC milliseconds. Null means valid until revoked.
  expires: z.int().positive().nullable(),
  lastUsed: z.int().positive().nullable(),
  maximumCents: z.literal(0),
})
export type Reader = z.infer<typeof Reader>
export const Readers = z.strictObject({ workspaceId: WorkspaceId, readers: z.array(Reader).max(100) })
// The prefix lets people and secret scanners recognise a Crawl Foundry key.
export const readerKeyPrefix = 'cfk_'
export const ReaderKey = z.string().regex(/^cfk_[a-f0-9]{64}$/)
export const Issued = Reader.extend({ token: ReaderKey })
export type Issued = z.infer<typeof Issued>
export const Revoke = z.strictObject({ id: z.uuid() })
export const Revoked = Revoke.extend({ workspaceId: WorkspaceId, revoked: z.literal(true) })
