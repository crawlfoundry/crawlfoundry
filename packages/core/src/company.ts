import {
  CompanyAnalysis,
  CompanyDecided,
  CompanyOverview,
  DecideCompany,
} from '@crawlfoundry/contracts/company'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { Note } from '@crawlfoundry/contracts/documents'
import { company, documents, settings, type Database, type Principal } from '@crawlfoundry/database'
import { Fault, digest } from './access.ts'
import { moduleCommand, moduleQuery } from './modules.ts'

// The company profile between strategist and person. Signed-in sessions only.
// The confirmed text lives in the one profile document (documents.ts).

export function companyOverview(db: Database, actor: Principal, site: WorkspaceId) {
  return moduleQuery('knowledge', db, actor, site, CompanyOverview, company.overview)
}
// Creates the analysis task. Nothing runs before the person starts it with the
// usual price preview.
export function beginCompanyAnalysis(db: Database, actor: Principal, site: WorkspaceId) {
  return moduleCommand('knowledge', db, actor, site, async (tx, s) => {
    if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
    return CompanyAnalysis.parse(await company.begin(tx, s))
  })
}
// Only the text changes. Tags, origin and dates of an existing note stay.
async function saveGoal(
  tx: Parameters<typeof documents.save>[0],
  s: Parameters<typeof documents.save>[1],
  {
    documentId: id,
    version,
    title,
    content,
  }: NonNullable<Extract<DecideCompany, { goal: unknown }>['goal']>,
) {
  const known = version === null ? undefined : await documents.find(tx, s, 'note', id)
  const before = known?.body.kind === 'note' && known.body.category === 'goal' ? known.body : undefined
  if (version !== null && !before) throw new Fault('conflict')
  const body: Note = before
    ? { ...before, content, reviewed: true }
    : {
        kind: 'note',
        category: 'goal',
        chamber: 'client',
        content,
        origin: null,
        tags: [],
        reviewed: true,
      }
  const draft = { id, version, title, body, maximumCents: 0 as const }
  const result = await documents.save(tx, s, draft, digest(JSON.stringify(draft)))
  if (result === 'not_found' || result === 'conflict') throw new Fault(result)
}
export function decideCompany(db: Database, actor: Principal, site: WorkspaceId, input: DecideCompany) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const choice = DecideCompany.parse(input)
  return moduleCommand('knowledge', db, actor, site, async (tx, s) => {
    if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
    let saved: number | null = null
    if (choice.decision === 'accept') {
      const { documentId: id, version, title, profile: body } = choice
      if (body.words === undefined) {
        const { proposal } = await company.overview(tx, s)
        if (proposal?.id === choice.proposalId && proposal.body.wordList)
          throw new Fault('invalid_request', { fields: [{ path: 'profile.words', issue: 'required' }] })
      }
      const draft = { id, version, title, body, maximumCents: 0 as const }
      const result = await documents.save(tx, s, draft, digest(JSON.stringify(draft)))
      if (result === 'not_found' || result === 'conflict') throw new Fault(result)
      const stored = await documents.find(tx, s, 'profile', id)
      if (!stored) throw new Fault('forbidden')
      saved = stored.version
      if (choice.goal) await saveGoal(tx, s, choice.goal)
    }
    const status = await company.decide(
      tx,
      s,
      choice.proposalId,
      choice.decision === 'accept',
      saved,
      choice.decision === 'reject' ? choice.note : null,
    )
    // A refusal rolls the saved profile back with it.
    if (status === 'conflict' || status === 'not_found') throw new Fault(status)
    return CompanyDecided.parse({ status, profileVersion: saved })
  })
}
