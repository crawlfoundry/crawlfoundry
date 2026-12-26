import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import { Answer, DocumentId } from './documents.ts'
import { linkLimit, VisibilityProvider } from './visibility.ts'
import { AnswerOrigin } from './visibility-summary.ts'
export * from './visibility-results.ts'

// The answers of the watched questions as rows of a file.
export const answerExportPage = 100
export const answerExportLimit = 50_000
export const AnswerExportQuery = z.strictObject({
  // Without it every watched question.
  prompts: z.array(DocumentId).min(1).max(100).optional(),
  source: VisibilityProvider.optional(),
  page: z
    .int()
    .min(1)
    .max(answerExportLimit / answerExportPage),
  // Taken from the first page, so a new answer does not shift the following ones.
  upto: z.int().positive().optional(),
})
export type AnswerExportQuery = z.infer<typeof AnswerExportQuery>

export const AnswerExportRow = z.strictObject({
  // The id whose permission is checked. Null for a request that never got one.
  id: DocumentId.nullable(),
  prompt: DocumentId,
  // The ordered text. Null when it was not stored at the time.
  question: z.string().max(1200).nullable(),
  provider: VisibilityProvider.nullable(),
  model: Answer.shape.model,
  origin: AnswerOrigin,
  at: z.int().positive(),
  state: z.enum(['delivered', 'sending', 'ordered', 'failed', 'unresolved']),
  reason: z.string().max(40).nullable(),
  // Null without a counted answer, never "no".
  mentioned: z.boolean().nullable(),
  // The own brand and, with their module, the stored competitors.
  brands: z.array(z.string().max(253)).max(200).nullable(),
  cited: z.array(z.string().max(linkLimit)).max(50).nullable(),
  read: z.array(z.string().max(linkLimit)).max(50).nullable(),
  response: Answer.shape.response.nullable(),
})
export type AnswerExportRow = z.infer<typeof AnswerExportRow>
export const AnswerExport = z.strictObject({
  workspaceId: WorkspaceId,
  upto: z.int().positive(),
  total: z.int().nonnegative(),
  page: z.int().min(1),
  rows: z.array(AnswerExportRow).max(answerExportPage),
})
export type AnswerExport = z.infer<typeof AnswerExport>
