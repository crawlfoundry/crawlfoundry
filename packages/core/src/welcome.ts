import type { z } from 'zod'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import type { WelcomeDecision, WelcomeSetting } from '@crawlfoundry/contracts/signup'
import {
  organizations,
  welcome as records,
  type Database,
  type Principal,
  type Tx,
} from '@crawlfoundry/database'
import { renderingEnabled } from './audit.ts'
import { Fault } from './fault.ts'
import { addressKey } from './signup.ts'

export const welcomeOffer = (db: Database) => db.entry((tx) => records.offer(tx))

// key must survive a restore. It comes from the signing secret without the epoch.
// risky says whether the address belongs to a throwaway mail service.
export function welcomeService(db: Database, key: Buffer, risky: (email: string) => boolean) {
  const session = (actor: Principal) => {
    if (actor.kind !== 'session') throw new Fault('forbidden')
    return actor
  }
  async function overview(tx: Tx) {
    const value = await records.overview(tx)
    if (!value) throw new Fault('forbidden')
    return value
  }
  async function state(actor: Principal, team: OrganizationId) {
    const value = await db.read(session(actor), (tx) => records.state(tx, team, renderingEnabled()))
    if (!value) throw new Fault('not_found')
    return value
  }
  return {
    state,
    // After the first sign-in and again once the operator released the account.
    async start(actor: Principal, team: OrganizationId) {
      const person = session(actor)
      const info = await db.read(person, (tx) => organizations.info(tx, team))
      if (!info) throw new Fault('not_found')
      await db.write({ ...person, expectedAccess: info.accessRevision }, async (tx) => {
        const email = await records.address(tx)
        if (!email) throw new Fault('forbidden')
        await records.start(tx, team, addressKey(key, email), risky(email))
      })
      return state(person, team)
    },
    overview: (actor: Principal) => db.read(session(actor), overview),
    configure: (actor: Principal, setting: z.infer<typeof WelcomeSetting>) =>
      db.write(session(actor), async (tx) => {
        const result = await records.configure(tx, setting)
        if (result !== 'done') throw new Fault(result)
        return overview(tx)
      }),
    decide: (actor: Principal, person: string, { allowed, reason }: z.infer<typeof WelcomeDecision>) =>
      db.write(session(actor), async (tx) => {
        const result = await records.decide(tx, person, allowed, reason)
        if (result !== 'done') throw new Fault(result)
        return overview(tx)
      }),
  }
}
