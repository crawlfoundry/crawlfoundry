import { z } from 'zod'
import type { PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import type { ImpactMeasurement } from '@crawlfoundry/contracts/agents'
import { worthReportingDays } from '@crawlfoundry/contracts/change-reports'
import {
  IndexPing,
  PingAddresses,
  pingLimit,
  UnreportedChange,
  type PingReport,
} from '@crawlfoundry/contracts/index-ping'
import {
  agents,
  impact,
  indexPing as stored,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import { Fault, workspaceCommand, workspaceQuery } from './access.ts'
import { moduleQuery } from './modules.ts'
import { originsOf, ownAddress } from './own-address.ts'
import { readKeyFile, reportAddresses } from './providers/index-now.ts'
import { transportFor, type Transport } from './providers/provider-http.ts'

type LiveChange = Pick<ImpactMeasurement, 'state' | 'liveAt' | 'pages'>
const worthReporting = worthReportingDays * 86400000
// Changes that are live since a moment, with their pages as paths of the website.
export function liveChanges<T extends LiveChange>(
  domain: string,
  known: (T | null | undefined)[],
  since: number,
) {
  return known.flatMap((change) => {
    if (!change || change.state === 'ended' || change.liveAt < since) return []
    const paths = change.pages.flatMap((page) => {
      try {
        return [ownAddress(domain, page, 'page').path]
      } catch {
        // An address that may not leave the installation.
        return []
      }
    })
    return paths.length ? [{ change, paths: [...new Set(paths)] }] : []
  })
}
// Changes from the Action Center that went live lately and that nobody reported since, all of them
// or those of one task. Whether they are reported is up to whoever has the right to do it.
export function unreportedChanges(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  task?: PackageId,
): Promise<UnreportedChange[]> {
  return moduleQuery('agents', db, actor, site, z.array(UnreportedChange), async (tx, s) => {
    const known = task ? [(await impact.task(tx, s, task))?.measurement] : await agents.impact(tx, s)
    const since = Date.now() - worthReporting
    const live = liveChanges(s.domain, known, since).map(({ change, paths }) => ({
      ...{ id: change.packageId, at: change.liveAt, paths },
    }))
    return live.length ? stored.unreported(tx, s, live) : []
  })
}

export type PingService = ReturnType<typeof indexPingService>
// Reports changed addresses of the own website to the search engines behind IndexNow.
export function indexPingService(db: Database, options: { send?: Transport | undefined } = {}) {
  // Asked again before every request, because access may end meanwhile.
  const network = (actor: Principal, site: WorkspaceId) =>
    transportFor(() =>
      workspaceQuery(
        db,
        actor,
        site,
        z.boolean(),
        async (tx, s) => (await stored.state(tx, s)).mayRun,
      ).catch(() => false),
    )(options.send)
  const read = (actor: Principal, site: WorkspaceId) =>
    workspaceQuery(db, actor, site, IndexPing, async (tx, s) => ({
      workspaceId: site,
      ...(await stored.state(tx, s)),
    }))
  const reported = (
    actor: Principal,
    site: WorkspaceId,
    {
      search,
      after,
      size,
    }: { search?: string | undefined; after: stored.PingPosition | null; size: number },
  ) =>
    workspaceQuery(db, actor, site, PingAddresses, (tx, s) =>
      stored.addresses(tx, s, search, after, size),
    )

  // Makes the key on the first call and looks for its file under both names of the website.
  async function check(actor: Principal, site: WorkspaceId) {
    const { key, domain } = await workspaceCommand(db, actor, site, async (tx, s) => ({
      key: await stored.key(tx, s),
      domain: s.domain,
    }))
    const send = network(actor, site)
    let host: string | null = null
    let reason: Exclude<Awaited<ReturnType<typeof readKeyFile>>, 'right'> | null = null
    for (const origin of originsOf(domain)) {
      const name = new URL(origin).hostname
      const found = await readKeyFile(send, name, key)
      if (found === 'right') {
        host = name
        break
      }
      // The first name that answers at all says what is wrong.
      if (reason === null || reason === 'unreachable') reason = found
    }
    const result = { key, host, reason: host === null ? reason : null }
    await workspaceCommand(db, actor, site, (tx, s) => stored.checked(tx, s, result))
    return read(actor, site)
  }

  async function submit(actor: Principal, site: WorkspaceId, raw: string[]): Promise<PingReport> {
    const addresses = z.array(z.string().max(2000)).min(1).max(pingLimit).parse(raw)
    const opened = await workspaceCommand(db, actor, site, (tx, s) => {
      const paths = addresses.map((address, i) => ownAddress(s.domain, address, `addresses.${i}`).path)
      return stored.open(tx, s, [...new Set(paths)])
    })
    if (opened.status === 'wait') throw new Fault('rate_limited', { retryAfter: opened.seconds })
    if (opened.status === 'limit_reached') throw new Fault('limit_reached')
    if (opened.status === 'unproven')
      return { state: 'unproven', reason: null, addresses: 0, skipped: 0 }
    const { skipped } = opened
    if (opened.status === 'known')
      return { state: 'already_reported', reason: null, addresses: 0, skipped }
    const reason = await reportAddresses(network(actor, site), opened)
    await workspaceCommand(db, actor, site, (tx, s) => stored.close(tx, s, opened.id, reason))
    return { state: reason ? 'failed' : 'accepted', reason, addresses: opened.paths.length, skipped }
  }
  return { read, reported, check, submit }
}
