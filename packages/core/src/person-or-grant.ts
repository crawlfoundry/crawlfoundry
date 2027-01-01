import { StorageError, type Principal } from '@crawlfoundry/database'
import { Fault } from './access.ts'

// A person, or a connection inside one call with its area and right. The database decides
// which areas are open (app.grant_opening). Keys of one website stay out.
export function personOrGrant(actor: Principal) {
  if (actor.kind === 'own_agent' || actor.kind === 'chat') throw new Fault('forbidden')
  if (actor.kind !== 'session' && !(actor.area && actor.right)) throw new Fault('forbidden')
}

// A part of an answer that belongs to another area. Without the right to it, or with the area
// switched off, only this part is missing.
const noRight = { missing: 'no_right', source: null } as const
export async function partOf<T>(
  actor: Principal | undefined,
  read: (actor: Principal) => Promise<T>,
): Promise<T | typeof noRight> {
  if (!actor) return noRight
  try {
    return await read(actor)
  } catch (error) {
    const known = error instanceof Fault || error instanceof StorageError
    // A run identifies itself with the capability and area together (app.own_agent).
    const closed =
      actor.kind === 'own_agent' || actor.kind === 'chat' ? ['forbidden', 'unauthorized'] : ['forbidden']
    if (!known || !closed.includes(error.code)) throw error
    return noRight
  }
}
