import type { LinkCall, PartReply, RefusalReason } from '@crawlfoundry/contracts/connect-link'
import { creditCents } from '../ranking-sale.ts'
import { euroCents } from '../supplier-plan.ts'
import { decimal, units } from '../amount.ts'
import { digest } from '../digest.ts'
import { logError, logEvent } from '../log.ts'
import { usdCostCents } from '../pricing.ts'
import { purchasing } from '../purchase-stop.ts'
import { channelCents, markupPercent, purchaseCharge } from '../wallet-purchase.ts'
import { checkRequest, isSold, sold, type Product } from './catalogue.ts'
import type { RelayConfig } from './config.ts'
import { gate } from './gate.ts'
import { connectLinks, type Database } from '@crawlfoundry/database'
import { ownTags, type Outcome, type SupplierAccount } from './supplier.ts'

type Caller = connectLinks.Caller
type LinkState = connectLinks.LinkState
type RelayStore = connectLinks.RelayStore
type SaleView = connectLinks.SaleView
const { Changed } = connectLinks
type Call<A extends LinkCall['action']> = Extract<LinkCall, { action: A }>
const no = (reason: RefusalReason) => ({ state: 'refused' as const, reason })
const hash = (value: unknown) => digest(JSON.stringify(value))
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms).unref())
const add = (amounts: (string | null)[]) =>
  decimal(amounts.reduce((sum, usd) => sum + units(usd ?? '0'), 0n))
const lookupMs = 86_400_000

// What an order costs in the end. Only delivered answers count for the customer.
// An answer nobody collected before the order ran out is free.
export function settlement(sale: SaleView, expired: boolean) {
  const rate = sale.offer.supplier === 'seranking' ? sale.offer.ranking : undefined
  // Credits count only once the installation has collected the answer, also when it gave up early.
  const paid = sale.parts.filter((p) => p.state === 'answered' && (p.served || !(expired || rate)))
  const chargedUsd = add(paid.map((p) => p.costUsd))
  const lost = sale.parts.some((p) => p.state === 'lost')
  // Without a receipt our own maximum keeps counting against our limit.
  const suppliedUsd = add(sale.parts.map((p) => (p.state === 'lost' ? p.maximumUsd : p.costUsd)))
  if (rate) {
    const credits = paid.reduce((sum, p) => sum + (p.usedCredits ?? 0), 0)
    const supply = sale.parts.reduce(
      (sum, p) => sum + (p.state === 'lost' ? (p.maximumCredits ?? 0) : (p.usedCredits ?? 0)),
      0,
    )
    const state = paid.length
      ? ('completed' as const)
      : lost
        ? ('unresolved' as const)
        : ('failed' as const)
    return {
      state,
      chargedUsd: '0',
      credits,
      chargedCents: credits
        ? Math.min(sale.maximumCents, creditCents('connect', credits, rate.eurPer1000Units))
        : 0,
      supplierCents: state === 'unresolved' ? null : euroCents(supply, rate.eurPer1000Units),
    }
  }
  const { chargedCents } = purchaseCharge(
    { channel: 'connect', eurPerUsd: sale.offer.eurPerUsd, maximumCents: sale.maximumCents as never },
    chargedUsd,
  )
  const state = paid.length
    ? ('completed' as const)
    : lost
      ? ('unresolved' as const)
      : ('failed' as const)
  return {
    state,
    chargedUsd,
    chargedCents,
    supplierCents: state === 'unresolved' ? null : usdCostCents(suppliedUsd, sale.offer.eurPerUsd),
  }
}

export function purchases({
  config,
  db,
  store,
  supplier,
  patience = 25_000,
  parallel = [25, 5],
}: {
  config: RelayConfig
  // finishPurchases(db) waits for the answers of this shop.
  db: Database
  store: RelayStore
  supplier: SupplierAccount
  // How long one call waits. The proxy in front ends it after 120 seconds.
  patience?: number
  parallel?: [all: number, each: number]
}) {
  const enter = gate(...parallel)
  const running = new Map<string, Promise<void>>()

  function price(call: Call<'price'>) {
    if (config.rateUntil <= Date.now()) return no('blocked')
    return {
      priceVersion: config.priceVersion,
      maximumCents: call.usd.map((usd) => channelCents('connect', usd, config.eurPerUsd)),
      expiresAt: Math.min(Date.now() + 300_000, config.rateUntil),
    }
  }

  function ranking() {
    const account = config.accounts.seranking
    return account && config.seranking ? store.ranking(account, digest(config.seranking.apiKey)) : null
  }

  async function open(caller: Caller, state: LinkState, call: Call<'open'>) {
    const { operation, product, supplier: seller, usd, maximumCents, priceVersion } = call
    const creditSale = seller === 'seranking'
    const credits = call.credits
    if (creditSale ? !credits || usd !== '0' : credits !== undefined) return no('invalid')
    const body = hash([product, seller, credits ?? usd, maximumCents, priceVersion])
    if (state !== 'active') return no('link')
    const account = config.accounts[seller]
    if (!isSold(product, seller) || !account || (!creditSale && config.rateUntil <= Date.now()))
      return no('blocked')
    const rate = creditSale ? await ranking() : null
    if (creditSale && !rate) return no('blocked')
    if (!creditSale && !units(usd)) return no('invalid')
    // A repetition after a price change still finds its order.
    const known =
      rate && credits
        ? priceVersion === rate.priceVersion &&
          maximumCents === creditCents('connect', credits, rate.eurPer1000Units)
        : priceVersion === config.priceVersion &&
          maximumCents === channelCents('connect', usd, config.eurPerUsd)
    if (!known && !(await store.sale(caller, operation))) return no('price')
    const reply = await store.open(caller, {
      operation,
      hash: body,
      product,
      supplier: seller,
      account,
      price: maximumCents,
      supply:
        rate && credits
          ? euroCents(credits, rate.eurPer1000Units)
          : Math.min(maximumCents, usdCostCents(usd, config.eurPerUsd)),
      offer: {
        channel: 'connect',
        supplier: seller,
        externalUsd: usd,
        ...(rate ? { ranking: rate, maximumCredits: credits } : { eurPerUsd: config.eurPerUsd }),
        maximumCents,
        priceVersion,
      },
    })
    if (reply.state !== 'refused') return { state: 'open' as const }
    if (reply.reason === 'supply') logEvent('warn', 'connect.supply_limit_reached')
    if (reply.reason === 'limit' || reply.reason === 'balance' || reply.reason === 'link')
      return no(reply.reason)
    return no('blocked')
  }

  const id = (saleId: string, n: number) => saleId + ':' + n
  // The answer is paid for. A short outage of the database must not lose it.
  async function keep(saleId: string, n: number, outcome: Outcome | { state: 'lost' }) {
    for (let attempt = 0; ; attempt++)
      try {
        return await store.partClose(
          saleId,
          n,
          outcome.state,
          outcome.state === 'lost'
            ? null
            : outcome.state === 'answered' && outcome.credits
              ? String(outcome.credits)
              : outcome.costUsd,
          outcome.state === 'lost' ? [] : outcome.receipts,
          outcome.state === 'answered' ? outcome.answer : null,
        )
      } catch (error) {
        if (attempt >= 6) throw error
        await pause(500 * 2 ** attempt)
      }
  }

  // What the supplier charged us stays here. Installations from before insist on the field.
  const answered = (answer: string): PartReply => ({ state: 'answered', answer, costUsd: '0' })
  async function view(caller: Caller, operation: string, n: number): Promise<PartReply> {
    const part = await store.partRead(caller, operation, n)
    if (part.state === 'unknown') return no('unknown')
    if (part.state === 'sent') return { state: 'pending' }
    if (part.state !== 'answered')
      return { state: part.state, ...(part.costUsd !== null && !units(part.costUsd) && { free: true }) }
    if (part.answer === null) return no('closed')
    return answered(ownTags(part.answer, { ...part, n }))
  }
  async function fetch(caller: Caller, { operation, part }: Pick<Call<'fetch'>, 'operation' | 'part'>) {
    const first = await store.partRead(caller, operation, part)
    if (first.state === 'sent')
      await Promise.race([
        running.get(id(first.saleId, part)),
        pause(running.has(id(first.saleId, part)) ? patience : 0),
      ])
    return view(caller, operation, part)
  }

  async function send(caller: Caller, state: LinkState, call: Call<'send'>): Promise<PartReply> {
    const { operation, part: n, path, body } = call
    const sale = await store.sale(caller, operation)
    if (!sale) return no('unknown')
    const request = { operation, n, hash: hash([path, body]), path }
    // A repetition only compares and collects. It needs no place in the queue, and
    // it still finds its result after the catalogue has changed.
    if (sale.parts.some((p) => p.n === n)) {
      await store.partOpen(caller, { ...request, tags: [], maximumUsd: '0' })
      return fetch(caller, { operation, part: n })
    }
    const rate = sale.offer.ranking
    if (
      sale.offer.supplier === 'seranking' &&
      (!rate || rate.priceVersion !== (await ranking())?.priceVersion)
    )
      return no('price')
    const line = checkRequest(sale.product, sale.offer.supplier, path, body, rate)
    if (!line) return no('invalid')
    const entry = { ...request, tags: line.tags, maximumUsd: line.maximumUsd }
    if (sale.state !== 'sent') return no('closed')
    if (state !== 'active') return no('link')
    const leave = await enter(caller.link, patience)
    if (!leave) return no('busy')
    let handed = false
    try {
      const covered = await supplier
        .covers(sale.offer.supplier, path, line.maximumUsd)
        .catch((error: unknown) => {
          logError('connect.supplier_check_failed', error)
          return false
        })
      if (!covered) return no('supplier')
      // From here on the intent is stored, before the supplier hears of it.
      // A stopping relay waits until the answer is stored and starts nothing new.
      const opened = Promise.withResolvers<Awaited<ReturnType<RelayStore['partOpen']>> | null>()
      const job: Promise<void> = purchasing(db, async (purchase) => {
        if (!purchase.leave()) return opened.resolve(null)
        const intent = await store.partOpen(caller, entry)
        if (intent.state !== 'send') return opened.resolve(intent)
        const saleId = intent.saleId!
        handed = true
        running.set(id(saleId, n), job)
        opened.resolve(intent)
        try {
          const outcome = await supplier.send(
            { saleId, n, path, tags: line.tags, supplier: sale.offer.supplier },
            body,
            () => store.ready(saleId),
            rate,
          )
          if (outcome) await keep(saleId, n, outcome)
          else logEvent('warn', 'connect.answer_missing')
        } catch (error) {
          logError('connect.answer_not_stored', error)
        } finally {
          running.delete(id(saleId, n))
          leave()
        }
      })
      job.catch(opened.reject)
      const intent = await opened.promise
      // The same request finds the next process.
      if (!intent) return no('busy')
      if (intent.state === 'refused') return no('blocked')
      if (intent.state !== 'send' && intent.state !== 'repeat') return no(intent.state)
    } finally {
      if (!handed) leave()
    }
    return fetch(caller, { operation, part: n })
  }

  async function read(caller: Caller, call: Call<'read'>): Promise<PartReply> {
    const part = await store.partTask(caller, call.operation, call.part, call.task)
    if (!part) return no('unknown')
    const leave = await enter(caller.link, patience)
    if (!leave) return no('busy')
    try {
      const raw = await supplier.read(call.task)
      return answered(ownTags(raw, { ...part, n: call.part }))
    } catch {
      return { state: 'pending' }
    } finally {
      leave()
    }
  }

  async function settle(sale: SaleView, expired: boolean) {
    const result = settlement(sale, expired)
    const { state, chargedUsd, chargedCents, supplierCents } = result
    return store.close(sale.saleId, state, chargedCents, supplierCents, chargedUsd, expired, {
      chargedUsd,
      ...('credits' in result && { credits: result.credits }),
      parts: sale.parts.length,
      expired,
      settledBy: 'connect-link/v1',
    })
  }
  async function close(caller: Caller, { operation }: Call<'close'>) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const sale = await store.sale(caller, operation)
      if (!sale) return no('unknown')
      if (sale.state !== 'sent')
        return { state: sale.state, chargedCents: sale.chargedCents!, saleId: sale.saleId }
      if (sale.parts.some((p) => p.state === 'sent')) return { state: 'pending' as const }
      await settle(sale, false).catch((error: unknown) => {
        // Another caller closed it first. The next look returns that result.
        if (!(error instanceof Changed)) throw error
      })
    }
    return { state: 'pending' as const }
  }

  // Runs every minute and right after a start. Finishes what a crash, a lost
  // reply or a vanished installation left behind. It never buys anything.
  async function sweep(now = Date.now()) {
    for (const part of await store.partsDue()) {
      if (running.has(id(part.saleId, part.n))) continue
      try {
        const outcome = await supplier.lookup(part)
        if (outcome) await keep(part.saleId, part.n, outcome)
        else if (part.sentAt < now - lookupMs) await keep(part.saleId, part.n, { state: 'lost' })
      } catch (error) {
        logError('connect.receipt_check_failed', error)
      }
    }
    for (const sale of await store.salesDue())
      await settle(sale, true).catch((error: unknown) => logError('connect.expiry_failed', error))
  }
  // The margin inside the rate. Rounding an order up once gives channelCents.
  const tariff = () =>
    config.rateUntil <= Date.now()
      ? null
      : {
          priceVersion: config.priceVersion,
          eurPerUsd: decimal((units(config.eurPerUsd) * BigInt(100 + markupPercent.connect)) / 100n),
          validUntil: config.rateUntil,
        }
  // The most this link can still buy from us, at sales prices. The number stays
  // private while the balance or the limit of the link is tighter.
  function sellable(
    supplyCents: number,
    link: { availableCents: number | null; monthlyLimit: number | null; monthCents: number },
  ) {
    const most = Math.floor((supplyCents * (100 + markupPercent.connect)) / 100)
    const room = Math.min(link.availableCents ?? 0, (link.monthlyLimit ?? Infinity) - link.monthCents)
    return most === 0 || most < room ? most : null
  }
  const offers = () =>
    (Object.keys(sold) as Product[]).flatMap((product) =>
      sold[product].flatMap((seller) => {
        // Older installations know only the USD catalogue. Credits have their own signed reply.
        if (seller === 'seranking') return []
        const accountHash = config.accounts[seller]
        return accountHash ? [{ product, supplier: seller, accountHash }] : []
      }),
    )
  return {
    price,
    ranking,
    open,
    send,
    fetch,
    read,
    close,
    sweep,
    offers,
    tariff,
    sellable,
  }
}
