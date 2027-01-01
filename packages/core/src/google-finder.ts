import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  GoogleChoices,
  GoogleChoicesRequest,
  GoogleFind,
  GoogleFound,
  propertyReach,
  type GoogleMatch,
  type GoogleProvider,
  type PropertyReach,
} from '@crawlfoundry/contracts/google'
import type { Candidates } from '@crawlfoundry/contracts/sources'
import { google, sources, StorageError, type Database, type Principal } from '@crawlfoundry/database'
import { Fault, workspaceCommand } from './access.ts'
import type { GoogleAccounts } from './google.ts'
import { moduleQuery } from './modules.ts'
import { personOrGrant } from './person-or-grant.ts'
import { batch } from './providers/periods.ts'
import { manage, problem, sourceFeature, type WebsiteSources } from './sources.ts'

const keep = 60_000
// Accounts read at the same time for one opened dialog. One Analytics account
// already reads the streams of five properties in parallel.
const parallel: Record<GoogleProvider, number> = { gsc: 4, ga4: 1 }
const order: Record<PropertyReach, number> = { domain: 0, https: 1, http: 2, part: 3 }
type Entry = { until: number; value: Promise<Candidates | null> }

// What fits without a look: the whole website, never a directory or one of several Analytics properties.
function suggested(matches: GoogleMatch[]) {
  const best = matches.find((match) => match.reach !== 'part')
  if (!best) return null
  return best.reach !== null || matches.every((match) => match.target === best.target) ? best : null
}

// Looks for the property of one website in every Google account this person may
// use. Connecting stays a separate, explicit step that reads Google again.
export function googleFinder(
  db: Database,
  accounts: Pick<GoogleAccounts, 'list'>,
  websites: Pick<WebsiteSources, 'list'>,
  now = Date.now,
) {
  // One entry per person or connection, website and account. Failures are never kept, so the
  // next opening asks again. An unfinished read is joined, never doubled.
  const recent = new Map<string, Entry>()
  function read(
    actor: Principal,
    site: WorkspaceId,
    provider: GoogleProvider,
    account: string,
    fresh: boolean,
  ) {
    for (const [key, entry] of recent) if (entry.until <= now()) recent.delete(key)
    if (actor.kind === 'own_agent' || actor.kind === 'chat') throw new Fault('forbidden')
    const who = actor.kind === 'session' ? actor.subject : actor.digest
    const key = JSON.stringify([who, site, provider, account])
    const known = recent.get(key)
    if (known && (!fresh || known.until === Infinity)) return known.value
    // An account that was removed or made private meanwhile drops out.
    const value = websites.list(actor, site, { provider, account }).catch((error: unknown) => {
      if (error instanceof Fault) return null
      throw error
    })
    const entry: Entry = { until: Infinity, value }
    recent.set(key, entry)
    const settle = (kept: boolean) => {
      if (kept) entry.until = now() + keep
      else if (recent.get(key) === entry) recent.delete(key)
    }
    value.then(
      (result) => settle(!!result?.ok),
      () => settle(false),
    )
    return value
  }
  async function find(actor: Principal, site: WorkspaceId, raw: GoogleFind): Promise<GoogleFound> {
    const { provider, fresh } = GoogleFind.parse(raw)
    personOrGrant(actor)
    const listed = await accounts.list(actor, site, provider)
    const results = listed.configured
      ? await batch(listed.accounts, parallel[provider], async ({ id }) => ({
          id,
          result: await read(actor, site, provider, id, fresh),
        }))
      : []
    // Google may answer slowly. Only name accounts this person may still use.
    const state = await accounts.list(actor, site, provider)
    const { domain, current } = await moduleQuery(
      sourceFeature(provider),
      db,
      actor,
      site,
      z.strictObject({ domain: z.string(), current: z.uuid().nullable() }),
      async (tx, s) => {
        const source = await sources.status(tx, s, sourceFeature(provider))
        const bound =
          source?.provider === provider ? await google.source(tx, s, provider, source.id) : null
        return { domain: s.domain, current: bound?.account ?? null }
      },
    )
    const own = new Map(state.accounts.map((account) => [account.id, account.own]))
    const found: { match: GoogleMatch; rank: number[] }[] = []
    const failures: GoogleFound['failures'] = []
    for (const [index, { id, result }] of results.entries()) {
      const mine = own.get(id)
      if (!result || mine === undefined) continue
      if (!result.ok) {
        failures.push({ account: id, issue: result.issue })
        continue
      }
      for (const item of result.items) {
        const reach = provider === 'gsc' ? propertyReach(item.id, domain) : null
        if (provider === 'gsc' && !reach) continue
        found.push({
          match: { account: id, target: item.id, name: item.name, reach },
          // The property first, the closest domain next, then the own and newest account.
          rank: [
            reach ? order[reach] : 0,
            reach === 'domain' ? -item.id.length : 0,
            mine ? 0 : 1,
            index,
          ],
        })
      }
    }
    found.sort((a, b) => {
      const place = a.rank.findIndex((value, i) => value !== b.rank[i])
      return place < 0 ? 0 : (a.rank[place] ?? 0) - (b.rank[place] ?? 0)
    })
    return GoogleFound.parse({
      ...state,
      current,
      matches: found.slice(0, 1000).map((row) => row.match),
      failures,
    })
  }
  async function choices(actor: Principal, site: WorkspaceId, input: GoogleChoicesRequest) {
    const { fresh } = GoogleChoicesRequest.parse(input)
    if (actor.kind !== 'session') throw new Fault('forbidden')
    const permission = () =>
      workspaceCommand(db, actor, site, async (tx, s) => {
        await manage(tx, s)
        const allowed = await google.allowed(tx, s)
        if (!allowed.length) throw new Fault('forbidden')
        return { allowed, stamp: s.stamp }
      })
    const before = await permission()
    async function readSource(provider: GoogleProvider): Promise<GoogleChoices['gsc']> {
      if (!before.allowed.includes(provider)) return { ok: false, issue: 'access' }
      try {
        const found = await find(actor, site, { provider, fresh })
        if (!found.configured) return { ok: false, issue: 'setup' }
        const failed = found.failures[0]
        if (failed && found.failures.length === found.accounts.length)
          return { ok: false, issue: failed.issue }
        return { ok: true, found, suggestion: suggested(found.matches) }
      } catch (error) {
        if (error instanceof Fault || error instanceof StorageError) throw error
        return { ok: false, issue: problem(error) }
      }
    }
    const [gsc, ga4] = await Promise.all([readSource('gsc'), readSource('ga4')])
    // The faster source may have lost access while the other one was reading. The stamp covers the domain.
    const after = await permission()
    if (after.stamp !== before.stamp || before.allowed.some((p) => !after.allowed.includes(p)))
      throw new Fault('forbidden')
    return GoogleChoices.parse({ gsc, ga4 })
  }
  return { find, choices }
}
export type GoogleFinder = ReturnType<typeof googleFinder>
