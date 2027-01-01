import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  ImportSource,
  KnowledgeChange,
  KnowledgeEdit,
  KnowledgeExportFormat,
  KnowledgeFilter,
  KnowledgeImport,
  KnowledgeItems,
  knowledgePartChars,
  KnowledgeProfile,
  KnowledgeQuery,
  KnowledgeSave,
  KnowledgeSaved,
  KnowledgeText,
  ProfileSave,
  ProfileSaved,
  SourceText,
} from '@crawlfoundry/contracts/agent/knowledge'
import type { CompanyField, CompanyProposal } from '@crawlfoundry/contracts/company'
import {
  DocumentId,
  Note,
  Profile,
  type DocumentBody,
  type SaveDocument,
} from '@crawlfoundry/contracts/documents'
import {
  knowledge,
  settings,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { readDocument } from './document-reader.ts'
import { importBytes } from './document-text.ts'
import { store } from './documents.ts'
import { exportSource, siteOf, type ExportSource, type ExportTable } from './exports.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { readAddress } from './page-address.ts'

// Knowledge about the client: find, read, write, change in bulk, import, take out. None of
// these services marks a note as reviewed. That stays with a person in the app.

const contentOf = ({ body }: Pick<knowledge.Row, 'body'>) => {
  if (body.kind === 'note') return body.content
  return [body.brand, body.offer, body.audience, body.tone].filter(Boolean).join('\n\n')
}

export function searchNotes(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: KnowledgeQuery,
) {
  const query = KnowledgeQuery.parse(input)
  return moduleQuery('knowledge', db, actor, workspace, KnowledgeItems, async (tx, s) => ({
    workspaceId: s.site,
    ...(await knowledge.list(tx, s, query)),
  }))
}
export function readNote(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  id: DocumentId,
  part = 1,
) {
  return moduleQuery('knowledge', db, actor, workspace, KnowledgeText, async (tx, s) => {
    const [row] = await knowledge.byId(tx, s, [DocumentId.parse(id)])
    const content = row && contentOf(row)
    const parts = Math.max(1, Math.ceil((content?.length ?? 0) / knowledgePartChars))
    if (!row || content === undefined || part < 1 || part > parts) return undefined
    return {
      ...knowledge.item(row),
      workspaceId: s.site,
      content: content.slice((part - 1) * knowledgePartChars, part * knowledgePartChars),
      part,
      parts,
    }
  })
}

// Several entries at once, in the order asked for.
export function readNotes(db: Database, actor: Principal, workspace: WorkspaceId, input: string[]) {
  const ids = [...new Set(z.array(DocumentId).min(1).max(25).parse(input))]
  return moduleQuery('knowledge', db, actor, workspace, z.custom<Entry[]>(), async (tx, s) => {
    const rows = await knowledge.byId(tx, s, ids)
    // With one entry missing the reader would not know what is not there.
    return rows.length === ids.length
      ? ids.flatMap((id) => rows.filter((row) => row.id === id).map(entry))
      : undefined
  })
}

const saved = (
  s: Scope,
  documents: { id: DocumentId; version: number; title: string; body: DocumentBody }[],
) =>
  KnowledgeSaved.parse({
    workspaceId: s.site,
    documents: documents.map(({ id, version, title, body }) => ({
      documentId: id,
      version,
      title,
      reviewed: body.kind === 'note' && body.reviewed,
    })),
  })
const draft = (id: DocumentId, version: number | null, title: string, body: Note): SaveDocument => ({
  ...{ id, version, title, body, maximumCents: 0 },
})
// All documents or none. What an agent writes waits for the review of a person, and a
// replaced note loses an earlier one.
export function saveNotes(db: Database, actor: Principal, workspace: WorkspaceId, input: KnowledgeSave) {
  const { documents } = KnowledgeSave.parse(input)
  return moduleCommand('knowledge', db, actor, workspace, async (tx, s) => {
    const stored = []
    for (const { documentId, version = null, title, ...body } of documents)
      stored.push(
        await store(
          tx,
          s,
          draft(
            documentId ?? DocumentId.parse(randomUUID()),
            version,
            title,
            Note.parse({ ...body, kind: 'note', reviewed: false }),
          ),
        ),
      )
    return saved(s, stored)
  })
}
// Tags only sort, so a review stays valid. Everything else changes what the note says or when
// it counts, so a person looks again.
async function rewrite(
  tx: Tx,
  s: Scope,
  row: knowledge.Row,
  change: Partial<Record<keyof Note, unknown>>,
  title = row.title,
) {
  if (row.body.kind !== 'note') throw new Fault('not_found')
  const sent = Object.entries(change).filter(([, value]) => value !== undefined)
  const next = Note.safeParse(
    Object.fromEntries(
      Object.entries({ ...row.body, ...Object.fromEntries(sent) }).filter(
        ([name, value]) => name === 'origin' || value !== null,
      ),
    ),
  )
  // More than 12 tags or an end before the start.
  if (!next.success) throw new Fault('invalid_request')
  const meaning = (heading: string, body: Note) =>
    JSON.stringify([
      ...[heading, body.content, body.origin, body.category, body.chamber],
      ...[body.validFrom, body.validUntil],
    ])
  const same = meaning(row.title, row.body) === meaning(title, next.data)
  if (same && JSON.stringify(next.data.tags) === JSON.stringify(row.body.tags)) return row
  return store(
    tx,
    s,
    draft(row.id, row.version, title, { ...next.data, reviewed: same && row.body.reviewed }),
  )
}
export function editNote(db: Database, actor: Principal, workspace: WorkspaceId, input: KnowledgeEdit) {
  const { documentId, version, title, ...change } = KnowledgeEdit.parse(input)
  return moduleCommand('knowledge', db, actor, workspace, async (tx, s) => {
    const [row] = await knowledge.byId(tx, s, [documentId], true)
    if (!row) throw new Fault('not_found')
    if (version !== undefined && version !== row.version) throw new Fault('conflict')
    return saved(s, [await rewrite(tx, s, row, change, title)])
  })
}
export function changeNotes(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: KnowledgeChange,
) {
  const { ids, addTags = [], removeTags, ...change } = KnowledgeChange.parse(input)
  const names = [...new Set(ids)]
  return moduleCommand('knowledge', db, actor, workspace, async (tx, s) => {
    const rows = new Map((await knowledge.byId(tx, s, names, true)).map((row) => [row.id, row]))
    const stored = []
    for (const id of names) {
      const row = rows.get(id)
      if (row?.body.kind !== 'note') throw new Fault('not_found')
      const removed = new Set(removeTags)
      const tags = [...new Set([...row.body.tags.filter((tag) => !removed.has(tag)), ...addTags])]
      stored.push(await rewrite(tx, s, row, { ...change, tags }))
    }
    return saved(s, stored)
  })
}

export function authorizeSource(db: Database, actor: Principal, site: WorkspaceId) {
  return moduleCommand('knowledge', db, actor, site, () => Promise.resolve())
}

export async function readSource(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  from: ImportSource,
) {
  const source = ImportSource.parse(from)
  let read: { text: string; title: string; origin: string }
  if ('url' in source) {
    const page = await readAddress(db, actor, workspace, 'import', source.url)
    if (!page?.text) throw new Fault('unavailable')
    read = { text: page.text, title: page.title || page.url, origin: page.url }
  } else {
    // The right to write is checked before a foreign file costs any work.
    const scope = await moduleCommand('knowledge', db, actor, workspace, (_, s) => Promise.resolve(s))
    if (source.bytes.length > importBytes) throw new Fault('too_large')
    const file = await readDocument(source.name, source.bytes, undefined, scope)
    if (!file.ok) throw new Fault('invalid_request', { fields: [{ path: 'file', issue: file.reason }] })
    read = { text: file.text, title: source.name.replace(/\.\w{1,8}$/, ''), origin: source.name }
  }
  const content = Note.shape.content.safeParse(read.text)
  if (!content.success) throw new Fault('too_large')
  return SourceText.parse({
    title: (read.title.trim() || read.origin).slice(0, 200).toWellFormed(),
    content: content.data,
    origin: read.origin.slice(0, 240).toWellFormed(),
  })
}

export async function importNote(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  from: ImportSource,
  input: KnowledgeImport = {},
) {
  const meta = KnowledgeImport.parse(input)
  const read = await readSource(db, actor, workspace, from)
  return saveNotes(db, actor, workspace, {
    documents: [{ ...meta, ...read, title: meta.title ?? read.title }],
  })
}

const exportLimits = { documents: 5000, chars: 20_000_000 }
const batch = 200
async function* allNotes(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  filter: KnowledgeFilter,
) {
  for (let offset = 0; offset < exportLimits.documents; offset += batch) {
    const rows = await moduleQuery(
      'knowledge',
      db,
      actor,
      workspace,
      z.custom<knowledge.Row[]>(),
      (tx, s) => knowledge.entire(tx, s, filter, batch, offset),
    )
    yield rows
    if (rows.length < batch) return
  }
  throw new Fault('too_large')
}
const entry = (row: knowledge.Row) => ({ ...knowledge.item(row), content: contentOf(row) })
type Entry = ReturnType<typeof entry>
function markdown(row: knowledge.Row) {
  const { title, category, chamber, origin, tags, reviewed, validFrom, validUntil, updatedAt, content } =
    entry(row)
  // JSON strings are valid YAML, so no title or tag can break the header.
  const head = {
    ...{ title, category, chamber, origin, tags, reviewed, validFrom, validUntil },
    updatedAt: new Date(updatedAt).toISOString(),
  }
  const lines = Object.entries(head).flatMap(([key, value]) =>
    value === null ? [] : [`${key}: ${JSON.stringify(value)}`],
  )
  return ['---', ...lines, '---', '', content, ''].join('\n')
}
// Every note of a filter as one Markdown or JSON file.
export async function exportNotes(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: KnowledgeFilter,
  as: KnowledgeExportFormat,
) {
  const filter = KnowledgeFilter.parse(input)
  const format = KnowledgeExportFormat.parse(as)
  const parts: string[] = []
  let size = 0
  for await (const rows of allNotes(db, actor, workspace, filter))
    for (const row of rows) {
      const part = format === 'md' ? markdown(row) : JSON.stringify(entry(row))
      size += part.length
      if (size > exportLimits.chars) throw new Fault('too_large')
      parts.push(part)
    }
  return format === 'md'
    ? { name: 'knowledge.md', type: 'text/markdown; charset=utf-8', text: parts.join('\n') }
    : { name: 'knowledge.json', type: 'application/json', text: `[\n${parts.join(',\n')}\n]\n` }
}
// The same list for the shared files as CSV, Excel and JSON (exports.ts).
export const knowledgeExports = (db: Database): ExportSource[] => [
  exportSource({
    kind: 'knowledge.documents',
    filter: KnowledgeFilter,
    open: ({ actor, owner, filter }): ExportTable<Entry> => ({
      file: 'knowledge',
      columns: [
        {
          key: 'title',
          label: { de: 'Titel', en: 'Title' },
          kind: 'text',
          width: 40,
          value: (r) => r.title,
        },
        {
          key: 'category',
          label: { de: 'Art', en: 'Category' },
          kind: 'text',
          value: (r) => r.category,
        },
        { key: 'chamber', label: { de: 'Bereich', en: 'About' }, kind: 'text', value: (r) => r.chamber },
        {
          key: 'tags',
          label: { de: 'Schlagwörter', en: 'Tags' },
          kind: 'text',
          width: 30,
          value: (r) => r.tags.join(', '),
        },
        {
          key: 'reviewed',
          label: { de: 'Geprüft', en: 'Reviewed' },
          kind: 'text',
          value: (r) => String(r.reviewed),
          shown: (r, locale) =>
            locale === 'de' ? (r.reviewed ? 'Ja' : 'Nein') : r.reviewed ? 'Yes' : 'No',
        },
        {
          key: 'origin',
          label: { de: 'Quelle', en: 'Source' },
          kind: 'text',
          width: 30,
          value: (r) => r.origin,
        },
        {
          key: 'valid_from',
          label: { de: 'Gültig ab', en: 'Valid from' },
          kind: 'date',
          value: (r) => r.validFrom,
        },
        {
          key: 'valid_until',
          label: { de: 'Gültig bis', en: 'Valid until' },
          kind: 'date',
          value: (r) => r.validUntil,
        },
        {
          key: 'updated_at',
          label: { de: 'Geändert', en: 'Updated' },
          kind: 'date',
          value: (r) => new Date(r.updatedAt).toISOString().slice(0, 10),
        },
        // A cell of a spreadsheet holds at most 32,767 characters.
        {
          key: 'content',
          label: { de: 'Text', en: 'Text' },
          kind: 'text',
          width: 80,
          value: (r) => r.content.slice(0, 32_000),
        },
      ],
      pages: (async function* () {
        for await (const rows of allNotes(db, actor, siteOf(owner), filter)) yield rows.map(entry)
      })(),
      json: (r) => r,
    }),
  }),
]

function visibleProfile(actor: Principal, view: KnowledgeProfile): KnowledgeProfile {
  if (actor.kind === 'session') return view
  return { ...view, canManage: false, goals: view.goals.filter((g) => g.reviewed), proposal: null }
}
export function knowledgeProfile(db: Database, actor: Principal, workspace: WorkspaceId) {
  return moduleQuery('knowledge', db, actor, workspace, KnowledgeProfile, async (tx, s) =>
    visibleProfile(actor, await knowledge.profile(tx, s)),
  )
}
// A statement of a proposal is one line of at most 600 characters.
function statements(field: CompanyField, value: string) {
  const parts: string[] = []
  for (const line of value
    .split('\n')
    .map((part) => part.trim())
    .filter(Boolean)) {
    let rest = line.replace(/\s+/g, ' ')
    while (rest.length > 600) {
      const stop = Math.max(...['. ', '! ', '? ', '; '].map((sign) => rest.lastIndexOf(sign, 598)))
      const end = stop > 200 ? stop + 1 : 600
      parts.push(rest.slice(0, end).trim())
      rest = rest.slice(end).trim()
    }
    if (rest) parts.push(rest)
  }
  return parts.map((text) => ({ field, text }))
}
async function createProfile(
  tx: Tx,
  s: Scope,
  { goal, brand, audience, offer, tone, words }: ProfileSave,
) {
  const fields = { brand, audience, offer, ...(words && { words }) }
  const missing = (['brand', 'audience', 'offer'] as const).filter((name) => !fields[name])
  if (missing.length)
    throw new Fault('invalid_request', { fields: missing.map((path) => ({ path, issue: 'required' })) })
  const body = Profile.parse({ kind: 'profile', ...fields, tone: tone ?? null })
  const id = DocumentId.parse(randomUUID())
  await store(tx, s, { id, version: null, title: body.brand, body, maximumCents: 0 })
  if (goal)
    await store(
      tx,
      s,
      draft(DocumentId.parse(randomUUID()), null, goal.replace(/\s+/g, ' ').slice(0, 95), {
        ...{ kind: 'note', category: 'goal', chamber: 'client', content: goal },
        ...{ origin: null, tags: [], reviewed: false },
      }),
    )
}
// The first profile is created. Every later change is a proposal with sources, and a
// person accepts it, edits it or turns it down (company.ts).
export function saveProfile(db: Database, actor: Principal, workspace: WorkspaceId, input: ProfileSave) {
  const change = ProfileSave.parse(input)
  return moduleCommand('knowledge', db, actor, workspace, async (tx, s) => {
    const known = await knowledge.profile(tx, s)
    const { profile, proposal, goals } = known
    if (actor.kind === 'session' && !profile && !proposal) {
      if (!(await settings.manages(tx, s))) throw new Fault('forbidden')
      await createProfile(tx, s, change)
      return ProfileSaved.parse({ ...(await knowledge.profile(tx, s)), result: 'created' })
    }
    const { sources, goal, words, ...fields } = change
    const updateWords =
      words !== undefined && JSON.stringify(words) !== JSON.stringify(profile?.words ?? [])
    // What already stands there is no change, so a repeated call stays without effect.
    const changed = (['brand', 'audience', 'offer', 'tone'] as const).filter(
      (name) => fields[name] !== undefined && fields[name] !== profile?.[name],
    )
    const wish = goals.some(({ content, reviewed }) => reviewed && content === goal) ? undefined : goal
    if (!changed.length && !wish && !updateWords)
      return ProfileSaved.parse({ ...visibleProfile(actor, known), result: 'same' })
    if (!sources)
      throw new Fault('invalid_request', { fields: [{ path: 'sources', issue: 'required' }] })
    const rows = [
      ...changed.flatMap((name) => statements(name, fields[name] ?? '')),
      ...statements('goals', wish ?? ''),
    ].map((row) => ({ ...row, sources }))
    if (rows.length > 20) throw new Fault('too_large')
    const body: CompanyProposal = {
      statements: rows,
      questions: [],
      ...(updateWords && { wordList: { words, sources } }),
    }
    const result = await knowledge.propose(tx, s, randomUUID(), body)
    if (result === 'conflict' || result === 'too_large') throw new Fault(result)
    return ProfileSaved.parse({
      ...visibleProfile(actor, await knowledge.profile(tx, s)),
      result: 'proposed',
    })
  })
}
