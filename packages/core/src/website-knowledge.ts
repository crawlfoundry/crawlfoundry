import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { DocumentId, Note, Profile } from '@crawlfoundry/contracts/documents'
import {
  AddStatement,
  ProfileField,
  ProposeStatements,
  ProposedStatements,
  ReviewedStatements,
  ReviewStatements,
  StatementQuery,
  Statements,
  Statement,
  type StatementKey,
} from '@crawlfoundry/contracts/website-knowledge'
import {
  websiteKnowledge as records,
  documents,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { store } from './documents.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
export { analysisService, analysisStatus } from './knowledge-analysis.ts'
export { readKnowledgePages, processKnowledge, knowledgeRequest } from './knowledge-groups.ts'
export {
  changedQuotes,
  safeText,
  verifiedStatements,
  visibleText,
  websiteLanguage,
} from './knowledge-text.ts'

export function listStatements(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: z.input<typeof StatementQuery>,
) {
  const query = StatementQuery.parse(input)
  return moduleQuery('knowledge', db, actor, site, Statements, (tx, s) =>
    records.statements(tx, s, query),
  )
}
export function proposeStatements(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: z.input<typeof ProposeStatements>,
) {
  const { items } = ProposeStatements.parse(input)
  return moduleCommand('knowledge', db, actor, site, async (tx, s) =>
    ProposedStatements.parse({ added: await records.suggest(tx, s, items) }),
  )
}

async function current(tx: Tx, s: Scope, key: StatementKey) {
  const [entry] = (await records.statements(tx, s, { limit: 1, offset: 0 }, key)).items
  // A decided proposal has become a note. Whoever still sees it has an old list.
  if (entry?.version !== key.version) throw new Fault('conflict')
  return entry
}

// Where the notes page and every reader of notes find a statement of this area (data.note_area).
const placed = (area: Statement['area']) => ({
  category: ProfileField.safeParse(area).data ?? (area === 'taboos' ? 'rule' : 'fact'),
  chamber: area === 'competitors' ? 'competitor' : 'client',
})
async function saveStatement(
  tx: Tx,
  s: Scope,
  entry: Statement,
  target: StatementKey,
  text: string,
  reviewed: boolean,
  moved: boolean,
) {
  const { id, field, version } = target
  if (field) {
    const row = await documents.find(tx, s, 'profile', id)
    if (!reviewed || row?.body.kind !== 'profile' || row.version !== version) throw new Fault('conflict')
    const body = Profile.parse({ ...row.body, [field]: text })
    await store(tx, s, {
      id,
      version,
      title: field === 'brand' ? body.brand : row.title,
      body,
      maximumCents: 0,
    })
    return
  }
  const row = await documents.find(tx, s, 'note', id)
  if (row && row.version !== version) throw new Fault('conflict')
  const old = row?.body.kind === 'note' ? row.body : null
  const body = Note.parse({
    ...(old ?? { kind: 'note', tags: [] }),
    ...(old && !moved ? {} : placed(entry.area)),
    content: text,
    reviewed,
    origin: entry.page && entry.page.length <= 240 ? entry.page : (old?.origin ?? null),
  })
  // A title taken from the old words follows new ones. Any other one says more and stays.
  const kept =
    old && row && (old.content === text || !records.headline(old.content).startsWith(row.title.trim()))
  const title = entry.title ?? (kept ? row.title : records.headline(text))
  await store(tx, s, { id, version: row ? version : null, title, body, maximumCents: 0 })
}

// title: the question this answers. from: where the person has it from.
type Around = { title?: string; from?: string | null }
export async function enterStatement(
  tx: Tx,
  s: Scope,
  { id, area, text }: z.output<typeof AddStatement>,
  { title, from = null }: Around = {},
) {
  const known = await documents.find(tx, s, 'note', id)
  const body = known?.body.kind === 'note' ? known.body : null
  if (known && body?.content !== text) throw new Fault('conflict')
  const target = { id, field: null, version: known?.version ?? 1 }
  // The same entry again is the same statement, and it confirms what a program suggested as such.
  if (!body?.reviewed) {
    const nothing = { quote: null, readAt: null, evidenceMissing: null, previous: null }
    const entry = Statement.parse({
      ...{ ...target, ...nothing, area, text, page: from, shortened: false },
      ...{ title: title ?? null, state: 'confirmed', origin: 'person', updatedAt: Date.now() },
    })
    await saveStatement(tx, s, entry, target, text, true, false)
    if (!(await records.review(tx, s, entry, target, 'confirmed', text))) throw new Fault('conflict')
  }
  const [saved] = (await records.statements(tx, s, { limit: 1, offset: 0 }, target)).items
  if (!saved) throw new Fault('conflict')
  return saved
}
// The one way to store what a person knows: confirmed at once, in any of the ten areas.
export function addStatement(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: z.input<typeof AddStatement>,
  around?: Around,
) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const entry = AddStatement.parse(input)
  return moduleCommand('knowledge', db, actor, site, (tx, s) => enterStatement(tx, s, entry, around))
}

export function reviewStatements(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: z.input<typeof ReviewStatements>,
) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const { items } = ReviewStatements.parse(input)
  return moduleCommand('knowledge', db, actor, site, async (tx, s) => {
    const seen = new Set<string>()
    const versions = new Map<string, number>()
    for (const change of items) {
      const key = change.id + (change.field ?? '')
      if (seen.has(key)) throw new Fault('conflict')
      seen.add(key)
      // Several fields of one profile may be changed in the same decision.
      const offset = (k: StatementKey) => ({ ...k, version: k.version + (versions.get(k.id) ?? 0) })
      const found = await current(tx, s, offset(change))
      const { action, replace } = change
      const entry = { ...found, area: change.area ?? found.area }
      const text = change.text ?? entry.text
      const moved = entry.area !== found.area
      if ((entry.state === 'rejected') !== (action === 'reopen')) throw new Fault('conflict')
      if (entry.field && (action === 'reject' || moved)) throw new Fault('conflict')
      const states = { confirm: 'confirmed', reject: 'rejected', reopen: 'proposed', edit: entry.state }
      const state = Statement.shape.state.parse(states[action])
      const existing = !!entry.field || !!(await documents.find(tx, s, 'note', entry.id))
      let target: StatementKey | null = existing ? entry : null
      if (!existing && state === 'confirmed')
        target = { id: DocumentId.parse(randomUUID()), field: null, version: 0 }
      if (replace) {
        const previous = await current(tx, s, offset(replace))
        if (existing || previous.area !== entry.area || previous.state !== 'confirmed')
          throw new Fault('conflict')
        const priorKey = previous.id + (previous.field ?? '')
        if (seen.has(priorKey)) throw new Fault('conflict')
        seen.add(priorKey)
        target = previous
      }
      if (target) {
        await saveStatement(tx, s, entry, target, text, state === 'confirmed', moved)
        if (target.field) versions.set(target.id, (versions.get(target.id) ?? 0) + 1)
      }
      if (!(await records.review(tx, s, entry, target, state, text, moved))) throw new Fault('conflict')
    }
    return ReviewedStatements.parse({ changed: items.length })
  })
}
