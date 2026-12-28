// Only traffic from an explicitly bound source crosses the signed link. Its
// local source ID and the public ID in the snippet are deliberately different.
import type { TrackingQuery, TrackingReply } from '@crawlfoundry/contracts/connect-tracking'
import type { TrackingOffer } from '@crawlfoundry/contracts/sources'
import { connectedTracking as bindings, type Database } from '@crawlfoundry/database'
import type { SourceRead, SourceRuntime } from './sources.ts'
import { ProviderError } from './fault.ts'

export type TrackingPort = (
  link: string,
  query: TrackingQuery,
  signal?: AbortSignal,
) => Promise<TrackingReply | null>

export async function offer(
  send: TrackingPort,
  link: string,
  domain: string,
): Promise<TrackingOffer | null> {
  const reply = await send(link, { mode: 'offer' }, AbortSignal.timeout(3500)).catch(() => null)
  return reply?.mode === 'offer' ? { origin: reply.origin, location: reply.location, domain } : null
}

// The delete trigger records the close in the same transaction. An unavailable
// relay must not roll back removal, or allow another link to close the source.
export async function closeTracking(db: Database, send: TrackingPort, only?: string) {
  const closes = await bindings.outbox(db, only)
  await Promise.all(
    closes.map(async ({ link, source }) => {
      const reply = await send(link, { mode: 'close', source }, AbortSignal.timeout(4000)).catch(
        () => null,
      )
      if (reply?.mode === 'close' && reply.closed) await bindings.closed(db, link, source)
      else await bindings.retry(db, link, source)
    }),
  )
}

// Claim a bounded batch before contacting Connect. A failed or interrupted
// delivery becomes due again. Only the exact version may unblock a read.
export async function pauseTracking(db: Database, send: TrackingPort) {
  const pending = await bindings.pauses(db)
  await Promise.all(
    pending.map(async ({ link, ...choice }) => {
      const reply = await send(link, { mode: 'pause', ...choice }, AbortSignal.timeout(4000)).catch(
        () => null,
      )
      if (reply?.mode === 'pause' && reply.applied)
        await bindings.applied(db, link, choice.source, choice.version)
    }),
  )
  return pending.length
}

export async function resumeTracking(db: Database, send: TrackingPort) {
  const due = await bindings.resume(db)
  if (!due) return
  const site = await counter(db, { identity: due, connected: due.source })
  await site.sync(send)
}

type Guard = () => Promise<boolean>
const remote = (input: SourceRead) => input.login.provider === 'tracking' && input.target === 'connect'

type Counter = { identity: { site: string; domain: string }; connected?: string }
async function counter(db: Database, input: Counter, guard?: Guard) {
  const {
    identity: { site, domain },
    connected: source,
  } = input
  if (!source) throw new ProviderError('mismatch')
  const binding = await bindings.route(db, source, site, domain)
  if (!binding) throw new ProviderError('access')
  const { offer, link, script, after: cursor } = binding
  const scope = { source, offer }
  const authorize = async () => {
    if (guard && !(await guard())) throw new ProviderError('access')
  }
  async function ask(send: TrackingPort, query: TrackingQuery) {
    await authorize()
    const result = await send(link, query, AbortSignal.timeout(65000))
    if (!result || result.mode !== query.mode) throw new ProviderError('unavailable')
    await authorize()
    return result
  }
  async function matches(send: TrackingPort) {
    if (!script) return false
    const reply = await ask(send, { ...scope, mode: 'check' })
    return reply.mode === 'check' && reply.websiteId === script.websiteId && reply.proof === script.proof
  }
  async function start(send: TrackingPort) {
    if (script) {
      // Old page views can survive a key change. Never confirm the old embed from them.
      if (!(await matches(send))) throw new ProviderError('mismatch')
      return
    }
    const reply = await ask(send, { ...scope, mode: 'start' })
    if (reply.mode !== 'start') throw new ProviderError('invalid')
    const { websiteId, proof } = reply
    if (!(await bindings.install(db, scope.source, site, domain, link, { websiteId, proof })))
      throw new ProviderError('access')
  }
  // An interrupted download resumes from the last fully committed batch. A
  // second reader may have advanced the same cursor in the meantime.
  async function sync(send: TrackingPort) {
    let after = cursor
    for (let page = 0; page < 8; page++) {
      const reply = await ask(send, { ...scope, mode: 'changes', after })
      if (reply.mode !== 'changes' || reply.data.after !== after) throw new ProviderError('invalid')
      const { data } = reply
      if (data.next === after) return
      if (!(await bindings.sync(db, scope.source, site, domain, link, data))) {
        const current = await bindings.route(db, scope.source, site, domain)
        if (!current || current.link !== link) throw new ProviderError('access')
        if (current.after <= after) throw new ProviderError('invalid')
        // A different reader committed this page and its continuation.
        return
      }
      if (!data.more) return
      after = data.next
    }
    // The last committed page marked the source as incomplete. The installation
    // continues at this cursor even if the user closes the browser or restarts.
  }
  return { scope, ask, start, sync, script, matches }
}

// Wrap each read at the provider boundary. No managed request falls back to a
// local counter if the pairing is gone, including scheduled or partial reads.
export function connectedRuntime(db: Database, local: SourceRuntime, send: TrackingPort): SourceRuntime {
  return {
    ...local,
    async read(input, authorize) {
      if (!remote(input)) return local.read(input, authorize)
      const site = await counter(db, input, authorize)
      await site.start(send)
      const reply = await site.ask(send, { ...site.scope, mode: 'report' })
      if (reply.mode !== 'report') throw new ProviderError('invalid')
      await site.sync(send)
      return reply.data
    },
    async live(input, offset, authorize, sync) {
      if (!remote(input)) return local.live ? local.live(input, offset, authorize) : null
      const site = await counter(db, input, authorize)
      const reply = await site.ask(send, { ...site.scope, mode: 'live', offset })
      if (reply.mode !== 'live') throw new ProviderError('invalid')
      if (sync) await site.sync(send)
      return reply.data
    },
    async period(input, through, measuredAt, span, authorize, match, goals) {
      if (!remote(input)) {
        if (!local.period) throw new ProviderError('setup')
        return local.period(input, through, measuredAt, span, authorize, match, goals)
      }
      const site = await counter(db, input, authorize)
      const reply = await site.ask(send, { ...site.scope, mode: 'period', through, measuredAt, span })
      if (reply.mode !== 'period') throw new ProviderError('invalid')
      return reply.data
    },
    async vitals(input, measuredAt, page) {
      if (!remote(input)) {
        if (!local.vitals) throw new ProviderError('setup')
        return local.vitals(input, measuredAt, page)
      }
      const site = await counter(db, input)
      const reply = await site.ask(send, { ...site.scope, mode: 'vitals', measuredAt, page })
      if (reply.mode !== 'vitals') throw new ProviderError('invalid')
      return reply.data
    },
    async check(input, expected, authorize) {
      if (!local.check) return 'unavailable'
      if (!remote(input)) return local.check(input, expected, authorize)
      const { script, scope, matches } = await counter(db, input, authorize)
      if (!script || !(await matches(send))) return 'unavailable'
      return local.check(
        { ...input, target: script.websiteId },
        {
          url: scope.offer.origin + '/api/website-analytics/script',
          proof: script.proof,
        },
        authorize,
      )
    },
  }
}
