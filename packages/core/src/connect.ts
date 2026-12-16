import {
  createPublicKey,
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
import { basis } from './keyword-quote.ts'
import { ceilingCents } from './pricing.ts'
import { providerHttp, ProviderResponse, result as checkedResponse } from './providers/provider-http.ts'

const key = ConnectEnvelope.shape.key
const signature = SignedReply.shape.signature
const bytes = (value: unknown) => Buffer.from(JSON.stringify(['connect-test/v1', value]))
function signed(privateKey: KeyObject, data: unknown) {
  return sign(null, bytes(data), privateKey).toString('base64url')
}
function check(encoded: string, data: unknown, proof: string) {
  const pub = createPublicKey({
    key: Buffer.from(key.parse(encoded), 'base64url'),
    type: 'spki',
    format: 'der',
  })
  if (
    pub.asymmetricKeyType !== 'ed25519' ||
    !verify(null, bytes(data), pub, Buffer.from(signature.parse(proof), 'base64url'))
  )
    throw new Fault('forbidden')
}
function keys() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const encoded = publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')
  return { privateKey, encoded, keyHash: digest(encoded) }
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

// Keys exist only in the two disposable processes. Never accept a URL,
// a supplier credential or a payer from the requesting browser or worker.
export function connectTestClient(origin: string, pinnedServerKey: string) {
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || new URL(origin).origin !== origin)
    throw new Error('Expected the local test relay')
  key.parse(pinnedServerKey)
  const transport = providerHttp(origin, 8000, false)
  let identity = keys()
  const id = randomUUID(),
    installation = randomUUID()
  const rates = testCard(id)
  async function send(call: ConnectCall, signal?: AbortSignal) {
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
        url: origin + '/api/v1/connect-test',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'ConnectTest ' + signed(identity.privateKey, request),
        },
        body: JSON.stringify({ key: identity.encoded, request }),
      },
      SignedReply,
    ).catch((error: unknown) => {
      throw new Fault(
        error instanceof ProviderResponse && error.status === 403 ? 'forbidden' : 'unavailable',
      )
    })
    check(pinnedServerKey, [request.nonce, result.reply], result.signature)
    return result.reply
  }
  function challenge() {
    const issuedAt = Date.now()
    return Challenge.parse({
      id,
      installation,
      keyHash: identity.keyHash,
      service: 'keyword-metrics-test',
      priceVersion: 1,
      issuedAt,
      expiresAt: issuedAt + 86400000,
    })
  }
  async function activate(terms: Consent) {
    if (terms.id !== id || terms.installation !== installation || terms.keyHash !== identity.keyHash)
      throw new Fault('forbidden')
    const reply = await send({ action: 'redeem', dailyLimit: terms.dailyLimit })
    if (reply.kind !== 'approved' || !isDeepStrictEqual(reply.terms, terms)) throw new Fault('conflict')
    return reply.terms
  }
  async function rotate() {
    const next = keys()
    const reply = await send({ action: 'rotate', next: next.keyHash })
    if (reply.kind !== 'approved' || reply.terms.keyHash !== next.keyHash || reply.terms.id !== id)
      throw new Fault('conflict')
    identity = next
    return reply.terms
  }
  return { side: 'local' as const, id, rates, challenge, send, activate, rotate }
}
export type ConnectClient = ReturnType<typeof connectTestClient>

// The example source receives search terms and market only. It has no
// general HTTP transport and cannot select a destination or vendor account.
export function connectTestCloud(
  measure: (input: Pick<MetricsRequest, 'market' | 'language' | 'phrases'>) => Promise<unknown>,
) {
  const identity = keys()
  const rates = testCard(randomUUID())
  async function handle(db: Database, request: RelayRequest, keyHash: string) {
    const call = request.call
    const control = (command: ConnectCall) =>
      db.entry((tx) => connect.control(tx, { ...request, call: command }, keyHash))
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
  async function relay(db: Database, envelope: z.infer<typeof ConnectEnvelope>, authorization: string) {
    const { key, request } = envelope
    if (!authorization.startsWith('ConnectTest ') || Math.abs(Date.now() - request.at) > 30000)
      throw new Fault('forbidden')
    try {
      check(key, request, authorization.slice(12))
    } catch {
      throw new Fault('forbidden')
    }
    const reply = ConnectReply.parse(await handle(db, request, digest(key)).catch(connect.relayError))
    return { reply, signature: signed(identity.privateKey, [request.nonce, reply]) }
  }
  return {
    side: 'cloud' as const,
    publicKey: identity.encoded,
    relay,
    cleanup: (db: Database) => db.entry(connect.cleanup),
  }
}
export type ConnectTest = ConnectClient | ReturnType<typeof connectTestCloud>

export async function connectAction(
  db: Database,
  actor: Principal,
  team: OrganizationId,
  profile: ConnectTest,
  command: ConnectAction,
): Promise<ConnectResult> {
  if (actor.kind !== 'session' || !actor.expectedAccess) throw new Fault('forbidden')
  const manage = async (action: string, terms: Consent | { id: string }) => {
    const ok = await db.write(actor, async (tx) => {
      const org = await organizations.info(tx, team)
      if (!org || org.role !== 'owner' || org.accessRevision !== actor.expectedAccess)
        throw new Fault('forbidden')
      return connect.manage(tx, team, org.accessRevision, org.revision, profile.side, action, terms)
    })
    if (!ok) throw new Fault('conflict')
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
    await manage('begin', { id })
    return profile.challenge()
  }
  if (command.action === 'activate') {
    await manage('begin', { id })
    const terms = await profile.activate(command.terms)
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
