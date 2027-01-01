import { randomBytes, randomUUID } from 'node:crypto'
import { ProviderError } from '../fault.ts'
import { ProviderResponse, type ProviderRequest, type Transport } from '../providers/provider-http.ts'
import { stripe } from './stripe.ts'
import { setupFaults, withPage } from './simulator.ts'
import { signStripe } from './webhook.ts'

// Stripe as the documentation describes it, in memory, for tests and the disposable
// demo. It never talks to Stripe and no money moves.
type Row = Record<string, unknown> & { id: string; created: number; payment_intent?: string | null }
export type StripeSimulator = ReturnType<typeof stripeSimulator>
const name = (prefix: string) => prefix + '_' + randomUUID().replaceAll('-', '')
const stamp = () => Math.floor(Date.now() / 1000)
type Tree = { [name: string]: string | Tree }
const refusal = (status: number, type = status < 500 ? 'invalid_request_error' : 'api_error') =>
  new ProviderResponse(status, JSON.stringify({ error: { type } }))
// How Stripe answers a refund. 'executed': the refund exists although the answer is an
// error. 'lost': the answer never arrives.
type RefundFault = { status: number; executed?: boolean } | 'lost'
// a[b][0]=c, as Stripe reads it.
function decode(body: string) {
  const out: Tree = {}
  for (const [key, value] of new URLSearchParams(body)) {
    const path = key.replaceAll(']', '').split('[')
    const last = path.pop()!
    let node = out
    for (const part of path) node = (node[part] ??= {}) as Tree
    node[last] = value
  }
  return out
}

export function stripeSimulator() {
  const account = name('acct')
  const secret = 'sk_test_simulated' + randomBytes(12).toString('hex')
  const setup = setupFaults()
  const endpoints = new Map<string, Row>()
  const sessions = new Map<string, Row>()
  const intents = new Map<string, Row>()
  const refunds = new Map<string, Row>()
  const disputes = new Map<string, Row>()
  // The first answer to an idempotency key is the answer to all, also a refusal or a
  // 500. Only an answer from before execution is not kept.
  const answered = new Map<string, { body: string; answer: unknown }>()
  const requests: { method: string; path: string; key?: string }[] = []
  // Set by a test to answer the next requests with this status, before anything runs.
  const faults: number[] = []
  // Set by a test for the next refunds only.
  const refundFaults: RefundFault[] = []
  // Set by a test: the next refunds start in this state instead of succeeding.
  const refundStates: string[] = []
  function found(rows: Map<string, Row>, id: string | undefined) {
    const row = rows.get(id ?? '')
    if (!row) throw refusal(404)
    return row
  }
  function list(rows: Map<string, Row>, args: URLSearchParams) {
    const payment = args.get('payment_intent')
    const all = [...rows.values()].filter((row) => !payment || row.payment_intent === payment).reverse()
    const start = all.findIndex((row) => row.id === args.get('starting_after')) + 1
    const size = Number(args.get('limit') ?? 10)
    return { data: all.slice(start, start + size), has_more: all.length > start + size }
  }
  function create(form: Tree) {
    const item = (form.line_items as Tree | undefined)?.['0'] as Tree | undefined
    const price = item?.price_data as Tree | undefined
    if (form.mode !== 'payment' || !price || !form.success_url) throw new ProviderResponse(400)
    const id = name('cs_test')
    const row = {
      id,
      created: stamp(),
      livemode: false,
      status: 'open',
      payment_status: 'unpaid',
      url: 'https://checkout.stripe.com/c/pay/' + id,
      metadata: form.metadata ?? {},
      payment_intent: null,
      amount_total: Number(price.unit_amount) * Number(item?.quantity),
      currency: price.currency,
      success_url: form.success_url,
      return_url: form.cancel_url,
    }
    sessions.set(id, row)
    return row
  }
  function giveBack(payment: string, amount: number, metadata: unknown = {}) {
    const charge = found(intents, payment).latest_charge as { amount: number }
    const back = [...refunds.values()]
      .filter((r) => r.payment_intent === payment && r.status !== 'failed')
      .reduce((sum, r) => sum + Number(r.amount), 0)
    if (!(amount > 0) || back + amount > charge.amount) throw refusal(400)
    const status = refundStates.shift() ?? 'succeeded'
    const row = { id: name('re'), created: stamp(), status, amount, payment_intent: payment, metadata }
    refunds.set(row.id, row)
    return row
  }
  function orderRefund(form: Tree, fault: RefundFault | undefined) {
    const status = typeof fault === 'object' ? fault.status : undefined
    if (status && !(typeof fault === 'object' && fault.executed)) return refusal(status)
    try {
      const made = giveBack(form.payment_intent as string, Number(form.amount), form.metadata)
      return status ? refusal(status) : structuredClone(made)
    } catch (error) {
      return error
    }
  }
  // What run throws is not kept, what it returns is, also an error.
  function once(key: string | undefined, body: string, run: () => unknown) {
    const known = key ? answered.get(key) : undefined
    if (known && known.body !== body) throw refusal(400, 'idempotency_error')
    const kept = known?.answer ?? run()
    if (key) answered.set(key, { body, answer: kept })
    if (kept instanceof Error) throw kept
    return kept
  }
  function endpoint(verb: string, path: string, args: URLSearchParams, body?: string) {
    if (verb === 'GET')
      return setup.run('read', () => {
        const page = list(endpoints, args)
        return { ...page, data: page.data.map(({ id, url, metadata }) => ({ id, url, metadata })) }
      })
    if (verb === 'DELETE')
      return setup.run('delete', () => {
        const { id } = found(endpoints, path.split('/')[1])
        endpoints.delete(id)
        return { id, deleted: true }
      })
    return setup.run('hook', () => {
      const form = new URLSearchParams(body)
      const url = form.get('url')
      const accountId = form.get('metadata[crawl_foundry_account]')
      const events = form.getAll('enabled_events[]')
      if (verb !== 'POST' || !url || !accountId || !events.length) throw refusal(422)
      const row = {
        id: name('we'),
        created: stamp(),
        url,
        enabled_events: events,
        metadata: { crawl_foundry_account: accountId },
        secret: 'whsec_' + randomBytes(24).toString('base64url'),
      }
      endpoints.set(row.id, row)
      return row
    })
  }
  function answer({ url, method, body, headers }: ProviderRequest): unknown {
    const { origin, pathname, searchParams } = new URL(url)
    const verb = method ?? (body === undefined ? 'GET' : 'POST')
    const key = headers?.['idempotency-key']
    requests.push({ method: verb, path: pathname, ...(key && { key }) })
    const fault = faults.shift()
    if (fault) throw new ProviderResponse(fault)
    if (origin !== 'https://api.stripe.com') throw new ProviderResponse(404)
    if (headers?.authorization !== 'Bearer ' + secret) throw new ProviderResponse(401)
    if (!headers['stripe-version']) throw new ProviderResponse(400)
    const path = pathname.slice('/v1/'.length)
    if (path.split('/')[0] === 'webhook_endpoints') return endpoint(verb, path, searchParams, body)
    if (verb === 'POST') {
      const form = decode(body ?? '')
      if (path === 'checkout/sessions') return once(key, body ?? '', () => structuredClone(create(form)))
      if (path === 'refunds') {
        const fault = refundFaults.shift()
        // These come before the key is even looked at.
        if (typeof fault === 'object' && [401, 403, 409, 429].includes(fault.status))
          throw refusal(fault.status)
        const made = once(key, body ?? '', () => orderRefund(form, fault))
        if (fault === 'lost') throw new ProviderError('unavailable')
        return made
      }
      throw refusal(404)
    }
    if (path === 'account') return { id: account, charges_enabled: false }
    if (path === 'checkout/sessions') return list(sessions, searchParams)
    if (path.startsWith('checkout/sessions/')) {
      const row = found(sessions, path.split('/')[2])
      return row.payment_intent && searchParams.has('expand[]')
        ? { ...row, payment_intent: intents.get(row.payment_intent) }
        : row
    }
    const lists: Record<string, Map<string, Row>> = {
      refunds,
      disputes,
      payment_intents: intents,
      charges: new Map(),
      balance_transactions: new Map(),
    }
    if (!lists[path]) throw new ProviderResponse(404)
    return list(lists[path], searchParams)
  }
  const send: Transport = (request) => Promise.resolve().then(() => JSON.stringify(answer(request)))

  // ---------- What a buyer or a bank does ----------
  type Way = 'paid' | 'processing' | 'bounced' | 'cancelled'
  // A bank debit is first 'processing', then paid or 'bounced'.
  function pay(session: string, change: { amount?: number; currency?: string; way?: Way } = {}) {
    const row = found(sessions, session)
    if (row.payment_status === 'paid' && row.payment_intent) return row.payment_intent
    const { way = 'paid' } = change
    const id = row.payment_intent ?? name('pi')
    const amount = change.amount ?? Number(row.amount_total)
    const currency = change.currency ?? String(row.currency)
    Object.assign(row, {
      status: 'complete',
      payment_intent: id,
      payment_status: way === 'paid' ? 'paid' : 'unpaid',
      url: null,
    })
    intents.set(id, {
      id,
      created: stamp(),
      status: {
        paid: 'succeeded',
        processing: 'processing',
        bounced: 'requires_payment_method',
        cancelled: 'canceled',
      }[way],
      latest_charge: {
        id: name('ch'),
        created: stamp(),
        amount,
        currency,
        payment_method_details: { type: way === 'paid' ? 'card' : 'sepa_debit' },
        balance_transaction: way === 'paid' ? { fee: Math.round(amount * 0.015) + 25, currency } : null,
      },
    })
    return id
  }
  // A purchase of another tool on the same account.
  function foreignOrder() {
    const { id: checkout } = create(
      decode(
        'mode=payment&success_url=x&line_items[0][quantity]=1&line_items[0][price_data][unit_amount]=999&line_items[0][price_data][currency]=eur&metadata[topup]=999',
      ),
    )
    return { checkout, order: pay(checkout) }
  }
  function dispute(payment: string, status = 'needs_response', id = name('du')) {
    const charge = found(intents, payment).latest_charge as { amount: number }
    disputes.set(id, {
      id,
      created: disputes.get(id)?.created ?? stamp(),
      status,
      amount: charge.amount,
      payment_intent: payment,
    })
    return id
  }
  // A signed message as Stripe sends it.
  function message(
    secret: string,
    type: string,
    object: { id: string; payment_intent?: string | null },
    { id = name('evt'), at = Date.now() } = {},
  ) {
    const seconds = Math.floor(at / 1000)
    const body = JSON.stringify({ id, object: 'event', created: seconds, type, data: { object } })
    return {
      body,
      headers: {
        'content-type': 'application/json',
        'stripe-signature': `t=${seconds},v1=${signStripe(secret, seconds, body)},v0=${'0'.repeat(64)}`,
      } as Record<string, string>,
    }
  }
  return {
    key: secret,
    account,
    endpoints,
    setupFaults: setup.faults,
    hookSecret: 'whsec_' + randomBytes(24).toString('base64url'),
    send,
    providers: (page?: (checkout: string) => string) => ({ stripe: withPage(stripe(send), page) }),
    pay,
    refund: (payment: string, gross: number, metadata?: Record<string, string>) =>
      giveBack(payment, gross, metadata).id,
    refundTo: (id: string, status: string) => Object.assign(found(refunds, id), { status }),
    foreignOrder,
    dispute,
    message,
    // What the simulated payment page shows and where it returns to.
    checkout: (id: string) => sessions.get(id),
    refunds,
    requests,
    faults,
    refundFaults,
    // Stripe keeps a key for at least 24 hours, then the same key is a new request.
    forgetKeys: () => answered.clear(),
    refundStates,
  }
}
