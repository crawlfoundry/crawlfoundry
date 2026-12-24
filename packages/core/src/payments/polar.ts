import { z } from 'zod'
import { ProviderError } from '../fault.ts'
import { asJson, ProviderResponse, result, type Transport } from '../providers/provider-http.ts'
import type { Account, Order, PaymentProvider, Snapshot } from './provider.ts'
import { bodyDigest, openStandard } from './webhook.ts'

// Polar sells to the customer: it sets the tax, takes the money and writes the
// invoice. We only name the net amount. Fields read here are the ones documented
// for API version 2026-10, everything else in an answer is ignored.
export const hosts = { live: 'https://api.polar.sh', test: 'https://sandbox-api.polar.sh' } as const
const id = z.uuid()
const instant = z.iso.datetime({ offset: true }).transform((value) => Date.parse(value))
const cents = z.int().nonnegative()
const Organization = z.object({ id, status: z.string() })
const Product = z.object({
  id,
  organization_id: id,
  is_recurring: z.boolean(),
  is_archived: z.boolean(),
})
const Checkout = z.object({
  id,
  status: z.enum(['open', 'expired', 'confirmed', 'succeeded', 'failed']).catch('confirmed'),
  url: z.url({ protocol: /^https$/ }),
  organization_id: id,
  payment_method_type: z.string().nullish(),
  metadata: z.record(z.string(), z.unknown()),
})
const PolarOrder = z.object({
  id,
  created_at: instant,
  paid: z.boolean(),
  net_amount: z.int(),
  tax_amount: z.int(),
  total_amount: z.int(),
  currency: z.string(),
  checkout_id: id.nullable(),
  platform_fee_amount: z.int().nullish(),
  platform_fee_currency: z.string().nullish(),
})
const Refund = z.object({
  id,
  created_at: instant,
  modified_at: instant.nullable(),
  status: z.enum(['pending', 'succeeded', 'failed', 'canceled']),
  amount: cents,
  tax_amount: cents,
  metadata: z.record(z.string(), z.unknown()).nullish(),
})
const Dispute = z.object({
  id,
  created_at: instant,
  modified_at: instant.nullable(),
  status: z.string(),
  amount: cents,
  tax_amount: cents.nullish(),
})
const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), pagination: z.object({ max_page: z.int().nonnegative() }) })
const Message = z.object({
  type: z.string().max(100),
  data: z.object({
    id: z.string().max(100),
    checkout_id: id.nullish(),
    order_id: id.nullish(),
  }),
})
const marker = 'crawl_foundry_checkout'
const request = 'crawl_foundry_refund'
const missing = (error: unknown) => error instanceof ProviderResponse && error.status === 404
const refusedInput = (error: unknown) => error instanceof ProviderResponse && error.status === 422

export function polar(transport: Transport): PaymentProvider {
  const call = <T>(
    account: Pick<Account, 'mode' | 'secret'>,
    path: string,
    schema: { parse: (value: unknown) => T },
    body?: unknown,
  ) => {
    const json = body === undefined ? undefined : asJson(body)
    return result(
      transport,
      {
        url: hosts[account.mode] + path,
        ...(json && { body: json.body }),
        headers: { ...json?.headers, authorization: 'Bearer ' + account.secret },
      },
      schema,
    )
  }
  async function every<T extends z.ZodType>(account: Account, path: string, item: T) {
    const out: z.output<T>[] = []
    // One purchase never has thousands of refunds. The bound only stops a loop.
    for (let number = 1; number <= 20; number++) {
      const found = await call(account, `${path}&limit=100&page=${number}`, page(item))
      out.push(...found.items)
      if (number >= found.pagination.max_page) return out
    }
    throw new ProviderError('invalid')
  }
  const refunds = async (account: Account, order: string) =>
    (await every(account, '/v1/refunds/?order_id=' + order, Refund)).sort(
      (a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : 1),
    )
  const refunded: PaymentProvider['refunded'] = async (account, order, requestIds) =>
    (await refunds(account, id.parse(order))).some((r) =>
      requestIds.some((asked) => r.metadata?.[request] === asked),
    )

  function form(account: Account, order: Order, details: boolean) {
    const { buyer } = order
    return {
      products: [account.product],
      prices: {
        [account.product!]: [
          {
            amount_type: 'fixed',
            price_amount: order.netCents,
            price_currency: 'eur',
            tax_behavior: 'exclusive',
          },
        ],
      },
      currency: 'eur',
      allow_discount_codes: false,
      require_billing_address: true,
      is_business_customer: true,
      locale: order.locale,
      success_url: order.successUrl,
      return_url: order.cancelUrl,
      metadata: { [marker]: order.checkoutId },
      ...(details && {
        customer_email: buyer.email,
        ...(buyer.name && { customer_billing_name: buyer.name }),
        ...(buyer.country && {
          customer_billing_address: {
            country: buyer.country,
            ...(buyer.street && { line1: buyer.street }),
            ...(buyer.postal && { postal_code: buyer.postal }),
            ...(buyer.city && { city: buyer.city }),
          },
        }),
        ...(buyer.country && buyer.vatId && { customer_tax_id: buyer.vatId }),
      }),
    }
  }
  return {
    async identify(account) {
      const { items } = await call(account, '/v1/organizations/?limit=2', page(Organization))
      // An organization token sees exactly one. A personal token could act elsewhere.
      if (items.length !== 1) throw new ProviderError('invalid')
      return items[0]!.id
    },
    async probe(account) {
      try {
        const { items } = await call(account, '/v1/organizations/?limit=2', page(Organization))
        if (items.length !== 1 || items[0]!.id !== account.reference || !account.product)
          return 'invalid'
        const product = await call(account, '/v1/products/' + account.product, Product)
        if (product.organization_id !== account.reference || product.is_recurring || product.is_archived)
          return 'invalid'
        // Every right the later reads need, so a missing one shows up here.
        for (const list of ['checkouts', 'orders', 'refunds', 'disputes'])
          await call(account, `/v1/${list}/?limit=1`, z.object({ items: z.array(z.unknown()) }))
        return 'ok'
      } catch (error) {
        if (!(error instanceof ProviderError)) throw error
        if (error instanceof ProviderResponse && [401, 403].includes(error.status)) return 'auth'
        return error.issue === 'access' ? 'auth' : error.issue === 'invalid' ? 'invalid' : 'unavailable'
      }
    },
    async open(account, order) {
      if (!account.product) throw new ProviderError('setup')
      const start = (details: boolean) =>
        call(account, '/v1/checkouts/', Checkout, form(account, order, details))
      // Prefilled details only save typing. If Polar refuses them, for example an
      // unknown tax number, the buyer enters them there.
      const made = await start(true).catch((error: unknown) => {
        if (refusedInput(error)) return start(false)
        throw error
      })
      return { reference: made.id, url: made.url }
    },
    async resume(account, session) {
      const found = await call(account, '/v1/checkouts/' + id.parse(session), Checkout)
      return found.status === 'open' ? found.url : undefined
    },
    verify(secret, headers, body, now) {
      const key = openStandard(secret, headers, body, now)
      if (!key) return 'refused'
      let message: z.infer<typeof Message>
      try {
        message = Message.parse(JSON.parse(body))
      } catch {
        return 'other'
      }
      const { type, data } = message
      const family = type.split('.')[0]
      const object =
        family === 'checkout' && id.safeParse(data.id).success
          ? data.id
          : family === 'order'
            ? data.checkout_id
            : family === 'refund' || family === 'dispute'
              ? data.order_id && 'order:' + data.order_id
              : undefined
      return object ? { key, kind: type, object, digest: bodyDigest(body) } : 'other'
    },
    async read(account, object) {
      let session = object
      if (object.startsWith('order:')) {
        const order = await call(account, '/v1/orders/' + id.parse(object.slice(6)), PolarOrder).catch(
          (error: unknown) => {
            if (missing(error)) return undefined
            throw error
          },
        )
        if (!order?.checkout_id) return undefined
        session = order.checkout_id
      }
      const checkout = await call(account, '/v1/checkouts/' + id.parse(session), Checkout).catch(
        (error: unknown) => {
          if (missing(error)) return undefined
          throw error
        },
      )
      const ours = id.safeParse(checkout?.metadata[marker])
      if (!checkout || !ours.success || checkout.organization_id !== account.reference) return undefined
      const empty: Snapshot = {
        checkoutId: ours.data,
        taxVersion: 'polar',
        state: 'processing',
        payment: null,
        refunds: [],
        failedRefunds: [],
        disputes: [],
      }
      const orders = await every(account, '/v1/orders/?checkout_id=' + checkout.id, PolarOrder)
      const paid = orders.filter((order) => order.paid)
      // One session gives one order. Anything else needs a person.
      if (paid.length > 1) throw new ProviderError('invalid')
      const order = paid[0]
      if (!order) {
        const { status } = checkout
        return {
          ...empty,
          state: status === 'confirmed' || status === 'succeeded' ? 'processing' : status,
        }
      }
      const [returned, disputes] = [
        await refunds(account, order.id),
        await every(account, '/v1/disputes/?order_id=' + order.id, Dispute),
      ]
      const ref = (value: z.infer<typeof Refund>) => {
        const found = id.safeParse(value.metadata?.[request])
        return found.success ? found.data : undefined
      }
      const fee = order.platform_fee_currency?.toLowerCase() === 'eur' ? order.platform_fee_amount : 0
      return {
        ...empty,
        state: 'paid',
        payment: {
          id: order.id,
          at: order.created_at,
          money: {
            netCents: order.net_amount,
            taxCents: order.tax_amount,
            grossCents: order.total_amount,
          },
          currency: order.currency.toUpperCase(),
          feeCents: fee && fee > 0 && fee <= order.total_amount ? fee : null,
          method: checkout.payment_method_type ?? null,
        },
        refunds: returned
          .filter((r) => r.status === 'succeeded' && r.amount + r.tax_amount > 0)
          .map((r) => {
            const requestId = ref(r)
            return {
              id: r.id,
              at: r.created_at,
              grossCents: r.amount + r.tax_amount,
              netCents: r.amount,
              ...(requestId && { requestId }),
            }
          }),
        failedRefunds: returned
          .filter((r) => r.status === 'failed' || r.status === 'canceled')
          .map((r) => {
            const requestId = ref(r)
            return { id: r.id, at: r.modified_at ?? r.created_at, ...(requestId && { requestId }) }
          }),
        disputes: disputes.map((d) => ({
          id: d.id,
          at: d.created_at,
          closedAt: d.status === 'won' || d.status === 'lost' ? (d.modified_at ?? d.created_at) : null,
          grossCents: d.amount + (d.tax_amount ?? 0),
          state:
            d.status === 'won' || d.status === 'lost'
              ? d.status
              : // Unknown states hold nothing until Polar reports a known one.
                d.status === 'needs_response' || d.status === 'under_review'
                ? 'open'
                : 'inquiry',
        })),
      }
    },
    refunded,
    async refund(account, { requestId, paymentId, netCents }) {
      // Polar documents no idempotency key. The marker finds an earlier attempt
      // whose answer was lost, and claim_delivery leaves minutes between two attempts.
      if (await refunded(account, paymentId, [requestId])) return 'found'
      await call(account, '/v1/refunds/', Refund, {
        order_id: paymentId,
        reason: 'customer_request',
        amount: netCents,
        revoke_benefits: false,
        metadata: { [request]: requestId },
      })
      return 'found'
    },
    async document(account, paymentId) {
      const path = `/v1/orders/${id.parse(paymentId)}/invoice`
      try {
        const { url } = await call(account, path, z.object({ url: z.url({ protocol: /^https$/ }) }))
        return { state: 'ready', url }
      } catch (error) {
        if (!missing(error)) throw error
      }
      try {
        // The answer has no body. It only starts writing the invoice.
        await transport({
          url: hosts[account.mode] + path,
          method: 'POST',
          headers: { authorization: 'Bearer ' + account.secret },
        })
      } catch (error) {
        // 422: name or address is missing at Polar. 409: it is being written already.
        if (refusedInput(error)) return { state: 'none' }
        if (!(error instanceof ProviderResponse && error.status === 409)) throw error
      }
      return { state: 'pending' }
    },
  }
}
