import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import { CheckoutBook, CheckoutCommand, Pack } from '@crawlfoundry/contracts/checkout'
import { checkout, type Database, type Principal, type Tx } from '@crawlfoundry/database'
import { Fault } from './access.ts'

// Test figures only. No country, tax or settlement policy is inferred
// from a customer's language. Other merchants require separate approval.
const packs = [1000, 2000, 5000, 10000, 20000].map((netCents) => {
  const taxCents = (netCents * 19) / 100
  return Pack.parse({
    netCents,
    taxCents,
    grossCents: netCents + taxCents,
    currency: 'EUR',
    priceVersion: 1,
    taxVersion: 'test-19-v1',
  })
})
function sign(key: Buffer, timestamp: number, body: string) {
  return createHmac('sha256', key)
    .update(String(timestamp) + '.' + body)
    .digest()
}

export type SignedDelivery = { timestamp: number; body: string; signature: string }

// A redirect, browser command or unsigned event cannot post to the ledger.
// Retries have a fresh signature but a stable business event identifier.
export async function receivePayment(db: Database, key: Buffer, delivery: SignedDelivery) {
  const { timestamp, body, signature } = delivery
  if (
    key.length !== 32 ||
    !Number.isSafeInteger(timestamp) ||
    Math.abs(Date.now() - timestamp) > 300000 ||
    Buffer.byteLength(body) > 4096 ||
    !/^[0-9a-f]{64}$/.test(signature) ||
    !timingSafeEqual(Buffer.from(signature, 'hex'), sign(key, timestamp, body))
  )
    throw new Fault('forbidden')
  let event: checkout.PaymentEvent
  try {
    event = checkout.PaymentEvent.parse(JSON.parse(body))
  } catch {
    throw new Fault('invalid_request')
  }
  const digest = createHash('sha256').update(JSON.stringify(event)).digest('hex')
  return db.entry((tx) => checkout.receive(tx, event, digest))
}

export function samplePayments(db: Database, key?: Buffer) {
  async function book(tx: Tx, organizationId: OrganizationId, page: number) {
    if (!key) throw new Fault('not_found')
    if (!Number.isInteger(page) || page < 1 || page > 10000) throw new Fault('invalid_request')
    const result = CheckoutBook.parse({
      ...(await checkout.list(tx, organizationId, page)),
      packs,
      simulated: true,
    })
    if (result.organizationId !== organizationId) throw new Fault('forbidden')
    return result
  }
  async function act(actor: Principal, organizationId: OrganizationId, raw: CheckoutCommand) {
    if (!key) throw new Fault('not_found')
    if (actor.kind !== 'session' || !actor.expectedAccess) throw new Fault('forbidden')
    const command = CheckoutCommand.parse(raw)
    if (
      command.action === 'create' &&
      !packs.some((p) => JSON.stringify(p) === JSON.stringify(command.pack))
    )
      throw new Fault('conflict')
    const data = await db.write(actor, (tx) => checkout.prepare(tx, organizationId, command))
    if (!data) throw new Fault('conflict')
    if (data.intent) {
      // The disposable merchant generates receipts server-side and does not
      // accept an amount, fee, bank reference or event status from the UI.
      const { intent } = data
      if (command.action !== intent.action || intent.checkoutId !== data.id) throw new Fault('conflict')
      const body = JSON.stringify({
        ...intent,
        eventId: randomUUID(),
        feeCents: intent.action === 'pay' ? Math.ceil((intent.pack.grossCents * 3) / 100) : null,
      })
      const timestamp = Date.now()
      const result = await receivePayment(db, key, {
        timestamp,
        body,
        signature: sign(key, timestamp, body).toString('hex'),
      })
      if (result !== 'ignored' && result !== 'applied') throw new Fault('conflict')
    }
    return { id: data.id, organizationId }
  }
  return { book, act }
}
