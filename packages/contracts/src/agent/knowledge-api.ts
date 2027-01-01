import { z } from 'zod'
import { CompanyField, CompanyProposal, CompanySource } from '../company.ts'
import { DocumentId, DocumentTitle, Note, shortText } from '../documents.ts'
import { ExportFormat } from '../exports.ts'
import { Day, Id, Instant, StoredDay } from './common.ts'
import { KnowledgeExportFormat, KnowledgeFilter, ProfileSave, ProfileSaved } from './knowledge.ts'

export { AnalysisStatus } from '../website-knowledge.ts'

// Knowledge about the client as agents and programs see it. The services behind it speak
// agent/knowledge.ts, the bundled SEO knowledge is in agent/project.ts.

// Rows the examples below name. tests/capabilities/knowledge.ts creates them.
export const sample = {
  document: 'c0000000-0000-4000-8000-000000000001',
  second: 'c0000000-0000-4000-8000-000000000002',
  deleted: 'c0000000-0000-4000-8000-000000000003',
  spare: 'c0000000-0000-4000-8000-000000000004',
} as const

const text = z.string()
const { category, chamber, tag, state, q: words } = KnowledgeFilter.shape
export const DocumentsInput = z.strictObject({
  search: words.describe('Words in title, tags or text. Every word must occur, so use few.'),
  category: category.describe('Decisions of the team are kept as decision.'),
  chamber: chamber.describe('Whom it is about.'),
  tag,
  state: state.describe('Only confirmed, currently valid entries are visible. open returns no entries.'),
})
const row = {
  id: Id,
  kind: z.enum(['profile', 'note']),
  title: text,
  category: Note.shape.category.unwrap().nullable(),
  chamber: Note.shape.chamber.unwrap().nullable(),
  tags: z.array(text),
  // Only reviewed entries are facts. The others wait for a person.
  reviewed: z.boolean(),
  validUntil: Day.nullable(),
  updatedAt: Instant,
  // Send it back with a change.
  version: z.int(),
}
// Only where one entry is read.
const more = { origin: text.nullable(), validFrom: Day.nullable() }
export const DocumentRow = z.strictObject({ ...row, excerpt: text })
export const Documents = z.strictObject({ items: z.array(DocumentRow) })
export const DocumentInput = z.strictObject({
  documentId: DocumentId,
  part: z.int().min(1).max(100).optional().describe('Part of a long text, 1 if left out.'),
})
export const DocumentText = z.strictObject({ ...row, ...more, text, part: z.int(), parts: z.int() })
export const BriefingInput = z.strictObject({
  ids: z.array(DocumentId).min(1).max(25).describe('IDs from the view documents.'),
  includeProfile: z.boolean().optional().describe('Adds brand, offer, audience, tone and word choices.'),
})
const profile = z.strictObject({
  id: Id,
  brand: text,
  offer: text,
  audience: text,
  tone: text.nullable(),
  words: ProfileSave.shape.words,
  updatedAt: Instant,
  version: z.int(),
})
export const Briefing = z.strictObject({
  profile: profile.nullable(),
  documents: z.array(
    // shortened: the view document has the rest.
    z
      .strictObject({ ...row, ...more, text, shortened: z.boolean() })
      .omit({ version: true, tags: true }),
  ),
})

// The same names and shapes in every action of knowledge_save.
const validity = {
  validFrom: StoredDay.nullable().optional(),
  validUntil: StoredDay.nullable().optional().describe('Last day on which it counts.'),
}
const kind = {
  category: Note.shape.category
    .unwrap()
    .nullable()
    .optional()
    .describe('decision: what was chosen and why. rule: what always applies.'),
  chamber: Note.shape.chamber
    .unwrap()
    .nullable()
    .optional()
    .describe('Whom it is about: the client, a competitor or the industry.'),
}
const tags = Note.shape.tags.optional()
const meta = { ...kind, tags, ...validity }
const origin = Note.shape.origin
  .optional()
  .describe('Where it comes from, such as a person, a file or an address.')
export const AddDocuments = z.strictObject({
  documents: z
    .array(z.strictObject({ title: DocumentTitle, text: Note.shape.content, origin, ...meta }))
    .min(1)
    .max(25),
})
export const ChangeDocument = z.strictObject({
  documentId: DocumentId,
  version: z.int().min(0).optional().describe('Refuses the change if somebody was faster.'),
  title: DocumentTitle.optional(),
  text: Note.shape.content
    .optional()
    .describe('Replaces the whole text, so read the entry with knowledge_get first.'),
  origin,
  ...meta,
})
export const ChangeDocuments = z.strictObject({
  ids: z.array(DocumentId).min(1).max(100),
  addTags: tags,
  removeTags: tags,
  category: kind.category,
  ...validity,
})
const imported = { title: DocumentTitle.optional(), ...meta }
export const ImportPage = z.strictObject({
  url: shortText(1100).describe('Any public page. Its text becomes one entry.'),
  ...imported,
})
export const ImportFile = z.strictObject({
  name: shortText(200).describe('With its ending: txt, md, docx or pdf.'),
  base64: z.base64().min(4).describe('The file, at most about 700 KB.'),
  ...imported,
})
export const SavedDocuments = z.strictObject({
  items: z.array(z.strictObject({ id: Id, title: text, reviewed: z.boolean(), version: z.int() })),
})

const source = CompanySource
const proposed = z.strictObject({ field: CompanyField, text })
export const Profile = z.strictObject({
  // Null until a person confirms a profile.
  profile: profile.nullable(),
  goals: z.array(z.strictObject({ id: Id, title: text, text, reviewed: z.boolean() })),
  // A change that waits for a person in the app.
  proposal: z
    .strictObject({
      id: Id,
      createdAt: Instant,
      // The knowledge changed after it was written.
      outdated: z.boolean(),
      statements: z.array(proposed.extend({ sources: z.array(source) })),
      questions: z.array(proposed),
      wordList: CompanyProposal.shape.wordList,
    })
    .nullable(),
})
export type Profile = z.infer<typeof Profile>
const fields = ProfileSave.shape
export const SaveProfile = z.strictObject({
  brand: fields.brand.describe('Name of the company.'),
  offer: fields.offer.describe('What it sells, in plain words.'),
  audience: fields.audience.describe('Whom it wants to reach.'),
  tone: fields.tone.describe('How it speaks to them.'),
  words: fields.words.describe('Propose the complete list. Use null for no replacement, [] to clear.'),
  goal: fields.goal.describe('What the website should achieve.'),
  sources: fields.sources.describe('Proof required for new statements.'),
})
export const ProfileResult = Profile.extend({
  // proposed: it waits until a person accepts it in the app.
  // same: all of it is already there.
  result: ProfileSaved.shape.result,
})

export const KnowledgeExportInput = DocumentsInput.extend({
  format: ExportFormat.optional().describe('csv if left out.'),
})
export const KnowledgeTextInput = DocumentsInput.extend({
  format: KnowledgeExportFormat.optional().describe('md if left out.'),
})
export const KnowledgeTextFile = z.strictObject({ name: text, type: text, content: text })
