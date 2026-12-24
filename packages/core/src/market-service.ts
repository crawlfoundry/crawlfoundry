import { installation, type Database, type Tx } from '@crawlfoundry/database'
import { Fault } from './fault.ts'

// Refuse before a price is shown. An order nobody picks up would only hold budget.
export async function requireMarketService(db: Database, tx: Tx) {
  if (db.marketService && !(await installation.marketRunning(tx))) throw new Fault('service_stopped')
}
export async function marketServiceState(db: Database, tx: Tx) {
  if (!db.marketService) return undefined
  if (await installation.marketRunning(tx)) return 'ready' as const
  return db.marketService === 'missing' ? ('missing' as const) : ('stopped' as const)
}
