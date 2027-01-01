import { z } from 'zod'
import { ExportFile, ExportLocale, FileFormat } from '../exports.ts'
import { TrashArea, TrashKind, TrashWho } from '../trash.ts'
import { Id, Instant } from './common.ts'

// What every area answers when something goes into the trash, comes back or becomes a file.
export const Deleted = z.strictObject({
  id: z.string(),
  // Names it for items_restore.
  trashId: Id,
  kind: TrashKind,
  label: z.string(),
  // Deleted for good after this moment.
  restorableUntil: Instant,
})
export const Restored = z.strictObject({ id: z.string(), kind: TrashKind, label: z.string() })
export const FileReady = z.strictObject({
  id: Id,
  name: z.string(),
  format: FileFormat,
  rows: z.int().min(0),
  missingLists: ExportFile.shape.missingLists,
  bytes: z.int().min(0),
  // Opens until then for the person, and over REST with the same key.
  url: z.url(),
  expiresAt: Instant,
})

// Rows the examples name. tests/capabilities/automation.ts creates them.
export const itemSample = {
  spare: 'a0000000-0000-4000-8000-000000000104',
  trashed: 'a0000000-0000-4000-8000-000000000105',
} as const

// Every kind an area registers in app.trash_kind. tests/db/agent-items.test.ts keeps them equal.
const siteKinds = [
  'actions.agent',
  'actions.task',
  'ai_visibility.answer',
  'ai_visibility.competitor',
  'ai_visibility.question',
  'audit.comparison',
  'audit.exception',
  'automation.schedule',
  'backlinks.import',
  'backlinks.snapshot',
  'content.brief',
  'content.comparison',
  'domains.check',
  'domains.snapshot',
  'keywords.keyword',
  'keywords.list',
  'keywords.tag',
  'keywords.topic',
  'keywords.view',
  'knowledge.document',
  'local.business',
  'local.grid',
  'local.measurement',
  'local.reading',
  'rankings.reading',
  'rankings.view',
  'reports.report',
  'research.benchmark',
  'research.run',
  'research.serp',
  'research.topic',
  'research.trend',
] as const
// These belong to the organization, not to one website.
export const teamTrashKinds = ['ai_visibility.check', 'backlinks.check', 'reports.template'] as const
export const ItemKind = z.enum([...siteKinds, ...teamTrashKinds])
export type ItemKind = z.infer<typeof ItemKind>
const items = {
  kind: ItemKind,
  ids: z.array(z.string().trim().min(1).max(200)).min(1).max(100),
}
const outcome = {
  id: z.string(),
  // The code of the refusal, null when it worked. not_in_trash: there is nothing to bring back.
  error: z.string().nullable(),
  label: z.string().nullable(),
}
export const DeleteItems = z.strictObject({
  ...items,
  ids: items.ids.describe('IDs of the things themselves, all of this kind.'),
})
export const DeletedItems = z.strictObject({
  items: z.array(
    z.strictObject({
      ...outcome,
      result: z.enum(['deleted', 'ended', 'failed']).describe('Ended schedules stay outside the trash.'),
      // Deleted for good after this moment.
      restorableUntil: Instant.nullable(),
    }),
  ),
})
export const RestoreItems = DeleteItems
export const RestoredItems = z.strictObject({
  items: z.array(z.strictObject({ ...outcome, result: z.enum(['restored', 'failed']) })),
})
const TrashPlace = z
  .enum(['site', 'organization'])
  .default('site')
  .describe('organization: checks and report templates, which belong to no website.')
export const TrashListInput = z.strictObject({
  of: TrashPlace,
  kinds: z.array(ItemKind).min(1).max(ItemKind.options.length).optional(),
  who: TrashWho.optional().describe('people, programs or one key of the summary.'),
})
export const TrashList = z.strictObject({
  items: z.array(
    z.strictObject({
      id: z.string(),
      kind: TrashKind,
      label: z.string(),
      // What was deleted at a stretch carries the same step.
      step: Id,
      deletedAt: Instant,
      restorableUntil: Instant,
      // The person, and the program that did it in their name.
      by: z.string().nullable(),
      program: z.string().nullable(),
    }),
  ),
})

export const TrashSummaryInput = z.strictObject({})
export const TrashSummary = z.strictObject({
  total: z.int().nonnegative(),
  areas: z.array(z.strictObject({ area: TrashArea, count: z.int().positive() })),
  // Whoever deleted something, most first. key goes into who of the list.
  who: z.array(
    z.strictObject({
      key: TrashWho,
      by: z.string().nullable(),
      program: z.string().nullable(),
      count: z.int().positive(),
    }),
  ),
})

const ExportKind = z
  .string()
  .regex(/^[a-z_]{2,30}\.[a-z_]{2,30}$/)
  .describe('Such as keywords.list. view kinds names all with their filters.')
export const CreateExport = z.strictObject({
  kind: ExportKind,
  format: FileFormat.optional().describe(
    'markdown for audit.findings with audit and rule only. csv if left out.',
  ),
  language: ExportLocale.optional().describe('Excel headers or Markdown guidance. en if left out.'),
  filter: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      'Narrows the rows. view kinds with this kind names the fields. For rankings.keywords use tracked or filter.tracked once.',
    ),
})
export const ExportKindsInput = z.strictObject({ kind: ExportKind.optional() })
export const ExportKinds = z.strictObject({
  items: z.array(
    z.strictObject({
      kind: z.string(),
      // organization: across all websites of this connection.
      of: z.enum(['site', 'organization']),
      // Fields of the filter this list cannot do without.
      needs: z.array(z.string()),
      // JSON Schema of the filter, only when one kind was asked for.
      filter: z.record(z.string(), z.unknown()).optional(),
    }),
  ),
})
