import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  BulkKind,
  bulkKinds,
  bulkLimit,
  checkNumber,
  checkTag,
  isLinkFigure,
  nameTag,
  type BulkInput,
  type BulkOrder,
  type BulkState,
} from '@crawlfoundry/contracts/agent/bulk-checks'
import { sorted } from '@crawlfoundry/contracts/agent/common'
import type { CheckQuery } from '@crawlfoundry/contracts/evaluations'
import {
  keywordDiscovery,
  modules,
  targetChecks as store,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import type { DataWish } from './data-orders.ts'
import type { DiscoveryDeps } from './keyword-discovery.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { bulkProductOf } from './providers/dataforseo-bulk.ts'
import { bulkProducts, products } from './providers/dataforseo-products.ts'

// A few figures for up to a thousand domains and pages. An evaluation has a number and names
// what was asked. Its figures are shared with every other evaluation of the website.

const day = 86400000
// Nobody has to buy a figure again within this time.
export const figureLasts = 30 * day
const savesPerMinute = 20

const Check = z.object({
  name: z.string().nullable(),
  figures: z.array(BulkKind),
  targets: z.array(z.string()),
})
const CheckPlan = z.object({
  market: z.string(),
  language: z.string(),
  check: Check,
  requests: z.array(z.object({ product: z.enum(bulkProducts), targets: z.array(z.string()) })),
})
type Asked = Pick<BulkOrder, 'targets' | 'figures' | 'market' | 'language'>
// The part of an agreement a figure belongs to.
const partOf = (figure: BulkKind) => (isLinkFigure(figure) ? 'marketLinks' : 'domainSnapshot')
const inOrder = (figures: readonly BulkKind[]) => bulkKinds.filter((kind) => figures.includes(kind))

// Every asked figure with the targets that have a current value.
async function currentFigures(tx: Tx, s: Scope, { figures, ...asked }: Asked, now: number) {
  const since = now - figureLasts
  const found: { figure: BulkKind; known: Map<string, number> }[] = []
  for (const figure of inOrder(figures))
    found.push({ figure, known: await store.current(tx, s, { ...asked, figure, since }) })
  return found
}
// The operator says how many rows one order may ask for, separately for domains and links.
function rowsAllowed(deps: DiscoveryDeps, s: Scope, figure: BulkKind) {
  if (deps.channel?.({ org: s.org, site: s.site, customer: s.customer }) === 'cloud') return bulkLimit
  const { domainRows, linkRows } = deps.profile().dataforseo?.settings ?? {}
  return (isLinkFigure(figure) ? linkRows : domainRows) ?? 0
}

export function checkWish({ fresh, name, ...asked }: BulkOrder, deps: DiscoveryDeps): DataWish {
  const { targets, market, language } = asked
  const figures = inOrder(asked.figures)
  return {
    ...{ kind: 'target_check', market, language, links: figures.some(isLinkFigure) },
    async look(tx, s, now) {
      const known = fresh
        ? figures.map((figure) => ({ figure, known: new Map<string, number>() }))
        : await currentFigures(tx, s, asked, now)
      const open = await keywordDiscovery.openPlans(tx, s, 'target_check', CheckPlan)
      const running = new Set<string>()
      const requests = known.flatMap(({ figure, known }) => {
        const product = bulkProductOf[figure]
        const onWay = new Set<string>()
        for (const { id, plan } of open) {
          const same = isLinkFigure(figure) || (plan.market === market && plan.language === language)
          for (const request of same ? plan.requests : [])
            if (request.product === product)
              for (const target of request.targets) {
                onWay.add(target)
                if (targets.includes(target)) running.add(id)
              }
        }
        const left = targets.filter((target) => !known.has(target) && !onWay.has(target))
        const allowed = rowsAllowed(deps, s, figure)
        if (left.length && !allowed) throw new Fault('not_configured')
        if (left.length > allowed)
          throw new Fault('invalid_request', {
            fields: [{ path: 'targets', issue: `at_most_${allowed}` }],
          })
        return left.length ? [{ figure, product, targets: left }] : []
      })
      return {
        running: [...running],
        times: known.flatMap(({ known }) => [...known.values()]),
        missing: requests.length
          ? {
              requests: requests.map(({ product, targets }) => ({ product, targets })),
              lines: requests.map(({ figure, product, targets }) => ({
                item: 'bulk_' + figure,
                quantity: targets.length,
                unitPrice: products[product].rowUsd,
                fee: products[product].baseUsd,
              })),
              plan: { check: { name, figures, targets }, subject: name ?? targets[0] },
            }
          : null,
      }
    },
  }
}
// The evaluation itself, together with the admission of its purchase.
export function addCheck(tx: Tx, s: Scope, { id, plan }: keywordDiscovery.TaskRow) {
  const { check, market, language } = CheckPlan.parse(plan)
  return store.add(tx, s, { order: id, ...check, market, language }, Date.now())
}

const stateOf = ({ order, missing }: store.CheckRow): BulkState => {
  if (order === 'queued' || order === 'running') return 'waiting'
  if (order === 'partial') return 'partial'
  // Its order can be gone while the figures stay.
  if (order !== null && order !== 'completed') return 'failed'
  return missing ? 'partial' : 'complete'
}
const described = (row: store.CheckRow) => {
  const { number, name, targets, figures, market, language, at } = row
  return {
    ...{ number, name, state: stateOf(row), targets, market, language, at },
    figures: inOrder(figures),
  }
}
export type TargetCheck = ReturnType<typeof described>
const own = <T>() => z.custom<T>()

// From figures that are there already, for free.
export function saveCheck(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { name, ...asked }: Omit<BulkOrder, 'fresh'>,
) {
  const Saved = own<{ check: TargetCheck; missing: number }>()
  return moduleCommand('keywords', db, actor, site, async (tx, s) => {
    if (asked.figures.some(isLinkFigure)) await modules.ensure(tx, s, 'backlinks')
    if (!(await keywordDiscovery.takeUsage(tx, s, savesPerMinute, 'quote')))
      throw new Fault('rate_limited', { retryAfter: 60 })
    const now = Date.now()
    const known = await currentFigures(tx, s, asked, now)
    const wanted = known.length * asked.targets.length
    const missing = wanted - known.reduce((sum, { known }) => sum + known.size, 0)
    if (missing === wanted)
      throw new Fault('invalid_request', { fields: [{ path: 'targets', issue: 'nothing_stored' }] })
    const check = { ...asked, figures: inOrder(asked.figures), order: null, name, missing }
    const row = await store.byNumber(tx, s, await store.add(tx, s, check, now))
    if (!row) throw new Error('The new evaluation cannot be read')
    return Saved.parse({ check: described(row), missing })
  })
}

export function targetChecks(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  range: { limit: number; offset: number },
) {
  const Found = own<{ total: number; rows: TargetCheck[] }>()
  return moduleQuery('keywords', db, actor, site, Found, async (tx, s) => {
    const { rows, total } = await store.checks(tx, s, range)
    return { rows: rows.map(described), total }
  })
}
const rounded = <T extends store.TargetFigures>({ traffic, ...rest }: T) => ({
  ...rest,
  traffic: traffic === null ? null : Math.round(traffic),
})
// A legacy #number can select a named list or a single unnamed check, never both.
export function resolveCheckList(list: string, names: Set<string>) {
  if (!checkNumber.test(list)) return list
  const named = nameTag + list
  const unnamed = checkTag + list
  if (!names.has(named)) return unnamed
  if (names.has(unnamed))
    throw new Fault('invalid_request', {
      fields: [{ path: 'list', issue: 'use_name_from_lists', allowed: [named, unnamed] }],
    })
  return named
}
// Every target of all checks once, with its newest figures.
export function checkedTargets(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { sort = '-traffic', ...filter }: Omit<CheckQuery, 'page' | 'pageSize' | 'file'>,
  range: { limit: number; offset: number },
) {
  const Found = own<{
    total: number
    // Without the filter.
    all: number
    newest: number | null
    lists: store.CheckList[]
    rows: store.CheckedRow[]
    withheld: string[]
  }>()
  return moduleQuery('keywords', db, actor, site, Found, async (tx, s) => {
    const { lists, total: all } = await store.lists(tx, s)
    const names = new Set(lists.map(({ name }) => name))
    const selected = filter.list ? { ...filter, list: resolveCheckList(filter.list, names) } : filter
    const found = await store.checked(tx, s, selected, { ...range, sort: sorted(sort) })
    const key = (name: string) => {
      if (!name.startsWith(checkTag)) return name
      const number = name.slice(checkTag.length)
      return names.has(nameTag + number) ? name : number
    }
    return {
      ...{ total: found.total, all, newest: found.newest },
      lists: lists.map((list) => ({ ...list, name: key(list.name) })),
      rows: found.rows.map((row) => ({ ...rounded(row), lists: row.lists.map(key) })),
      withheld: await keywordDiscovery.withheldParts(tx),
    }
  })
}
type Read = {
  check: TargetCheck
  median: store.TargetFigures
  total: number
  rows: store.TargetRow[]
  // Of all figures of this page. A target without any was not measured or is not shared.
  withheld: boolean
}
export function targetCheck(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { number, sort, ...filter }: BulkInput,
  range: { limit: number; offset: number },
) {
  return moduleQuery('keywords', db, actor, site, own<Read>(), async (tx, s) => {
    const row = await store.byNumber(tx, s, number)
    if (!row) throw new Fault('not_found')
    const by = sort ? sorted(sort) : null
    const { total, rows } = await store.targets(tx, s, number, filter, { ...range, sort: by })
    const median = rounded(await store.medians(tx, s, number))
    const shown = rows.map((found) => ({ ...found, ...rounded(found) }))
    const parts = await keywordDiscovery.withheldParts(tx)
    const withheld = row.figures.some((figure) => parts.includes(partOf(figure)))
    return { check: described(row), median, total, rows: shown, withheld }
  })
}
