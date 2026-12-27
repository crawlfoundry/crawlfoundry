import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { WatchedPrompts } from '@crawlfoundry/contracts/agent/ai-visibility'
import type { Payer } from '@crawlfoundry/contracts/agent/rankings'
import { promptLimit, questionsWithin, visibilityRunCents } from '@crawlfoundry/contracts/visibility'
import {
  visibilityBrand,
  visibilityQuestions,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './fault.ts'
import { moduleCommand } from './modules.ts'
import { guarded, inside } from './ranking-watch.ts'

// A running paid schedule asks at every run what is watched then, just as rankings do. SQL asks a
// program for the right to buy before it changes that (data.guard_question). Here the new number of
// questions is held against the limit a person confirmed.

type Schedule = Awaited<ReturnType<typeof visibilityQuestions.schedules>>[number]
export const paidBy = (db: Pick<Database, 'serviceMode'>, payer: 'operator' | 'wallet'): Payer =>
  payer === 'operator' ? 'supplier' : db.serviceMode === 'connect-cloud' ? 'connect' : 'wallet'

// A run asks only as many questions as its limit covers, so it never costs more.
const costOf = ({ agreed, limitCents }: Schedule, questions: number) =>
  Math.min(visibilityRunCents(agreed.lines, questions).whole, limitCents ?? Infinity)

// Runs a change of the questions and tells what it means for the running schedules. change uses the
// services of the app inside this transaction, so all of it counts or nothing.
export function changeWatchedQuestions<T>(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  change: (inside: Database) => Promise<T>,
): Promise<{ result: T; watching: WatchedPrompts }> {
  return moduleCommand('visibility', db, actor, site, async (tx, s, queue) => {
    const { result, schedules } = await withinSchedules(db, tx, s, () => change(inside(db, tx, queue)))
    const watched = await visibilityBrand.watched(tx, s)
    return { result, watching: { watched, limit: promptLimit, schedules } }
  })
}
// The same inside a transaction that already holds the module, as the purchase of new questions does.
export async function withinSchedules<T>(
  db: Pick<Database, 'serviceMode'>,
  tx: Tx,
  s: Scope,
  change: () => Promise<T>,
) {
  const before = new Map((await visibilityQuestions.schedules(tx, s)).map((row) => [row.id, row]))
  const result = await guarded(change())
  const schedules = (await visibilityQuestions.schedules(tx, s)).map((row) => {
    const { agreed, limitCents, name, questions } = row
    const old = before.get(row.id)?.questions ?? questions
    // The newest questions would silently be left out of every run.
    const fits = limitCents === null ? questions : questionsWithin(agreed.lines, limitCents)
    if (questions > old && questions > fits)
      throw new Fault('limit_reached', {
        watching: { by: 'schedule', schedule: name, room: Math.max(0, fits - old) },
      })
    return {
      ...{ name, questions, limitCents, payer: paidBy(db, agreed.payer) },
      perRunCents: { before: costOf(row, old), after: costOf(row, questions) },
    }
  })
  return { result, schedules }
}
