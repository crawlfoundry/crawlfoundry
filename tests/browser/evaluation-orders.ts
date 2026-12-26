import { randomUUID } from 'node:crypto'
import type { BrowserContext, Page, Route } from 'playwright'
import {
  AskEvaluation,
  BuyEvaluation,
  EvaluationOrders,
  EvaluationQuote,
  EvaluationOrder,
  type EvaluationItem,
} from '@crawlfoundry/contracts/evaluations'

// The purchases of search trends, checks, listings and reviews for a browser test. Prices and
// orders are answered here, tests/db/evaluations.test.ts covers the server. Nothing is bought.
type Line = { item: EvaluationItem; quantity: number; unit: number; fee?: number }
export async function evaluationOrders(
  context: BrowserContext,
  release: string,
  linesOf: (ask: AskEvaluation) => Line[],
) {
  const asked: AskEvaluation[] = []
  const bought: BuyEvaluation[] = []
  let orders: EvaluationOrder[] = []
  // Holds the next price back, so a test sees the window while it loads.
  let held: Promise<void> | undefined
  const subjectOf = (ask: AskEvaluation) =>
    ask.kind === 'research.trends'
      ? (ask.phrases[0] ?? null)
      : ask.kind === 'domains.check'
        ? (ask.targets[0] ?? null)
        : null
  const answer = (route: Route, json: unknown, status = 200) =>
    route.fulfill({ status, headers: { 'X-Crawl-Release': release }, json })
  await context.route('**/evaluations/quotes', async (route) => {
    const ask = AskEvaluation.parse(route.request().postDataJSON())
    asked.push(ask)
    await held
    const lines = linesOf(ask).flatMap(({ item, quantity, unit, fee }) => [
      ...(fee
        ? [{ item, fee: true, quantity: 1, unitPrice: fee.toFixed(2), amount: fee.toFixed(2) }]
        : []),
      {
        ...{ item, fee: false, quantity },
        ...{ unitPrice: unit.toFixed(4), amount: (unit * quantity).toFixed(4) },
      },
    ])
    const total = lines.reduce((sum, { amount }) => sum + Number(amount), 0)
    await answer(
      route,
      EvaluationQuote.parse({
        ...{ kind: ask.kind, payer: 'wallet', availableCents: 4210, running: 0 },
        // Without a line everything is stored and fresh.
        reused: lines.length ? { count: 0, oldest: null } : { count: 3, oldest: Date.now() - 3_600_000 },
        offer: lines.length
          ? {
              ...{ id: randomUUID(), maximumCents: Math.ceil(total * 100), priceVersion: 1 },
              ...{ expiresAt: Date.now() + 600_000, lines, usd: null, blocked: null },
            }
          : null,
      }),
    )
  })
  await context.route('**/evaluations/orders', async (route) => {
    if (route.request().method() === 'GET') return answer(route, EvaluationOrders.parse({ orders }))
    const buy = BuyEvaluation.parse(route.request().postDataJSON())
    bought.push(buy)
    // One window can ask for two kinds at once.
    const ask = asked.findLast(({ kind }) => kind === buy.kind)!
    orders = [
      EvaluationOrder.parse({
        ...{ id: buy.id, kind: buy.kind, state: 'running', subject: subjectOf(ask) },
        asked:
          ask.kind === 'research.trends'
            ? ask.phrases.length
            : ask.kind === 'domains.check'
              ? ask.targets.length
              : ask.businessIds.length,
        ...{ maximumCents: buy.maximumCents, chargedCents: null, heldCents: 0, heldUntil: null },
        ...{ acceptedAt: Date.now(), finishedAt: null, issue: null, canCancel: false },
      }),
      ...orders,
    ]
    return answer(route, { id: buy.id }, 202)
  })
  return {
    asked,
    bought,
    hold() {
      const gate = Promise.withResolvers<void>()
      held = gate.promise
      return () => {
        held = undefined
        gate.resolve()
      }
    },
    finish() {
      orders = orders.map((order) => ({
        ...order,
        ...{ state: 'completed', chargedCents: order.maximumCents, finishedAt: Date.now() },
      }))
    },
  }
}

// Where things stand, rounded to whole pixels, to compare before and after a choice.
export const places = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((all) =>
    all.map((element) => {
      const { x, y, width, height } = element.getBoundingClientRect()
      return [x, y + scrollY, width, height].map(Math.round).join(' ')
    }),
  )
