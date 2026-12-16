import { z } from 'zod'
import { AssetPath, ProofPath, auditPageLimit } from './fetch.ts'

// The fetch boundary owns path safety. Keep the previous entry point readable.
export { AssetPath, ProofPath }
export const proofLimit = 4
export const contentWordMinimum = 100
// A declared main area below this count is reported as empty or thin.
// Rule sets 4 and 5 used 50 words.
export const thinContentWords = 150
// Other pages of the same run with the same value.
const peerCount = z
  .int()
  .positive()
  .max(auditPageLimit - 1)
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
    state: z.enum(['broken', 'redirect', 'noindex', 'missing', 'open']),
    missingReturn: z.literal(true).optional(),
  })
  .refine((item) => !item.missingReturn || item.state === 'noindex')
const dimension = z.int().min(1).max(99999).nullable()
// Absent: the resource status check was not chosen or the run predates it.
// null: chosen, but no status was measured. Never a success or a missing file.
const httpStatus = z.int().min(200).max(599).nullable().optional()
const asset = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('image'),
    path: ProofPath,
    alt: z.enum(['missing', 'empty', 'present']),
    width: dimension,
    height: dimension,
    lazy: z.boolean(),
    httpStatus,
  }),
  z.strictObject({ kind: z.enum(['script', 'style']), path: ProofPath, httpStatus }),
])
export type AssetProof = z.infer<typeof asset>

// Optional additions keep previous runs readable. The three arrays combined can
// hold at most 12 ASCII paths (1,920 characters) plus bounded enums and numbers.
export const PageRelations = z.strictObject({
  canonical: z.enum(['broken', 'redirect', 'noindex', 'ok']).optional(),
  hreflang: z
    .strictObject({ checked: peerCount, missing: z.int().nonnegative() })
    .refine(({ checked, missing }) => missing <= checked)
    .optional(),
  invalidTargets: z.int().positive().max(128).optional(),
  openTargets: z.int().positive().max(128).optional(),
  title: peerCount.optional(),
  description: peerCount.optional(),
  h1: peerCount.optional(),
  content: peerCount.optional(),
  peers: z.array(peer).min(1).max(proofLimit).optional(),
  alternates: z.array(alternate).min(1).max(proofLimit).optional(),
  assets: z.array(asset).min(1).max(proofLimit).optional(),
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
