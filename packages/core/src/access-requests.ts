import type { OrganizationId } from '@crawlfoundry/contracts/access'
import {
  AccessAsk,
  AccessDecision,
  AccessNoticeRead,
  AccessRequestInput,
  type AccessContact,
  type AccessDecisionResult,
  type AccessNotices,
  type AccessReceipt,
  type AccessRequestList,
} from '@crawlfoundry/contracts/access-requests'
import { accessRequests as records, type Database, type Principal } from '@crawlfoundry/database'
import { Fault } from './fault.ts'

// Access requests from a locked view. PostgreSQL decides who
// may ask, who answers and what an approval may grant. This layer only binds
// the browser session and the organization stamp and translates refusals.
type Refusal = { error: 'forbidden' | 'not_found' | 'conflict' | 'rate_limited' | 'limit_reached' }

export function session(actor: Principal, scoped = true) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  if (scoped && !actor.expectedAccess) throw new Fault('forbidden')
  return { actor, expected: actor.expectedAccess ?? '' }
}
export function settle<T extends object>(value: T | Refusal): Exclude<T, Refusal> {
  if (!('error' in value)) return value as Exclude<T, Refusal>
  // A request repeated too fast may be sent again after a minute.
  if (value.error === 'rate_limited') throw new Fault('rate_limited', { retryAfter: 60 })
  throw new Fault(value.error)
}

export function accessRequestService(db: Database) {
  return {
    // The person who answers a request for this target and level, and the
    // caller's own open request for it.
    async contact(actor: Principal, team: OrganizationId, ask: AccessAsk): Promise<AccessContact> {
      const { actor: who, expected } = session(actor)
      const input = AccessAsk.parse(ask)
      return settle(await db.read(who, (tx) => records.contact(tx, team, expected, input)))
    },
    async ask(
      actor: Principal,
      team: OrganizationId,
      request: AccessRequestInput,
    ): Promise<AccessReceipt> {
      const { actor: who, expected } = session(actor)
      const input = AccessRequestInput.parse(request)
      return settle(await db.write(who, (tx) => records.ask(tx, team, expected, input)))
    },
    // Open requests the caller may decide. Everyone else gets an empty list.
    async list(actor: Principal, team: OrganizationId): Promise<AccessRequestList> {
      const { actor: who, expected } = session(actor)
      return db.read(who, (tx) => records.list(tx, team, expected))
    },
    async decide(
      actor: Principal,
      team: OrganizationId,
      request: string,
      decision: AccessDecision,
    ): Promise<AccessDecisionResult> {
      const { actor: who, expected } = session(actor)
      const input = AccessDecision.parse(decision)
      // An approval only ever grants member access. Admin rights stay a team change.
      if (input.decision === 'approve' && input.permission.role !== 'member')
        throw new Fault('forbidden')
      const result: AccessDecisionResult = settle(
        await db.write(who, (tx) => records.decide(tx, team, expected, request, input)),
      )
      if (result.organizationId !== team || result.requestId !== request)
        throw new Fault('internal_error')
      return result
    },
    // The caller's notices across all organizations: requests to answer and
    // answers to their own requests.
    async notices(actor: Principal): Promise<AccessNotices> {
      const { actor: who } = session(actor, false)
      return db.read(who, (tx) => records.notices(tx))
    },
    async markRead(actor: Principal, ids: string[]): Promise<{ marked: number }> {
      const { actor: who } = session(actor, false)
      const input = AccessNoticeRead.parse({ ids })
      return { marked: await db.write(who, (tx) => records.markRead(tx, input.ids)) }
    },
  }
}
export type AccessRequestService = ReturnType<typeof accessRequestService>
