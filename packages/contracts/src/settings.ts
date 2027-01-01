import { z } from 'zod'
import { WorkspaceId, Revision, Site, OrganizationId } from './access.ts'
import { auditPageLimit, CrawlDefaults } from './fetch.ts'

// A label for a static export. It never authorizes DNS or an HTTP request.
// overwrite instead of transform: the result stays a string that a JSON schema can describe.
// What follows it only speaks up while nothing before it has failed.
export const unbroken = ({ issues }: z.core.ParsePayload) => !issues.length
export const WebsiteDomain = z
  .string()
  .trim()
  .min(3)
  .max(253)
  .regex(/^[\p{L}\p{M}\p{N}.-]+$/u)
  .overwrite((value) => URL.parse('https://' + value)?.hostname ?? '')
  .refine(
    (host) =>
      host.length <= 253 &&
      /\.[a-z][a-z0-9-]*$/.test(host) &&
      !/\.(?:local|localhost|internal|onion)$/.test(host) &&
      // Some browsers pass through malformed ASCII labels. A leading zero in the
      // encoded suffix would decode to the control character U+0080.
      !/(?:^|\.)xn--(?:[^.]*-)?(?:a[^.-]*|[a-z0-9])(?:\.|$)/u.test(host) &&
      host.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)),
    { when: unbroken },
  )
export const RegisterSite = z.strictObject({
  organizationId: OrganizationId,
  domain: WebsiteDomain,
  confirmed: z.literal(true),
})
export type RegisterSite = z.infer<typeof RegisterSite>
export const RegisteredSite = RegisterSite.omit({ confirmed: true }).extend({ workspaceId: WorkspaceId })

// Defaults for new keywords. Existing orders keep their own targets and depth.
export const rankDepths = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100] as const
const term = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}\p{Cs}]+$/u)
export const locationName = z
  .string()
  .regex(/^[^,]+(?:,[^,]+){1,4}$/u)
  .refine((value) => !/\p{Cc}/u.test(value) && value.split(',').every((part) => /\p{L}/u.test(part)))

export const Exclusion = term(80).refine((value) => /[\p{L}\p{N}]/u.test(value.normalize('NFKC')))
export const TrackingDefaults = z.strictObject({
  device: z.enum(['desktop', 'mobile', 'both']),
  place: term(64).nullable(),
  depth: z.literal(rankDepths),
  excludeTerms: z.array(Exclusion).max(100),
  revision: Revision,
})
export type TrackingDefaults = z.infer<typeof TrackingDefaults>
export function trackingDevices(device: TrackingDefaults['device']): ('desktop' | 'mobile')[] {
  return device === 'both' ? ['desktop', 'mobile'] : [device]
}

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
  .extend({
    was: Preferences.omit({ revision: true }).partial().optional(),
    tracking: TrackingDefaults.optional(),
    domain: WebsiteDomain.optional(),
  })
  .refine((value) => {
    const names = Object.keys(value).filter((key) => key !== 'revision' && key !== 'was')
    if (value.domain || value.tracking) return names.length === 1 && !value.was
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
  tracking: TrackingDefaults,
  domain: Site.shape.domain,
  canCorrectDomain: z.boolean(),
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
