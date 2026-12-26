import { measuredSections } from '@crawlfoundry/contracts/agent/page'
import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  ChromeSpeed,
  SpeedBatch,
  SpeedDevice,
  speedState,
  SpeedTarget,
  type SpeedFetched,
  type SpeedOutcome,
  type SpeedPageFilter,
  type SpeedReading,
} from '@crawlfoundry/contracts/chrome-speed'
import { chromeSpeed as stored, type Database, type Principal } from '@crawlfoundry/database'
import { Fault, workspaceCommand, workspaceQuery } from './access.ts'
import { ProviderError } from './fault.ts'
import { bareHost, originsOf, ownAddress } from './own-address.ts'
import { chromeHistory } from './providers/chrome-ux.ts'
import { transportFor, type Transport } from './providers/provider-http.ts'
import { pathKey } from './search-reader.ts'
import { chosenPages, knownPages, nextPages } from './speed-pages.ts'

type Asked = Omit<SpeedReading, 'checkedAt'>
const devices = SpeedDevice.options
// Without an answer the connection itself failed, which includes the name service.
const issueOf = (error: unknown) => (error instanceof ProviderError ? error.issue : 'unavailable')
// With and without www for the first question, then one for each kind of device.
const requestsPerAddress = devices.length + 1
const atOnce = 4
const outcomes = {
  open: 'read',
  fresh: 'fresh',
  busy: 'waiting',
  limit_reached: 'full',
} as const satisfies Record<string, SpeedOutcome>

// Asks for one address. Chrome counts www and the bare name apart, so the first answer
// decides which of the two stands for the website.
async function ask(
  send: Transport,
  key: string,
  origins: string[],
  path: string | null,
): Promise<Asked[]> {
  const target = (origin: string) => (path === null ? { origin } : { url: origin + path })
  async function read(origin: string, device: SpeedDevice): Promise<Asked | null> {
    const found = await chromeHistory(send, key, target(origin), device)
    return found && { device, origin, reason: found.empty ? 'empty' : null, weeks: found.weeks }
  }
  const nothing = (device: SpeedDevice, origin: string | null = null): Asked => ({
    ...{ device, origin, reason: 'empty', weeks: [] },
  })
  for (const origin of origins) {
    const all = await read(origin, 'all')
    if (!all) continue
    const others = devices.slice(1).map(async (device) => {
      try {
        return (await read(origin, device)) ?? nothing(device, origin)
      } catch (error) {
        return { ...nothing(device, origin), reason: issueOf(error) }
      }
    })
    return [all, ...(await Promise.all(others))]
  }
  // Too few visits altogether means too few for every kind of device.
  return devices.map((device) => nothing(device))
}

// Every kind of device gets an answer or the reason why there is none. origin: known from before.
async function answers(
  send: Transport,
  key: string,
  { host, path, origin }: { host: string; path: string | null; origin: string | null },
) {
  const [first, twin] = originsOf(host)
  return ask(send, key, origin === twin ? [twin, first] : [first, twin], path).catch(
    (error: unknown) => {
      const reason = issueOf(error)
      return devices.map((device): Asked => ({ device, origin: null, reason, weeks: [] }))
    },
  )
}

export type SpeedService = ReturnType<typeof chromeSpeedService>
// Loading times of real Chrome users for a website, its pages and its competitors.
export function chromeSpeedService(
  db: Database,
  options: { key: () => string | undefined; send?: Transport | undefined },
) {
  const network = (authorize: () => Promise<boolean>) => transportFor(authorize)(options.send)
  const place = (domain: string, { competitor, page }: SpeedTarget) => {
    const other = competitor === undefined ? undefined : bareHost(competitor)
    const host = other === undefined || other === bareHost(domain) ? domain : other
    return { host, path: page === undefined ? null : ownAddress(host, page, 'page').path }
  }
  function load(
    actor: Principal,
    site: WorkspaceId,
    choose: (domain: string) => { host: string | null; path: string | null },
    weeks: number,
  ) {
    return workspaceQuery(db, actor, site, ChromeSpeed, async (tx, s) => {
      const found = await stored.read(tx, s, choose(s.domain), weeks)
      // Neither the website nor one of its competitors.
      if (!found) return undefined
      return { workspaceId: site, ready: options.key() !== undefined, ...found }
    })
  }
  async function read(actor: Principal, site: WorkspaceId, raw: SpeedTarget, weeks = 53) {
    const target = SpeedTarget.parse(raw)
    const { hosts, ready, mayRun } = await load(actor, site, (domain) => place(domain, target), weeks)
    const [host] = hosts
    if (!host) throw new Fault('not_found')
    return { ready, mayRun, host }
  }
  // The newest weeks of the website and of every confirmed competitor.
  const compare = (actor: Principal, site: WorkspaceId, weeks = 1) =>
    load(actor, site, () => ({ host: null, path: null }), weeks)
  // reader may read the clicks from Google. Without it the pages come without them.
  async function pages(
    actor: Principal,
    site: WorkspaceId,
    filter: SpeedPageFilter,
    { limit, offset }: { limit: number; offset: number },
    reader: Principal | undefined = actor,
  ) {
    const ready = options.key() !== undefined
    const found = await knownPages(db, actor, site, filter.device ?? 'phone', { ready, reader })
    const { rows, counts } = chosenPages(found.pages, filter)
    return {
      ...{ ready, mayRun: found.mayRun, total: rows.length, counts },
      ...{ items: rows.slice(offset, offset + limit), clicks: found.clicks, audit: found.audit },
    }
  }

  // Without a key only the right is checked, and the answer says what is missing.
  async function fetchOne(actor: Principal, site: WorkspaceId, target: SpeedTarget) {
    const key = options.key()
    const opened = await workspaceCommand(db, actor, site, async (tx, s) => {
      const at = place(s.domain, target)
      const access = await stored.open(tx, s, at, key ? requestsPerAddress : 0)
      return access && { ...at, access }
    })
    if (!opened) throw new Fault('not_found')
    const { access, ...at } = opened
    if (key && access.status === 'open') {
      // Asked again before every request, because access may end meanwhile.
      const send = network(() =>
        workspaceQuery(db, actor, site, z.boolean(), () => Promise.resolve(true)).catch(() => false),
      )
      const readings = await answers(send, key, { ...at, origin: access.origin })
      await workspaceCommand(db, actor, site, (tx, s) => stored.store(tx, s, at, readings))
    }
    return access.status
  }
  async function refresh(actor: Principal, site: WorkspaceId, raw: SpeedTarget) {
    const target = SpeedTarget.parse(raw)
    const status = await fetchOne(actor, site, target)
    if (status === 'busy') throw new Fault('rate_limited', { retryAfter: 60 })
    if (status === 'limit_reached') throw new Fault('limit_reached')
    return read(actor, site, target)
  }
  // Several addresses, a few at a time. What finds no room in this minute is named and waits for
  // the next click. reader may read the clicks that decide which pages come next, rivals says
  // whether competitors may be named.
  async function refreshAll(
    actor: Principal,
    site: WorkspaceId,
    raw: SpeedBatch,
    { reader = actor, rivals = true }: { reader?: Principal | undefined; rivals?: boolean } = {},
  ): Promise<Omit<SpeedFetched, 'workspaceId'>> {
    const batch = SpeedBatch.parse(raw)
    const { hosts, mayRun, ready } = await compare(actor, site)
    if (!mayRun) throw new Fault('forbidden')
    const domain = hosts.find(({ own }) => own)?.host
    if (!domain) throw new Fault('not_found')
    // Every address is checked before the first request, and none is asked for twice.
    const named = (pages: string[]) => {
      const paths = pages.map((page) => ownAddress(domain, page, 'pages').path)
      return paths.filter((path, i) => paths.findIndex((one) => pathKey(one) === pathKey(path)) === i)
    }
    const wanted =
      'pages' in batch
        ? named(batch.pages)
        : batch.all === 'unread'
          ? nextPages((await knownPages(db, actor, site, 'all', { ready, reader })).pages)
          : null
    const targets: SpeedTarget[] = wanted
      ? wanted.map((page) => ({ page }))
      : hosts
          .filter(({ own }) => own || rivals)
          .map(({ host, own }) => (own ? {} : { competitor: host }))
    const items: SpeedFetched['items'] = []
    const queue = targets.map((target, i) => ({ target, i }))
    async function worker() {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const { target, i } = next
        const status = ready ? await fetchOne(actor, site, target) : 'fresh'
        const { host } = await read(actor, site, target, 1)
        const state = speedState(
          ready,
          host.readings.find(({ device }) => device === 'all'),
        )
        items[i] = { host: host.host, path: target.page ?? null, outcome: outcomes[status], state }
      }
    }
    await Promise.all(Array.from({ length: atOnce }, worker))
    return { ready, items }
  }
  // One step of the weekly fetch: one website or competitor, never a single page. False when
  // nothing is due.
  async function work(signal: AbortSignal) {
    const key = options.key()
    if (signal.aborted || !key) return false
    const turn = await stored.take(db, requestsPerAddress)
    if (!turn) return false
    const send = network(async () => !signal.aborted && (await stored.active(db, turn)))
    const readings = await answers(send, key, { ...turn, path: null })
    // A stopped process stores nothing. Its lease ends by itself and the host stays due.
    if (signal.aborted) return false
    await stored.finish(db, turn, readings)
    return true
  }
  return { ready: () => options.key() !== undefined, read, compare, pages, refresh, refreshAll, work }
}

// One page as a part of everything known about it. Reads what is stored.
export const chromeOfPage = (db: Database, actor: Principal, site: WorkspaceId, path: string) =>
  workspaceQuery(db, actor, site, measuredSections.chrome_speed, async (tx, s) => {
    const found = await stored.read(tx, s, { host: s.domain, path }, 1)
    const reading = found?.hosts[0]?.readings.find(({ device }) => device === 'all')
    const [week] = reading?.weeks ?? []
    if (!week)
      return { missing: reading ? ('not_delivered' as const) : ('not_measured' as const), source: null }
    const { lcp, inp, cls } = week.metrics
    return {
      ...{ from: week.from, to: week.to },
      ...{ lcp: lcp?.[0] ?? null, inp: inp?.[0] ?? null, cls: cls?.[0] ?? null },
    }
  })
