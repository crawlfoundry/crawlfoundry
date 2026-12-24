import { z } from 'zod'
import { Day } from './analytics.ts'
import { PublicPage } from './keywords.ts'
import { Authority } from './market-snapshots.ts'

export const shortText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}\p{Cs}]+$/u)
export const PublicAddress = PublicPage.transform((value) => new URL(value).href)
export const Link = z
  .strictObject({
    from: PublicAddress,
    to: PublicAddress,
    anchor: shortText(300).nullable(),
    follow: z.boolean().nullable(),
    first: Day.nullable(),
    lost: Day.nullable(),
  })
  .refine((row) => !row.first || !row.lost || row.first <= row.lost)
export type Link = z.infer<typeof Link>
// Link attributes besides follow, the kind of link and its place in the source document.
export const LinkAttribute = z.enum(['nofollow', 'ugc', 'sponsored'])
export const LinkType = z.enum(['text', 'image', 'redirect', 'other'])
export const LinkPosition = z.enum(['content', 'sidebar', 'footer', 'navigation', 'header', 'other'])
export const MarketLink = Link.safeExtend({
  // Platform and authority refer to the referring page. Status is the target's HTTP response.
  platform: shortText(64).optional(),
  authority: Authority.optional(),
  status: z.int().min(100).max(599).optional(),
  // Optional facts of one supplier row. Each stays absent when it was not delivered.
  attributes: z.array(LinkAttribute).max(3).optional(),
  type: LinkType.optional(),
  position: LinkPosition.optional(),
  // Title and text around the link on the referring page.
  title: shortText(300).optional(),
  before: shortText(200).optional(),
  after: shortText(200).optional(),
  // Authority of the referring domain (0 to 1000), its country and the page's outgoing links.
  domainRank: z.int().min(0).max(1000).optional(),
  country: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .optional(),
  outbound: z.int().nonnegative().optional(),
  // Last day the link was seen and the supplier's spam score of the link (0 to 100).
  seen: Day.optional(),
  spam: z.int().min(0).max(100).optional(),
})
export type MarketLink = z.infer<typeof MarketLink>
