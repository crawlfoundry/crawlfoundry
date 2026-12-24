import { z } from 'zod'
import { Revision, Site, WorkspaceId } from './access.ts'
import { DocumentId, MarketHit, MarketLink, SnapshotInfo } from './documents.ts'
import { Phrase, PublicPage } from './keywords.ts'
import { WebsiteDomain } from './settings.ts'

export const MarketKind = z.enum(['domainSnapshot', 'marketLinks'])
export type MarketKind = z.infer<typeof MarketKind>
const cursor = z.string().regex(/^[1-9][0-9]{0,8}\.[a-f0-9]{64}$/)
export const MarketQuery = z.strictObject({
  cursor: cursor.optional(),
  limit: z
    .string()
    .regex(/^(?:[1-9]|10)$/)
    .optional(),
})
export type MarketQuery = z.infer<typeof MarketQuery>
export const MarketListInput = z.strictObject({
  workspaceId: WorkspaceId,
  kind: MarketKind,
  cursor: cursor.optional(),
  limit: z.int().min(1).max(10).optional(),
})
export type MarketListInput = z.infer<typeof MarketListInput>
export const MarketReadInput = MarketListInput.extend({ id: DocumentId })
export type MarketReadInput = z.infer<typeof MarketReadInput>

// MCP output schemas must be serializable. Validate the canonical stored
// strings without applying the importer's input transformations a second time.
export const MarketEntry = z.strictObject({
  id: DocumentId,
  version: Revision,
  snapshot: SnapshotInfo.extend({
    domain: z
      .string()
      .min(3)
      .max(253)
      .refine((value) => WebsiteDomain.safeParse(value).data === value),
  }),
  observed: z.int().min(0).max(2000),
})
const context = z.strictObject({
  workspaceId: WorkspaceId,
  domain: Site.shape.domain,
  source: z.literal('import'),
  maximumCents: z.literal(0),
  nextCursor: cursor.nullable(),
})
export const MarketCatalogue = context.extend({
  kind: MarketKind,
  items: z.array(MarketEntry).max(10),
  nextAction: z.enum(['read_snapshot', 'import_snapshot']),
})
const placement = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('found'),
    position: MarketHit.shape.position,
    absolute: MarketHit.shape.absolute,
    url: PublicPage,
    cut: MarketHit.shape.cut,
  }),
  z.strictObject({ state: z.literal('not_found') }),
  z.strictObject({ state: z.literal('unknown') }),
])
const rank = z.strictObject({
  phrase: z
    .string()
    .min(1)
    .max(180)
    .refine((value) => Phrase.safeParse(value).data === value),
  organic: placement,
  paid: placement,
})
export const ReadLink = z.strictObject({
  from: PublicPage,
  to: PublicPage,
  anchor: MarketLink.shape.anchor,
  follow: MarketLink.shape.follow,
  first: MarketLink.shape.first,
  lost: MarketLink.shape.lost,
  status: MarketLink.shape.status.unwrap().nullable(),
})
export const MarketEvidence = context.extend({
  entry: MarketEntry,
  evidence: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('domainSnapshot'), rows: z.array(rank).max(10) }),
    z.strictObject({ kind: z.literal('marketLinks'), links: z.array(ReadLink).max(10) }),
  ]),
  nextAction: z.enum(['review_coverage', 'review_rankings', 'review_links', 'empty_snapshot']),
})
