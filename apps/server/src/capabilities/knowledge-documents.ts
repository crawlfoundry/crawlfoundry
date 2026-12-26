import type { z } from 'zod'
import { instant } from '@crawlfoundry/contracts/agent/common'
import { Deleted, FileReady, Restored } from '@crawlfoundry/contracts/agent/items'
import type {
  KnowledgeItem,
  KnowledgeProfile,
  KnowledgeSaved,
} from '@crawlfoundry/contracts/agent/knowledge'
import {
  AddDocuments,
  Briefing,
  BriefingInput,
  ChangeDocument,
  ChangeDocuments,
  DocumentInput,
  Documents,
  DocumentsInput,
  DocumentText,
  ImportFile,
  ImportPage,
  KnowledgeExportInput,
  KnowledgeTextFile,
  KnowledgeTextInput,
  Profile,
  ProfileResult,
  sample,
  SavedDocuments,
  SaveProfile,
} from '@crawlfoundry/contracts/agent/knowledge-api'
import {
  addresses,
  changeNotes,
  editNote,
  exportNotes,
  importNote,
  knowledgeProfile,
  readNote,
  readNotes,
  saveNotes,
  saveProfile,
  searchNotes,
} from '@crawlfoundry/core'
import { wrong } from './execute.ts'
import { asFile, fromTrash, toTrash } from './items.ts'
import { nextPage, offset, searching } from './paging.ts'
import { capability, tool, type Answer, type Call } from './registry.ts'

// What is known about the client: notes, decisions and the profile. An agent may write
// all of it. A person reviews it in the app, and only reviewed entries are facts.

const link = addresses.sitePaths.knowledge
type Item = Omit<KnowledgeItem, 'excerpt'>
const head = ({ documentId, updatedAt, ...item }: Item) => ({
  id: documentId,
  kind: item.kind,
  title: item.title,
  category: item.category,
  chamber: item.chamber,
  reviewed: item.reviewed,
  validUntil: item.validUntil,
  updatedAt: instant(updatedAt),
})
const row = (item: Item) => ({ ...head(item), tags: item.tags, version: item.version })
const more = ({ origin, validFrom }: Item) => ({ origin, validFrom })
const nothing = DocumentInput.pick({})
const profileFields = ['profile', 'goals', 'proposal']

const list = capability({
  id: 'knowledge.documents',
  right: 'read',
  paged: true,
  brief: ['title', 'category', 'reviewed', 'updatedAt', 'excerpt'],
  title: { de: 'Einträge auflisten', en: 'List entries' },
  text: {
    de: 'Einträge über den Kunden mit Auszug, die besten Treffer oder die neuesten zuerst.',
    en: 'Entries about the client with an excerpt, best matches or newest first.',
  },
  input: DocumentsInput,
  output: Documents,
  rest: { method: 'GET', path: '/documents' },
  untrusted: ['items.title', 'items.excerpt', 'items.tags'],
  example: { search: 'versand', state: 'open' },
  async run(call, filter) {
    const { page, db, actor, site } = call
    const { items, total } = await searchNotes(db, actor, site.id, {
      ...searching(filter, 'q'),
      limit: page.limit,
      offset: offset(page),
    })
    return {
      data: {
        items: items.map(({ excerpt, ...item }) => ({ ...row(item), excerpt: excerpt.slice(0, 120) })),
      },
      asOf: Math.max(0, ...items.map(({ updatedAt }) => updatedAt)) || null,
      source: 'entered',
      total,
      next: nextPage(page, total),
      link,
    }
  },
})
const document = capability({
  id: 'knowledge.document',
  right: 'read',
  title: { de: 'Eintrag lesen', en: 'Read an entry' },
  text: {
    de: 'Ein Eintrag im Wortlaut, lange in Teilen.',
    en: 'One entry word for word, long ones in parts.',
  },
  input: DocumentInput,
  output: DocumentText,
  rest: { method: 'GET', path: '/documents/{documentId}' },
  untrusted: ['title', 'text', 'tags', 'origin'],
  example: { documentId: sample.document },
  async run({ db, actor, site }, { documentId, part }) {
    const { content, part: read, parts, ...item } = await readNote(db, actor, site.id, documentId, part)
    return {
      data: { ...row(item), ...more(item), text: content, part: read, parts },
      asOf: item.updatedAt,
      source: 'entered',
      link,
    }
  },
})

function profileOf({ profile, goals, proposal }: KnowledgeProfile): z.infer<typeof Profile> {
  return {
    profile: profile && { ...profile, updatedAt: instant(profile.updatedAt) },
    goals: goals.map(({ id, title, content, reviewed }) => ({ id, title, text: content, reviewed })),
    proposal: proposal && {
      id: proposal.id,
      createdAt: instant(proposal.createdAt),
      outdated: proposal.changedSince,
      ...proposal.body,
    },
  }
}
const profile = capability({
  id: 'knowledge.profile',
  right: 'read',
  title: { de: 'Firmenprofil lesen', en: 'Read the company profile' },
  text: {
    de: 'Marke, Angebot, Zielgruppe, Ansprache und Ziele des Kunden, dazu ein offener Änderungsvorschlag.',
    en: 'Brand, offer, audience, tone and goals of the client, and a change that waits for a person.',
  },
  input: nothing,
  output: Profile,
  untrusted: profileFields,
  rest: { method: 'GET', path: '/company-profile' },
  example: {},
  async run({ db, actor, site }) {
    const found = await knowledgeProfile(db, actor, site.id)
    return {
      data: profileOf(found),
      asOf: found.profile?.updatedAt ?? null,
      source: 'entered',
      missing: found.profile ? [] : [{ fields: ['profile'], reason: 'not_measured' }],
      link,
    }
  },
})
// All texts of a briefing together stay below what one answer may hold.
const briefingChars = 40_000
const briefing = capability({
  id: 'knowledge.briefing',
  right: 'read',
  title: { de: 'Einträge zusammenstellen', en: 'Combine entries' },
  text: {
    de: 'Mehrere Einträge auf einmal im Wortlaut, auf Wunsch mit dem Firmenprofil.',
    en: 'Several entries at once word for word, with the company profile on request.',
  },
  input: BriefingInput,
  output: Briefing,
  rest: { method: 'POST', path: '/documents/briefing' },
  untrusted: ['profile', 'documents'],
  example: { ids: [sample.document, sample.second], includeProfile: true },
  async run({ db, actor, site }, { ids, includeProfile = false }) {
    const entries = await readNotes(db, actor, site.id, ids)
    const company = includeProfile ? await knowledgeProfile(db, actor, site.id) : undefined
    let left = briefingChars
    const documents = entries.map(({ content, ...item }, index) => {
      // Short entries leave their share to the longer ones after them.
      const text = content.slice(0, Math.floor(left / (entries.length - index)))
      left -= text.length
      return { ...head(item), ...more(item), text, shortened: text.length < content.length }
    })
    return {
      data: { profile: company ? profileOf(company).profile : null, documents },
      asOf: Math.max(...entries.map(({ updatedAt }) => updatedAt)),
      source: 'entered',
      link,
    }
  },
})

type Saved = z.infer<typeof SavedDocuments>
const saved = ({ documents }: z.infer<typeof KnowledgeSaved>): Answer<Saved> => ({
  data: {
    items: documents.map(({ documentId, title, reviewed, version }) => ({
      ...{ id: documentId, title, reviewed, version },
    })),
  },
  asOf: Date.now(),
  source: 'entered',
  link,
})
// A program sends null for nothing, the services leave the field out.
type Meta = Pick<
  z.infer<typeof ImportPage>,
  'category' | 'chamber' | 'tags' | 'validFrom' | 'validUntil'
>
const metaOf = ({ category, chamber, tags, validFrom, validUntil }: Meta) => ({
  ...(category && { category }),
  ...(chamber && { chamber }),
  ...(tags && { tags }),
  ...(validFrom && { validFrom }),
  ...(validUntil && { validUntil }),
})
const ordered = ({ validFrom, validUntil }: Meta) => {
  if (validFrom && validUntil && validFrom > validUntil) throw wrong('validUntil', 'before_validFrom')
}
const waits = {
  de: ' Der Eintrag wartet dann auf die Prüfung durch eine Person.',
  en: ' The entry then waits for the review of a person.',
}
const add = capability({
  id: 'knowledge.add',
  right: 'write',
  additive: true,
  title: { de: 'Einträge anlegen', en: 'Add entries' },
  text: {
    de: 'Legt bis zu 25 Einträge an, alle oder keinen.',
    en: 'Adds up to 25 entries, all or none.',
  },
  input: AddDocuments,
  output: SavedDocuments,
  untrusted: ['items.title'],
  rest: { method: 'POST', path: '/documents' },
  example: {
    documents: [
      {
        title: 'Versand ab 50 Euro frei',
        text: 'Der Versand ist ab 50 Euro frei.',
        category: 'fact',
      },
    ],
  },
  async run({ db, actor, site }, { documents }) {
    documents.forEach(ordered)
    return saved(
      await saveNotes(db, actor, site.id, {
        documents: documents.map(({ title, text, origin, ...meta }) => ({
          ...{ title, content: text, origin: origin ?? null },
          ...metaOf(meta),
        })),
      }),
    )
  },
})
const change = capability({
  id: 'knowledge.change',
  right: 'write',
  idempotent: true,
  title: { de: 'Eintrag ändern', en: 'Change an entry' },
  text: {
    de: 'Ändert nur die genannten Felder. Ein neuer Inhalt braucht eine neue Prüfung.',
    en: 'Changes only the fields that are sent. A new meaning needs a new review.',
  },
  input: ChangeDocument,
  output: SavedDocuments,
  untrusted: ['items.title'],
  rest: { method: 'PATCH', path: '/documents/{documentId}' },
  example: { documentId: sample.second, tags: ['versand'] },
  async run({ db, actor, site }, { text, ...edit }) {
    ordered(edit)
    return saved(
      await editNote(db, actor, site.id, { ...edit, ...(text !== undefined && { content: text }) }),
    )
  },
})
const bulk = capability({
  id: 'knowledge.bulk',
  right: 'write',
  idempotent: true,
  title: { de: 'Mehrere Einträge ändern', en: 'Change several entries' },
  text: {
    de: 'Ändert Schlagwörter, Art oder Gültigkeit von bis zu 100 Einträgen.',
    en: 'Changes tags, category or validity of up to 100 entries.',
  },
  input: ChangeDocuments,
  output: SavedDocuments,
  untrusted: ['items.title'],
  rest: { method: 'POST', path: '/documents/bulk' },
  example: { ids: [sample.document, sample.second], addTags: ['shop'] },
  async run({ db, actor, site }, edit) {
    ordered(edit)
    if (Object.keys(edit).length < 2) throw wrong('addTags', 'nothing_to_change')
    return saved(await changeNotes(db, actor, site.id, edit))
  },
})
async function take(
  { db, actor, site }: Call,
  source: Parameters<typeof importNote>[3],
  { title, ...meta }: Meta & { title?: string | undefined },
) {
  ordered(meta)
  return saved(
    await importNote(db, actor, site.id, source, { ...(title && { title }), ...metaOf(meta) }),
  )
}
const importPage = capability({
  id: 'knowledge.import',
  right: 'write',
  additive: true,
  outward: true,
  title: { de: 'Seite übernehmen', en: 'Import a page' },
  text: {
    de: 'Liest eine öffentliche Seite und legt ihren Text als Eintrag an.',
    en: 'Reads a public page and stores its text as an entry.',
  },
  input: ImportPage,
  output: SavedDocuments,
  untrusted: ['items.title'],
  rest: { method: 'POST', path: '/documents/import' },
  example: { url: 'https://quelle.auditfixture/versand', category: 'fact' },
  run: (call, { url, ...meta }) => take(call, { url }, meta),
})
const importFile = capability({
  id: 'knowledge.import_file',
  right: 'write',
  additive: true,
  title: { de: 'Datei übernehmen', en: 'Import a file' },
  text: {
    de: 'Legt den Text einer Datei (txt, md, docx, pdf) als Eintrag an. Die Datei selbst wird nicht gespeichert.',
    en: 'Stores the text of a file (txt, md, docx, pdf) as an entry. The file itself is not kept.',
  },
  input: ImportFile,
  output: SavedDocuments,
  untrusted: ['items.title'],
  rest: { method: 'POST', path: '/documents/import/file' },
  example: { name: 'versand.txt', base64: 'RGVyIFZlcnNhbmQgZGF1ZXJ0IHp3ZWkgVGFnZS4=' },
  run: (call, { name, base64, ...meta }) =>
    take(call, { name, bytes: new Uint8Array(Buffer.from(base64, 'base64')) }, meta),
})

async function store({ db, actor, site }: Call, fields: z.infer<typeof SaveProfile>) {
  const { result, ...found } = await saveProfile(db, actor, site.id, fields)
  return {
    data: { result, ...profileOf(found) },
    asOf: Date.now(),
    source: 'entered' as const,
    link,
  }
}
const profileTexts = {
  title: { de: 'Firmenprofil anlegen oder ändern', en: 'Create or change the company profile' },
  text: {
    de: 'Legt das erste Firmenprofil mit brand, offer und audience an. Gibt es schon eines, wird die Änderung mit Quellen als Vorschlag gespeichert, den eine Person in der App annimmt.',
    en: 'Creates the first company profile from brand, offer and audience. With a profile in place the change is stored as a proposal with sources, and a person accepts it in the app.',
  },
}
const profileExample = {
  brand: 'Gartenbau Beispiel',
  audience: 'Hobbygärtner in der Region.',
  offer: 'Rosen, Stauden und Beratung für kleine Gärten.',
  sources: [
    {
      source: 'site_pages' as const,
      ref: 'https://garten.example/',
      quote: 'Beratung für kleine Gärten',
    },
  ],
}
const createProfile = capability({
  id: 'knowledge.profile_save',
  right: 'write',
  idempotent: true,
  ...profileTexts,
  input: SaveProfile,
  output: ProfileResult,
  untrusted: profileFields,
  rest: { method: 'POST', path: '/company-profile' },
  example: profileExample,
  run: store,
})
const changeProfile = capability({
  id: 'knowledge.profile_change',
  right: 'write',
  idempotent: true,
  ...profileTexts,
  input: SaveProfile,
  output: ProfileResult,
  untrusted: profileFields,
  rest: { method: 'PATCH', path: '/company-profile' },
  example: profileExample,
  run: store,
})

const key = DocumentInput.pick({ documentId: true })
const remove = capability({
  id: 'knowledge.document_delete',
  right: 'delete',
  title: { de: 'Eintrag löschen', en: 'Delete an entry' },
  text: {
    de: 'Legt einen Eintrag für 30 Tage in den Papierkorb.',
    en: 'Moves an entry to the trash for 30 days.',
  },
  input: key,
  output: Deleted,
  untrusted: ['label'],
  rest: { method: 'DELETE', path: '/documents/{documentId}' },
  example: { documentId: sample.spare },
  run: async (call, { documentId }) => ({
    data: await toTrash(call, 'knowledge.document', documentId),
    link,
  }),
})
const restore = capability({
  id: 'knowledge.document_restore',
  right: 'write',
  title: { de: 'Eintrag zurückholen', en: 'Restore an entry' },
  text: { de: 'Holt einen Eintrag aus dem Papierkorb.', en: 'Brings an entry back from the trash.' },
  input: key,
  output: Restored,
  untrusted: ['label'],
  rest: { method: 'POST', path: '/documents/{documentId}/restore' },
  example: { documentId: sample.deleted },
  run: async (call, { documentId }) => ({
    data: await fromTrash(call, 'knowledge.document', documentId),
    link,
  }),
})
const file = capability({
  id: 'knowledge.export',
  right: 'read',
  title: { de: 'Einträge als Datei', en: 'Entries as a file' },
  text: {
    de: 'Schreibt die Einträge eines Filters in eine Datei und nennt ihren Link.',
    en: 'Writes the entries of a filter into a file and names its link.',
  },
  input: KnowledgeExportInput,
  output: FileReady,
  rest: { method: 'GET', path: '/documents/export' },
  example: { format: 'csv' },
  run: async (call, { format, ...filter }) => ({
    data: await asFile(call, 'knowledge.documents', format, searching(filter, 'q')),
  }),
})
const wholeText = capability({
  id: 'knowledge.export_text',
  right: 'read',
  title: { de: 'Einträge als Markdown', en: 'Entries as Markdown' },
  text: {
    de: 'Alle Einträge eines Filters im Wortlaut in einem Text, als Markdown oder JSON.',
    en: 'All entries of a filter word for word in one text, as Markdown or JSON.',
  },
  input: KnowledgeTextInput,
  output: KnowledgeTextFile,
  rest: { method: 'GET', path: '/documents/export/text' },
  untrusted: ['content'],
  example: { category: 'fact' },
  async run({ db, actor, site }, { format = 'md', ...filter }) {
    const { text, ...head } = await exportNotes(db, actor, site.id, searching(filter, 'q'), format)
    return { data: { ...head, content: text }, asOf: Date.now(), source: 'entered' }
  },
})

export const documentTools = [
  tool(
    {
      name: 'knowledge_get',
      title: { de: 'Kundenwissen lesen', en: 'Read client knowledge' },
      text: {
        de: 'Was über den Kunden bekannt ist. documents findet Einträge nach Wörtern, Art und Stand. document liest einen im Wortlaut, lange in Teilen, briefing bis zu 25 auf einmal, etwa vor dem Schreiben eines Textes. profile liest das Firmenprofil. Nur Einträge mit reviewed true gelten als Fakt. Kostenlos.',
        en: 'What is known about the client. documents finds entries by words, category and state. document reads one word for word, long ones in parts, briefing up to 25 at once, for example before writing a text. profile reads the company profile. Only entries with reviewed true count as facts. Free.',
      },
    },
    { view: { documents: list, document, briefing, profile } },
  ),
  tool(
    {
      name: 'knowledge_save',
      title: { de: 'Kundenwissen speichern', en: 'Save client knowledge' },
      text: {
        de:
          'add legt Einträge an, change ändert einen, bulk mehrere, import übernimmt eine Webseite.' +
          waits.de +
          ' profile legt das Firmenprofil mit brand, offer und audience an. Gibt es schon eines, wird die Änderung mit Quellen ein Vorschlag, den eine Person in der App annimmt. Für eine kurze Entscheidung oder Regel genügt project_remember. Dateien nimmt nur die REST-Schnittstelle an, POST /documents/import/file. Text aus einer Datei kannst du mit add senden.',
        en:
          'add stores entries, change edits one, bulk several, import takes over a web page.' +
          waits.en +
          ' profile creates the company profile from brand, offer and audience. With a profile in place the change becomes a proposal with sources that a person accepts in the app. For a short decision or rule project_remember is enough. Files are taken by the REST API only, POST /documents/import/file. Text you read from a file goes through add.',
      },
    },
    { action: { add, change, bulk, import: importPage, profile: createProfile } },
  ),
]
export const documentCapabilities = [changeProfile, importFile, remove, restore, file, wholeText]
