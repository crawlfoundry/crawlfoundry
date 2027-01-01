import { z } from 'zod'
import { DocumentId, shortText, WordRule } from './documents.ts'

const text = (max: number) => z.string().max(max)
// Paragraph from 1 and the words themselves, so the place can be found again.
export const place = z.strictObject({ paragraph: z.int().positive(), quote: text(300) })
export const CheckPlace = place.extend({
  position: z
    .strictObject({ start: z.int().nonnegative(), length: z.int().positive() })
    .nullable()
    .describe('Zero-based start and length in UTF-16 units within the paragraph, or null if uncertain.'),
  replacement: z.null(),
})
export const FactConflict = CheckPlace.extend({
  position: CheckPlace.shape.position.optional(),
  // A hint to look at, never a verdict.
  kind: z.enum(['number', 'brand', 'word']),
  replacement: shortText(120)
    .nullable()
    .describe('Preferred wording or brand spelling. Always null for figures.')
    .optional(),
  avoid: WordRule.shape.avoid.optional(),
  use: WordRule.shape.use.optional(),
  fact: z.strictObject({
    documentId: DocumentId,
    title: text(200),
    quote: text(300),
    updatedAt: z.int().positive(),
  }),
})
export type FactConflict = z.infer<typeof FactConflict>

const location = { page: text(1024) }
export const ContentGate = z.strictObject({
  state: z.enum(['clear', 'review', 'unchecked']),
  reason: z
    .enum(['conflict', 'unlinked', 'no_right', 'disabled', 'no_facts', 'no_text', 'partial'])
    .nullable(),
  checksum: z.string().regex(/^[a-f0-9]{64}$/),
  conflicts: z.array(FactConflict.extend(location)).max(50),
  unproven: z.array(place.extend(location)).max(50),
})
export type ContentGate = z.infer<typeof ContentGate>
