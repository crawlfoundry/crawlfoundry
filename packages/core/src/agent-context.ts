import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { agentContext, type Database, type Principal } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { moduleQuery } from './modules.ts'

// Reads for programs that no page of the app needs in this form.
export type Remark = agentContext.Remark
export type WithheldData = z.infer<typeof agentContext.WithheldData>

export async function connectionWebsites(db: Database, actor: Principal) {
  const found = await db.read(actor, (tx) => agentContext.websites(tx))
  if (!found) throw new Fault('forbidden')
  return found
}

const ProjectNotes = z.strictObject({
  profile: agentContext.BrandProfile.nullable(),
  entries: z.array(agentContext.Remark),
})
// most: entries per category. length: characters per text.
export function projectNotes(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  { most, length }: { most: Record<Remark['category'], number>; length: number },
) {
  return moduleQuery('knowledge', db, actor, id, ProjectNotes, async (tx, s) => ({
    profile: (await agentContext.profile(tx, s, length)) ?? null,
    entries: await agentContext.remarks(tx, s, most, length),
  }))
}
export function noteCounts(db: Database, actor: Principal, id: WorkspaceId) {
  return moduleQuery('knowledge', db, actor, id, agentContext.NoteCounts, agentContext.noteCounts)
}

// Which figures of the keywords exist but stay in the app.
export function withheldKeywordData(db: Database, actor: Principal, id: WorkspaceId) {
  return moduleQuery(
    'keywords',
    db,
    actor,
    id,
    agentContext.WithheldData,
    agentContext.withheldKeywordData,
  )
}
export function newestReadings(db: Database, actor: Principal, id: WorkspaceId) {
  return moduleQuery('keywords', db, actor, id, agentContext.NewestReadings, agentContext.newestReadings)
}
