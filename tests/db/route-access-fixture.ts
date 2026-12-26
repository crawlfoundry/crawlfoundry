import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { digest, Fault } from '@crawlfoundry/core'
import { listScopes, organizations, type Database, type Principal } from '@crawlfoundry/database'
import type { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import type { Sessions } from '@crawlfoundry/server/auth'
import type { TestSystem } from '../setup.ts'

export type Session = Extract<Principal, { kind: 'session' }>

// Everyone who can stand in front of a route. Members are bound to website a of the
// organization, managerAll and the billing-only member to the organization itself.
export const people = [
  'owner',
  'admin',
  'managerAll',
  'manager',
  'editor',
  'reader',
  'client',
  'billing',
  'foreign',
  'operator',
  'guest',
] as const
export type Person = (typeof people)[number]

const memberships = {
  admin: { role: 'admin', scope: 'all', level: 'manage', billing: true },
  managerAll: { role: 'member', scope: 'all', level: 'manage', billing: false },
  manager: { role: 'member', scope: 'site', level: 'manage', billing: false },
  editor: { role: 'member', scope: 'site', level: 'edit', billing: false },
  reader: { role: 'member', scope: 'site', level: 'read', billing: false },
  client: { role: 'member', scope: 'site', level: 'customer', billing: false },
  billing: { role: 'member', scope: 'none', level: 'read', billing: true },
  // Runs the installation and belongs to no organization.
  operator: undefined,
} as const

export async function signIn(
  t: Pick<TestSystem, 'admin' | 'fixture'>,
): Promise<Record<Exclude<Person, 'guest'>, Session>> {
  const { org, a, owner, other } = t.fixture
  const added = {} as Record<keyof typeof memberships, Session>
  for (const [name, card] of Object.entries(memberships) as [
    keyof typeof memberships,
    (typeof memberships)[keyof typeof memberships],
  ][]) {
    const person: Session = { kind: 'session', subject: randomUUID(), sessionId: randomUUID(), name }
    await t.admin.query(
      `INSERT INTO auth."user"(id,name,email,"emailVerified","createdAt","updatedAt")
      VALUES($1,$2,$3,true,now(),now())`,
      [person.subject, name, name.toLowerCase() + '@access.example'],
    )
    await t.admin.query(
      `INSERT INTO auth.session(id,token,"userId","expiresAt","createdAt","updatedAt")
      VALUES($1,$2,$3,now()+interval '2 hours',now(),now())`,
      [person.sessionId, randomUUID(), person.subject],
    )
    if (card) {
      await t.admin.query(
        `INSERT INTO app.membership(user_id,organization_id,role,scope,level,billing)
        VALUES($1,$2,$3,$4,$5,$6)`,
        [person.subject, org, card.role, card.scope, card.level, card.billing],
      )
      if (card.scope === 'site')
        await t.admin.query(
          'INSERT INTO app.assignment(user_id,organization_id,target) VALUES($1,$2,$3)',
          [person.subject, org, a],
        )
    }
    added[name] = person
  }
  // Nobody is refused only because an allowance is used up.
  await t.admin.query(`UPDATE billing.budget SET maximum=1000000 WHERE kind='member'`)
  // Only someone with a login creates an organization.
  await t.admin.query(
    `INSERT INTO auth.account(id,"userId","accountId","providerId",password,"createdAt","updatedAt")
    SELECT gen_random_uuid(),u.id,u.id,'credential','unused',now(),now() FROM auth."user" u
    WHERE NOT EXISTS(SELECT FROM auth.account a WHERE a."userId"=u.id AND a."providerId"='credential')`,
  )
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [added.operator.subject])
  return { ...added, owner, foreign: other }
}

// The cookie names the session. An unknown one is not signed in.
export function cookies(sessions: Record<Exclude<Person, 'guest'>, Session>): Sessions {
  const known = new Map(Object.values(sessions).map((s) => ['probe=' + s.sessionId, s]))
  return {
    login: () => Promise.resolve([]),
    logout: () => Promise.resolve([]),
    renewed: () => [],
    close: () => Promise.resolve(),
    actor: (headers) => {
      const found = known.get(headers.get('cookie') ?? '')
      return found ? Promise.resolve(found) : Promise.reject(new Fault('unauthorized'))
    },
  }
}

class Undo extends Error {
  readonly value: unknown
  constructor(value: unknown) {
    super('undone')
    this.value = value
  }
}

// While `keep` is off, every write runs to its end, checks its deferred constraints and
// is then rolled back. So each person meets the same rows and no order matters.
export function undoing(db: Database) {
  const state = { keep: true }
  const wrapped: Database = {
    ...db,
    async write(actor, run) {
      if (state.keep) return db.write(actor, run)
      try {
        return await db.write(actor, async (tx, queue) => {
          const value = await run(tx, queue)
          await tx.execute(sql`SET CONSTRAINTS ALL IMMEDIATE`)
          throw new Undo(value)
        })
      } catch (error) {
        if (error instanceof Undo) return error.value as never
        throw error
      }
    },
    async entry(run) {
      if (state.keep) return db.entry(run)
      try {
        return await db.entry(async (tx) => {
          throw new Undo(await run(tx))
        })
      } catch (error) {
        if (error instanceof Undo) return error.value as never
        throw error
      }
    },
  }
  return { db: wrapped, state }
}

// The view stamps a page would send. People without access send the ones of the owner,
// so the refusal never comes from a missing or malformed header.
export async function stamps(db: Database, who: Session, site: WorkspaceId, org: OrganizationId) {
  return db.read(who, async (tx) => {
    const [scope] = await listScopes(tx, site)
    const info = await organizations.info(tx, org).catch(() => undefined)
    return { site: scope?.stamp, org: info?.accessRevision }
  })
}

export const sessionHeader = (who: Session) => digest(who.sessionId)
