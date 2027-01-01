import { z } from 'zod'
import { searchTerm } from './common.ts'
import { Revision, WorkspaceId } from '../access.ts'
import { Day } from '../analytics.ts'
import { CompanyProposal, CompanyProposalId } from '../company.ts'
import {
  DocumentId,
  DocumentTitle,
  Note,
  Profile,
  noteStates,
  plainText,
  shortText,
} from '../documents.ts'

// Knowledge about the client for people and their agents. An agent may write, change and
// import. Only a person marks a note as reviewed, and only a person accepts a proposal.

const count = z.int().nonnegative()
const time = z.int().positive()
const category = Note.shape.category.unwrap()
const chamber = Note.shape.chamber.unwrap()
const tag = Note.shape.tags.element
export const KnowledgeFilter = z.strictObject({
  category: category.or(z.literal('unknown')).optional(),
  chamber: chamber.or(z.literal('unknown')).optional(),
  tag: tag.optional(),
  // ready: reviewed and valid today. open: not reviewed. missing: without a source.
  state: z.enum(noteStates).optional(),
  // Words in title, tags and text. The best match comes first.
  q: searchTerm(200).optional(),
})
export type KnowledgeFilter = z.infer<typeof KnowledgeFilter>
export const KnowledgeQuery = KnowledgeFilter.extend({
  limit: z.int().min(1).max(500).default(50),
  offset: count.max(100_000).default(0),
})
export type KnowledgeQuery = z.input<typeof KnowledgeQuery>
const item = {
  documentId: DocumentId,
  kind: z.enum(['profile', 'note']),
  version: Revision,
  title: DocumentTitle,
  category: category.nullable(),
  chamber: chamber.nullable(),
  origin: Note.shape.origin,
  tags: Note.shape.tags,
  reviewed: z.boolean(),
  validFrom: Day.nullable(),
  validUntil: Day.nullable(),
  createdAt: time,
  updatedAt: time,
}
export const KnowledgeItem = z.strictObject({
  ...item,
  // The place that matched, or the beginning.
  excerpt: z.string().max(500),
})
export type KnowledgeItem = z.infer<typeof KnowledgeItem>
export const KnowledgeItems = z.strictObject({
  workspaceId: WorkspaceId,
  total: count,
  items: z.array(KnowledgeItem).max(500),
})
export type KnowledgeItems = z.infer<typeof KnowledgeItems>
// Long notes are read in parts of this many characters.
export const knowledgePartChars = 24_000
export const KnowledgeText = z.strictObject({
  ...item,
  workspaceId: WorkspaceId,
  content: z.string().max(knowledgePartChars),
  part: z.int().positive(),
  parts: z.int().positive(),
})
export type KnowledgeText = z.infer<typeof KnowledgeText>

const meta = {
  category: category.optional(),
  chamber: chamber.optional(),
  tags: Note.shape.tags.default([]),
  validFrom: Day.optional(),
  validUntil: Day.optional(),
}
const ordered = (row: {
  validFrom?: string | null | undefined
  validUntil?: string | null | undefined
}) => !row.validFrom || !row.validUntil || row.validFrom <= row.validUntil
export const KnowledgeSave = z.strictObject({
  documents: z
    .array(
      z
        .strictObject({
          ...meta,
          // With both, a stored note is replaced. Without, a new one is written.
          documentId: DocumentId.optional(),
          version: Revision.optional(),
          title: DocumentTitle,
          content: Note.shape.content,
          origin: Note.shape.origin.default(null),
        })
        .refine((row) => (row.documentId === undefined) === (row.version === undefined))
        .refine(ordered),
    )
    .min(1)
    .max(25),
})
export type KnowledgeSave = z.input<typeof KnowledgeSave>
// One note, only the fields that are sent. null removes a value.
export const KnowledgeEdit = z.strictObject({
  documentId: DocumentId,
  // Refuses the change when the note has another version by now.
  version: Revision.optional(),
  title: DocumentTitle.optional(),
  content: Note.shape.content.optional(),
  origin: Note.shape.origin.optional(),
  category: category.nullable().optional(),
  chamber: chamber.nullable().optional(),
  tags: Note.shape.tags.optional(),
  validFrom: Day.nullable().optional(),
  validUntil: Day.nullable().optional(),
})
export type KnowledgeEdit = z.infer<typeof KnowledgeEdit>
export const KnowledgeChange = z
  .strictObject({
    ids: z.array(DocumentId).min(1).max(100),
    addTags: Note.shape.tags.optional(),
    removeTags: Note.shape.tags.optional(),
    // null removes the value.
    category: category.nullable().optional(),
    validFrom: Day.nullable().optional(),
    validUntil: Day.nullable().optional(),
  })
  .refine((change) => Object.values(change).filter((value) => value !== undefined).length > 1)
  .refine(ordered)
export type KnowledgeChange = z.infer<typeof KnowledgeChange>
export const KnowledgeSaved = z.strictObject({
  workspaceId: WorkspaceId,
  documents: z
    .array(
      z.strictObject({
        documentId: DocumentId,
        version: Revision,
        title: DocumentTitle,
        // A changed meaning needs a new review by a person.
        reviewed: z.boolean(),
      }),
    )
    .max(100),
})
export type KnowledgeSaved = z.infer<typeof KnowledgeSaved>
export const KnowledgeImport = z
  .strictObject({ ...meta, title: DocumentTitle.optional() })
  .refine(ordered)
export type KnowledgeImport = z.input<typeof KnowledgeImport>
export const ImportSource = z.union([
  z.strictObject({ url: shortText(1100) }),
  z.strictObject({ name: shortText(200), bytes: z.instanceof(Uint8Array) }),
])
export type ImportSource = z.infer<typeof ImportSource>
export const SourceInput = z.union([
  ImportSource.options[0],
  z.strictObject({ name: shortText(200), base64: z.base64().min(4) }),
])
export const SourceText = z.strictObject({
  title: DocumentTitle,
  content: Note.shape.content,
  origin: Note.shape.origin.unwrap(),
})
export const SourceReason = z.enum(['encrypted', 'no_text', 'unreadable', 'unsupported'])
export type SourceReason = z.infer<typeof SourceReason>
export const KnowledgeExportFormat = z.enum(['md', 'json'])
export type KnowledgeExportFormat = z.infer<typeof KnowledgeExportFormat>

// The profile of the client.
const field = {
  brand: Profile.shape.brand,
  audience: plainText(2400),
  offer: plainText(5000),
  tone: plainText(1600),
  goal: plainText(600),
}
export const KnowledgeProfile = z.strictObject({
  workspaceId: WorkspaceId,
  canManage: z.boolean(),
  profile: z
    .strictObject({
      id: DocumentId,
      version: Revision,
      updatedAt: time,
      brand: field.brand,
      audience: field.audience,
      offer: field.offer,
      tone: field.tone.nullable(),
      words: Profile.shape.words,
    })
    .nullable(),
  goals: z
    .array(
      z.strictObject({
        id: DocumentId,
        version: Revision,
        title: DocumentTitle,
        content: z.string().max(4000),
        reviewed: z.boolean(),
      }),
    )
    .max(10),
  // Waits for a person. changedSince: the knowledge changed after it was written.
  proposal: z
    .strictObject({
      id: CompanyProposalId,
      createdAt: time,
      changedSince: z.boolean(),
      body: CompanyProposal,
    })
    .nullable(),
})
export type KnowledgeProfile = z.infer<typeof KnowledgeProfile>
export const ProfileSave = z
  .strictObject({
    brand: field.brand.optional(),
    audience: field.audience.optional(),
    offer: field.offer.optional(),
    tone: field.tone.optional(),
    words: Profile.shape.words,
    goal: field.goal.optional(),
    // Where the statements come from. Needed as soon as a profile exists.
    sources: CompanyProposal.shape.statements.element.shape.sources.optional(),
  })
  .refine(
    ({ brand, audience, offer, tone, goal, words }) =>
      brand ?? audience ?? offer ?? tone ?? goal ?? words,
  )
export type ProfileSave = z.infer<typeof ProfileSave>
export const ProfileSaved = KnowledgeProfile.extend({ result: z.enum(['created', 'proposed', 'same']) })
export type ProfileSaved = z.infer<typeof ProfileSaved>
