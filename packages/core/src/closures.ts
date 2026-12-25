import { randomUUID } from 'node:crypto'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import {
  AccountClosure,
  ClosureCommand,
  ClosureTarget,
  ReleaseClosure,
  type AccountClosureResult,
  type ClosurePreview,
  type ClosureResult,
  type Closures,
  type HeldClosures,
  type OwnClosures,
} from '@crawlfoundry/contracts/closure'
import { canAdminister, canWork } from '@crawlfoundry/contracts/organization'
import {
  account,
  closures as records,
  organizations,
  type Database,
  type Principal,
  type Tx,
} from '@crawlfoundry/database'
import { digest } from './access.ts'
import { Fault } from './fault.ts'
import { moveSecrets } from './organizations.ts'

type Verify = (input: { hash: string; password: string }) => Promise<boolean>

// Archive, trash and deletion. SQL decides every right and rule again, stops purchases
// and schedules in the same transaction and keeps the period of thirty days.
export function closureService(db: Database, key: Buffer, verifyPassword: Verify) {
  // The plaintext never reaches the database. SQL compares the hash with the current one.
  async function proof(actor: Principal, password: string) {
    const hash = await db.read(actor, account.credential)
    return (await verifyPassword({ hash, password })) ? hash : null
  }
  function person(actor: Principal) {
    if (actor.kind !== 'session') throw new Fault('forbidden')
    return actor
  }
  async function current(tx: Tx, actor: Principal, id: OrganizationId) {
    if (actor.kind !== 'session' || !actor.expectedAccess) throw new Fault('forbidden')
    const org = await organizations.info(tx, id)
    if (!org) throw new Fault('not_found')
    if (org.accessRevision !== actor.expectedAccess) throw new Fault('forbidden')
    return org
  }
  // A customer goes, its websites stay with the organization.
  async function keepSites(
    tx: Tx,
    actor: Principal,
    id: OrganizationId,
    revision: number,
    customer: string,
  ) {
    let org = await current(tx, actor, id)
    if (org.revision !== revision) throw new Fault('conflict')
    if (!canAdminister(org)) throw new Fault('forbidden')
    for (const { workspaceId, customerId } of (await organizations.view(tx, id)).sites) {
      if (customerId !== customer) continue
      const moved = await organizations.change(
        tx,
        org,
        { action: 'assign', workspaceId, customerId: null },
        null,
        (bundle, next) => moveSecrets(key, id, workspaceId, bundle, next),
        randomUUID(),
      )
      if ('error' in moved) throw new Fault(moved.error === 'closed' ? 'conflict' : moved.error)
      const next = await organizations.info(tx, id)
      if (!next) throw new Fault('conflict')
      org = next
    }
    return org
  }
  return {
    list: (actor: Principal, id: OrganizationId): Promise<Closures> =>
      db.read(person(actor), async (tx) => {
        if (!canWork(await current(tx, actor, id))) throw new Fault('forbidden')
        return { items: await records.list(tx, id) }
      }),
    preview: (actor: Principal, id: OrganizationId, target: ClosureTarget): Promise<ClosurePreview> =>
      db.read(person(actor), async (tx) => {
        await current(tx, actor, id)
        const found = await records.preview(tx, id, ClosureTarget.parse(target))
        // The same answer for a missing right and a target of somebody else.
        if (!found) throw new Fault('forbidden')
        return found
      }),
    async change(actor: Principal, id: OrganizationId, command: ClosureCommand): Promise<ClosureResult> {
      const session = person(actor)
      const stamp = session.expectedAccess
      if (!stamp) throw new Fault('forbidden')
      const { revision, change } = ClosureCommand.parse(command)
      const checked =
        'password' in change && change.password ? await proof(actor, change.password) : null
      // A refusal undoes the assignments made for it.
      const refused = new Error('closure refused')
      let issue: Extract<ClosureResult, { ok: false }>['issue'] | undefined
      try {
        return await db.write(actor, async (tx) => {
          let pin = { stamp, revision }
          if (change.kind === 'customer' && 'withSites' in change && change.withSites === false) {
            const org = await keepSites(tx, actor, id, revision, change.target)
            pin = { stamp: org.accessRevision, revision: org.revision }
          }
          const result = await records.change(tx, id, pin.stamp, pin.revision, change, checked)
          if (!('error' in result)) return { ok: true, ...result }
          const { error } = result
          if (error === 'conflict' || error === 'not_found' || error === 'limit_reached')
            throw new Fault(error)
          issue = error
          throw refused
        })
      } catch (error) {
        if (error === refused && issue) return { ok: false, issue }
        throw error
      }
    },
    async own(actor: Principal): Promise<OwnClosures> {
      const { sessionId, name } = person(actor)
      return { session: digest(sessionId), name, ...(await records.own(db, actor)) }
    },
    async account(actor: Principal, input: AccountClosure): Promise<AccountClosureResult> {
      person(actor)
      const command = AccountClosure.parse(input)
      const result =
        command.action === 'restore'
          ? await records.keepAccount(db, actor)
          : await (async () => {
              const checked = await proof(actor, command.password)
              return db.write(actor, (tx) => records.closeAccount(tx, command, checked))
            })()
      if (!('error' in result)) return { ok: true, dueAt: result.dueAt ?? null }
      const { error, organizations: owned } = result
      if (error === 'conflict') throw new Fault('conflict')
      return { ok: false, issue: error, ...(owned && { organizations: owned as OrganizationId[] }) }
    },
    async held(actor: Principal): Promise<HeldClosures> {
      const items = await db.read(person(actor), records.held)
      if (!items) throw new Fault('forbidden')
      return { items }
    },
    async release(actor: Principal, input: ReleaseClosure): Promise<HeldClosures> {
      const command = ReleaseClosure.parse(input)
      return db.write(person(actor), async (tx) => {
        const result = await records.release(tx, command)
        if (result !== 'done') throw new Fault(result)
        const items = await records.held(tx)
        if (!items) throw new Fault('forbidden')
        return { items }
      })
    },
  }
}
