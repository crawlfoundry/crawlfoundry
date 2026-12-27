import type { Language } from '@crawlfoundry/contracts/session'
import { randomBytes } from 'node:crypto'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import {
  OperatorCredit,
  OperatorInvite,
  OperatorOrganizationSearch,
  OperatorUserCommand,
  OperatorUserSearch,
  PasswordReset,
  type OperatorCredited,
  type OperatorInvited,
  type OperatorOrganizations,
  type OperatorUser,
  type OperatorUserResult,
  type OperatorUsers,
} from '@crawlfoundry/contracts/operator-users'
import { operatorUsers as records, type Database, type Principal } from '@crawlfoundry/database'
import { digest } from './access.ts'
import { Fault } from './fault.ts'
import { enqueueMail } from './mail.ts'
import { link, personMail } from './person-mail.ts'

function session(actor: Principal) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return actor
}
function settle<T extends object>(value: T | records.Failure): Exclude<T, records.Failure> {
  if (!('error' in value)) return value as Exclude<T, records.Failure>
  if (value.error === 'rate_limited') throw new Fault('rate_limited', { retryAfter: 60 })
  throw new Fault(value.error)
}
function permitted<T>(value: T | null): T {
  if (value === null) throw new Fault('forbidden')
  return value
}
// The database checks the operator, the live session and every rule again and
// records who did what. This layer creates links and hands them to the mail
// queue in the same transaction. No answer ever contains one.
export function operatorUserService(db: Database, origin: string) {
  return {
    async users(actor: Principal, search: OperatorUserSearch): Promise<OperatorUsers> {
      const input = OperatorUserSearch.parse(search)
      return permitted(await db.read(session(actor), (tx) => records.users(tx, input)))
    },
    async user(actor: Principal, id: string): Promise<OperatorUser> {
      return db.read(session(actor), async (tx) => {
        const found = await records.user(tx, id)
        if (found) return found
        // Only the operator learns that an account does not exist.
        permitted(await records.organizations(tx, { page: 1 }))
        throw new Fault('not_found')
      })
    },
    async change(
      actor: Principal,
      id: string,
      command: OperatorUserCommand,
      language: Language = 'en',
    ): Promise<OperatorUserResult> {
      const { revision, change } = OperatorUserCommand.parse(command)
      return db.write(session(actor), async (tx, queue) => {
        if (change.action === 'delete') {
          settle(await records.remove(tx, id, revision, change.reason, change.email))
          return { user: null }
        }
        if (change.action === 'resetFactor') {
          settle(await records.clearFactor(tx, id, revision, change.reason))
          return { user: permitted(await records.user(tx, id)) }
        }
        const token = change.action === 'resetPassword' ? randomBytes(32).toString('base64url') : null
        const ticket = token && digest(token)
        const contact = settle(await records.change(tx, id, revision, change, ticket))
        if (token) {
          const queued = await enqueueMail(tx, queue, {
            key: 'password-reset:' + ticket,
            to: contact.email,
            ...(await personMail(tx, contact.email, 'reset', link(origin, '/reset', token), language)),
          })
          if (!queued) throw new Fault('mail_unavailable')
        }
        return { user: permitted(await records.user(tx, id)) }
      })
    },
    async invite(
      actor: Principal,
      body: OperatorInvite,
      language: Language = 'en',
    ): Promise<OperatorInvited> {
      const input = OperatorInvite.parse(body)
      const token = randomBytes(32).toString('base64url')
      const ticket = digest(token)
      return db.write(session(actor), async (tx, queue) => {
        const { expiresAt, organization } = settle(await records.invite(tx, input, ticket))
        const queued = await enqueueMail(tx, queue, {
          key: 'invitation:' + ticket,
          to: input.email,
          ...(await personMail(
            tx,
            input.email,
            'invite',
            link(origin, '/invite', token),
            language,
            organization,
          )),
        })
        if (!queued) throw new Fault('mail_unavailable')
        return { expiresAt }
      })
    },
    async organizations(
      actor: Principal,
      search: OperatorOrganizationSearch,
    ): Promise<OperatorOrganizations> {
      const input = OperatorOrganizationSearch.parse(search)
      return permitted(await db.read(session(actor), (tx) => records.organizations(tx, input)))
    },
    async credit(
      actor: Principal,
      team: OrganizationId,
      body: OperatorCredit,
    ): Promise<OperatorCredited> {
      const input = OperatorCredit.parse(body)
      return settle(await db.write(session(actor), (tx) => records.credit(tx, team, input)))
    },
    // Without a session. The link is checked before the expensive hash and again with it.
    async reset(body: PasswordReset, hash: (password: string) => Promise<string>) {
      const { token, password } = PasswordReset.parse(body)
      const ticket = digest(token)
      if (!(await records.resetOpen(db, ticket))) throw new Fault('not_found')
      const status = await records.resetPassword(db, ticket, await hash(password))
      if (status === 'gone') throw new Fault('not_found')
      if (status === 'busy') throw new Fault('unavailable')
      return { ok: true as const }
    },
  }
}
