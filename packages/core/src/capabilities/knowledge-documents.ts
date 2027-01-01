import { z } from 'zod'
import { SourceInput, SourceText } from '@crawlfoundry/contracts/agent/knowledge'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import {
  AnalysisInput,
  AnalysisLookup,
  Statement,
  StatementFilter,
  ProposedStatements,
  ProposeStatements,
} from '@crawlfoundry/contracts/website-knowledge'
import { analysisStatus, listStatements, proposeStatements } from '../website-knowledge.ts'
import { previewed } from './purchases.ts'
import { instant } from '@crawlfoundry/contracts/agent/common'
import { Deleted, FileReady, Restored } from '@crawlfoundry/contracts/agent/items'
import type {
  KnowledgeItem,
  KnowledgeProfile,
  KnowledgeSaved,
} from '@crawlfoundry/contracts/agent/knowledge'
import {
  AddDocuments,
  AnalysisStatus,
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
  readSource,
  readNote,
  readNotes,
  saveNotes,
  saveProfile,
  searchNotes,
} from '../index.ts'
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
  own: ['strategist', 'content_maker'],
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
  example: { search: 'versand', state: 'ready' },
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
  own: ['strategist', 'content_maker'],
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
  own: ['strategist', 'content_maker'],
  right: 'read',
  title: { de: 'Firmenprofil lesen', en: 'Read the company profile' },
  text: {
    de: 'Bestätigtes Firmenprofil mit Wortwahl und geprüften Zielen.',
    en: 'Confirmed company profile with word choices and reviewed goals.',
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
  own: ['strategist', 'content_maker'],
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
    de: 'Legt bis zu 25 Einträge an, alle oder keinen. Du kannst sie erst lesen, wenn eine Person sie in der App bestätigt hat.',
    en: 'Adds up to 25 entries, all or none. Programs can read them once a person confirms them in the app.',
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
const readOnly = capability({
  id: 'knowledge.read_source',
  right: 'write',
  outward: true,
  additive: true,
  title: { de: 'Text vor der Übernahme lesen', en: 'Read text before importing' },
  text: {
    de: 'Lies eine öffentliche Seite oder eine Datei. Dabei wird nichts gespeichert.',
    en: 'Extract text from a public URL or a file without saving it.',
  },
  input: z.strictObject({ documentSource: SourceInput }),
  output: SourceText,
  rest: { method: 'POST', path: '/documents/read-source' },
  untrusted: ['title', 'content', 'origin'],
  example: {
    documentSource: { name: 'versand.txt', base64: 'RGVyIFZlcnNhbmQgZGF1ZXJ0IHp3ZWkgVGFnZS4=' },
  },
  async run({ db, actor, site }, { documentSource: from }) {
    const source = 'url' in from ? from : { name: from.name, bytes: Buffer.from(from.base64, 'base64') }
    return { data: await readSource(db, actor, site.id, source) }
  },
})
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
    de: 'Schlägt ein Firmenprofil mit Quellen vor. Eine Person bestätigt es in der App.',
    en: 'Proposes a company profile with sources. A person confirms it in the app.',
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

const statements = capability({
  id: 'knowledge.statements',
  own: ['strategist', 'content_maker'],
  right: 'read',
  paged: true,
  usual: 3,
  title: { de: 'Bestätigte Aussagen', en: 'Confirmed statements' },
  text: {
    de: 'Liest bestätigte Aussagen mit Belegen. Lange Notizen kannst du über document weiterlesen.',
    en: 'Reads confirmed statements with evidence. Read the rest of long notes with document.',
  },
  input: StatementFilter,
  output: z.strictObject({
    items: z.array(Statement.omit({ previous: true })),
  }),
  untrusted: ['items.title', 'items.text', 'items.page', 'items.quote'],
  rest: { method: 'GET', path: '/knowledge/statements' },
  example: {},
  async run({ db, actor, site, page }, filter) {
    const limit = Math.min(100, page.limit)
    const start = offset(page)
    const found = await listStatements(db, actor, site.id, { ...filter, limit, offset: start })
    const items = []
    let size = 0
    for (const {
      id,
      version,
      field,
      area,
      title,
      text,
      state,
      origin,
      edit,
      quote,
      page: source,
      readAt,
      evidenceMissing,
      updatedAt,
      shortened,
    } of found.items) {
      const row = {
        id,
        version,
        field,
        area,
        title,
        text: text.slice(0, 900).toWellFormed(),
        shortened: shortened || text.length > 900,
        state,
        origin,
        edit,
        quote,
        page: source,
        readAt,
        evidenceMissing,
        updatedAt,
      }
      size += JSON.stringify(row).length
      if (items.length && size > 52000) break
      items.push(row)
    }
    const end = start + items.length
    return { data: { items }, total: found.total, next: end < found.total ? String(end) : null, link }
  },
})
const propose = capability({
  id: 'knowledge.propose',
  right: 'write',
  additive: true,
  title: { de: 'Aussagen vorschlagen', en: 'Suggest statements' },
  text: {
    de: 'Schlägt Aussagen mit optionaler Textstelle vor. Eine Person prüft sie in der App.',
    en: 'Suggests statements with optional quotes. A person reviews them in the app.',
  },
  input: ProposeStatements,
  output: ProposedStatements,
  rest: { method: 'POST', path: '/knowledge/statements' },
  example: { items: [{ area: 'offer', text: 'Wir liefern Rosen.', page: null, quote: null }] },
  async run({ db, actor, site }, input) {
    return { data: await proposeStatements(db, actor, site.id, input), link }
  },
})
const analysis = capability({
  id: 'knowledge.analysis',
  own: ['strategist', 'content_maker'],
  right: 'read',
  title: { de: 'Stand der Auswertung', en: 'Website analysis status' },
  text: {
    de: 'Zeigt den Stand der letzten oder einer bestimmten Auswertung.',
    en: 'Shows progress of the latest or a selected website analysis.',
  },
  input: AnalysisLookup,
  output: AnalysisStatus,
  untrusted: ['run.unreadable.path', 'completed.unreadable.path'],
  rest: { method: 'GET', path: '/knowledge/analysis' },
  example: {},
  async run({ db, actor, site, as }, input) {
    const data = await analysisStatus(db, actor, site.id, input)
    if (as('knowledge', 'buy')) return { data, link }
    const { run, completed } = data
    const hidden = { maximumCents: null, chargedCents: null }
    return {
      data: {
        run: run && { ...run, ...hidden },
        completed: completed && { ...completed, ...hidden },
      },
      link,
    }
  },
})
const preview = capability({
  id: 'knowledge.analysis_preview',
  right: 'buy',
  title: { de: 'Website auswerten lassen', en: 'Preview website analysis' },
  text: {
    de: 'Zeigt den Höchstpreis für 10 bis 500 Seiten und je Seitengruppe. Ohne Auswahl sind es bis zu 100 Seiten. Mit groups wählst du Gruppen. Erst purchases_confirm startet die Auswertung. Eine Person prüft die Vorschläge.',
    en: 'Shows the maximum for 10 to 500 pages and per page group. The default is 100 pages. groups selects some of them. Only purchases_confirm starts analysis. A person reviews the suggestions.',
  },
  input: AnalysisInput,
  output: PurchasePreview,
  rest: { method: 'POST', path: '/knowledge/analysis/preview' },
  example: { language: 'de', pages: 100 },
  run: (call, input) => previewed(call, 'knowledge.analysis', input),
})

export const documentTools = [
  tool({ name: 'knowledge_preview', title: preview.title, text: preview.text }, preview),
  tool(
    {
      name: 'knowledge_get',
      title: { de: 'Kundenwissen lesen', en: 'Read client knowledge' },
      text: {
        de: 'Was über den Kunden bekannt ist. documents findet Einträge nach Wörtern, Art und Stand. document liest einen im Wortlaut, lange in Teilen, briefing bis zu 25 auf einmal, etwa vor dem Schreiben eines Textes. profile liest das Firmenprofil. statements zeigt bestätigte Aussagen, analysis den Stand der Auswertung. Kostenlos.',
        en: 'What is known about the client. documents finds entries by words, category and state. document reads one word for word, long ones in parts, briefing up to 25 at once, for example before writing a text. profile reads the company profile. statements shows confirmed statements, analysis shows progress. Free.',
      },
    },
    { view: { documents: list, document, briefing, profile, statements, analysis } },
  ),
  tool(
    {
      name: 'knowledge_save',
      title: { de: 'Kundenwissen speichern', en: 'Save client knowledge' },
      text: {
        de:
          'add legt Einträge an, change ändert einen, bulk mehrere, import übernimmt eine Webseite.' +
          waits.de +
          ' propose schlägt Aussagen vor, profile ein Firmenprofil mit Quellen. Für eine kurze Entscheidung oder Regel genügt project_remember. Für Dateien nimm knowledge_site_write mit import_file.',
        en:
          'add stores entries, change edits one, bulk several, import takes over a web page.' +
          waits.en +
          ' propose suggests statements, profile suggests a profile with sources. For a short decision or rule project_remember is enough. For files use knowledge_site_write with import_file.',
      },
    },
    {
      action: {
        add,
        change,
        bulk,
        read_source: readOnly,
        import: importPage,
        profile: createProfile,
        propose,
      },
    },
  ),
]
export const documentCapabilities = [changeProfile, importFile, remove, restore, file, wholeText]
