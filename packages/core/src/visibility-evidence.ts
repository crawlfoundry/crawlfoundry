import { Answer } from '@crawlfoundry/contracts/documents'
import {
  answerFindings,
  answerPages,
  answerRule,
  countableAnswer,
} from '@crawlfoundry/contracts/visibility'
import { sqlState, visibilityEvidence, type Database } from '@crawlfoundry/database'
import { logEvent } from './log.ts'

const block = 200
// One statement resets at most this many answers.
const resetBlock = 2000
// The database refused the values themselves (classes 22 and 23). Trying again changes nothing.
const refused = (error: unknown) => /^2[23]/.test(sqlState(error) ?? '')
type Site = Awaited<ReturnType<typeof visibilityEvidence.uncounted>>[number]

// Counts the names and links of new answers, and of all others after a change of the competitors,
// of the spellings or of the rule. It only reads stored answers and never asks a provider.
export async function countAnswers(db: Database, signal: AbortSignal) {
  while (!signal.aborted) {
    const more = await db.entry((tx) => visibilityEvidence.reset(tx, resetBlock))
    const sites = await db.entry((tx) => visibilityEvidence.uncounted(tx, answerRule, block))
    let stored = 0
    const failures: unknown[] = []
    // A website that fails never holds up the others.
    for (const site of sites) {
      try {
        stored += await countSite(db, site)
      } catch (error) {
        failures.push(error)
      }
    }
    // The caller reports it, and the next tick tries again.
    if (failures.length) throw failures[0]
    // Nothing left, or everything was changed by others. The next tick looks again.
    if (!stored && !more) return
  }
}

async function countSite(db: Database, site: Site) {
  const rivals = site.rivals.map((rival) => ({ ...rival, brand: rival.brand ?? undefined }))
  const unreadable = ({ id, version }: Pick<Site['answers'][number], 'id' | 'version'>) => {
    logEvent('warn', 'visibility.answer_unreadable', { operationId: id })
    return { id, version, unreadable: true as const }
  }
  const counts = site.answers.map(({ id, version, body, brand, origin, cut }) => {
    const answer = Answer.safeParse(body)
    return answer.success && brand !== null
      ? {
          id,
          version,
          ...answerFindings(
            countableAnswer(answerPages(answer.data, origin), cut),
            { domain: site.domain, brand, spelling: site.own },
            rivals,
          ),
        }
      : unreadable({ id, version })
  })
  const record = (items: typeof counts) =>
    db.entry((tx) => visibilityEvidence.record(tx, site.workspaceId, answerRule, items))
  try {
    return await record(counts)
  } catch (error) {
    if (!refused(error)) throw error
  }
  // One answer cannot be stored as counted. Only that one is set aside.
  let stored = 0
  for (const count of counts) {
    try {
      stored += await record([count])
    } catch (error) {
      if (!refused(error)) throw error
      stored += await record([unreadable(count)])
    }
  }
  return stored
}
