// Connects an installation with the paying organization at Crawl Foundry and
// keeps the link alive. Purchases themselves run through the relay account.
import { createHmac, randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  ConnectAction,
  type ConnectIssue,
  type ConnectView,
} from '@crawlfoundry/contracts/connect-installation'
import type { LinkStatus, LinkUses } from '@crawlfoundry/contracts/connect-link'
import {
  connectInstallation as store,
  mail,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import { linkedAgents } from './agent-connect.ts'
import { closeTracking, pauseTracking, resumeTracking, type TrackingPort } from './connected-tracking.ts'
import { collectText } from './connect-texts.ts'
import { sellsConnect } from './connect-cloud.ts'
import { linkClient, pairing, RelayUnavailable, type Post } from './connect-relay/client.ts'
import { relayEndpoint, relayPost } from './connect-relay/endpoint.ts'
import { contexts, exportKey, identity, verified } from './connect-relay/signature.ts'
import { Fault } from './fault.ts'
import { logError, logEvent } from './log.ts'
import { openLinkKey, providerKey, sealLinkKey } from './provider-settings.ts'

const statusMs = 5 * 60_000
// A page that is open asks sooner than the worker does.
const viewMs = 30_000
const silentMs = 15 * 60_000
const renewMs = 30 * 86_400_000

export type RelayAccess = {
  post: Post
  keys: readonly string[]
  cloud: string
  wait?: (ms: number) => Promise<void>
}
export function relayAccess(): RelayAccess {
  const { origin, keys, cloud } = relayEndpoint()
  return { post: relayPost(origin), keys, cloud }
}

function linkOf(key: Buffer, access: RelayAccess, runtime: store.Runtime) {
  return linkClient(
    access.post,
    access.keys.map((publicKey) => ({ publicKey })),
    { ...runtime, key: identity(openLinkKey(key, runtime.sealed)) },
    access.wait && { wait: access.wait },
  )
}

// Only this installation's live, pinned link can service a counter. A pending
// close may use the old key, but it can never read a report or create a site.
function counterPort(db: Database, key: Buffer, access: RelayAccess): TrackingPort {
  return async (link, query, signal) => {
    if (!access.keys.length || db.serviceMode !== 'selfhost') return null
    const runtime = await store.runtime(db, link)
    if (!runtime || runtime.link !== link) return null
    if (
      query.mode !== 'close' &&
      (runtime.ended || runtime.leaving || (runtime.state !== 'active' && runtime.state !== 'paused'))
    )
      return null
    if (query.mode === 'close' && runtime.leaving) {
      // An offline disconnect may already have been followed by a new link.
      // A confirmed leave closes every old source, including pending retries.
      await leave(db, key, access, runtime, signal)
      return { mode: 'close', closed: true }
    }
    return linkOf(key, access, runtime).tracking(query, signal)
  }
}

async function leave(
  db: Database,
  key: Buffer,
  access: RelayAccess,
  runtime: store.Runtime,
  signal?: AbortSignal,
) {
  const result = await linkOf(key, access, runtime).leave(signal)
  if (result !== 'changed' && result !== 'same') throw new RelayUnavailable('unconfirmed disconnect')
  await store.left(db, runtime.link)
}

// The worker already has the derived provider key. A retired link may collect its own receipts.
export async function agentLink(db: Database, key: Buffer, grant?: string, access = relayAccess()) {
  if (db.serviceMode !== 'selfhost' || !access.keys.length) return undefined
  const runtime = await store.runtime(db, grant ?? null)
  if (!runtime || (grant ? runtime.link !== grant : runtime.ended || runtime.leaving)) return undefined
  try {
    return linkedAgents(runtime.link, linkOf(key, access, runtime))
  } catch {
    return undefined
  }
}

// The SMTP worker can request this one operation, never read the link key.
export function connectMailDispatch(db: Database, key: Buffer, given?: RelayAccess) {
  const access = given ?? relayAccess()
  if (!access.keys.length) return undefined
  return async () => {
    const job = await mail.nextNotice(db)
    if (!job) return
    const { link, attempt, notice } = job
    const runtime = await store.runtime(db, link)
    const finish = (result: Parameters<typeof mail.finish>[3]) =>
      mail.finish(db, notice.event, attempt, result)
    if (runtime?.ended) {
      await finish('setup')
      return
    }
    if (
      !runtime ||
      runtime.state !== 'active' ||
      !runtime.statusAt ||
      Date.now() - runtime.statusAt > silentMs
    )
      return mail.deferNotice(db, notice.event, attempt, false)
    const reply = await linkOf(key, access, runtime)
      .mail(notice)
      .catch(() => null)
    if (!reply || reply.state === 'pending') await finish('unavailable')
    else if (reply.state === 'sent') await finish('sent')
    else if (reply.reason === 'limit_reached' || reply.reason === 'mail_unavailable')
      await mail.deferNotice(db, notice.event, attempt, reply.reason === 'limit_reached')
    else await finish('rejected')
  }
}

// Only what the relay signed counts. A right with another signature is dropped,
// its product then stays off.
function checked({ keys, cloud }: RelayAccess, link: string, status: LinkStatus): LinkStatus {
  if (new URL(status.fundsUrl).origin !== cloud) throw new RelayUnavailable('foreign address')
  return {
    ...status,
    rights: status.rights.filter(
      ({ right, signature }) =>
        right.link === link && keys.some((key) => verified(key, contexts.right, right, signature)),
    ),
  }
}
const checkedUses = ({ keys }: RelayAccess, link: string, { uses }: LinkUses): LinkUses => ({
  uses: uses.filter(
    ({ use, signature }) =>
      use.link === link && keys.some((key) => verified(key, contexts.use, use, signature)),
  ),
})
async function refresh(db: Database, key: Buffer, access: RelayAccess, runtime: store.Runtime) {
  const { link } = runtime
  const relay = linkOf(key, access, runtime)
  const status = await relay.status(runtime.confirmed)
  // A relay without this product still supplies the rest of the catalogue.
  const ranking = status.state === 'active' ? await relay.ranking().catch(() => null) : null
  const offered = status.state === 'active' && (await relay.mailReady().catch(() => null))
  const local = {
    ...checked(access, link, { ...status, ...(ranking && { ranking }) }),
    mail: offered,
  }
  await store.storeStatus(db, link, local)
  if (status.state === 'ended') return
  // A relay from before does not know this call. Programs then see what the last
  // statement allows, without any statement nothing. The link itself goes on.
  try {
    await store.storeUses(db, link, checkedUses(access, link, await relay.uses()))
  } catch (error) {
    if (!(error instanceof RelayUnavailable)) logError('connect.uses_failed', error)
  }
}

// One pass in the supplier worker: the state of the link, a renewed key and the
// real price of finished orders. Nothing here buys anything.
export function linkUpkeep(db: Database, key: Buffer, given?: RelayAccess) {
  let silent = false
  return async (now = Date.now()) => {
    try {
      await pass(now)
      silent = false
    } catch (error) {
      if (!(error instanceof RelayUnavailable)) throw error
      // The next pass tries again. The operator sees the last contact.
      if (!silent) logEvent('warn', 'connect.unreachable')
      silent = true
    }
  }
  async function pass(now: number) {
    const access = given ?? relayAccess()
    if (!access.keys.length) return
    const runtime = await store.runtime(db)
    if (runtime?.leaving) await leave(db, key, access, runtime)
    if (runtime && !runtime.ended) {
      if (!runtime.statusAt || now - runtime.statusAt >= statusMs || runtime.state !== 'active')
        await refresh(db, key, access, runtime)
      await renew(access, runtime, now)
    }
    let unavailable: RelayUnavailable | undefined
    for (const { id, link, text } of await store.due(db)) {
      try {
        await settle(access, id, link, text)
      } catch (error) {
        if (error instanceof RelayUnavailable) unavailable = error
        else logError('connect.settle_failed', error, { operationId: id })
      }
    }
    if (unavailable) throw unavailable
  }

  async function renew(access: RelayAccess, runtime: store.Runtime, now: number) {
    if (!runtime.next && now - runtime.keyAt < renewMs) return
    let next = runtime.next
    if (!next) {
      const created = identity()
      next = {
        keyHash: created.keyHash,
        publicKey: created.publicKey,
        sealed: sealLinkKey(key, exportKey(created.privateKey)),
      }
      // Stored first: a repeated renewal must name the same successor.
      if (!(await store.prepareKey(db, runtime.link, next))) return
    }
    const state = await linkOf(key, access, runtime).rotate(identity(openLinkKey(key, next.sealed)))
    if (state === 'renewed') await store.rotated(db, runtime.link, next.keyHash)
    else logEvent('warn', 'connect.key_not_renewed', { code: state })
  }
  async function settle(
    access: RelayAccess,
    id: string,
    link: string,
    text?: 'brief' | 'review' | 'saved',
  ) {
    const runtime = await store.runtime(db, link)
    if (!runtime) return
    const client = linkOf(key, access, runtime)
    if (text) {
      await collectText(db, client, id, text)
      return
    }
    const reply = await client.close(id)
    if (reply.state === 'pending') return
    // An order Crawl Foundry never heard of has cost nothing.
    if (reply.state === 'refused') {
      if (reply.reason === 'unknown') await store.settle(db, id, null, 0, 'failed')
      return
    }
    await store.settle(db, id, reply.saleId, reply.chargedCents, reply.state)
  }
}

const Saved = z.strictObject({ verifier: z.string(), installation: z.uuid(), key: z.string() })

export function connectService(
  db: Database,
  connectionKey: Buffer,
  origin: string,
  changed: () => Promise<unknown>,
  { access: given, ticket }: { access?: RelayAccess | undefined; ticket?: string | undefined } = {},
) {
  const access = () => given ?? relayAccess()
  const key = providerKey(connectionKey)
  const epoch = z.uuid().parse(db.installationEpoch)
  const operator = (actor: Principal) => {
    if (actor.kind !== 'session' || sellsConnect(db)) throw new Fault('forbidden')
    return actor
  }
  let asking: Promise<void> | undefined
  // A page never waits long for the relay. The stored state is shown meanwhile.
  async function ask(force: boolean) {
    const runtime = await store.runtime(db)
    if (!runtime || runtime.ended) return
    if (!force && runtime.statusAt && Date.now() - runtime.statusAt < viewMs) return
    asking ??= refresh(db, key, access(), runtime)
      .then(async () => {
        await changed()
      })
      .catch((error: unknown) => {
        if (!(error instanceof RelayUnavailable)) logError('connect.status_failed', error)
      })
      .finally(() => {
        asking = undefined
      })
    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      asking,
      new Promise<void>((done) => {
        timer = setTimeout(done, force ? 15_000 : 3000)
      }),
    ])
    clearTimeout(timer)
  }

  async function status(actor: Principal) {
    const { mode, overview } = await store.overview(db, operator(actor))
    return {
      ...overview,
      available: mode === 'selfhost' && access().keys.length > 0,
      reachable: !overview.link?.contactAt || overview.at - overview.link.contactAt < silentMs,
    }
  }

  async function read(actor: Principal): Promise<ConnectView> {
    const overview = await status(actor)
    const attempt = await store.attempt(db, actor)
    const waiting = attempt && attempt.expiresAt > Date.now()
    return {
      ...overview,
      attempt: waiting ? { url: attempt.url, expiresAt: attempt.expiresAt } : null,
    }
  }
  // The code of the install command. It is tried once per start of the process.
  let code = ticket
  async function redeem(actor: Principal) {
    try {
      const refused = await start(actor)
      code = undefined
      if (!refused) await collect(actor)
      // A worn code leaves nothing behind. The operator connects by hand.
      const left = await store.attempt(db, actor)
      if (left) await store.dropAttempt(db, actor, left.id)
    } catch (error) {
      if (!(error instanceof RelayUnavailable)) throw error
    }
    await changed()
    return read(actor)
  }
  async function view(actor: Principal) {
    // Authorizes the operator before anything is sent.
    const first = await read(actor)
    if (code && first.available && !first.link && !first.attempt) return redeem(actor)
    if (!first.available || !first.link || first.link.state === 'ended') return first
    await ask(false)
    return read(actor)
  }

  async function start(actor: Principal): Promise<ConnectIssue | null> {
    const { post, keys, cloud } = access()
    const former = await store.runtime(db)
    const pinned = keys.map((publicKey) => ({ publicKey }))
    // The former link is renewed if its key still proves it. Otherwise a new one starts.
    for (const known of former ? [former, null] : [null]) {
      const own = identity()
      const me = {
        installation: known?.installation ?? randomUUID(),
        epoch,
        origin,
        ...(code && !known && { ticket: code }),
      }
      const request = pairing(
        post,
        pinned,
        me,
        own,
        known ? { link: known.link, key: identity(openLinkKey(key, known.sealed)) } : undefined,
      )
      const reply = await request.open()
      if (reply.state === 'unknown' && known) continue
      if (reply.state !== 'open') return reply.state === 'busy' ? 'busy' : 'unavailable'
      if (new URL(reply.approveUrl).origin !== cloud) return 'unavailable'
      const saved = JSON.stringify({
        verifier: request.verifier,
        installation: me.installation,
        key: exportKey(own.privateKey),
      })
      await store.storeAttempt(db, actor, {
        id: request.id,
        sealed: sealLinkKey(key, saved),
        url: reply.approveUrl,
        expiresAt: reply.expiresAt,
      })
      return null
    }
    return 'unavailable'
  }
  async function collect(actor: Principal): Promise<ConnectIssue | null> {
    const attempt = await store.attempt(db, actor)
    if (!attempt) return null
    const { post, keys } = access()
    const saved = Saved.parse(JSON.parse(openLinkKey(key, attempt.sealed)))
    const own = identity(saved.key)
    const reply = await pairing(
      post,
      keys.map((publicKey) => ({ publicKey })),
      { installation: saved.installation, epoch, origin },
      own,
      undefined,
      { id: attempt.id, verifier: saved.verifier },
    ).collect()
    if (reply.state === 'open') return null
    if (reply.state !== 'approved') {
      await store.dropAttempt(db, actor, attempt.id)
      return reply.state
    }
    await store.store(
      db,
      actor,
      attempt.id,
      {
        id: reply.id,
        installation: saved.installation,
        keyHash: own.keyHash,
        publicKey: own.publicKey,
        payer: reply.payer,
        monthlyLimit: reply.monthlyLimit,
        dailyLimit: reply.dailyLimit,
        origin,
      },
      sealLinkKey(key, saved.key),
    )
    await ask(true)
    return null
  }
  const issueOf = (state: 'changed' | 'same' | 'ended' | 'invalid' | 'conflict') =>
    state === 'changed' || state === 'same' ? null : state

  async function run(actor: Principal, input: ConnectAction): Promise<ConnectIssue | null> {
    switch (input.action) {
      case 'start':
        return start(actor)
      case 'collect':
        return collect(actor)
      case 'cancel': {
        const attempt = await store.attempt(db, actor)
        if (attempt) await store.dropAttempt(db, actor, attempt.id)
        return null
      }
      case 'refresh':
        await ask(true)
        return null
      case 'confirm':
        if (!(await store.confirm(db, actor, input.link))) return 'ended'
        await ask(true)
        return null
      case 'end': {
        await store.end(db, actor, input.link)
        // Without a connection the worker tells Crawl Foundry later.
        const runtime = await store.runtime(db, input.link)
        if (runtime?.leaving)
          await leave(db, key, access(), runtime).catch((error: unknown) => {
            if (!(error instanceof RelayUnavailable)) throw error
          })
        return null
      }
      case 'limit':
        return issueOf(await store.limit(db, actor, input.link, input.cents))
      case 'share':
        return issueOf(await store.share(db, actor, input))
      case 'source':
        return issueOf(await store.source(db, actor, input))
    }
  }
  async function act(actor: Principal, raw: unknown) {
    const input = ConnectAction.parse(raw)
    // Authorizes the operator and names the state before anything is sent.
    const before = await read(operator(actor))
    if (!before.available) return { issue: 'unavailable' as const, view: before }
    let issue: ConnectIssue | null
    try {
      issue = await run(actor, input)
    } catch (error) {
      if (!(error instanceof RelayUnavailable)) throw error
      issue = 'unavailable'
    }
    await changed()
    return { issue, view: await read(actor) }
  }
  const tracking =
    db.serviceMode === 'selfhost' && access().keys.length ? counterPort(db, key, access()) : undefined
  return {
    view,
    status,
    act,
    ...(tracking && {
      tracking,
      async applyTrackingPause() {
        await pauseTracking(db, tracking)
      },
      // Independent of the selected market supplier and of any stalled receipt.
      async maintainTracking(stop: AbortSignal) {
        const send: TrackingPort = (link, query, signal) =>
          tracking(link, query, signal ? AbortSignal.any([stop, signal]) : stop)
        await closeTracking(db, send)
        for (let i = 0; i < 10 && !stop.aborted; i++) {
          if ((await pauseTracking(db, send)) < 4) break
        }
        if (!stop.aborted) await resumeTracking(db, send)
      },
    }),
    textProof: (terms: readonly unknown[]) =>
      createHmac('sha256', key)
        .update(JSON.stringify(['cf/text/v1', ...terms]))
        .digest('hex'),
    async textClient(grantId: string, collect = false) {
      const relay = access()
      if (!relay.keys.length) return null
      const runtime = await store.runtime(db, grantId)
      if (
        !runtime ||
        (!collect && (runtime.ended || runtime.leaving || runtime.state !== 'active')) ||
        runtime.link !== grantId
      )
        return null
      return linkOf(key, relay, runtime)
    },
    async agentModels(grantId: string) {
      const runtime = await store.runtime(db, grantId)
      if (
        !runtime ||
        runtime.ended ||
        runtime.leaving ||
        runtime.state !== 'active' ||
        runtime.link !== grantId
      )
        throw new Fault('forbidden')
      const catalog = await linkOf(key, access(), runtime).agentModels()
      if (!catalog) throw new Fault('unavailable')
      return catalog
    },
    orders: async (actor: Principal, before: number | null, count = 100) =>
      store.orders(db, operator(actor), before, count),
  }
}
export type { TrackingPort }
export type ConnectService = ReturnType<typeof connectService>
