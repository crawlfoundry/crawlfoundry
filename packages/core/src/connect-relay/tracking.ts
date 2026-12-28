import { hkdfSync } from 'node:crypto'
import { z } from 'zod'
import { TrackingReply, type TrackingQuery } from '@crawlfoundry/contracts/connect-tracking'
import type { Interaction } from '@crawlfoundry/contracts/sources'
import { relayTracking as store, type connectLinks, type Database } from '@crawlfoundry/database'
import { ProviderError } from '../fault.ts'
import {
  asJson,
  providerHttp,
  ProviderResponse,
  result,
  type Transport,
} from '../providers/provider-http.ts'
import { lastDay } from '../providers/periods.ts'
import { umami } from '../providers/umami.ts'
import { proof } from '../sources.ts'
import type { RelayProfile } from './config.ts'
import { gate, limiter } from './gate.ts'

type Caller = connectLinks.Caller
type Measurement = Exclude<TrackingQuery, { mode: 'offer' | 'close' | 'pause' | 'changes' }>

const label = (id: string) => 'cf-' + z.uuid().parse(id)
const token = z.object({
  token: z.string().min(1),
  user: z.object({ username: z.literal('cftracking'), role: z.literal('user') }),
})

// Only this relay's separate, non-admin service account owns these sites.
// A 401 on DELETE is ambiguous in Umami. On a retry after a lost response,
// require a fresh authenticated empty result for the unique name as well.
async function erase(
  send: Transport,
  base: string,
  password: string,
  ids: string[],
  done: (id: string) => Promise<void>,
) {
  if (!ids.length) return
  const session = await result(
    send,
    { url: base + '/api/auth/login', ...asJson({ username: 'cftracking', password }) },
    token,
  )
  const headers = { authorization: 'Bearer ' + session.token }
  const remove = async (id: string) => {
    const name = label(id)
    try {
      await result(
        send,
        { url: base + '/api/websites/' + id, headers, method: 'DELETE' },
        z.object({ ok: z.literal(true) }),
      )
    } catch (error) {
      if (!(error instanceof ProviderResponse) || ![401, 403, 404].includes(error.status)) throw error
      await result(
        send,
        { url: base + '/api/websites?search=' + name + '&page=1&pageSize=1', headers },
        z.object({ count: z.literal(0), data: z.tuple([]) }),
      )
    }
    await done(id)
  }
  const results = await Promise.allSettled(ids.map(remove))
  if (results.some((item) => item.status === 'rejected')) throw new ProviderError('unavailable')
}

export function relayTracking(
  profile: NonNullable<RelayProfile['tracking']>,
  db: Database,
  links: Pick<connectLinks.RelayStore, 'seen'>,
  trackingSend?: Transport,
  clock = Date.now,
  sites = store,
) {
  const { publicOrigin: origin, location, origin: address, password } = profile
  if (address !== 'http://connect-umami:3000') throw new ProviderError('setup')
  const key = Buffer.from(
    hkdfSync(
      'sha256',
      profile.scriptKey,
      profile.epoch,
      // Changing the approved storage location also invalidates existing snippets.
      JSON.stringify(['cf/connect/tracker/v1', profile.id, origin, location]),
      32,
    ),
  )
  const tracking = { address, username: 'cftracking', password }
  const send = trackingSend ?? providerHttp(address, 8000, false)
  // report() provisions missing websites in a standalone installation. Here only
  // an explicit start with a pending database reservation may ever create one.
  const reader = () =>
    umami({ kind: 'server', ...tracking }, async (request) => {
      if (request.url === address + '/api/websites') throw new ProviderError('access')
      return send(request)
    })
  let reports = reader()
  const enter = gate(4, 2)
  const reads = limiter(60, 60_000)
  const fullReports = limiter(3, 60_000)
  const pending = new Map<string, Promise<TrackingReply | null>>()

  async function measure(caller: Caller, query: Measurement): Promise<TrackingReply | null> {
    const {
      source,
      mode,
      offer: { domain },
    } = query
    if (!reads.count(caller.link, clock())) return null
    const release = await enter(caller.link, 5000)
    if (!release) return null
    const client = reports
    try {
      // The database checks the current link, installation, key and epoch with
      // the binding. Never hold a transaction open while contacting Umami.
      const lookup = () => sites.lookup(db, caller, source, domain)
      if (mode === 'start') {
        const row = await sites.open(db, caller, source, domain)
        if (!row) return null
        const { websiteId } = row
        if (!row.active) {
          await umami({ kind: 'server', ...tracking }, send).ensure(
            websiteId,
            domain,
            true,
            true,
            label(websiteId),
          )
          if (!(await sites.activate(db, caller, source, domain, websiteId))) return null
        }
        if ((await lookup()) !== websiteId) return null
        return { mode, websiteId, proof: proof(key, websiteId, domain) }
      }
      const id = await lookup()
      if (!id) return null
      if (mode === 'check') return { mode, websiteId: id, proof: proof(key, id, domain) }
      const now = clock()
      if ('measuredAt' in query && query.measuredAt > now) return null
      let data
      switch (mode) {
        case 'report':
          if (!fullReports.count(id, now)) return null
          data = await client.report(id, domain, true, now)
          break
        case 'live':
          data = await client.current(id, domain, true, now, query.offset)
          break
        case 'period':
          if (query.through > lastDay(query.measuredAt)) return null
          data = await client.history(id, domain, true, query.through, query.measuredAt, query.span, now)
          break
        case 'vitals':
          data = await client.vitals(id, domain, true, query.measuredAt, query.page)
          break
      }
      if ((await lookup()) !== id) return null
      return TrackingReply.parse({ mode, data })
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error
      // A failed login must not strand the shared reader until the next restart.
      if (mode !== 'start' && client === reports) reports = reader()
      return null
    } finally {
      release()
    }
  }

  async function run(caller: Caller, query: TrackingQuery): Promise<TrackingReply | null> {
    const { mode } = query
    if (mode === 'offer') {
      const state = await links.seen(caller, false)
      return state === 'active' || state === 'paused' ? { mode, origin, location } : null
    }
    if (mode === 'close') return { mode, closed: await sites.close(db, caller, query.source) }
    if (mode === 'pause') {
      const { source, domain, version, paused } = query
      return { mode, applied: await sites.pause(db, caller, source, domain, version, paused) }
    }
    if (query.offer.origin !== origin || query.offer.location !== location) return null
    if (mode === 'changes') {
      const data = await sites.changes(db, caller, query.source, query.offer.domain, query.after)
      return data && TrackingReply.parse({ mode, data })
    }
    // Coalesce overlapping retries for the exact caller only. A finished
    // response is never reused across a revocation or a change of epoch.
    const token = JSON.stringify([caller, query])
    const active = pending.get(token)
    if (active) return active
    const task = measure(caller, query).finally(() => pending.delete(token))
    pending.set(token, task)
    return task
  }

  return {
    run,
    key,
    async sweep() {
      await erase(send, address, password, await sites.purgeDue(db), (id) => sites.purged(db, id))
    },
    // The operator's proxy must replace this header with the socket address.
    // Otherwise visitors with the same browser all look like the relay.
    options: { tracking, proxyVisitor: true, ...(trackingSend && { trackingSend }) },
    sources: {
      accepts: (id: string, host: string) => sites.accepts(db, id, host),
      collect: (id: string, host: string, path: string, rows: Interaction[]) =>
        sites.collect(db, id, host, path, rows),
    },
  }
}
