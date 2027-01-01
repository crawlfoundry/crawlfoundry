import { z } from 'zod'
import type { AgentArea } from '@crawlfoundry/contracts/agent/common'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { RuleLocale } from '@crawlfoundry/contracts/audit-export'
import { Market } from '@crawlfoundry/contracts/keywords'
import {
  marketAccess,
  StorageError,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { workspaceQuery } from './access.ts'
import { Fault } from './fault.ts'
import { moduleQuery } from './modules.ts'

// Reads another area on behalf of the same program, with its right there. Without that right
// the answer says so and the rest of it stands.
export async function across<T>(
  actor: Principal,
  area: AgentArea,
  load: (actor: Principal) => Promise<T>,
): Promise<T | 'no_right'> {
  try {
    return await load(actor.kind === 'session' ? actor : { ...actor, area, right: 'read' })
  } catch (error) {
    const refused = error instanceof Fault || error instanceof StorageError
    if (refused && error.code === 'forbidden') return 'no_right'
    // A run identifies itself with the capability and area together.
    if (
      refused &&
      (actor.kind === 'own_agent' || actor.kind === 'chat') &&
      area !== actor.area &&
      error.code === 'unauthorized'
    )
      return 'no_right'
    throw error
  }
}

const Withheld = z.array(z.strictObject({ domain: z.string(), module: z.string() }))
// Bought parts of these domains that exist and may not leave for this program. Empty for people.
export const withheldMarket = (
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  group: 'keywords' | 'backlinks',
  domains: readonly string[] | null,
) => moduleQuery(group, db, actor, id, Withheld, (tx, s) => marketAccess.withheld(tx, s, domains))
// The country and language of the website, for a purchase that names no other one.
export const siteMarket = (db: Database, actor: Principal, id: WorkspaceId) =>
  workspaceQuery(db, actor, id, Market, async (tx, s) => ({
    ...(await marketAccess.siteMarket(tx, s)),
    ...({ device: 'desktop', engine: 'google', location: null } as const),
  }))
// The language for titles the service writes into the tasks of a website.
export const localeOf = async (tx: Tx, s: Scope): Promise<RuleLocale> =>
  (await marketAccess.siteMarket(tx, s)).language === 'de' ? 'de' : 'en'
export const siteLocale = (db: Database, actor: Principal, id: WorkspaceId) =>
  workspaceQuery(db, actor, id, RuleLocale, localeOf)
