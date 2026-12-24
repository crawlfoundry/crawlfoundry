import type { OrganizationId } from '@crawlfoundry/contracts/access'
import {
  SpendingAsk,
  SpendingDecision,
  type AccessDecisionResult,
  type AccessReceipt,
  type MySpending,
  type SpendingRequestList,
} from '@crawlfoundry/contracts/access-requests'
import { spending as records, type Database, type Principal, type Tx } from '@crawlfoundry/database'
import { session, settle } from './access-requests.ts'

// The database refuses every purchase above a limit. This only names the
// reason, so the person learns that their own allowance is the obstacle.
export async function limitCode(tx: Tx, neededCents: number) {
  if (neededCents <= 0) return 'limit_reached' as const
  const rest = await records.remaining(tx)
  return rest !== null && rest < neededCents ? ('spending_limit' as const) : ('limit_reached' as const)
}

export function spendingService(db: Database) {
  return {
    async mine(actor: Principal, team: OrganizationId): Promise<MySpending> {
      const { actor: who, expected } = session(actor)
      return db.read(who, (tx) => records.mine(tx, team, expected))
    },
    async ask(actor: Principal, team: OrganizationId, body: SpendingAsk): Promise<AccessReceipt> {
      const { actor: who, expected } = session(actor)
      const input = SpendingAsk.parse(body)
      return settle(await db.write(who, (tx) => records.ask(tx, team, expected, input)))
    },
    // Open requests the caller may answer. Everyone else gets an empty list.
    async requests(actor: Principal, team: OrganizationId): Promise<SpendingRequestList> {
      const { actor: who, expected } = session(actor)
      return db.read(who, (tx) => records.requests(tx, team, expected))
    },
    async decide(
      actor: Principal,
      team: OrganizationId,
      request: string,
      body: SpendingDecision,
    ): Promise<AccessDecisionResult> {
      const { actor: who, expected } = session(actor)
      const input = SpendingDecision.parse(body)
      return settle(await db.write(who, (tx) => records.decide(tx, team, expected, request, input)))
    },
  }
}
