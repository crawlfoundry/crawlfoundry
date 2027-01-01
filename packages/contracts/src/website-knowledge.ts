import { z } from 'zod'
import { Cents, Revision, WorkspaceId } from './access.ts'
import { DocumentId, plainText } from './documents.ts'
import { FetchFailure, PagePath } from './fetch.ts'
import { modelPriceFamily, reasonEnum } from './reason-enum.ts'

export const StatementArea = z.enum([
  'brand',
  'offer',
  'audience',
  'tone',
  'locations',
  'people_evidence',
  'products_prices',
  'questions',
  'competitors',
  'taboos',
])
export type StatementArea = z.infer<typeof StatementArea>
export const ProfileField = StatementArea.extract(['brand', 'offer', 'audience', 'tone'])
export const Proposal = z
  .strictObject({
    area: StatementArea,
    text: plainText(600),
    page: PagePath.nullable(),
    quote: plainText(600).nullable(),
  })
  .refine((p) => p.page !== null || p.quote === null)
export type Proposal = z.infer<typeof Proposal>
export const ProposeStatements = z.strictObject({ items: z.array(Proposal).min(1).max(50) })
// What a person knows is confirmed by entering it. The same ID again is the same statement.
export const AddStatement = z.strictObject({
  id: DocumentId,
  area: StatementArea,
  text: plainText(150000),
})
export const ProposedStatements = z.strictObject({ added: z.int().nonnegative() })

// Profile fields share a document and a version. Pending statements have their own ID.
export const StatementKey = z.strictObject({
  id: DocumentId,
  field: ProfileField.nullable(),
  version: Revision,
})
export type StatementKey = z.infer<typeof StatementKey>
export const Statement = StatementKey.extend({
  area: StatementArea,
  // The question an answer belongs to, or the title of a note that says more than its beginning.
  title: z.string().nullable().default(null),
  // A list holds the beginning of a long note, shortened says so. The note itself has the rest.
  text: plainText(150000),
  shortened: z.boolean(),
  validUntil: z.iso.date().nullable().optional(),
  page: z.string().nullable(),
  quote: z.string().nullable(),
  // When an analysis read the page.
  readAt: z.int().positive().nullable(),
  // outdated: the quote is no longer on the page.
  evidenceMissing: z.enum(['no_source', 'no_quote', 'outdated']).nullable(),
  state: z.enum(['proposed', 'confirmed', 'rejected']),
  origin: z.enum(['person', 'analysis']),
  edit: z.enum(['mine', 'other']).nullable().optional(),
  updatedAt: z.int().positive(),
  // The confirmed statement this one can replace, because its quote gave way to this one.
  previous: StatementKey.extend({ text: z.string() }).nullable(),
})
export type Statement = z.infer<typeof Statement>
export const StatementFilter = z.strictObject({ area: StatementArea.optional() })
export const StatementQuery = StatementFilter.extend({
  state: Statement.shape.state.optional(),
  limit: z.int().min(1).max(100).default(50),
  offset: z.int().nonnegative().default(0),
})
export const Statements = z.strictObject({
  workspaceId: WorkspaceId,
  total: z.int().nonnegative(),
  // Of the whole website, whatever the filter. An area without statements is missing.
  counts: z.array(
    z.strictObject({
      area: StatementArea,
      state: Statement.shape.state,
      count: z.int().positive(),
      changed: z.int().nonnegative().optional(),
      expired: z.int().nonnegative().optional(),
    }),
  ),
  items: z.array(Statement),
})
export const ReviewStatements = z.strictObject({
  items: z
    .array(
      StatementKey.extend({
        // reopen takes a rejection back.
        action: z.enum(['confirm', 'reject', 'edit', 'reopen']),
        text: plainText(150000).optional(),
        // Moves a statement. A field of the profile keeps its place.
        area: StatementArea.optional(),
        replace: StatementKey.optional(),
      }).refine(
        (v) =>
          (v.action !== 'edit' || !!v.text || !!v.area) &&
          (v.action === 'confirm' || !v.replace) &&
          (v.action === 'confirm' || v.action === 'edit' || (!v.text && !v.area)),
      ),
    )
    .min(1)
    .max(100),
})
export const ReviewedStatements = z.strictObject({ changed: z.int().positive() })

export const knowledgeFailureFamily = {
  ...modelPriceFamily,
  no_access: 'user',
  unreachable: 'site',
  no_text: 'site',
  invalid_response: 'site',
  unknown_receipt: 'internal',
  interrupted: 'transient',
} as const
export const AnalysisReason = reasonEnum(knowledgeFailureFamily)
export const UnreadablePage = z.strictObject({
  path: PagePath,
  reason: z
    .union([FetchFailure, z.literal('throttled'), z.literal('no_text')])
    .nullable()
    .catch(null),
})
export const AnalysisRun = z.strictObject({
  id: z.uuid(),
  state: z.enum(['queued', 'running', 'cancelling', 'cancelled', 'completed', 'failed']),
  reason: AnalysisReason.nullable(),
  canCancel: z.boolean().optional(),
  pages: z.int().positive(),
  processed: z.int().nonnegative(),
  reused: z.int().nonnegative(),
  skipped: z.int().nonnegative(),
  unreadable: z.array(UnreadablePage).max(20).optional(),
  proposed: z.int().nonnegative(),
  // Both amounts are hidden without permission to buy.
  maximumCents: Cents.nullable(),
  chargedCents: Cents.nullable(),
  createdAt: z.int().positive(),
  finishedAt: z.int().positive().nullable(),
})
export type AnalysisRun = z.infer<typeof AnalysisRun>
export const AnalysisStatus = z.strictObject({
  run: AnalysisRun.nullable(),
  // The last one that read its whole selection. A stopped one says nothing about the website.
  completed: AnalysisRun.nullable(),
})
export type AnalysisStatus = z.infer<typeof AnalysisStatus>
export const AnalysisLookup = z.strictObject({ id: z.uuid().optional() })
export const CancelAnalysis = z.strictObject({ id: z.uuid() })
// What the address says about a page. company: home, about, contact, team. guide: blog and help.
export const PageGroup = z.enum(['company', 'offer', 'guide', 'other'])
export type PageGroup = z.infer<typeof PageGroup>
export const AnalysisPages = z.int().min(10).max(500)
export const AnalysisInput = z.strictObject({
  pages: AnalysisPages.default(100).describe('Maximum pages to read, 100 if omitted.'),
  language: z.enum(['de', 'en']).default('de'),
  // Without a choice pages of every group are read.
  groups: z
    .array(PageGroup)
    .min(1)
    .max(PageGroup.options.length)
    .refine((list) => new Set(list).size === list.length)
    .optional(),
})
// What there is to choose from, each group as if it were read alone. Ten pages share a request,
// so several groups together can cost less than their sum.
export const PageChoice = z.strictObject({
  group: PageGroup,
  pages: z.int().positive(),
  // Null while no price can be named.
  maximumCents: Cents.nullable(),
})
export type PageChoice = z.infer<typeof PageChoice>
export const AnalysisPreview = z.strictObject({
  status: z.enum([
    'ready',
    'setup',
    'no_audit',
    // Nothing to read in the chosen groups, or in the whole audit.
    'no_pages',
    'unreachable',
    'ai_day',
    'limit',
    'balance',
    'account',
    'closed',
    'running',
  ]),
  choices: z.array(PageChoice),
  offer: z
    .strictObject({
      previewId: z.uuid(),
      expiresAt: z.int().positive(),
      payer: z.enum(['supplier', 'wallet']),
      connectPayer: z.string().optional(),
      currency: z.literal('EUR'),
      pages: z.int().positive(),
      groups: z.int().positive(),
      unitPrice: z.string(),
      feeCents: Cents,
      maximumCents: Cents,
      supplierUsd: z.string().nullable(),
      availableCents: Cents.nullable(),
      unchangedFree: z.literal(true),
    })
    .nullable(),
})
export type AnalysisPreview = z.infer<typeof AnalysisPreview>
export const StartAnalysis = z.strictObject({
  previewId: z.uuid(),
  maximumCents: Cents,
  confirmed: z.literal(true),
})
