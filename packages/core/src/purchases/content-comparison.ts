import { setTimeout as delay } from 'node:timers/promises'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { logged } from '../log.ts'
import { serviceStop } from '../purchase-stop.ts'
import { personalComparison } from '../comparison-text.ts'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { instant } from '@crawlfoundry/contracts/agent/common'
import { ExplorationPreview } from '@crawlfoundry/contracts/agent/ai-visibility'
import { ResultPagesOrder } from '@crawlfoundry/contracts/agent/serp-lookups'
import { Payer, PurchaseLine } from '@crawlfoundry/contracts/agent/purchases'
import {
  ComparisonPreview,
  ComparisonSearch,
  comparisonKind,
  comparisonLimits as limits,
  comparisonOutput,
  type ComparisonInput,
  type ComparisonOffer,
  type Assistant,
} from '@crawlfoundry/contracts/content-comparison'
import { ConfirmDiscovery } from '@crawlfoundry/contracts/keyword-discovery'
import { ExplorationOrder } from '@crawlfoundry/contracts/visibility'
import {
  contentComparison as records,
  modules,
  purchaseCover,
  spendLimits,
  visibilityBrand,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from '../fault.ts'
import { decimal, units } from '../amount.ts'
import { admitComparison, type ComparisonPurchases } from '../content-comparison.ts'
import { ComparisonPlan } from '../comparison-plan.ts'
import { comparisonPayer, priceText, reserveText } from '../comparison-text-price.ts'
import { purchaseCommand } from '../modules.ts'
import { lookupWish } from '../serp-lookup-orders.ts'
import { dataOrders } from '../data-orders.ts'
import { offered } from './data.ts'
import { joined } from './joined.ts'
import { answerTotals } from './questions.ts'
import {
  orderKey,
  purchaseSource,
  type Offered,
  type PurchaseCall,
  type PurchaseDeps,
} from './source.ts'
import type { PurchaseService } from './service.ts'

const google = 'google_ai_overview'
const stale = () => new Fault('conflict', { reason: 'preview_outdated' })
const AnswerOrder = ExplorationOrder.extend({ providers: ExplorationPreview.shape.providers })
const Order = z.strictObject({
  action: ComparisonPreview,
  search: ComparisonSearch,
  page: ConfirmDiscovery.nullable(),
  saved: z.uuid().nullable(),
  answers: AnswerOrder.nullable(),
  reused: z.array(records.ReusableAnswer),
  text: ComparisonPlan.nullable(),
  payer: Payer,
  payers: z.array(Payer),
  invoices: z.array(z.string().nullable()),
  items: z.array(PurchaseLine),
  maximumCents: z.int().nonnegative(),
  expiresAt: z.int().positive(),
})
type Order = z.infer<typeof Order>
type Charge = NonNullable<ComparisonOffer['charges']>[number]
type Confirmation = ComparisonInput['start'] | ComparisonInput['own'] | ComparisonInput['retry']
type Kind = ComparisonPreview['action']
type Context = PurchaseCall & { deps: PurchaseDeps; tx: Tx; scope: Scope; program: boolean }

async function selection({ tx, scope }: Context, action: ComparisonPreview) {
  const prior =
    action.action === 'start' ? null : await records.read(tx, scope, 'read', { id: action.id })
  if (prior && (!prior.finishedAt || (await records.pending(tx, scope, prior.id))))
    throw new Fault('conflict')
  const search = ComparisonSearch.strip().parse(prior ?? action)
  let assistants = search.assistants
  let bought: 'start' | 'serp' | 'answer' | 'text' = 'start'
  if (action.action === 'own') {
    bought = 'text'
    assistants = []
  }
  if (action.action === 'retry') {
    const failed = prior?.parts.find((p) => p.operationId === action.part && p.state === 'failed')
    // The overview comes with the results page and never alone.
    if (!failed || failed.provider === google) throw new Fault('conflict')
    bought = failed.kind
    assistants = failed.provider
      ? [failed.provider]
      : search.assistants.filter((name) => bought === 'serp' && name === google)
  }
  await modules.ensure(tx, scope, 'keywords')
  const visibility = await records.visibility(tx, scope)
  if (search.assistants.length && !visibility) throw new Fault('forbidden')
  if (search.assistants.length) await modules.lock(tx, scope, 'visibility')
  const reused = assistants.length
    ? await records.reusableAnswers(tx, scope, { ...search, assistants })
    : []
  const missing = assistants.filter((p) => p !== google && !reused.some((a) => a.provider === p))
  const page = bought === 'start' || bought === 'serp'
  return { search, assistants, reused, missing, visibility, page }
}

async function pagePrice(ctx: Context, search: ComparisonSearch) {
  const { phrase, market, language, device, location } = search
  const wish = ResultPagesOrder.safeParse({
    phrases: [phrase],
    market,
    language,
    device,
    location,
    depth: 10,
    fresh: false,
  })
  if (!wish.success) throw new Fault('invalid_request')
  const saved = await records.savedPage(ctx.tx, ctx.scope, search)
  if (saved) return { saved, offer: null }
  if (!ctx.deps.research) throw new Fault('not_configured')
  const offer = await offered(ctx, ctx.deps.research, lookupWish({ kind: 'serps', ...wish.data }))
  if (!offer.order) throw new Fault('conflict', { reason: 'already_bought' })
  return { saved: null, offer }
}

async function answerPrice(ctx: Context, search: ComparisonSearch, providers: Assistant[], key: string) {
  if (!providers.length) return null
  const { deps, tx, scope } = ctx
  if (!deps.questions) throw new Fault('not_configured')
  const brand = (await visibilityBrand.spelling(tx, scope))?.names[0] ?? scope.domain.slice(0, 120)
  const wish = ExplorationPreview.safeParse({
    text: search.phrase,
    brand,
    market: search.market,
    language: search.language,
    providers,
  })
  if (!wish.success) throw new Fault('invalid_request')
  const { quote, lines } = await deps
    .questions()
    .priceExploration(tx, scope, wish.data, orderKey(key, 'answers'))
  const { approval, totalMaximumCents, priceVersion } = quote
  const cost = answerTotals(lines, totalMaximumCents + approval.externalMaximumCents)
  return {
    ...cost,
    availableCents: cost.payer === 'wallet' ? quote.availableCents : null,
    blocked: !quote.affordable && quote.availableCents >= totalMaximumCents,
    short: quote.availableCents < totalMaximumCents,
    order: AnswerOrder.parse({
      ...wish.data,
      action: 'explorer-run',
      confirmed: true,
      approval,
      request: approval.request,
      priceVersion,
      maximumCents: totalMaximumCents,
      profiles: quote.lines.map((line) => line.profile),
    }),
  }
}

function add(
  charges: Charge[],
  items: Order['items'],
  part: Charge['part'],
  offer: Pick<Offered<unknown>, 'items' | 'supplierUsd' | 'availableCents' | 'maximumCents'> &
    Pick<Charge, 'payer' | 'invoice'>,
) {
  const { payer, supplierUsd: maximumUsd, availableCents, maximumCents, invoice } = offer
  charges.push({
    part,
    payer,
    maximumUsd,
    maximumCents,
    availableCents,
    currency: maximumUsd === null ? 'EUR' : 'USD',
    lines: offer.items.map((line) => items.push(PurchaseLine.parse(line)) - 1),
    ...(invoice && { invoice }),
  })
}

async function funds(ctx: Context, charges: Charge[], capped: boolean) {
  const { tx, scope } = ctx
  const sum = (who: Charge['payer']) =>
    charges.reduce((n, c) => n + (c.payer === who ? c.maximumCents : 0), 0)
  const maximumCents = charges.reduce((n, c) => n + c.maximumCents, 0)
  const wallet = sum('wallet')
  const cover = wallet ? await purchaseCover(tx, scope, wallet) : null
  const budget = await spendLimits.purchase(tx, scope, maximumCents)
  for (const part of charges) {
    if (part.payer === 'wallet') part.availableCents = cover?.availableCents ?? null
    if (budget.limit?.remainingCents === null) part.availableCents = null
  }
  const missing = charges.some((c) => c.availableCents !== null && c.availableCents < sum(c.payer))
  const short = missing || (cover && cover.coveredCents < wallet)
  const blocked =
    capped || (maximumCents && budget.blocked) ? ('limit' as const) : short ? ('balance' as const) : null
  return { maximumCents, blocked, limit: budget.limit }
}

async function selectedPrices(ctx: Context, action: ComparisonPreview, key: string, previous?: Order) {
  const until = Date.now() + limits.previewMs
  const chosen = await selection(ctx, action)
  const { search, assistants, reused, missing, visibility } = chosen
  const page = chosen.page ? await pagePrice(ctx, search) : null
  const data = page?.offer
  const answers = await answerPrice(ctx, search, missing, key)
  if (data && answers && data.payer !== answers.payer)
    throw new Fault('invalid_request', { fields: [{ path: 'assistants', issue: 'several_payers' }] })
  const choice = await comparisonPayer(ctx)
  const text = await priceText(ctx, choice, previous?.text)
  // Repeating only the AI text without an AI would read every page for nothing.
  if (!text && action.action === 'retry' && !chosen.page && !assistants.length)
    throw new Fault('not_configured')
  const times = [...reused.map((a) => a.measuredAt), ...(page?.saved ? [page.saved.at] : [])]
  const expiresAt = Math.min(
    until,
    data?.expiresAt ?? until,
    answers?.order.approval?.expiresAt ?? until,
    text?.expiresAt ?? until,
    answers?.expiresAt ?? until,
    ...times.map((at) => at + limits.reuseMs),
  )
  return {
    data,
    page,
    answers,
    text,
    choice,
    search,
    assistants,
    reused,
    missing,
    visibility,
    times,
    expiresAt,
  }
}

type Prices = Awaited<ReturnType<typeof selectedPrices>>

async function totals(ctx: Context, { data, answers, text }: Prices) {
  const items: Order['items'] = []
  const charges: Charge[] = []
  if (data) add(charges, items, 'serp', data)
  if (answers) add(charges, items, 'answers', answers)
  if (text) add(charges, items, 'text', text)
  items.push(
    PurchaseLine.parse({
      item: 'read_pages',
      quantity: limits.pages,
      unitPrice: '0',
      fee: null,
      cents: 0,
    }),
  )
  const {
    maximumCents,
    blocked: refusal,
    limit,
  } = await funds(ctx, charges, data?.blocked === 'limit' || !!answers?.blocked || !!text?.blocked)
  const blocked =
    refusal ??
    (data?.blocked === 'balance' || answers?.short || text?.short ? ('balance' as const) : null)
  const first = charges.find((c) => c.maximumCents > 0) ?? charges[0]
  const payer =
    Payer.safeParse(first?.payer).data ?? (ctx.db.serviceMode === 'cloud' ? 'wallet' : 'supplier')
  const dollars = charges.filter((c) => c.maximumUsd !== null && !c.invoice)
  const supplierUsd = dollars.length
    ? decimal(dollars.reduce((n, c) => n + units(c.maximumUsd!), 0n))
    : null
  return {
    charges,
    items,
    maximumCents,
    blocked,
    limit,
    payer,
    supplierUsd,
    availableCents: first?.availableCents ?? null,
  }
}

async function price(
  ctx: Context,
  action: ComparisonPreview,
  key: string,
  previous?: Order,
): Promise<Offered<Order>> {
  const prices = await selectedPrices(ctx, action, key, previous)
  const {
    data,
    page,
    answers,
    text,
    choice,
    search,
    assistants,
    reused,
    missing,
    visibility,
    times,
    expiresAt,
  } = prices
  const { charges, items, maximumCents, blocked, limit, payer, supplierUsd, availableCents } =
    await totals(ctx, prices)
  const comparison: ComparisonOffer = {
    method: text ? 'model' : 'words',
    pages: limits.pages,
    calls: text ? limits.calls : 0,
    visibility,
    charges,
    serpStored: !data,
    ...(choice && !text && { unavailableWay: choice.way }),
    assistants: assistants.map((provider) => ({
      provider,
      state:
        provider === google
          ? data
            ? 'included'
            : 'stored'
          : missing.includes(provider)
            ? 'buy'
            : 'stored',
    })),
  }
  return {
    payer,
    certain: true,
    comparison,
    maximumCents,
    expiresAt,
    items,
    limit,
    blocked,
    supplierUsd,
    availableCents,
    reused: { count: times.length, times },
    running: [],
    quotes: data?.quotes ?? [],
    needs: [],
    order: Order.parse({
      action,
      search,
      page: data?.order ?? null,
      saved: page?.saved?.id ?? null,
      reused,
      answers: answers?.order ?? null,
      text: text?.plan ?? null,
      payer,
      items,
      maximumCents,
      expiresAt,
      invoices: charges.map((charge) => charge.maximumUsd),
      payers: charges
        .filter((c) => c.maximumCents > 0)
        .map((c) => (c.payer === 'own_key' ? 'supplier' : c.payer)),
    }),
  }
}

function context(
  call: PurchaseCall,
  deps: PurchaseDeps,
  program: boolean,
  tx: Tx,
  scope: Scope,
  queue: Database['queue'],
) {
  return { ...call, db: joined(call.db, tx, queue), deps, tx, scope, program }
}

function parts(order: Order, key: string, answerId: string | null) {
  const result: records.AdmissionPart[] = []
  function addPart(
    kind: records.AdmissionPart['kind'],
    provider: Assistant | null,
    orderRef: string | null,
    sourceId: string | null,
    sourceVersion: number | null = null,
  ) {
    result.push({
      operationId: orderKey(key, [kind, provider]),
      kind,
      provider,
      orderRef,
      sourceId,
      sourceVersion,
      state: orderRef ? 'waiting' : sourceId ? 'stored' : 'skipped',
      reason: null,
    })
  }
  if (order.page || order.saved) {
    addPart('serp', null, order.page?.id ?? null, order.saved)
    if (order.search.assistants.includes(google))
      addPart('answer', google, order.page?.id ?? null, order.saved)
  }
  for (const a of order.reused) addPart('answer', a.provider, null, a.sourceId, a.sourceVersion)
  for (const provider of order.answers?.providers ?? []) addPart('answer', provider, answerId, null)
  addPart('text', null, order.text ? orderKey(key, 'text') : null, null)
  return result
}

// IDs and signatures rotate. Compare the actual products, profiles, currencies and ceilings.
function terms(o: Order) {
  const answer = o.answers
  return {
    items: o.items,
    payer: o.payer,
    payers: o.payers,
    invoices: o.invoices,
    search: o.search,
    saved: o.saved,
    reused: o.reused,
    maximumCents: o.maximumCents,
    page: o.page?.priceVersion,
    text: o.text,
    answers: answer && [
      answer.brand,
      answer.providers,
      answer.profiles,
      answer.maximumCents,
      answer.approval?.externalMaximumCents,
      answer.priceVersion,
    ],
  }
}
async function accept(ctx: Context, previous: Order, key: string, request: string) {
  const { db, deps, tx, actor, site, scope } = ctx
  if (previous.expiresAt <= Date.now()) throw stale()
  const reprice = () => price(ctx, previous.action, key, previous)
  const fresh = await records.simulate(tx, reprice)
  const order = fresh.order
  if (!order || !isDeepStrictEqual(terms(previous), terms(order))) throw stale()
  if (fresh.blocked)
    throw new Fault('limit_reached', fresh.blocked === 'balance' ? { reason: 'insufficient_funds' } : {})
  const page = previous.page
  if (page) {
    if (!deps.research) throw new Fault('not_configured')
    await dataOrders(db, deps.research).confirm(actor, site, 'serps', orderKey(key, 'serp'), page)
  }
  const answers = previous.answers
  const send = answers && (await deps.questions?.().acceptExploration(tx, scope, actor, answers))
  if (answers && !send) throw stale()
  if (order.text) await reserveText(ctx, order.text, orderKey(key, 'text'))
  const admitted = await admitComparison(tx, scope, db.queue, {
    request,
    previewId: key,
    maximumCents: previous.maximumCents,
    action: previous.action,
    method: order.text ? 'model' : 'words',
    parts: parts({ ...order, page }, key, send?.id ?? null),
  })
  if (!admitted.created) throw stale()
  await records.bindPurchase(tx, scope, key, request, admitted.id, order.text)
  return { id: admitted.id, send }
}

export function comparisonSource(deps: PurchaseDeps) {
  return purchaseSource({
    kind: comparisonKind,
    input: ComparisonPreview,
    order: Order,
    offer: (call, action) =>
      purchaseCommand('content', call.db, call.actor, call.site, (tx, s, q) =>
        price(context(call, deps, true, tx, s, q), action, randomUUID()),
      ),
    async accept(call, order, key) {
      const accepted = await purchaseCommand('content', call.db, call.actor, call.site, (tx, s, q) =>
        accept(context(call, deps, true, tx, s, q), order, key, key),
      )
      return accepted.send ?? undefined
    },
  })
}

function matches(kind: Kind, input: Confirmation, order: Order) {
  const a = order.action
  if (kind !== a.action || input.maximumCents !== order.maximumCents) return false
  if (a.action === 'start') return true
  return (
    'id' in input &&
    input.id === a.id &&
    (a.action === 'retry'
      ? 'part' in input && input.part === a.part
      : 'url' in input && input.url === a.url)
  )
}

export async function checkComparisonOffer(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  kind: Kind,
  input: Confirmation,
) {
  const order = await purchaseCommand('content', db, actor, site, (tx, s) =>
    records.program(tx, s, input.previewId),
  )
  if (!matches(kind, input, Order.parse(order))) throw stale()
}

type Programs = Pick<PurchaseService, 'preview' | 'confirm'>
export function comparisonPurchases(
  db: Database,
  deps: PurchaseDeps,
  programs?: Programs,
): ComparisonPurchases {
  const watching = new Set<string>()
  async function follow(actor: Principal, site: WorkspaceId, run: string) {
    const stop = serviceStop(db)
    const hub = deps.knowledgeHub
    if (!hub) return
    const until = Date.now() + limits.deadlineMs
    while (!stop.aborted && Date.now() < until) {
      if (
        !(await purchaseCommand('content', db, actor, site, (tx, s) => records.recovery(tx, s, run)))
          .personal
      )
        return
      await personalComparison(db, { hub, plan: deps.plan, send: deps.textSend }, actor, site, run)
      await delay(2000, undefined, { signal: stop, ref: false })
    }
  }
  async function preview(actor: Principal, site: WorkspaceId, action: ComparisonPreview) {
    if (actor.kind !== 'session') {
      if (!programs) throw new Fault('not_configured')
      return comparisonOutput.preview.parse(
        await programs.preview({ actor, site }, comparisonKind, action),
      )
    }
    const key = randomUUID()
    const call = { actor, site, db }
    return purchaseCommand('content', db, actor, site, async (tx, s, q) => {
      const ctx = context(call, deps, false, tx, s, q)
      const offer = await price(ctx, action, key)
      const { order, blocked, maximumCents, comparison, reused, availableCents } = offer
      const ready = !!order && !blocked
      if (ready) await records.preview(tx, s, key, order, order.expiresAt)
      const state = blocked === 'balance' ? 'insufficient_funds' : blocked ? 'limit_reached' : 'ready'
      const times = reused.times
      return comparisonOutput.preview.parse({
        kind: comparisonKind,
        previewId: ready ? key : null,
        state,
        reason: null,
        blocked,
        limit: offer.limit,
        comparison,
        maximumCents,
        expectedCents:
          maximumCents -
          offer.items.reduce((sum, line) => sum + (line.item === 'longer_answers' ? line.cents : 0), 0),
        items: offer.items,
        payer: offer.payer,
        currency: 'EUR',
        supplierUsd: offer.supplierUsd,
        availableCents,
        budget: null,
        missingCents:
          blocked === 'balance' && availableCents !== null && comparison?.charges?.length === 1
            ? Math.max(0, maximumCents - availableCents)
            : null,
        expiresAt: instant(offer.expiresAt),
        reused: {
          count: reused.count,
          oldestAt: times.length ? instant(Math.min(...times)) : null,
          newestAt: times.length ? instant(Math.max(...times)) : null,
        },
        running: [],
        schedule: null,
        link: null,
      })
    })
  }

  async function buy(actor: Principal, site: WorkspaceId, kind: Kind, input: Confirmation) {
    const { previewId: key, request } = input
    if (actor.kind !== 'session') {
      if (!programs) throw new Fault('not_configured')
      await checkComparisonOffer(db, actor, site, kind, input)
      const result = await programs.confirm({ actor, site }, key, (area) => {
        if (area !== 'content') throw new Fault('forbidden')
        return actor
      })
      if (!['accepted', 'delivered', 'incomplete'].includes(result.state))
        throw new Fault('limit_reached')
      return purchaseCommand('content', db, actor, site, async (tx, s) =>
        records.read(tx, s, 'read', { id: await records.runId(tx, s, key) }),
      )
    }
    const purchase = await purchaseCommand('content', db, actor, site, async (tx, s, q) => {
      const stored = await records.takePreview(tx, s, key, request)
      const order = Order.parse(stored.order)
      if (!matches(kind, input, order)) throw stale()
      if (stored.id) return { id: stored.id, send: null }
      return accept(context({ actor, site, db }, deps, false, tx, s, q), order, key, request)
    })
    await purchase.send?.(db)
    return purchaseCommand('content', db, actor, site, (tx, s) =>
      records.read(tx, s, 'read', { id: purchase.id }),
    )
  }
  return {
    preview,
    cancel: records.cancel,
    async resume(actor, site, view) {
      const personal = view.method === 'model' && !view.finishedAt
      const unresolved = view.parts.some((p) => p.kind === 'answer' && p.state === 'unknown')
      if (!personal && !unresolved) return
      const state = await purchaseCommand('content', db, actor, site, (tx, s) =>
        records.recovery(tx, s, view.id),
      )
      if (state.personal && actor.kind === 'session' && !watching.has(view.id)) {
        watching.add(view.id)
        void follow(actor, site, view.id)
          .catch(logged('comparison.interrupted'))
          .finally(() => watching.delete(view.id))
      }
      if (state.answers && deps.questions) {
        await deps.questions().reconcileOrder(actor, site, DocumentId.parse(state.answers))
      }
    },
    start: (actor, site, input) => buy(actor, site, 'start', input),
    retry: (actor, site, input) => buy(actor, site, 'retry', input),
    own: (actor, site, input) => buy(actor, site, 'own', input),
  }
}
