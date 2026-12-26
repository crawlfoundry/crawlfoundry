import type { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { ImportKeywords, importLimit } from '@crawlfoundry/contracts/keywords'
import { TrackedKeywords, TrackKeywords } from '@crawlfoundry/contracts/rankings'
import type { Database, Principal } from '@crawlfoundry/database'
import { importKeywords, modifyKeywords } from './keywords.ts'

// Observes up to 1,000 keywords in parts of one import each. Saving a keyword that is already
// observed changes nothing, so a request that stopped in between can simply be repeated.
export async function trackKeywords(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: z.input<typeof TrackKeywords>,
): Promise<TrackedKeywords> {
  const { markets, phrases, list, tags, targetPage } = TrackKeywords.parse(input)
  const answer: TrackedKeywords = { workspaceId: site, ids: [], refused: [] }
  for (const market of markets)
    for (let i = 0; i < phrases.length; i += importLimit) {
      const part = phrases.slice(i, i + importLimit)
      const { ids, refused = [] } = await importKeywords(
        db,
        actor,
        site,
        ImportKeywords.parse({
          ...{ ...market, source: 'manual', list, tags, tracked: true },
          ...{ maximumCents: 0, skipRefused: true },
          entries: part.map((phrase) => ({ phrase, topic: null })),
        }),
      )
      answer.ids.push(...ids)
      answer.refused.push(...refused.map((r) => ({ phrase: part[r.index]!, market, reason: r.reason })))
    }
  if (targetPage && answer.ids.length)
    await modifyKeywords(db, actor, site, {
      kind: 'bulk',
      input: {
        selection: { kind: 'ids', ids: answer.ids },
        change: { type: 'targetPage', targetPage },
      },
    })
  return TrackedKeywords.parse(answer)
}
