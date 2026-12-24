import type { CheckModule, CheckScope } from '@crawlfoundry/contracts/domain-checks'
import { decimal, units } from './amount.ts'
import { linkOffsetReach } from './providers/dataforseo-market.ts'
import { products } from './providers/dataforseo-products.ts'

// A check buys lists page by page under one agreed ceiling. This file only decides
// what to ask for next. Sending, storing and settling belong to the purchase.
export const pageSize = 1000

// What one module already holds. total stays null until the supplier named it.
export type Held = {
  pages: number
  received: number
  total: number | null
  token?: string
  // The supplier delivered less than asked. Nothing more will follow.
  ended?: boolean
}
export type HeldModules = Partial<Record<CheckModule, Held>>
export type CheckRequest = {
  module: CheckModule
  page: number
  rows: number
  position?: { offset: number; token?: string }
  // The most this request can cost at the supplier.
  maximumUsd: string
}
export type CheckStop = 'ceiling' | 'reach'

const linkList = (module: CheckModule) => module === 'links' || module === 'lostLinks'
const rate = (module: CheckModule) =>
  products[module === 'links' || module === 'lostLinks' ? 'marketLinks' : module]
export const unitUsd = (module: CheckModule) => {
  const { baseUsd, rowUsd } = rate(module)
  return { baseUsd, rowUsd }
}
const costOf = (module: CheckModule, rows: number) =>
  units(rate(module).baseUsd) + units(rate(module).rowUsd) * BigInt(rows)

function open({ module, rows }: CheckScope['modules'][number], held: Held | undefined, size: number) {
  if (held?.ended) return 0
  const rest = Math.max(0, Math.min(rows, held?.total ?? rows) - (held?.received ?? 0))
  // A token only continues the same query, so every further page of links asks for a
  // full page. The supplier still charges only the rows it delivers.
  return linkList(module) && (held?.token || rest > size) ? Math.ceil(rest / size) * size : rest
}
// Past this point only a token of the supplier continues a list of links.
const unreachable = (module: CheckModule, held?: Held) =>
  linkList(module) && !!held && !held.token && held.received > linkOffsetReach

// Every request that can still follow. The ceiling of the purchase is their sum, so
// an unknown list is priced as if it were as long as the person asked for.
export function checkLines(scope: CheckScope, held: HeldModules = {}, size = pageSize) {
  return scope.modules.flatMap((item) => {
    const rows = open(item, held[item.module], size)
    if (rows === 0 || unreachable(item.module, held[item.module])) return []
    const { baseUsd, rowUsd } = rate(item.module)
    return [
      { id: item.module + '.request', quantity: Math.ceil(rows / size), unitPrice: baseUsd },
      { id: item.module + '.row', quantity: rows, unitPrice: rowUsd },
    ]
  })
}
export function checkMaximumUsd(scope: CheckScope, held: HeldModules = {}, size = pageSize) {
  const lines = checkLines(scope, held, size)
  return decimal(lines.reduce((sum, line) => sum + units(line.unitPrice) * BigInt(line.quantity), 0n))
}

// committedUsd holds every stated cost and the full ceiling of every unclear answer.
export function nextRequest(
  scope: CheckScope,
  held: HeldModules,
  money: { committedUsd: string; maximumUsd: string },
  size = pageSize,
): { request: CheckRequest } | { stop: CheckStop } | null {
  let stopped: CheckStop | null = null
  for (const item of scope.modules) {
    const { module } = item
    const state = held[module]
    const rows = Math.min(size, open(item, state, size))
    if (rows === 0) continue
    if (unreachable(module, state)) {
      stopped ??= 'reach'
      continue
    }
    const cost = costOf(module, rows)
    // A supplier that charged more than its price list ends the check here, not later.
    if (units(money.committedUsd) + cost > units(money.maximumUsd)) return { stop: 'ceiling' }
    return {
      request: {
        module,
        page: (state?.pages ?? 0) + 1,
        rows,
        ...(state?.received && {
          position: { offset: state.received, ...(state.token && { token: state.token }) },
        }),
        maximumUsd: decimal(cost),
      },
    }
  }
  return stopped && { stop: stopped }
}

// Takes one answer into account. A short page ends the list, whatever total it names.
export function received(
  held: HeldModules,
  request: Pick<CheckRequest, 'module' | 'rows'>,
  answer: { received: number; total: number | null; token?: string },
): HeldModules {
  const before = held[request.module]
  return {
    ...held,
    [request.module]: {
      pages: (before?.pages ?? 0) + 1,
      received: (before?.received ?? 0) + answer.received,
      total: answer.total,
      ...(answer.token && { token: answer.token }),
      ...(answer.received < request.rows && { ended: true }),
    },
  }
}
