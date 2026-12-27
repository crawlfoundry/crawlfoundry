import {
  createPublicKey,
  createPrivateKey,
  generateKeyPairSync,
  randomUUID,
  sign,
  verify,
  type KeyObject,
} from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { z } from 'zod'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import {
  Challenge,
  type ConnectOverview,
  type ConnectAction,
  type ConnectResult,
  ConnectEnvelope,
  SignedReply,
  ConnectReply,
  RelayRequest,
  Values,
  type ConnectCall,
  type Consent,
  type MetricsRequest,
} from '@crawlfoundry/contracts/connect'
import { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { connect, organizations, type Database, type Principal } from '@crawlfoundry/database'
import { digest, Fault } from './access.ts'
import { ProviderError } from './fault.ts'
import { basis } from './keyword-quote.ts'
import { ceilingCents } from './pricing.ts'
import type { AgentRelay } from './connect-agent.ts'
import {
  providerHttp,
  ProviderResponse,
  result as checkedResponse,
  type Transport,
} from './providers/provider-http.ts'

const key = ConnectEnvelope.shape.key
const signature = SignedReply.shape.signature
const bytes = (value: unknown, context: string) => Buffer.from(JSON.stringify([context, value]))
function signed(privateKey: KeyObject, data: unknown, context: string) {
  return sign(null, bytes(data, context), privateKey).toString('base64url')
}
function check(encoded: string, data: unknown, proof: string, context: string) {
  const pub = createPublicKey({
    key: Buffer.from(key.parse(encoded), 'base64url'),
    type: 'spki',
    format: 'der',
  })
  if (
    pub.asymmetricKeyType !== 'ed25519' ||
    !verify(null, bytes(data, context), pub, Buffer.from(signature.parse(proof), 'base64url'))
  )
    throw new Fault('forbidden')
}
const testContext = 'connect-test/v1'
function fingerprint(encoded: string, context: string) {
  return digest(context === testContext ? encoded : JSON.stringify([context, encoded]))
}
export function connectIdentity(secret?: string, context = testContext) {
  const privateKey = secret
    ? createPrivateKey({ key: Buffer.from(secret, 'base64url'), format: 'der', type: 'pkcs8' })
    : generateKeyPairSync('ed25519').privateKey
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('Invalid Connect key')
  const publicKey = createPublicKey(privateKey)
  const encoded = publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')
  return { privateKey, encoded, keyHash: fingerprint(encoded, context) }
}
function testCard(accountId: string) {
  return RateCard.parse({
    accountId,
    connectTest: true,
    channel: 'connect',
    simulated: true,
    priceVersion: 1,
    validUntil: Date.now() + 86400000,
    riskLimitCents: 500,
    eurPerUsd: '1',
    metricsBase: '0.1',
    metricsEach: '0',
    serp10: '0',
    serp100: '0',
  })
}

export function connectTestClient(origin: string, pinnedServerKey: string) {
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || new URL(origin).origin !== origin)
    throw new Error('Expected the local test relay')
  return connectPeer({
    origin,
    pinnedServerKey,
    transport: providerHttp(origin, 8000, false),
    identity: connectIdentity(),
    installation: randomUUID(),
    rates: testCard(randomUUID()),
    context: testContext,
  })
}

type Identity = ReturnType<typeof connectIdentity>
type Protocol = {
  identity: Identity
  context: string
  organizationId?: string
  priceVersion?: number
  permit?: { reference: string; validUntil: number; accountHash?: string }
}
const live = new WeakSet<ConnectClient>()
type Access = { deadline: number; online: boolean; valid: () => boolean } | undefined
// Only the original frozen card can reach its pinned peer. Stored or copied
// rate cards cannot activate a supplier channel.
const readers = new WeakMap<RateCard, () => Promise<Access>>()
export function connectKeywordAccess(card: RateCard) {
  return readers.get(card)
}

function keywordRights(request: () => Promise<ConnectReply>) {
  let pending: Promise<Access> | undefined
  let offline: Access
  let generation = 0
  function invalidate(): undefined {
    generation++
    offline = undefined
  }
  async function refresh(): Promise<Access> {
    const current = generation
    const start = Date.now()
    const monotonic = performance.now()
    function access(deadline: number, online: boolean) {
      return {
        deadline,
        online,
        valid: () =>
          current === generation &&
          deadline > Date.now() &&
          performance.now() - monotonic < deadline - start,
      }
    }
    try {
      const reply = await request()
      if (current !== generation) return
      offline = undefined
      if (reply.kind !== 'keyword-access' || reply.validUntil === null) return invalidate()
      // Do not extend rights by network latency, a slow local clock or a
      // backwards clock adjustment during an outage.
      const limit = (until: number) => Math.min(until, start + until - reply.checkedAt)
      const deadline = limit(reply.validUntil)
      const live = access(deadline, true)
      if (!live.valid()) return invalidate()
      if (reply.offlineUntil !== null) {
        const end = Math.min(deadline, limit(reply.offlineUntil))
        if (end > start) offline = access(end, false)
      }
      return live
    } catch (error) {
      // An HTTP response, schema failure or invalid signature is never a
      // network outage. Forget previous rights instead of falling back.
      if (
        error instanceof ProviderError &&
        !(error instanceof ProviderResponse) &&
        error.issue === 'unavailable' &&
        offline?.valid()
      )
        return offline
      invalidate()
      return undefined
    }
  }
  return {
    invalidate,
    check: () =>
      (pending ??= refresh().finally(() => {
        pending = undefined
      })),
  }
}
export function liveConnectSource(peer: ConnectClient, rates: RateCard) {
  return (
    live.has(peer) &&
    !rates.simulated &&
    !rates.direct &&
    rates.channel === 'connect' &&
    rates.connectTest &&
    rates.priceVersion > 1 &&
    isDeepStrictEqual(rates, peer.rates)
  )
}

export function connectPeer(
  options: Protocol & {
    origin: string
    transport: Transport
    pinnedServerKey: string
    rates: RateCard
    installation: string
  },
) {
  const { origin, pinnedServerKey, context, transport, installation, rates, organizationId } = options
  key.parse(pinnedServerKey)
  const simulated = context === testContext
  const id = rates.accountId
  let identity = options.identity
  const authorization = simulated ? 'ConnectTest ' : 'Connect '
  const rights = keywordRights(() => send({ action: 'keyword-access' }))
  async function send(call: ConnectCall, signal?: AbortSignal) {
    if (call.action === 'revoke' || call.action === 'rotate') rights.invalidate()
    const request = RelayRequest.parse({
      grant: id,
      installation,
      at: Date.now(),
      nonce: randomUUID(),
      call,
    })
    signal?.throwIfAborted()
    const result = await checkedResponse(
      transport,
      {
        url: origin + (simulated ? '/api/v1/connect-test' : '/api/v1/connect'),
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: authorization + signed(identity.privateKey, request, context),
        },
        body: JSON.stringify({ key: identity.encoded, request }),
      },
      SignedReply,
    ).catch((error: unknown) => {
      if (call.action === 'keyword-access') throw error
      if (call.action === 'agent-models' && error instanceof ProviderResponse && error.status === 400)
        throw new Fault('invalid_request')
      // Looking at the models during an outage must not end the offline rights.
      const outage =
        error instanceof ProviderError &&
        !(error instanceof ProviderResponse) &&
        error.issue === 'unavailable'
      if (call.action !== 'agent-models' || !outage) rights.invalidate()
      throw new Fault(
        error instanceof ProviderResponse && error.status === 403 ? 'forbidden' : 'unavailable',
      )
    })
    try {
      check(pinnedServerKey, [request.nonce, result.reply], result.signature, context)
    } catch (error) {
      rights.invalidate()
      throw error
    }
    if (
      result.reply.kind === 'revoked' ||
      (result.reply.kind === 'keyword-access' && result.reply.validUntil === null) ||
      (result.reply.kind === 'settled' && result.reply.values === null)
    )
      rights.invalidate()
    return result.reply
  }
  // The disposable simulator has no mounted identity. Live challenges are
  // issued by the database and survive a change of server process.
  let testIssuedAt = 0
  let recipient: OrganizationId | undefined
  function challenge(team: OrganizationId, now = Date.now()) {
    if (simulated && now >= testIssuedAt + 300_000) {
      testIssuedAt = now
      recipient = team
    }
    if (team !== (simulated ? recipient : organizationId)) throw new Fault('forbidden')
    const issuedAt = simulated ? testIssuedAt : now
    return Challenge.parse({
      id,
      installation,
      keyHash: identity.keyHash,
      service: simulated ? 'keyword-metrics-test' : 'keyword-metrics',
      priceVersion: rates.priceVersion,
      issuedAt,
      expiresAt: issuedAt + 86400000,
    })
  }
  async function activate(terms: Consent, team: OrganizationId) {
    if (team !== (simulated ? recipient : organizationId)) throw new Fault('forbidden')
    if (terms.id !== id || terms.installation !== installation || terms.keyHash !== identity.keyHash)
      throw new Fault('forbidden')
    // Redemption is single-use. Check both timestamps before consuming the grant.
    if (
      (simulated && terms.issuedAt !== testIssuedAt) ||
      terms.expiresAt !== terms.issuedAt + 86_400_000
    )
      throw new Fault('conflict')
    const reply = await send({ action: 'redeem', terms })
    if (reply.kind !== 'approved' || !isDeepStrictEqual(reply.terms, terms)) throw new Fault('conflict')
    return reply.terms
  }
  async function rotate() {
    // Mounted credentials rotate by revocation and approval of a new grant.
    if (!simulated) throw new Fault('forbidden')
    const next = connectIdentity()
    const reply = await send({ action: 'rotate', next: next.keyHash })
    if (reply.kind !== 'approved' || reply.terms.keyHash !== next.keyHash || reply.terms.id !== id)
      throw new Fault('conflict')
    identity = next
    return reply.terms
  }
  const peer = Object.freeze({
    side: 'local' as const,
    id,
    rates: Object.freeze(rates),
    challenge,
    send,
    activate,
    rotate,
    simulated,
    organizationId,
    permit: options.permit,
    priceVersion: rates.priceVersion,
  })
  if (!simulated) {
    live.add(peer)
    readers.set(peer.rates, rights.check)
  }
  return peer
}
export type ConnectClient = ReturnType<typeof connectPeer>

// The example source receives search terms and market only. It has no
// general HTTP transport and cannot select a destination or vendor account.
export function connectTestCloud(
  measure: (input: Pick<MetricsRequest, 'market' | 'language' | 'phrases'>) => Promise<unknown>,
  // Simulated agent models only (agentRelay). A live relay has none.
  agents?: AgentRelay,
) {
  const identity = connectIdentity()
  const rates = testCard(randomUUID())
  async function handle(db: Database, request: RelayRequest, keyHash: string) {
    const call = request.call
    const control = (command: ConnectCall) =>
      db.entry((tx) => connect.control(tx, { ...request, call: command }, keyHash))
    if (call.action.startsWith('agent-')) {
      if (!agents) throw new Fault('forbidden')
      if (call.action === 'agent-models') await control({ action: 'balance' })
      return agents(db, request, keyHash)
    }
    if (call.action !== 'metrics') return control(call)
    const price = basis(rates, 'metrics', null, call.phrases.length)
    if (call.maximumCents !== price.maximumCents || call.priceVersion !== rates.priceVersion)
      throw new Fault('conflict')
    const sale = await db.entry((tx) =>
      connect.start(
        tx,
        request,
        keyHash,
        digest(JSON.stringify(call)),
        price.maximumCents,
        ceilingCents(price.purchase.totalEur),
      ),
    )
    if (sale) {
      // The durable intent commits before the simulator. No DB retry can
      // invoke this callback twice, including after a dropped HTTP response.
      let result = null
      try {
        const values = Values.parse(
          await measure({ market: call.market, language: call.language, phrases: call.phrases }),
        )
        if (values.length === call.phrases.length) result = values
      } catch {
        /* A known simulation failure is an operator loss. */
      }
      await db.entry((tx) => connect.finish(tx, sale, result))
    }
    return control({ action: 'status', operation: call.operation })
  }
  return { ...connectRelay({ identity, context: testContext }, handle), agents: !!agents }
}

export function connectRelay(
  { identity, context, organizationId, priceVersion = 1, permit }: Protocol,
  handle: (db: Database, request: RelayRequest, keyHash: string) => Promise<unknown>,
  review?: (db: Database) => Promise<void>,
) {
  const simulated = context === testContext
  const prefix = simulated ? 'ConnectTest ' : 'Connect '
  async function relay(db: Database, envelope: z.infer<typeof ConnectEnvelope>, authorization: string) {
    const { key, request } = envelope
    if (!authorization.startsWith(prefix) || Math.abs(Date.now() - request.at) > 30000)
      throw new Fault('forbidden')
    try {
      check(key, request, authorization.slice(prefix.length), context)
    } catch {
      throw new Fault('forbidden')
    }
    const reply = ConnectReply.parse(
      await handle(db, request, fingerprint(key, context)).catch(connect.relayError),
    )
    return { reply, signature: signed(identity.privateKey, [request.nonce, reply], context) }
  }
  return {
    side: 'cloud' as const,
    simulated,
    organizationId,
    permit,
    priceVersion,
    publicKey: identity.encoded,
    agents: false,
    relay,
    cleanup: async (db: Database) => {
      await db.entry(connect.cleanup)
      await review?.(db)
    },
  }
}
export type ConnectTest = ConnectClient | ReturnType<typeof connectTestCloud>

const disclosure: ConnectOverview['disclosure'] = {
  recipient: 'crawl-foundry-cloud',
  supplier: 'dataforseo',
  purpose: 'national-keyword-metrics',
  supplierInputs: ['phrases', 'market', 'language', 'taskTag'],
  relayInputs: ['pairing', 'operation', 'priceVersion', 'maximumCents'],
  relayCleanupAfterHours: 24,
  financialRecords: 'retained',
  supplierTerms: 'operator-review-required',
}

async function overview(
  db: Database,
  actor: Extract<Principal, { kind: 'session' }>,
  team: OrganizationId,
  profile: ConnectTest,
  command: Extract<ConnectAction, { action: 'overview' }>,
): Promise<ConnectOverview> {
  const { permit, priceVersion, side, organizationId } = profile
  const stamp = actor.expectedAccess
  if (
    !stamp ||
    !permit ||
    profile.simulated ||
    db.serviceMode !== 'connect-' + side ||
    (side === 'cloud' ? team !== organizationId : command.id !== undefined)
  )
    throw new Fault('forbidden')
  const grant = side === 'local' ? profile.id : (command.id ?? null)
  const scope = side === 'cloud' ? 'cloud' : team === organizationId ? 'operator' : 'allocation'
  const read = async () => {
    const view = await db.read(actor, (tx) =>
      connect.overview(tx, team, stamp, grant, priceVersion, permit),
    )
    if (
      !view ||
      view.scope !== scope ||
      view.organizationId !== team ||
      (command.refreshBalance && !view.steps.includes('balance'))
    )
      throw new Fault('forbidden')
    return view
  }
  let view = await read()
  let cloudBalance: ConnectOverview['cloudBalance'] = null
  if (command.refreshBalance) {
    if (profile.side !== 'local' || scope !== 'operator') throw new Fault('forbidden')
    const result = await profile.send({ action: 'balance-status' })
    // Neither a session nor a local grant is pinned while waiting for the peer.
    view = await read()
    if (result.kind !== 'balance-status' || Math.abs(Date.now() - result.checkedAt) > 30_000)
      throw new Fault('unavailable')
    cloudBalance = { checkedAt: result.checkedAt, availableCents: result.availableCents }
  }
  return { ...view, kind: 'overview', service: 'keyword-metrics', disclosure, cloudBalance }
}

// Only local allocation commands target another organization. Neither
// the target organization nor its spending limit travels to the relay.
async function allocation(
  db: Database,
  actor: Extract<Principal, { kind: 'session' }>,
  team: OrganizationId,
  profile: ConnectTest,
  command: Extract<ConnectAction, { action: 'allocate' | 'unassign' }>,
) {
  if (profile.side !== 'local' || profile.simulated || profile.id !== command.id || !command.confirmed)
    throw new Fault('forbidden')
  const dailyLimit = command.action === 'allocate' ? command.dailyLimit : null
  await db.write(actor, async (tx) => {
    const org = await organizations.info(tx, team)
    if (!org || org.role !== 'owner' || org.accessRevision !== actor.expectedAccess)
      throw new Fault('forbidden')
    if (!(await connect.allocate(tx, team, org.accessRevision, org.revision, command.id, dailyLimit)))
      throw new Fault('conflict')
  })
  return { id: command.id, organizationId: team, dailyLimit }
}

export async function connectAction(
  db: Database,
  actor: Principal,
  team: OrganizationId,
  profile: ConnectTest,
  command: ConnectAction,
): Promise<ConnectResult> {
  if (actor.kind !== 'session' || !actor.expectedAccess) throw new Fault('forbidden')
  if (command.action === 'overview') return overview(db, actor, team, profile, command)
  if (command.action === 'allocate' || command.action === 'unassign')
    return allocation(db, actor, team, profile, command)
  if (profile.organizationId && team !== profile.organizationId) throw new Fault('forbidden')
  if (
    'terms' in command &&
    (command.terms.priceVersion !== profile.priceVersion ||
      command.terms.service !== (profile.simulated ? 'keyword-metrics-test' : 'keyword-metrics'))
  )
    throw new Fault('conflict')
  const manage = async (action: string, terms: Challenge | Consent | { id: string }) => {
    const ok = await db.write(actor, async (tx) => {
      const org = await organizations.info(tx, team)
      if (!org || org.role !== 'owner' || org.accessRevision !== actor.expectedAccess)
        throw new Fault('forbidden')
      const approval = profile.permit ? { ...terms, permit: profile.permit } : terms
      return connect.manage(tx, team, org.accessRevision, org.revision, profile.side, action, approval)
    })
    if (!ok) throw new Fault(action === 'activate' ? 'forbidden' : 'conflict')
    return ok
  }
  if (command.action === 'revoke') {
    if (profile.side === 'local' && command.id !== profile.id) throw new Fault('forbidden')
    await manage('revoke', { id: command.id })
    // Stop local requests first even if the other installation is offline.
    const cloudConfirmed =
      profile.side === 'cloud' ||
      (await profile.send({ action: 'revoke' }).then(
        (reply) => reply.kind === 'revoked',
        () => false,
      ))
    return { revoked: true, cloudConfirmed }
  }
  if (profile.side === 'cloud') {
    if (command.action !== 'approve') throw new Fault('forbidden')
    await manage('approve', command.terms)
    return command.terms
  }
  if (command.action === 'approve' || ('id' in command && command.id !== profile.id))
    throw new Fault('forbidden')
  const { id } = profile
  if (command.action === 'begin') {
    const issued = profile.simulated
      ? await manage('begin', { id })
      : await manage('issue', profile.challenge(team))
    return profile.challenge(team, typeof issued === 'number' ? issued : undefined)
  }
  if (command.action === 'activate') {
    if (profile.simulated) await manage('begin', { id })
    else await manage('verify', command.terms)
    const terms = await profile.activate(command.terms, team)
    await manage('activate', terms)
    return terms
  }
  await manage('check', { id })
  if (command.action === 'rotate') {
    const terms = await profile.rotate()
    await manage('rotate', terms)
    return terms
  }
  const result = await profile.send({ action: 'balance' })
  if (result.kind !== 'balance') throw new Fault('unavailable')
  await manage('check', { id })
  return result
}
