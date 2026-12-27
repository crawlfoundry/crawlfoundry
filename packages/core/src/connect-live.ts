import { join } from 'node:path'
import { z } from 'zod'
import { ConnectReply, type RelayRequest } from '@crawlfoundry/contracts/connect'
import { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { connectProfile, type ConnectProfile } from './connect-profile.ts'
import { connect, type Database } from '@crawlfoundry/database'
import { digest, Fault } from './access.ts'
import { relayModels } from './platform-catalog.ts'
import { connectPeer, connectIdentity, connectRelay } from './connect.ts'
import { connectInvoice, reviewInvoice } from './connect-supplier.ts'
import { basis } from './keyword-quote.ts'
import { ceilingCents } from './pricing.ts'
import { readSupplierSecret } from './market-supplier-secret.ts'
import { connectMetricsAccount } from './providers/dataforseo-client.ts'
import { products } from './providers/dataforseo-products.ts'
import { providerHttp, type Transport } from './providers/provider-http.ts'
import { purchasing, serviceStop, type Purchase } from './purchase-stop.ts'

function tariff(config: ConnectProfile) {
  return RateCard.parse({
    accountId: config.id,
    // Legacy storage marker for the remote payer. Simulation is independent.
    connectTest: true,
    channel: 'connect',
    simulated: false,
    priceVersion: config.priceVersion,
    validUntil: config.agreement.validUntil,
    riskLimitCents: config.riskLimitCents,
    eurPerUsd: config.eurPerUsd,
    metricsBase: products.metrics.baseUsd,
    metricsEach: products.metrics.rowUsd,
    serp10: '0',
    serp100: '0',
  })
}

// The stored grant is also the cache scope. Reusing the mount's ID with
// another tenant, pin, tariff or key must never reopen a prior grant.
function grantId(config: Extract<ConnectProfile, { side: 'local' }>, keyHash: string) {
  const hash = digest(
    JSON.stringify([
      config.id,
      config.epoch,
      config.origin,
      config.organizationId,
      config.relayOrigin,
      config.relayKey,
      keyHash,
    ]),
  )
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    '8' + hash.slice(13, 16),
    'a' + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join('-')
}

function cloudHandler(
  config: Extract<ConnectProfile, { side: 'cloud' }>,
  rates: RateCard,
  send?: Transport,
) {
  const { account, approvedLoginHash, payer } = config
  // The relay verifies the signature over these terms before calling handle.
  // Neither a client field nor an invoice can supply the historical tariff.
  const tariff = {
    payer,
    reference: config.agreement.reference,
    validUntil: config.agreement.validUntil,
    accountHash: approvedLoginHash,
    priceVersion: rates.priceVersion,
    eurPerUsd: rates.eurPerUsd,
    metricsBase: rates.metricsBase,
    metricsEach: rates.metricsEach,
  }
  const supplier = connectMetricsAccount(account, send)
  const review = async (db: Database) => {
    if (rates.validUntil <= Date.now()) return
    const scope = [payer, config.agreement.reference, approvedLoginHash, rates.priceVersion] as const
    const pending = await db.entry((tx) => connect.review(tx, ...scope))
    if (!pending) return
    const invoice = await reviewInvoice(
      supplier,
      rates,
      pending,
      () => db.entry((tx) => connect.reviewAllowed(tx, pending.sale, ...scope)),
      serviceStop(db),
    )
    if (invoice) await db.entry((tx) => connect.finish(tx, pending.sale, invoice))
  }
  const run = async (db: Database, request: RelayRequest, keyHash: string, purchase: Purchase) => {
    const call = request.call
    const control = (command: RelayRequest['call']) =>
      db.entry((tx) => connect.control(tx, { ...request, call: command }, keyHash, tariff))
    if (
      call.action === 'agent-models' ||
      call.action === 'balance-status' ||
      call.action === 'balance'
    ) {
      const current = ConnectReply.parse(
        await db.entry((tx) => connect.balanceStatus(tx, request, keyHash, config)),
      )
      if (current.kind !== 'balance-status') throw new Fault('unavailable')
      if (call.action === 'balance-status') return current
      if (call.action === 'agent-models') return { kind: 'agent-models', catalog: await relayModels(db) }
      // Older clients cannot express an unreconciled account. Fail closed.
      if (current.availableCents === null) throw new Fault('unavailable')
      return { kind: 'balance', availableCents: current.availableCents }
    }
    // Selling model access is not released (plan 5.4). There is no switch for it.
    if (call.action.startsWith('agent-')) throw new Fault('forbidden')
    if (call.action !== 'metrics') return control(call)
    const price = basis(rates, 'metrics', null, call.phrases.length)
    if (
      rates.validUntil <= Date.now() ||
      call.maximumCents !== price.maximumCents ||
      call.priceVersion !== rates.priceVersion
    )
      throw new Fault('conflict')
    // The service waits for every sale it opened. One that is still being checked ends at once.
    if (!purchase.leave()) throw new Fault('unavailable')
    const sale = await db.entry((tx) =>
      connect.start(
        tx,
        request,
        keyHash,
        digest(JSON.stringify(call)),
        price.maximumCents,
        ceilingCents(price.purchase.totalEur),
        { payer, riskLimit: rates.riskLimitCents, accountHash: approvedLoginHash },
      ),
    )
    if (sale) {
      // Only a new, committed reservation returns a sale ID. Database retries
      // and duplicate submissions never run the paid transport again.
      const authorized = async () =>
        rates.validUntil > Date.now() && db.entry((tx) => connect.allowed(tx, sale, request.grant))
      const invoice = await connectInvoice(
        supplier,
        sale,
        call,
        rates,
        price.purchase.total,
        authorized,
        (tag, metadata, charges) =>
          db.entry((tx) => connect.mark(tx, sale, request.grant, tag, metadata, charges)),
        purchase.stop,
      ).catch(() => null)
      await db.entry((tx) => connect.finish(tx, sale, invoice))
    }
    return control({ action: 'status', operation: call.operation })
  }
  const handle = (db: Database, request: RelayRequest, keyHash: string) =>
    purchasing(db, (purchase) => run(db, request, keyHash, purchase))
  return { handle, review }
}

// Tests substitute the network at this boundary. The mounted server and
// worker never accept an override or credentials from the calling browser.
export function configuredConnect(
  raw: unknown,
  id: string,
  origin: string,
  epoch: string,
  send?: Transport,
) {
  const config = connectProfile(raw, id, origin, epoch)
  const rates = tariff(config)
  const { payer, agreement, priceVersion } = config
  const context = JSON.stringify([
    'connect/v1',
    payer,
    agreement,
    priceVersion,
    rates.eurPerUsd,
    rates.metricsBase,
    rates.metricsEach,
    rates.riskLimitCents,
  ])
  const identity = connectIdentity(config.privateKey, context)
  if (config.side === 'cloud') {
    const { handle, review } = cloudHandler(config, rates, send)
    return connectRelay(
      {
        identity,
        context,
        organizationId: payer,
        priceVersion,
        permit: { ...agreement, accountHash: config.approvedLoginHash },
      },
      handle,
      review,
    )
  }
  return connectPeer({
    origin: config.relayOrigin,
    pinnedServerKey: config.relayKey,
    identity,
    context,
    installation: epoch,
    permit: agreement,
    organizationId: config.organizationId,
    rates: { ...rates, accountId: grantId(config, identity.keyHash) },
    transport: send ?? ((request) => providerHttp(undefined, 35000)(request)),
  })
}

export type LiveConnect = ReturnType<typeof configuredConnect>

export async function mountedConnect(
  env: NodeJS.ProcessEnv,
  origin: string,
  epoch: string,
  directory = '/run/secrets',
) {
  if (env.CF_CONNECT_PROFILE === undefined) return undefined
  try {
    if (env.CF_MARKET_SUPPLIER !== undefined || env.CF_MARKET_MODE !== undefined)
      throw new Error('Conflicting keyword sources')
    const id = z.uuid().parse(env.CF_CONNECT_PROFILE)
    const raw = await readSupplierSecret(join(directory, 'connect'))
    return configuredConnect(raw, id, origin, epoch)
  } catch {
    throw new Error('Invalid or missing Connect configuration for this installation')
  }
}
