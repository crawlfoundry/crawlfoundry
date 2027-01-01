import type { Database, Tx } from '@crawlfoundry/database'
import { Fault } from '../fault.ts'
import type { PurchaseCall } from './source.ts'

// The services behind a source open their own transactions. While a purchase is
// accepted they join this one, so budget, order and assignment hold together or not at all.
export function joined(db: Database, tx: Tx, queue: Database['queue']): Database {
  const outside = () => {
    throw new Error('A purchase stays inside its transaction')
  }
  return {
    ...db,
    read: (actor, run) =>
      actor.kind === 'own_agent' || actor.kind === 'chat'
        ? Promise.reject(new Fault('forbidden'))
        : run(tx),
    write: (actor, run) =>
      actor.kind === 'own_agent' || actor.kind === 'chat'
        ? Promise.reject(new Fault('forbidden'))
        : run(tx, queue),
    entry: outside,
    process: outside,
  }
}
// Looks for a price as if the purchase was made and takes back everything written on the way,
// so a preview goes through the same steps as the purchase and leaves nothing behind.
export async function tried<T>(
  { db, actor, site }: PurchaseCall,
  look: (call: PurchaseCall) => Promise<T>,
): Promise<T> {
  const back = new Error('A preview keeps nothing')
  const found: T[] = []
  try {
    await db.write(actor, async (tx, queue) => {
      found.push(await look({ db: joined(db, tx, queue), actor, site }))
      throw back
    })
  } catch (error) {
    if (error !== back) throw error
  }
  return found.at(-1) as T
}
