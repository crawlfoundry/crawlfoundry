import { GoogleInvoice, payWith, personal, textPayer } from './ai-payer.ts'
import { TextConsent, TextPreview } from './connect-installation.ts'
import { z } from 'zod'
import { PackageId, Revision, WorkspaceId } from './access.ts'
import { ModelSelection } from './agent-model-catalog.ts'
import { visibleIssue, visibleText } from './whitespace.ts'
import { DocumentId, Note, plainText, Profile, shortText } from './documents.ts'

// What agents know about the company. The confirmed state is the profile and
// the reviewed notes of the module "knowledge". A strategist can only propose
// a change. A person confirms it, edits it or turns it down.

export const CompanyProposalId = z.uuid().toLowerCase().brand<'CompanyProposal'>()
export type CompanyProposalId = z.infer<typeof CompanyProposalId>
export const CompanyField = z.enum(['brand', 'audience', 'offer', 'tone', 'goals'])
export type CompanyField = z.infer<typeof CompanyField>
// Reads of a run that can prove a statement.
export const CompanySourceKind = z.enum([
  'site_pages',
  'site_audit',
  'search_console',
  'rankings',
  'competitors',
  'domain_profile',
  'company_profile',
])
export type CompanySourceKind = z.infer<typeof CompanySourceKind>
export const CompanySource = z.strictObject({
  source: CompanySourceKind,
  // Page address, search term, host or note ID exactly as the read returned it.
  ref: shortText(1000),
  // Words or a number of the same entry.
  quote: shortText(240),
})
export type CompanySource = z.infer<typeof CompanySource>
export const CompanyStatement = z.strictObject({
  field: CompanyField,
  text: shortText(600),
  sources: z.array(CompanySource).min(1).max(5),
})
export type CompanyStatement = z.infer<typeof CompanyStatement>
export const CompanyQuestion = z.strictObject({ field: CompanyField, text: shortText(300) })
export type CompanyQuestion = z.infer<typeof CompanyQuestion>
export const CompanyProposal = z
  .strictObject({
    statements: z.array(CompanyStatement).max(20),
    wordList: z
      .strictObject({
        words: Profile.shape.words.unwrap(),
        sources: CompanyStatement.shape.sources,
      })
      .optional(),
    questions: z.array(CompanyQuestion).max(10),
  })
  .refine((body) => body.statements.length + body.questions.length > 0 || !!body.wordList)
export type CompanyProposal = z.infer<typeof CompanyProposal>

const at = z.int().positive()
const stamp = z.string().regex(/^[0-9a-f]{64}$/)
const summary = { id: DocumentId, version: Revision, title: shortText(200) }
// The confirmed state as a run reads it. `stamp` names the exact state,
// `version` is the revision of the profile document (shown as version + 1).
export const CompanyState = z.strictObject({
  available: z.boolean(),
  stamp: stamp.nullable(),
  profile: z
    .strictObject({
      id: DocumentId,
      version: Revision,
      updatedAt: at,
      ...z.strictObject(Profile.shape).omit({ kind: true }).shape,
    })
    .nullable(),
  goals: z.array(z.strictObject({ ...summary, content: z.string().max(1500) })).max(3),
  notes: z
    .array(
      z.strictObject({
        ...summary,
        category: Note.shape.category.unwrap(),
        chamber: Note.shape.chamber.unwrap().or(z.literal('unknown')),
        origin: Note.shape.origin,
        content: z.string().max(8000).optional(),
      }),
    )
    .max(50),
  noteTotal: z.int().nonnegative(),
})
export type CompanyState = z.infer<typeof CompanyState>
export const RunCompany = CompanyState.extend({
  // State of the last completed strategist run. Null before the first plan.
  plannedStamp: stamp.nullable(),
  plannedVersion: Revision.nullable(),
  proposal: z.strictObject({ id: CompanyProposalId, createdAt: at }).nullable(),
  rejections: z.array(z.strictObject({ at, note: z.string().max(1000).nullable() })).max(3),
})
export type RunCompany = z.infer<typeof RunCompany>
export const CompanyNote = z.strictObject({
  ...summary,
  category: Note.shape.category.unwrap().nullable(),
  chamber: Note.shape.chamber.unwrap().nullable(),
  origin: Note.shape.origin,
  part: z.int().positive(),
  parts: z.int().positive(),
  content: z.string().max(8000),
})
export type CompanyNote = z.infer<typeof CompanyNote>
export const SitePages = z.strictObject({
  checkedAt: at.nullable(),
  pagesChecked: z.int().nonnegative().optional(),
  pages: z
    .array(
      z.strictObject({
        url: z.string().max(1000),
        title: z.string().max(300).nullable(),
        description: z.string().max(400).nullable(),
        incoming: z.int().nonnegative().nullable(),
        words: z.int().nonnegative().nullable(),
      }),
    )
    .max(50),
})
export type SitePages = z.infer<typeof SitePages>

// GET /api/v1/workspaces/{id}/company
export const CompanyOverview = z.strictObject({
  workspaceId: WorkspaceId,
  canManage: z.boolean(),
  stamp: stamp.nullable(),
  profile: z.strictObject({ id: DocumentId, version: Revision, updatedAt: at }).nullable(),
  // Goals and hints of the person, a normal note of the category "goal".
  goal: z.strictObject({ ...summary, content: z.string().max(4000) }).nullable(),
  proposal: z
    .strictObject({
      id: CompanyProposalId,
      createdAt: at,
      packageId: PackageId.nullable(),
      body: CompanyProposal,
      // The confirmed state changed after the strategist had read it.
      changedSince: z.boolean(),
    })
    .nullable(),
  // Sources of the last confirmed proposal.
  accepted: z
    .strictObject({
      id: CompanyProposalId,
      createdAt: at,
      decidedAt: at,
      profileVersion: Revision,
      body: CompanyProposal,
    })
    .nullable(),
  // The last decision was a refusal. The next strategist run proposes again.
  rejectedAt: at.nullable(),
  // Open analysis task, started like every other task.
  analysis: PackageId.nullable(),
  // Open tasks planned from another state. Marks them only, starts nothing.
  outdated: z.array(PackageId).max(5000),
})
export type CompanyOverview = z.infer<typeof CompanyOverview>
export const CompanyAnalysis = z.strictObject({
  status: z.enum(['created', 'same']),
  packageId: PackageId,
})
export type CompanyAnalysis = z.infer<typeof CompanyAnalysis>
// POST /api/v1/workspaces/{id}/company/decision. The text is what the person
// sees and edited. It becomes the next version of the one profile document.
export const DecideCompany = z.discriminatedUnion('decision', [
  z.strictObject({
    decision: z.literal('accept'),
    proposalId: CompanyProposalId,
    documentId: DocumentId,
    version: Revision.nullable(),
    title: shortText(200),
    profile: Profile,
    // The goal note, saved in the same transaction. Null leaves it as it is.
    goal: z
      .strictObject({
        documentId: DocumentId,
        version: Revision.nullable(),
        title: shortText(200),
        content: plainText(4000),
      })
      .nullable(),
  }),
  z.strictObject({
    decision: z.literal('reject'),
    proposalId: CompanyProposalId,
    note: plainText(1000).nullable(),
  }),
])
export type DecideCompany = z.infer<typeof DecideCompany>
export const CompanyDecided = z.strictObject({
  status: z.enum(['accepted', 'rejected', 'same']),
  profileVersion: Revision.nullable(),
})
export type CompanyDecided = z.infer<typeof CompanyDecided>

// The short text about the company in the setup of the team. Stored data and a
// small, priced model call fill it. Nothing counts as confirmed before a person
// started the team with the text on screen.
// The most a call may cost that starts without a click, in EUR cents.
export const automaticBriefCents = 2
export const briefLength = 4000
// The part of a document the call can take. The document itself is kept whole.
export const briefDocument = 12_000
// The models of the setup, also before they are saved. Null without a model.
// POST /api/v1/workspaces/{id}/company/brief. Reads only.
export const CompanyBriefQuery = z.strictObject({ payWith, selection: ModelSelection.nullable() })
export type CompanyBriefQuery = z.infer<typeof CompanyBriefQuery>
// What the calls for this website cost so far, in EUR cents rounded up. Not exact
// while one of them has no reliable amount. Null when nothing was paid.
const BriefPaid = z
  .strictObject({ cents: z.int().nonnegative(), exact: z.boolean(), open: z.literal(true).optional() })
  .nullable()
export type BriefPaid = z.infer<typeof BriefPaid>
export const CompanyBrief = z.strictObject({
  workspaceId: WorkspaceId,
  // The text of the current site audit, not confirmed yet.
  text: z.string().max(briefLength).nullable(),
  paid: BriefPaid,
  // Null without a model, a right or a budget for the call.
  offer: z
    .strictObject({
      ...textPayer,
      google: GoogleInvoice.optional(),
      maximumCents: z.int().nonnegative(),
      connect: TextPreview.optional(),
      // The site audit holds enough to read.
      stored: z.boolean(),
      automatic: z.boolean(),
      // In the Cloud the balance pays, and only after a click with the price. Null
      // when the operator's own account does.
      balance: z.enum(['enough', 'short']).nullable(),
      // The fetch service can read an address the person names.
      address: z.boolean(),
    })
    .refine(
      ({ way, planStamp, maximumCents, connect, google }) =>
        (way === 'gemini_key') === !!google &&
        (personal(way) ? maximumCents === 0 && !!planStamp && !connect : !planStamp),
    )
    .nullable(),
})
export type CompanyBrief = z.infer<typeof CompanyBrief>
// POST /api/v1/workspaces/{id}/company/brief/text. One paid call at most.
export const WriteCompanyBrief = z
  .strictObject({
    ...textPayer,
    payWith,
    connect: TextConsent.optional(),
    selection: ModelSelection,
    language: z.enum(['de', 'en']),
    // The price the person saw. A higher one is refused.
    maximumCents: z.int().nonnegative().max(100),
    // Without a click, once per website and site audit.
    automatic: z.boolean(),
    // The same request never pays twice.
    request: z.uuid().toLowerCase(),
    source: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('stored') }),
      z.strictObject({ kind: z.literal('address'), url: z.string().min(1).max(900) }),
      z.strictObject({ kind: z.literal('document'), text: plainText(briefDocument) }),
    ]),
  })
  .refine((v) => !v.automatic || v.source.kind === 'stored')
  .refine((v) =>
    personal(v.way)
      ? !v.payWith && !v.automatic && !v.connect && !!v.planStamp && v.maximumCents === 0
      : !v.planStamp && v.maximumCents > 0,
  )
export type WriteCompanyBrief = z.infer<typeof WriteCompanyBrief>
export const CompanyBriefText = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('ready'), text: z.string().max(briefLength), paid: BriefPaid }),
  // little: nothing useful found. unreachable: the address gave no page.
  z.strictObject({
    status: z.enum(['open', 'little', 'unreachable', 'failed', 'model_price']),
    paid: BriefPaid,
  }),
])
export type CompanyBriefText = z.infer<typeof CompanyBriefText>
// POST /api/v1/workspaces/{id}/company/profile. Exactly the text the person saw
// when they started the team. Refused once a profile or a proposal exists.
export const ConfirmCompanyBrief = z.strictObject({
  documentId: DocumentId,
  text: plainText(briefLength).refine(visibleText, visibleIssue),
})
export type ConfirmCompanyBrief = z.infer<typeof ConfirmCompanyBrief>
export const CompanyConfirmed = z.strictObject({ profileVersion: Revision })
export type CompanyConfirmed = z.infer<typeof CompanyConfirmed>
