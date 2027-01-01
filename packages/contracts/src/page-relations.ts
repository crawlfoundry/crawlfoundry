import { z } from 'zod'
import { largeAssetBytes, slowResponseMs, type FileRule } from './audit-rules.ts'
import { AssetDelivery, AssetPath, ProofPath, ownedPageLimit } from './fetch.ts'

// The fetch boundary owns path safety. Keep the previous entry point readable.
export { AssetPath, ProofPath }
export const proofLimit = 4
// Resource evidence per page and kind (images, scripts, stylesheets). Each kind
// has its own allowance, so images with alt problems never displace scripts.
export const assetProofLimit = 50
export const assetKinds = ['image', 'script', 'style'] as const
// Every declared language alternate of a page, correct ones and the page itself
// included, so the list matches the counted alternates. Same bound as the parser.
export const alternateProofLimit = 512
export const contentWordMinimum = 100
// A declared main area below this count is reported as empty or thin.
// Rule sets 4 and 5 used 50 words.
export const thinContentWords = 150
// Other pages of the same run with the same value.
const peerCount = z
  .int()
  .positive()
  .max(ownedPageLimit - 1)
const fields = z.enum(['title', 'description', 'h1', 'content'])
const peer = z.strictObject({
  path: ProofPath,
  fields: z
    .array(fields)
    .min(1)
    .max(4)
    .refine((items) => new Set(items).size === items.length),
})
const alternate = z
  .strictObject({
    path: ProofPath,
    lang: z.string().regex(/^(?:x-default|[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|\d{3}))?)$/),
    // ok: measured, indexable and linking back. self: the page itself. Both since rule set 7.
    state: z.enum(['broken', 'redirect', 'noindex', 'missing', 'open', 'ok', 'self']),
    missingReturn: z.literal(true).optional(),
  })
  .refine((item) => !item.missingReturn || item.state === 'noindex')
const dimension = z.int().min(1).max(99999).nullable()
// Absent: the resource status check was not chosen or the run predates it.
// null: chosen, but no status was measured. Never a success or a missing file.
const httpStatus = z.int().min(200).max(599).nullable().optional()
export function restrictedAsset(status: number | null | undefined) {
  return status === 401 || status === 403
}
export function brokenAsset({ httpStatus }: AssetProof) {
  return (
    (httpStatus ?? 0) >= 400 && !restrictedAsset(httpStatus) && httpStatus !== 429 && httpStatus !== 503
  )
}
const unchecked = z.enum(['limit', 'robots', 'throttled', 'unreachable']).optional()
const measurement = {
  variant: z.literal(true).optional(),
  httpStatus,
  unchecked,
  bytes: z.int().nonnegative().optional(),
  delivery: AssetDelivery.optional(),
}
const asset = z
  .discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('image'),
      candidate: z.literal(true).optional(),
      path: ProofPath,
      alt: z.enum(['missing', 'empty', 'present']),
      width: dimension,
      height: dimension,
      lazy: z.boolean(),
      ...measurement,
    }),
    z.strictObject({ kind: z.enum(['script', 'style']), path: ProofPath, ...measurement }),
  ])
  .refine((file) => !file.delivery || file.httpStatus === 200)
  .refine((file) => !file.variant || file.httpStatus == null)
export type AssetProof = z.infer<typeof asset>

// Only a measured negative proves a pass. Keep in sync with data.asset_issue.
export function assetIssue(rule: FileRule, file: AssetProof): boolean | undefined {
  const { httpStatus, bytes, delivery, kind } = file
  if (rule === 'asset_broken') {
    if (brokenAsset(file)) return true
    return httpStatus != null && httpStatus < 400 ? false : undefined
  }
  if (httpStatus !== 200) return undefined
  switch (rule) {
    case 'asset_large':
      return bytes === undefined ? undefined : bytes > largeAssetBytes
    case 'asset_empty':
      return bytes === undefined ? undefined : bytes === 0
    case 'asset_type':
      return delivery?.type === undefined ? undefined : delivery.type !== kind
    case 'asset_cache':
      return delivery === undefined ? undefined : !delivery.cache
    case 'asset_slow':
      return delivery?.ttfb === undefined ? undefined : delivery.ttfb > slowResponseMs.warning
  }
}

// Optional additions keep previous runs readable. Peers and redirects hold at most
// four short paths each. Alternates and assets follow their own bounds above.
export const PageRelations = z.strictObject({
  canonical: z.enum(['broken', 'redirect', 'noindex', 'ok']).optional(),
  canonicalChain: z.enum(['chain', 'cycle']).optional(),
  hreflang: z
    .strictObject({ checked: peerCount, missing: z.int().nonnegative() })
    .refine(({ checked, missing }) => missing <= checked)
    .optional(),
  invalidTargets: z.int().positive().max(alternateProofLimit).optional(),
  openTargets: z.int().positive().max(alternateProofLimit).optional(),
  // Rule set 10. Measured language alternates that declare a canonical link to another URL.
  canonicalTargets: z.int().positive().max(alternateProofLimit).optional(),
  title: peerCount.optional(),
  description: peerCount.optional(),
  // Run-local groups for matching full texts behind clipped excerpts.
  titleGroup: z.int().positive().max(ownedPageLimit).optional(),
  descriptionGroup: z.int().positive().max(ownedPageLimit).optional(),
  h1: peerCount.optional(),
  content: peerCount.optional(),
  peers: z.array(peer).min(1).max(proofLimit).optional(),
  alternates: z.array(alternate).min(1).max(alternateProofLimit).optional(),
  assets: z
    .array(asset)
    .min(1)
    .max(assetProofLimit * assetKinds.length)
    .refine((items) =>
      assetKinds.every((kind) => items.filter((item) => item.kind === kind).length <= assetProofLimit),
    )
    .optional(),
  // Some declared language alternates were not verified: not fetched, outside
  // the crawl, on another origin or beyond the parser bound.
  unverified: z.literal(true).optional(),
  // Requested paths that reached this page through HTTP redirects, chains first.
  // A path that is absent here was not measured as a redirect to this page.
  redirects: z
    .array(z.strictObject({ path: ProofPath, hops: z.int().min(1).max(5) }))
    .min(1)
    .max(proofLimit)
    .optional(),
  chains: z.int().positive().max(10000).optional(),
})
export type PageRelations = z.infer<typeof PageRelations>
