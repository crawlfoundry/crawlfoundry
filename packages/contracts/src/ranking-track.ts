import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import {
  KeywordId,
  KeywordInput,
  ListName,
  Market,
  normalize,
  Phrase,
  TargetPage,
  RefusedEntry,
  TagName,
  tagLimit,
} from './keywords.ts'

// Observes keywords, new or already saved ones, for every given device and place.
// Measuring them is a purchase of its own.
export const trackLimit = 1000
export const TrackKeywords = z
  .strictObject({
    markets: z.array(Market).min(1).max(4),
    phrases: z
      .array(KeywordInput.shape.phrase)
      .min(1)
      .refine((v) => new Set(v.map(normalize)).size === v.length),
    list: ListName.nullable().default(null),
    tags: z
      .array(TagName)
      .max(tagLimit)
      .refine((v) => new Set(v).size === v.length)
      .optional(),
    // The page of the website that should rank for all of them.
    targetPage: TargetPage.optional(),
  })
  .refine((v) => v.markets.length * v.phrases.length <= trackLimit)
export type TrackKeywords = z.infer<typeof TrackKeywords>
export const TrackedKeywords = z.strictObject({
  workspaceId: WorkspaceId,
  // In the order of the markets and phrases, without the refused ones.
  ids: z.array(KeywordId).max(trackLimit),
  refused: z
    .array(z.strictObject({ phrase: Phrase, market: Market, reason: RefusedEntry.shape.reason }))
    .max(trackLimit),
})
export type TrackedKeywords = z.infer<typeof TrackedKeywords>
