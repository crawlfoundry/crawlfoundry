import { randomBytes, randomUUID } from 'node:crypto'
import { ProviderResponse, type ProviderRequest, type Transport } from '../providers/provider-http.ts'
import { polar } from './polar.ts'
import type { PaymentProvider } from './provider.ts'
import { signStandard } from './webhook.ts'

// Polar as the documentation describes it, in memory. Tests and the disposable
// demo run the real adapter against it, so no test key and no network is needed.
// It never talks to Polar and no money moves.
const uuid = () => randomUUID()
type Row = Record<string, unknown> & { id: string; created_at: string }
// The same adapter. Only the payment page is replaced by one of this app.
export function withPage(real: PaymentProvider, page?: (checkout: string) => string): PaymentProvider {
  if (!page) return real
  return {
    ...real,
    open: async (account, order) => {
      const made = await real.open(account, order)
      return { ...made, url: page(made.reference) }
    },
    resume: async (account, session) =>
      (await real.resume(account, session)) === undefined ? undefined : page(session),
  }
}
export type PolarSimulator = ReturnType<typeof polarSimulator>

export function polarSimulator({ taxRate = 19 }: { taxRate?: number } = {}) {
  const organization = uuid()
  const product = uuid()
  const key = 'polar_oat_simulated_' + randomBytes(12).toString('hex')
  const checkouts = new Map<string, Row>()
  const orders = new Map<string, Row>()
  const refunds = new Map<string, Row>()
  const disputes = new Map<string, Row>()
  const invoices = new Set<string>()
  const requests: { method: string; path: string }[] = []
  // Set by a test to answer the next requests with this status instead.
  const faults: number[] = []
  // Set by a test: the next refunds start in this state instead of succeeding.
  const refundStates: string[] = []
  const stamp = () => new Date().toISOString()
  const list = (rows: Iterable<Row>, args: URLSearchParams) => {
    const items = [...rows].filter((row) =>
      ['checkout_id', 'order_id'].every((name) => !args.has(name) || row[name] === args.get(name)),
    )
    return { items, pagination: { total_count: items.length, max_page: items.length ? 1 : 0 } }
  }
  function found(rows: Map<string, Row>, id: string | undefined) {
    const row = rows.get(id ?? '')
    if (!row) throw new ProviderResponse(404)
    return row
  }
  function create(body: Record<string, unknown>) {
    const prices = body.prices as Record<string, { price_amount: number; price_currency: string }[]>
    const price = prices[product]?.[0]
    if (!price || (body.products as string[])[0] !== product) throw new ProviderResponse(422)
    if (typeof body.customer_tax_id === 'string' && body.customer_tax_id.startsWith('XX'))
      throw new ProviderResponse(422)
    const id = uuid()
    const row = {
      id,
      created_at: stamp(),
      status: 'open',
      url: 'https://sandbox.polar.sh/checkout/' + id,
      organization_id: organization,
      payment_method_type: null,
      metadata: body.metadata,
      net: price.price_amount,
      currency: price.price_currency,
      success_url: body.success_url,
      return_url: body.return_url,
    }
    checkouts.set(id, row)
    return row
  }
  // What has not gone back yet.
  function left(order: Row) {
    const live = [...refunds.values()].filter(
      (r) => r.order_id === order.id && r.status !== 'failed' && r.status !== 'canceled',
    )
    const sum = (field: string) => live.reduce((total, r) => total + Number(r[field]), 0)
    return {
      net: Number(order.net_amount) - sum('amount'),
      tax: Number(order.tax_amount) - sum('tax_amount'),
    }
  }
  function giveBack(body: Record<string, unknown>) {
    const order = found(orders, String(body.order_id))
    const net = Number(body.amount)
    const { net: netLeft, tax: taxLeft } = left(order)
    if (!(net > 0) || net > netLeft) throw new ProviderResponse(422)
    const share = Math.round((net * Number(order.tax_amount)) / Number(order.net_amount))
    const row = {
      id: uuid(),
      created_at: stamp(),
      modified_at: null,
      status: refundStates.shift() ?? 'succeeded',
      amount: net,
      tax_amount: net === netLeft ? taxLeft : Math.min(share, taxLeft),
      order_id: order.id,
      metadata: body.metadata ?? {},
    }
    refunds.set(row.id, row)
    return row
  }
  function answer({ url, method, body, headers }: ProviderRequest): unknown {
    const { origin, pathname, searchParams } = new URL(url)
    const verb = method ?? (body === undefined ? 'GET' : 'POST')
    requests.push({ method: verb, path: pathname })
    const fault = faults.shift()
    if (fault) throw new ProviderResponse(fault)
    if (origin !== 'https://sandbox-api.polar.sh') throw new ProviderResponse(404)
    if (headers?.authorization !== 'Bearer ' + key) throw new ProviderResponse(401)
    const [, , kind, id, more] = pathname.split('/')
    const json = body === undefined ? {} : (JSON.parse(body) as Record<string, unknown>)
    if (kind === 'organizations')
      return { items: [{ id: organization, status: 'active' }], pagination: { max_page: 1 } }
    if (kind === 'products') {
      if (!id) return { items: [{ id: product }], pagination: { max_page: 1 } }
      if (id !== product) throw new ProviderResponse(404)
      return { id, organization_id: organization, is_recurring: false, is_archived: false }
    }
    if (kind === 'checkouts')
      return verb === 'POST'
        ? create(json)
        : id
          ? found(checkouts, id)
          : list(checkouts.values(), searchParams)
    if (kind === 'refunds')
      return verb === 'POST' ? giveBack(json) : list(refunds.values(), searchParams)
    if (kind === 'disputes') return list(disputes.values(), searchParams)
    if (kind === 'orders') {
      if (!id) return list(orders.values(), searchParams)
      const order = found(orders, id)
      if (more !== 'invoice') return order
      if (verb === 'POST') {
        invoices.add(id)
        return null
      }
      if (!invoices.has(id)) throw new ProviderResponse(404)
      return { url: 'https://sandbox.polar.sh/invoice/' + id }
    }
    throw new ProviderResponse(404)
  }
  const send: Transport = (request) =>
    Promise.resolve().then(() => JSON.stringify(answer(request)) ?? '')

  // ---------- What a buyer or a bank does ----------
  function pay(checkout: string, change: Partial<{ net: number; currency: string }> = {}) {
    const row = found(checkouts, checkout)
    const known = [...orders.values()].find((o) => o.checkout_id === checkout)
    if (known) return known.id
    const net = change.net ?? Number(row.net)
    const tax = Math.round((net * taxRate) / 100)
    const id = uuid()
    row.status = 'succeeded'
    row.payment_method_type = 'card'
    orders.set(id, {
      id,
      created_at: stamp(),
      paid: true,
      net_amount: net,
      tax_amount: tax,
      total_amount: net + tax,
      currency: change.currency ?? row.currency,
      checkout_id: checkout,
      platform_fee_amount: 0,
      platform_fee_currency: null,
    })
    return id
  }
  // The buyer proves a tax number later: only the tax goes back.
  function correctTax(order: string) {
    const id = uuid()
    refunds.set(id, {
      id,
      created_at: stamp(),
      modified_at: null,
      status: 'succeeded',
      amount: 0,
      tax_amount: left(found(orders, order)).tax,
      order_id: order,
      metadata: {},
    })
    return id
  }
  // An order of another tool in the same organization.
  function foreignOrder() {
    const checkout = uuid()
    checkouts.set(checkout, {
      id: checkout,
      created_at: stamp(),
      status: 'succeeded',
      url: 'https://sandbox.polar.sh/checkout/' + checkout,
      organization_id: organization,
      metadata: { topup: '999' },
      net: 999,
      currency: 'eur',
    })
    return { order: pay(checkout), checkout }
  }
  function dispute(order: string, status = 'needs_response', id: string = uuid()) {
    const row = found(orders, order)
    const known = disputes.get(id)
    disputes.set(id, {
      id,
      created_at: known?.created_at ?? stamp(),
      modified_at: known ? stamp() : null,
      status,
      amount: row.net_amount,
      tax_amount: row.tax_amount,
      order_id: order,
    })
    return id
  }
  // A signed message as Polar sends it.
  function message(
    secret: string,
    type: string,
    data: { id: string; checkout_id?: string; order_id?: string },
    { id = 'msg_' + uuid(), at = Date.now() } = {},
  ) {
    const body = JSON.stringify({ type, timestamp: new Date(at).toISOString(), data })
    const seconds = Math.floor(at / 1000)
    return {
      body,
      headers: {
        'content-type': 'application/json',
        'webhook-id': id,
        'webhook-timestamp': String(seconds),
        'webhook-signature': signStandard(secret, id, seconds, body),
      } as Record<string, string>,
    }
  }
  return {
    key,
    organization,
    product,
    hookSecret: 'whsec_' + randomBytes(24).toString('base64'),
    send,
    providers: (page?: (checkout: string) => string) => ({ polar: withPage(polar(send), page) }),
    pay,
    refund: (order: string, net: number) => giveBack({ order_id: order, amount: net }).id,
    refundTo: (id: string, status: string) =>
      Object.assign(found(refunds, id), { status, modified_at: stamp() }),
    correctTax,
    foreignOrder,
    dispute,
    message,
    checkout: (id: string) => checkouts.get(id),
    refunds,
    requests,
    faults,
    refundStates,
  }
}
