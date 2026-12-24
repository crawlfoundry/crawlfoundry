import { createHash } from 'node:crypto'
import { z } from 'zod'
import { ProviderError } from '../fault.ts'
import { ProviderResponse, result, type Transport } from '../providers/provider-http.ts'
import type { Account, Order, PaymentProvider, Snapshot } from './provider.ts'
import { bodyDigest, openStripe } from './webhook.ts'

// Stripe only takes the payment. We are the seller: tax and total are fixed at the
// order and the invoice is ours. Fields read here are the ones documented for the
// version below, everything else in an answer is ignored.
const host = 'https://api.stripe.com'
const version = '2026-12-16.endive'
const cents = z.int().nonnegative()
const instant = z
  .int()
  .positive()
  .transform((seconds) => seconds * 1000)
const metadata = z.record(z.string(), z.string()).nullish()
const reference = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_[A-Za-z0-9_]{1,190}$`))
const Session = z.object({
  id: reference('cs'),
  livemode: z.boolean(),
  status: z.enum(['open', 'complete', 'expired']).nullable(),
  payment_status: z.string(),
  url: z.url({ protocol: /^https$/ }).nullish(),
  metadata,
})
const Charge = z.object({
  created: instant,
  amount: cents,
  currency: z.string(),
  payment_method_details: z.object({ type: z.string() }).nullish(),
  balance_transaction: z.object({ fee: z.int(), currency: z.string() }).nullish(),
})
const PaidSession = Session.extend({
  payment_intent: z
    .object({ id: reference('pi'), status: z.string(), latest_charge: Charge.nullish() })
    .nullish(),
})
const Refund = z.object({
  id: z.string(),
  created: instant,
  status: z.string().nullable(),
  amount: cents,
  metadata,
})
const Dispute = z.object({
  id: z.string(),
  created: instant,
  status: z.string(),
  amount: cents,
})
const page = <T extends z.ZodType>(item: T) => z.object({ data: z.array(item), has_more: z.boolean() })
const Message = z.object({
  id: reference('evt'),
  type: z.string().max(100),
  data: z.object({ object: z.object({ id: z.string(), payment_intent: z.string().nullish() }) }),
})
const marker = 'crawl_foundry_checkout'
const request = 'crawl_foundry_refund'
const id = z.uuid()
const missing = (error: unknown) => {
  if (error instanceof ProviderResponse && error.status === 404) return undefined
  throw error
}

type Form = { [name: string]: string | number | boolean | undefined | Form | Form[] }
// Stripe reads forms, with brackets for everything nested.
function encode(form: Form, out = new URLSearchParams(), prefix = '') {
  for (const [name, value] of Object.entries(form)) {
    const key = prefix ? `${prefix}[${name}]` : name
    if (value === undefined) continue
    if (typeof value === 'object') encode(value as Form, out, key)
    else out.append(key, String(value))
  }
  return out
}

export function stripe(transport: Transport): PaymentProvider {
  const call = <T>(
    { secret }: Pick<Account, 'secret'>,
    path: string,
    schema: { parse: (value: unknown) => T },
    form?: Form,
    key?: string,
  ) =>
    result(
      transport,
      {
        url: host + path,
        ...(form && { body: encode(form).toString() }),
        headers: {
          authorization: 'Bearer ' + secret,
          'stripe-version': version,
          ...(form && { 'content-type': 'application/x-www-form-urlencoded' }),
          ...(key && { 'idempotency-key': key }),
        },
      },
      schema,
    )
  async function every<T extends z.ZodType<{ id: string }>>(account: Account, path: string, item: T) {
    const out: z.output<T>[] = []
    let after = ''
    // One purchase never has thousands of refunds. The bound only stops a loop.
    for (let number = 1; number <= 20; number++) {
      const found = await call(account, `${path}&limit=100${after}`, page(item))
      out.push(...found.data)
      const last = found.data.at(-1)
      if (!found.has_more || !last) return out
      after = '&starting_after=' + encodeURIComponent(last.id)
    }
    throw new ProviderError('invalid')
  }
  const refunds = async (account: Account, payment: string) =>
    (await every(account, '/v1/refunds?payment_intent=' + payment, Refund)).sort(
      (a, b) => a.created - b.created || (a.id < b.id ? -1 : 1),
    )
  const refunded: PaymentProvider['refunded'] = async (account, payment, requestIds) =>
    (await refunds(account, reference('pi').parse(payment))).some((r) =>
      requestIds.includes(r.metadata?.[request] ?? ''),
    )
  const whoami = (account: Pick<Account, 'secret'>) =>
    call(account, '/v1/account', z.object({ id: z.string(), charges_enabled: z.boolean().nullish() }))
  // A key says itself whether it moves real money.
  const fits = ({ secret, mode }: Pick<Account, 'secret' | 'mode'>) =>
    new RegExp(`^[sr]k_${mode}_`).test(secret)

  function form(order: Order, tax: NonNullable<Order['tax']>): Form {
    const { locale, netCents } = order
    const euro = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' })
    const [net, vat] = [euro.format(netCents / 100), euro.format(tax.cents / 100)]
    const own = {
      [marker]: order.checkoutId,
      net_cents: netCents,
      tax_cents: tax.cents,
      tax_version: tax.version,
    }
    return {
      mode: 'payment',
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'eur',
            unit_amount: netCents + tax.cents,
            product_data: {
              name: locale === 'de' ? 'Guthaben Crawl Foundry' : 'Crawl Foundry balance',
              description:
                locale === 'de' ? `Netto ${net}, Umsatzsteuer ${vat}` : `Net ${net}, VAT ${vat}`,
            },
          },
        },
      ],
      // The price the buyer has seen stays the price, in euros.
      adaptive_pricing: { enabled: false },
      locale,
      customer_email: order.buyer.email,
      success_url: order.successUrl,
      cancel_url: order.cancelUrl,
      client_reference_id: order.checkoutId,
      metadata: own,
      payment_intent_data: { metadata: own },
    }
  }
  return {
    async identify(account) {
      if (!fits(account)) throw new ProviderError('invalid')
      return (await whoami(account)).id
    },
    async probe(account) {
      if (!fits(account)) return 'invalid'
      try {
        const own = await whoami(account)
        if (own.id !== account.reference || (account.mode === 'live' && own.charges_enabled !== true))
          return 'invalid'
        // Every right the later reads need, so a missing one shows up here. Whether a
        // restricted key may also write only shows with the first purchase.
        for (const list of [
          'checkout/sessions',
          'payment_intents',
          'charges',
          'balance_transactions',
          'refunds',
          'disputes',
        ])
          await call(account, `/v1/${list}?limit=1`, z.object({ data: z.array(z.unknown()) }))
        return 'ok'
      } catch (error) {
        if (!(error instanceof ProviderError)) throw error
        return error.issue === 'access' ? 'auth' : error.issue === 'invalid' ? 'invalid' : 'unavailable'
      }
    },
    async open(account, order) {
      if (!order.tax) throw new ProviderError('setup')
      const body = form(order, order.tax)
      // A lost answer returns the same page. Changed details need a new key.
      const key =
        order.checkoutId + ':' + createHash('sha256').update(JSON.stringify(body)).digest('hex')
      const made = await call(account, '/v1/checkout/sessions', Session, body, key)
      if (!made.url) throw new ProviderError('invalid')
      return { reference: made.id, url: made.url }
    },
    async resume(account, session) {
      const found = await call(
        account,
        '/v1/checkout/sessions/' + reference('cs').parse(session),
        Session,
      )
      return found.status === 'open' ? (found.url ?? undefined) : undefined
    },
    verify(secret, headers, body, now) {
      if (!openStripe(secret, headers, body, now)) return 'refused'
      let message: z.infer<typeof Message>
      try {
        message = Message.parse(JSON.parse(body))
      } catch {
        return 'other'
      }
      const { id: key, type, data } = message
      const { id: object, payment_intent: payment } = data.object
      const target = type.startsWith('checkout.session.')
        ? reference('cs').safeParse(object).data
        : type.startsWith('refund.') || type.startsWith('charge.dispute.')
          ? payment && 'order:' + payment
          : undefined
      return target ? { key, kind: type, object: target, digest: bodyDigest(body) } : 'other'
    },
    async read(account, object) {
      let session: string | undefined = object
      if (object.startsWith('order:')) {
        const payment = reference('pi').parse(object.slice(6))
        const { data } = await call(
          account,
          '/v1/checkout/sessions?limit=1&payment_intent=' + payment,
          page(Session),
        )
        session = data[0]?.id
        if (!session) return undefined
      }
      const expand = new URLSearchParams({
        'expand[]': 'payment_intent.latest_charge.balance_transaction',
      })
      const found = await call(
        account,
        `/v1/checkout/sessions/${reference('cs').parse(session)}?${expand.toString()}`,
        PaidSession,
      ).catch(missing)
      const own = found?.metadata
      const ours = id.safeParse(own?.[marker])
      if (!found || !own || !ours.success || found.livemode !== (account.mode === 'live'))
        return undefined
      const empty: Snapshot = {
        checkoutId: ours.data,
        taxVersion: own.tax_version ?? '',
        state: 'processing',
        payment: null,
        refunds: [],
        failedRefunds: [],
        disputes: [],
      }
      const payment = found.payment_intent
      const charge = payment?.latest_charge
      if (found.payment_status !== 'paid' || payment?.status !== 'succeeded' || !charge) {
        // A bank debit is complete before it is paid, and may still bounce.
        const bounced = payment?.status === 'requires_payment_method' || payment?.status === 'canceled'
        return {
          ...empty,
          state:
            found.status === 'complete'
              ? bounced
                ? 'failed'
                : 'processing'
              : (found.status ?? 'processing'),
        }
      }
      const returned = await refunds(account, payment.id)
      const disputes = await every(account, '/v1/disputes?payment_intent=' + payment.id, Dispute)
      const ref = (value: z.infer<typeof Refund>) => {
        const requestId = id.safeParse(value.metadata?.[request]).data
        return requestId && { requestId }
      }
      const cost = charge.balance_transaction
      const fee = cost?.currency === 'eur' ? cost.fee : 0
      return {
        ...empty,
        state: 'paid',
        payment: {
          id: payment.id,
          at: charge.created,
          // Paid is what the charge says. What was ordered stays with the order, so
          // any difference is found when booking.
          money: {
            netCents: z.coerce.number().pipe(cents).parse(own.net_cents),
            taxCents: z.coerce.number().pipe(cents).parse(own.tax_cents),
            grossCents: charge.amount,
          },
          currency: charge.currency.toUpperCase(),
          feeCents: fee > 0 && fee <= charge.amount ? fee : null,
          method: charge.payment_method_details?.type ?? null,
        },
        refunds: returned
          .filter((r) => r.status === 'succeeded' && r.amount > 0)
          .map((r) => ({ id: r.id, at: r.created, grossCents: r.amount, ...ref(r) })),
        failedRefunds: returned
          .filter((r) => r.status === 'failed' || r.status === 'canceled')
          .map((r) => ({ id: r.id, at: r.created, ...ref(r) })),
        disputes: disputes.map((d) => ({
          id: d.id,
          at: d.created,
          // Stripe does not say when a case was closed.
          closedAt: null,
          grossCents: d.amount,
          state:
            d.status === 'won' || d.status === 'lost'
              ? d.status
              : // Early warnings, prevented cases and unknown states move no money.
                [
                    'needs_response',
                    'under_review',
                    'appeal_needs_response',
                    'appeal_under_review',
                  ].includes(d.status)
                ? 'open'
                : 'inquiry',
        })),
      }
    },
    refunded,
    async refund(account, { requestId, paymentId, grossCents }, send) {
      // Stripe forgets the key after a day. The marker finds an order of any round.
      if (await refunded(account, paymentId, [requestId])) return 'found'
      const round = await send()
      if (round === null) return 'absent'
      try {
        await call(
          account,
          '/v1/refunds',
          Refund,
          {
            payment_intent: paymentId,
            amount: grossCents,
            reason: 'requested_by_customer',
            metadata: { [request]: requestId },
          },
          // Stripe repeats its first answer to a key, also a refusal.
          round ? `${requestId}:${round}` : requestId,
        )
        return 'found'
      } catch (error) {
        if (!(error instanceof ProviderResponse)) throw error
        const { status, kind } = error
        if (status === 401 || status === 429) return 'skipped'
        // Everything else, also 403 and an answer nobody can read, leaves it open.
        if (
          [400, 402, 404].includes(status) &&
          (kind === 'invalid_request_error' || kind === 'card_error')
        )
          return 'refused'
        throw error
      }
    },
    // We are the seller, so the invoice never comes from Stripe.
    document: () => Promise.resolve({ state: 'none' }),
  }
}
