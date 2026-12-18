import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import { WebsiteDomain } from './settings.ts'

// One competitor pool per website (docs/competitors.md). Rankings, the
// competitor analysis and keyword research read and write the same entries.

// Confirmed hosts are the fixed competitors of rankings, at most this many.
export const poolLimit = 10
export const poolPageSize = 10

export const PoolState = z.enum(['confirmed', 'suggested', 'hidden'])
export type PoolState = z.infer<typeof PoolState>
// Who named a host: discovered in tracked result lists, the competitor
// analysis, keyword research or typed in by hand.
export const PoolSource = z.enum(['tracking', 'analysis', 'research', 'manual'])
export type PoolSource = z.infer<typeof PoolSource>

const time = z.int().min(946684800000).max(8640000000000000)
const count = z.int().min(0)
// Hundredths of a percent, 0 to 10,000.
const share = z.int().min(0).max(10000)

export const PoolEntry = z.strictObject({
  host: z.string().min(3).max(253),
  label: z.string().max(80).nullable(),
  state: PoolState,
  sources: z.array(PoolSource).min(1).max(4),
  // Evidence from the newest day with host sums of tracked keywords. Null
  // when the host does not appear in the result lists of tracked keywords.
  evidence: z
    .strictObject({
      // Tracked keywords with the host in the newest result list.
      keywords: count,
      // Of those, keywords on which the own website ranks too.
      shared: count,
      top10: count,
      // Share of the own ranking keywords on which the host ranks too.
      overlap: share,
      // Estimated clicks against position 1 on every tracked keyword.
      visibility: share,
      day: z.iso.date(),
    })
    .nullable(),
  createdAt: time,
  updatedAt: time,
  confirmedAt: time.nullable(),
})
export type PoolEntry = z.infer<typeof PoolEntry>

export const PoolQuery = z.strictObject({
  state: PoolState.default('confirmed'),
  page: z.int().min(1).max(1000).default(1),
})
export type PoolQuery = z.input<typeof PoolQuery>

export const CompetitorPool = z.strictObject({
  workspaceId: WorkspaceId,
  state: PoolState,
  page: z.int().min(1),
  pageSize: z.int().min(1).max(poolPageSize),
  total: count,
  items: z.array(PoolEntry).max(poolPageSize),
  counts: z.strictObject({ confirmed: count, suggested: count, hidden: count }),
  limit: z.int().min(1).max(poolLimit),
  canManage: z.boolean(),
})
export type CompetitorPool = z.infer<typeof CompetitorPool>

const Label = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\p{Cc}\p{Cs}]+$/u)
  .nullable()

// Puts a host into a state. Confirming a new host creates it, the source is
// added to its sources. Leaving out the label keeps the current one.
export const PoolChange = z.strictObject({
  domain: WebsiteDomain,
  state: PoolState,
  source: PoolSource.default('manual'),
  label: Label.optional(),
})
export type PoolChange = z.input<typeof PoolChange>

// Takes a host out of the pool. A host still found in tracked result lists
// stays as a suggestion, any other host leaves.
export const PoolRemoval = z.strictObject({ domain: WebsiteDomain })
export type PoolRemoval = z.infer<typeof PoolRemoval>

export const PoolResult = z.strictObject({ workspaceId: WorkspaceId, entry: PoolEntry.nullable() })
export type PoolResult = z.infer<typeof PoolResult>

// The host as stored: lowercase, without "www.".
export function poolHost(domain: string) {
  return domain.toLowerCase().replace(/^www\./, '')
}

// Platforms are no competitors: social networks, video and image sites,
// marketplaces, directories and encyclopedias. Subdomains count as well.
export const platformHosts = [
  'facebook.com',
  'instagram.com',
  'youtube.com',
  'tiktok.com',
  'pinterest.com',
  'pinterest.de',
  'linkedin.com',
  'x.com',
  'twitter.com',
  'reddit.com',
  'wikipedia.org',
  'amazon.de',
  'amazon.com',
  'ebay.de',
  'ebay.com',
  'pexels.com',
  'unsplash.com',
  'shutterstock.com',
  'istockphoto.com',
  'gettyimages.com',
  'gettyimages.de',
  'adobe.com',
  'google.com',
  'google.de',
  'yelp.com',
  'yelp.de',
  'gelbeseiten.de',
  'dasoertliche.de',
  'flickr.com',
  'behance.net',
  'vimeo.com',
  'quora.com',
] as const
