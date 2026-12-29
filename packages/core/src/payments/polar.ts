import { z } from 'zod'
import { ProviderError } from '../fault.ts'
import { asJson, ProviderResponse, result, type Transport } from '../providers/provider-http.ts'
import { failure, outcome, refundFailure, type ReadRight } from './provider.ts'
import type { Account, Inspection, Order, PaymentProvider, Snapshot } from './provider.ts'
import { bodyDigest, openPolar } from './webhook.ts'

// Polar sells to the customer: it sets the tax, takes the money and writes the
// invoice. We only name the net amount. Fields read here are the ones documented
// for API version 2026-10, everything else in an answer is ignored.
export const hosts = { live: 'https://api.polar.sh', test: 'https://sandbox-api.polar.sh' } as const
const id = z.uuid()
const instant = z.iso.datetime({ offset: true }).transform((value) => Date.parse(value))
const cents = z.int().nonnegative()
const Organization = z.object({
  id,
  status: z.string(),
  default_presentment_currency: z
    .string()
    .regex(/^[a-z]{3}$/i)
    .toLowerCase()
    .optional(),
})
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

export const polarLists = ['checkouts', 'orders', 'refunds', 'disputes'] as const
const MarkedProduct = Product.extend({ metadata: z.record(z.string(), z.unknown()).nullish() })
const EndpointSecret = z.object({ secret: z.string().nullish() })
const Endpoint = EndpointSecret.extend({
  id,
  url: z.string(),
  format: z.string(),
  events: z.array(z.string()),
  enabled: z.boolean(),
})
const Choice = Product.extend({ name: z.string() })
// Foreign text: one line without control or direction characters.
const plain = (text: string) => text.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Z}]+/gu, ' ').trim()
export function polar(transport: Transport): PaymentProvider {
  const call = <T>(
    account: Pick<Account, 'mode' | 'secret' | 'signal'>,
    path: string,
    schema: { parse: (value: unknown) => T },
    body?: unknown,
    method?: 'PATCH',
  ) => {
    const json = body === undefined ? undefined : asJson(body)
    return result(
      transport,
      {
        url: hosts[account.mode] + path,
        signal: account.signal,
        ...(json && { body: json.body }),
        ...(method && { method }),
        headers: {
          ...json?.headers,
          authorization: 'Bearer ' + account.secret,
          'polar-version': '2026-10',
        },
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
  const ensureProduct: NonNullable<PaymentProvider['ensureProduct']> = async (
    account,
    name,
    currency,
  ) => {
    let writing = false
    try {
      const query = new URLSearchParams({
        organization_id: account.reference,
        is_archived: 'false',
        is_recurring: 'false',
      })
      const all = await every(account, '/v1/products/?' + query.toString(), MarkedProduct)
      const ours = (p: z.infer<typeof MarkedProduct>) =>
        p.organization_id === account.reference &&
        !p.is_archived &&
        !p.is_recurring &&
        p.metadata?.crawl_foundry_product === account.id
      const found = all.find(ours)
      if (found) return { value: found.id, reason: null }
      if (!currency) throw new ProviderError('invalid')
      // Only the catalog needs the default currency. Every checkout overrides the price in EUR.
      const currencies = currency === 'eur' ? ['eur'] : ['eur', currency]
      writing = true
      const made = await call(account, '/v1/products/', MarkedProduct, {
        name,
        prices: currencies.map((price_currency) => ({
          amount_type: 'fixed',
          price_amount: 1000,
          price_currency,
        })),
        recurring_interval: null,
        metadata: { crawl_foundry_product: account.id },
      })
      if (!ours(made)) throw new ProviderError('invalid')
      return { value: made.id, reason: null }
    } catch (error) {
      return {
        value: null,
        reason: failure(error, writing ? 'missing_products_write' : 'missing_products_read'),
      }
    }
  }
  const ensureHook: PaymentProvider['ensureHook'] = async (account, url, events) => {
    const path = '/v1/webhooks/endpoints'
    let writing = false
    try {
      const all = await every(account, path + '?organization_id=' + account.reference, Endpoint)
      writing = true
      const found = all.find((item) => item.url === url)
      const required = [...new Set([...(found?.events ?? []), ...events])]
      const settings = { format: 'raw', events: required }
      const hook = found
        ? await call(account, path + '/' + found.id, Endpoint, { ...settings, enabled: true }, 'PATCH')
        : await call(account, path, Endpoint, { url, ...settings })
      if (
        (found && hook.id !== found.id) ||
        hook.url !== url ||
        !hook.enabled ||
        hook.format !== 'raw' ||
        !required.every((event) => hook.events.includes(event))
      )
        throw new ProviderError('invalid')
      // Polar reveals the secret only on creation and reset.
      const { secret } = found
        ? await call(account, path + '/' + hook.id + '/secret', EndpointSecret, undefined, 'PATCH')
        : hook
      if (!secret || !/^[!-~]{8,1024}$/.test(secret)) throw new ProviderError('invalid')
      return { value: secret, reason: null }
    } catch (error) {
      return {
        value: null,
        reason: failure(error, writing ? 'missing_webhooks_write' : 'missing_webhooks_read'),
      }
    }
  }
  const refunds = async (account: Account, order: string) =>
    (await every(account, '/v1/refunds/?order_id=' + order, Refund)).sort(
      (a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : 1),
    )
  const refunded: PaymentProvider['refunded'] = async (account, order, requestIds) => {
    const rows = await refunds(account, id.parse(order))
    return requestIds.find((asked) => rows.some((r) => r.metadata?.[request] === asked)) ?? null
  }
  // Whether nothing is left to return, for example after a refund by hand.
  async function spent(account: Account, payment: string) {
    const order = await call(account, '/v1/orders/' + id.parse(payment), PolarOrder)
    const live = (await refunds(account, order.id)).filter(
      (r) => r.status === 'succeeded' || r.status === 'pending',
    )
    return live.reduce((sum, r) => sum + r.amount, 0) >= order.net_amount
  }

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
      is_business_customer: order.business,
      locale: order.locale,
      success_url: order.successUrl,
      return_url: order.cancelUrl,
      metadata: { [marker]: order.checkoutId },
      ...(details && {
        customer_email: buyer.email,
        ...(order.business && buyer.name && { customer_billing_name: buyer.name }),
        ...(order.business &&
          buyer.country && {
            customer_billing_address: {
              country: buyer.country,
              ...(buyer.street && { line1: buyer.street }),
              ...(buyer.postal && { postal_code: buyer.postal }),
              ...(buyer.city && { city: buyer.city }),
            },
          }),
        ...(order.business && buyer.country && buyer.vatId && { customer_tax_id: buyer.vatId }),
      }),
    }
  }
  const organizations = (account: Pick<Account, 'mode' | 'secret'>) =>
    call(account, '/v1/organizations/?limit=2', page(Organization))
  const inspect: PaymentProvider['inspect'] = async (account) => {
    let right: ReadRight = 'missing_organizations_read'
    try {
      const { items } = await organizations(account)
      const reference = items[0]?.id
      if (items.length !== 1 || !reference || (account.reference && account.reference !== reference))
        return { reason: 'wrong_organization', reference: null, products: [] }
      for (const list of polarLists) {
        right = `missing_${list}_read`
        await call(account, `/v1/${list}/?limit=1`, z.object({ items: z.array(z.unknown()) }))
      }
      right = 'missing_products_read'
      const choices = async (reason?: 'product_archived' | 'product_not_found'): Promise<Inspection> => {
        const query = new URLSearchParams({
          organization_id: reference,
          is_archived: 'false',
          is_recurring: 'false',
          limit: '50',
        })
        const found = await call(account, '/v1/products/?' + query.toString(), page(Choice))
        const products = found.items
          .filter(
            (p) =>
              p.organization_id === reference &&
              p.id !== account.product?.toLowerCase() &&
              !p.is_archived &&
              !p.is_recurring,
          )
          .slice(0, 50)
          .map(({ id, name }) => ({ id, name: plain(name) || id }))
        if (products.some((p) => p.name.includes(account.secret))) throw new ProviderError('invalid')
        return {
          reference,
          defaultCurrency: items[0]!.default_presentment_currency,
          reason: reason ?? (products.length ? 'product_required' : 'no_products'),
          products: products.map(({ id, name }) => ({ id, name: [...name].slice(0, 200).join('') })),
        }
      }
      if (!account.product) return await choices()
      const product = await call(account, '/v1/products/' + account.product, Product).catch(
        (error: unknown) => {
          if (missing(error)) return null
          throw error
        },
      )
      const reason =
        !product || product.id !== account.product.toLowerCase()
          ? 'product_not_found'
          : product.organization_id !== reference
            ? 'wrong_organization'
            : product.is_archived
              ? 'product_archived'
              : product.is_recurring
                ? 'product_subscription'
                : null
      if (reason === 'product_not_found' || reason === 'product_archived') return await choices(reason)
      return { reference, reason, products: [] }
    } catch (error) {
      return { reason: failure(error, right), reference: null, products: [] }
    }
  }
  return {
    async identify(account) {
      const { items } = await organizations(account)
      if (items.length !== 1) throw new ProviderError('invalid')
      return items[0]!.id
    },
    inspect,
    ensureProduct,
    ensureHook,
    probe: async (account) => outcome((await inspect(account)).reason),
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
      const key = openPolar(secret, headers, body, now)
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
    async refund(account, { requestId, paymentId, netCents }, send) {
      // Polar has no idempotency key. An empty list after a lost reply does not
      // rule out an earlier write. Only the first send in a round may leave.
      if (await refunded(account, paymentId, [requestId])) return 'found'
      if ((await send()) === null) return 'absent'
      try {
        await call(account, '/v1/refunds/', Refund, {
          order_id: paymentId,
          reason: 'customer_request',
          amount: netCents,
          revoke_benefits: false,
          metadata: { [request]: requestId },
        })
        return 'created'
      } catch (error) {
        const refusal = refundFailure(error)
        // Polar uses 403 for both, a missing right and an order without a rest.
        return refusal === 'missing_refunds_write' &&
          (await spent(account, paymentId).catch(() => false))
          ? 'refused'
          : refusal
      }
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
