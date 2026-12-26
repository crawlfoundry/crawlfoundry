import type { Payer } from '@crawlfoundry/contracts/agent/purchases'
import { agentPurchases as records, type Database, type Tx } from '@crawlfoundry/database'

// Who pays in this installation before a source has priced anything.
const examples = new WeakMap<Database, () => boolean>()
// The server says once per database whether it only has example data (apps/server/src/app.ts).
// Nobody writes an invoice for those, their prices come off the balance.
export function offerExamples(db: Database, only: () => boolean) {
  examples.set(db, only)
}
export const onlyExamples = (db: Database) => examples.get(db)?.() ?? false
export const usualPayer = (db: Database): Payer =>
  db.serviceMode === 'cloud' || onlyExamples(db) ? 'wallet' : 'supplier'
// app.current_payer() reads it in the same transaction.
export async function namePayer(db: Database, tx: Tx) {
  if (onlyExamples(db)) await records.exampleSupply(tx)
}
