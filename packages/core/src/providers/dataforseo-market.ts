import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { logEvent } from '../log.ts'
import type { MarketPlan, BacklinkRows } from '@crawlfoundry/contracts/market-library'
import type { DomainSnapshot, MarketLinks } from '@crawlfoundry/contracts/documents'
import type { MarketFailure } from '@crawlfoundry/contracts/backlinks'
import {
  AnyLinkReportDelivery,
  DomainReportDelivery,
  LinkReportDelivery,
  TargetLinkReportDelivery,
  TargetReportDelivery,
  isDomainReport,
  isLinkReport,
  reportSource,
  type MarketReportDelivery,
  type MarketReportType,
} from '@crawlfoundry/contracts/market-reports'
import { hasTarget, isTargetLinkReport } from '@crawlfoundry/contracts/target-report'
import type { MarketTarget } from '@crawlfoundry/contracts/market-target'
import { domainReportParams, readDomainReport, readTargetPages } from './dataforseo-domain-report.ts'
import { linkReportParams, readLinkReport } from './dataforseo-link-report.ts'
import { linkGapParams, readLinkGap } from './dataforseo-link-gap.ts'
import { sorts } from './dataforseo-target.ts'
import { usdCostCents } from '../pricing.ts'
import { channelCents } from '../wallet-purchase.ts'
import { apiRoot, locationCodes, products } from './dataforseo-products.ts'
import { Unbought } from '../fault.ts'
import { dataAccount } from './dataforseo-client.ts'
import { findReceipts } from './dataforseo-lookup.ts'
import { readMarketValues, readTargetKeywords, readTargetLinks } from './dataforseo-market-values.ts'
import { WithheldRows, withoutPrivateUrls } from './keyword-data-values.ts'
import { units } from '../amount.ts'
import { DecimalAmount as cost } from '@crawlfoundry/contracts/order-money'
import { invoiceJson, taskId, unbilledFault } from './dataforseo-protocol.ts'
import type { MarketSupplier } from './market-supplier.ts'
import { asJson, type Transport } from './provider-http.ts'

const task = z.object({
  id: taskId,
  path: z.array(z.string()),
  cost,
  status_code: z.int(),
  data: z.record(z.string(), z.unknown()),
  result_count: z.int(),
  result: z.unknown(),
})
const envelope = z.object({
  status_code: z.literal(20000),
  tasks_count: z.literal(1),
  tasks_error: z.int().min(0).max(1),
  cost,
  tasks: z.tuple([task]),
})

type Evidence = {
  externalUsd: string
  chargedCents: number
  taskId: string
  backlinkRows?: BacklinkRows
}
// Why an order failed, a short code stored with it (jobs.market_order.failure).
// unfunded only remains on orders closed before the account check named its reason.
export type { MarketFailure }
// A paid answer we could not read. It is read again later instead of bought again.
export type KeptAnswer = { day: string; answer: unknown }
// How much of a list this answer holds and where the next one starts. Internal.
export type ListState = { received: number; total: number; token?: string }
type Outcome =
  | { state: 'pending' }
  | { state: 'failed'; reason: MarketFailure }
  // Sent, but the supplier failed and stated a cost of zero.
  | { state: 'unbilled' }
  // Refused through Connect, and proven that nobody can carry it out anymore.
  | { state: 'unbought' }
  | ({ state: 'failed'; reason: MarketFailure; kept?: KeptAnswer } & Evidence)
  | ({
      state: 'complete'
      body: DomainSnapshot | MarketLinks | MarketReportDelivery
      list?: ListState
    } & Evidence)
const pending = { state: 'pending' } as const

type Fields = Record<string, unknown>
function compare(metadata: Fields, body: Fields, defaults: Fields, optional: Fields) {
  return (echo: Fields) =>
    isDeepStrictEqual({ ...optional, ...metadata, ...body }, { ...optional, ...defaults, ...echo })
}

// Module bodies come from the pure adapters. The selected national market
// binds keyword modules. Link modules read the global index.
function moduleRequest(plan: MarketPlan, tag: string, day: string) {
  const { kind, domain, market } = plan.selection
  const report = plan.report
  // Lists of a folder or page mostly send the request of the same list of a whole domain.
  if (!report || report.type === 'paid' || (hasTarget(report.type) && report.type !== 'targetPages'))
    return undefined
  const { path, metadata } = products[report.type]
  if (report.type === 'linkGap') {
    const { body, defaults, optional } = linkGapParams(domain, report.rival, plan.rows)
    const sent = { ...body, tag }
    return { path, body: sent, matches: compare(metadata, sent, defaults, optional) }
  }
  if (isLinkReport(report.type)) {
    const { body, defaults, optional } = linkReportParams(
      report.type,
      domain,
      plan.rows,
      day,
      plan.position?.offset,
    )
    const sent = { ...body, tag }
    return { path, body: sent, matches: compare(metadata, sent, defaults, optional) }
  }
  const type = report.type === 'targetPages' ? 'pages' : report.type
  if (kind !== 'domainSnapshot' || !isDomainReport(type)) throw new Error('Invalid module')
  const params = domainReportParams(type, domain, plan.rows, day, report.rival, report.domains)
  const scope = { location_code: locationCodes[market.market], language_code: market.language }
  const sent = { ...params.body, ...scope, ...(plan.filters && { filters: plan.filters }), tag }
  return { path, body: sent, matches: compare(metadata, sent, params.defaults, params.optional) }
}

// With a token every other field stays as in the first request, so the offset is zero.
// An offset alone reaches the first 20,000 links.
export const linkOffsetReach = 20_000
function continued({ position }: MarketPlan): Fields {
  if (!position) return {}
  return position.token ? { search_after_token: position.token } : { offset: position.offset }
}
const listed = z.object({
  items_count: z.int().nonnegative(),
  total_count: z.int().nonnegative(),
  search_after_token: z.string().min(1).max(4096).nullish().catch(null),
})
function listState(plan: MarketPlan, raw: unknown): ListState | undefined {
  if (plan.selection.kind !== 'marketLinks' || hasTarget(plan.report?.type ?? '')) return undefined
  const value = listed.safeParse(raw).data
  if (!value) return undefined
  return {
    received: value.items_count,
    total: value.total_count,
    ...(value.search_after_token && { token: value.search_after_token }),
  }
}

function request(plan: MarketPlan, tag: string, day: string) {
  const module = moduleRequest(plan, tag, day)
  if (module) return module
  const { kind, domain, market } = plan.selection
  const paid = plan.report?.type === 'paid'
  const { path, metadata } = products[plan.report?.type ?? kind]
  const common = { target: domain, tag, limit: plan.rows }
  const defaults =
    kind === 'marketLinks'
      ? {
          offset: 0,
          mode: 'as_is',
          backlinks_status_type: 'live',
          include_subdomains: true,
          exclude_internal_backlinks: true,
          rank_scale: 'one_thousand',
        }
      : {
          offset: 0,
          historical_serp_mode: 'live',
          include_clickstream_data: false,
        }
  const body =
    kind === 'marketLinks'
      ? {
          ...common,
          ...defaults,
          ...(plan.lost && { backlinks_status_type: 'lost' }),
          // Frozen in the plan. A later version must still find the receipt.
          ...(plan.mode && { mode: plan.mode }),
          ...(plan.filters && { filters: plan.filters }),
          ...(plan.order && { order_by: sorts[plan.order] }),
          ...continued(plan),
        }
      : {
          ...common,
          ...defaults,
          location_code: locationCodes[market.market],
          language_code: market.language,
          item_types: [paid ? 'paid' : 'organic'],
          filters: plan.filters ?? ['ranked_serp_element.serp_item.rank_group', '<=', 100],
          // An order without the field was sent by position and is still found that way.
          order_by: sorts[plan.order ?? 'position'],
        }
  // Both Live data and id_list metadata must describe the approved query.
  // Omitted defaults may be restored, never silently override a conflicting echo.
  const optional =
    kind === 'marketLinks'
      ? { custom_mode: null, filters: null, order_by: null, search_after_token: null }
      : { ignore_synonyms: false, load_rank_absolute: false }
  return { path, body, matches: compare(metadata, body, defaults, optional) }
}

// These Labs endpoints return two explicit nulls instead of a locale for no
// observations. Only the authenticated task echo can supply that missing scope.
const noData = z.looseObject({
  total_count: z.literal(0).nullable(),
  items_count: z.literal(0),
  items: z.tuple([]).nullable(),
})
function scopedResult(plan: MarketPlan, item: z.infer<typeof task>, result: unknown) {
  const kind = plan.report?.type ?? plan.selection.kind
  const target = hasTarget(kind)
  if (kind !== 'pages' && kind !== 'paid' && kind !== 'domainSnapshot' && !target) return result
  const empty = noData.safeParse(result)
  if (!empty.success) return result
  if (!plan.pricing || units(item.cost) > units(plan.pricing.baseUsd))
    throw new Error('Empty market result with row charges')
  // A filter without a match can leave the total empty as well.
  if (target) empty.data.total_count ??= 0
  if (
    empty.data.total_count === null ||
    empty.data.location_code !== null ||
    empty.data.language_code !== null
  )
    return target ? empty.data : result
  const { location_code, language_code } = item.data
  return { ...empty.data, location_code, language_code }
}

// Lists of one folder, page or host name. The filter of the supplier may bring too many
// rows, so each address is checked again. A row outside leaves an excerpt. The total is
// not stated, nobody confirmed yet that it follows the filter.
function readTarget(
  { selection, rows: limit, mode }: MarketPlan,
  type: MarketReportType,
  target: MarketTarget,
  result: unknown,
  day: string,
  onLinks: (rows: BacklinkRows) => void,
): MarketReportDelivery {
  const { domain, market } = selection
  const info = { domain, market, date: day, source: reportSource[type] }
  if (isTargetLinkReport(type)) {
    const rows = readTargetLinks(selection, result, day, limit, target, mode, onLinks)
    const report = { type, target, rows }
    return TargetLinkReportDelivery.parse({ kind: 'targetLinkReport', ...info, partial: true, report })
  }
  if (type === 'targetPages') {
    const { rows, partial } = readTargetPages(selection, result, day, limit, target)
    const report = { type, target, rows }
    return TargetReportDelivery.parse({ kind: 'targetReport', ...info, partial, report })
  }
  const { rows, partial } = readTargetKeywords(selection, result, day, limit, target)
  const report = { type, target, rows }
  return TargetReportDelivery.parse({ kind: 'targetReport', ...info, partial, report })
}

function read(
  plan: MarketPlan,
  result: unknown,
  day: string,
  onLinks: (rows: BacklinkRows) => void,
): DomainSnapshot | MarketLinks | MarketReportDelivery {
  const { selection, rows, report } = plan
  if (!report) {
    // A token continues the query itself, so its answer starts at zero again.
    const offset = plan.position?.token ? 0 : plan.position?.offset
    const body = readMarketValues(selection, result, day, rows, 'organic', onLinks, {
      ...(offset !== undefined && { offset }),
      ...(plan.lost && { lost: true }),
      ...(plan.linkScope && { linkScope: plan.linkScope }),
    })
    return body.kind === 'domainSnapshot' && plan.order === 'traffic'
      ? { ...body, order: plan.order }
      : body
  }
  if (report.target) return readTarget(plan, report.type, report.target, result, day, onLinks)
  if (report.type === 'paid') return readMarketValues(selection, result, day, rows, 'paid')
  const { domain, market } = selection
  const info = { domain, market, date: day, source: reportSource[report.type] }
  if (report.type === 'linkGap') {
    const value = readLinkGap(selection, result, day, rows, report.rival)
    return AnyLinkReportDelivery.parse({
      kind: 'linkReport',
      ...info,
      partial: value.partial,
      ...(value.total !== undefined && { total: value.total }),
      report: value.report,
    })
  }
  if (isLinkReport(report.type)) {
    const value = readLinkReport(report.type, selection, result, day, rows, plan.position?.offset)
    // A history request returns every touched month, never a list total.
    const total = report.type === 'linkHistory' ? undefined : value.total
    return LinkReportDelivery.parse({
      kind: 'linkReport',
      ...info,
      partial: value.partial,
      ...(total !== undefined && { total }),
      report: value.report,
    })
  }
  if (!isDomainReport(report.type)) throw new Error('Invalid module')
  const value = readDomainReport(report.type, selection, result, day, rows, report.rival, report.domains)
  return DomainReportDelivery.parse({
    kind: 'domainReport',
    ...info,
    partial: value.partial,
    ...(value.total !== undefined && { total: value.total }),
    report: value.report,
  })
}

function evidence(plan: MarketPlan, taskId: string, externalUsd: string) {
  if (!plan.pricing || units(externalUsd) > units(plan.pricing.externalUsd)) return null
  const { eurPerUsd } = plan.pricing
  const chargedCents = plan.wallet
    ? channelCents(plan.wallet.channel, externalUsd, eurPerUsd)
    : usdCostCents(externalUsd, eurPerUsd)
  return chargedCents <= plan.maximumCents ? { taskId, externalUsd, chargedCents } : null
}

// Live responses cannot be replayed. Keep the failing envelope field and its
// shape, never arbitrary keys, messages, item data or the actual value.
const diagnosticFields = new Set([
  'target',
  'se_type',
  'location_code',
  'language_code',
  'device',
  'offset',
  'total_count',
  'items_count',
  'items',
])
function deliveryCode(issue: z.core.$ZodIssue | undefined, raw: unknown) {
  if (!issue) return 'invalid_result'
  const [field] = issue.path
  if (
    issue.code !== 'invalid_type' ||
    issue.path.length !== 1 ||
    typeof field !== 'string' ||
    !diagnosticFields.has(field) ||
    !raw ||
    typeof raw !== 'object'
  )
    return issue.code
  const value = (raw as Fields)[field]
  const shape =
    value === null
      ? 'null'
      : value === undefined
        ? 'missing'
        : Array.isArray(value)
          ? 'array'
          : typeof value
  return 'invalid_type_' + field + '_' + shape
}

function readAnswer(
  id: string,
  plan: MarketPlan,
  item: z.infer<typeof task>,
  day: string,
  proof: Evidence,
): Outcome {
  const kept = () => ({ day, answer: { ...item, result: withoutPrivateUrls(item.result) } })
  const page: Pick<Evidence, 'backlinkRows'> = {}
  // The receipt counts links only for lists of a whole domain (backlink_rows.sql).
  let counted: BacklinkRows | undefined
  const kind = plan.report?.type ?? plan.selection.kind
  const [raw] = item.result as [unknown]
  try {
    const scoped = scopedResult(plan, item, raw)
    const result = read(plan, scoped, day, (rows) => {
      counted = rows
      if (!plan.report) page.backlinkRows = rows
    })
    if (counted?.received === 0 && units(item.cost) > units(plan.pricing?.baseUsd ?? '0'))
      throw new Error('Empty market result with row charges')
    if (Buffer.byteLength(JSON.stringify({ ...result, delivery: 'purchase' })) > 2 * 1024 * 1024)
      // Valid rows are known even if the whole document exceeds the publication limit.
      // An answer with a refused link is not kept, its texts would be stored with it.
      return {
        state: 'failed',
        reason: 'oversized',
        ...(counted?.received === counted?.valid && { kept: kept() }),
        ...proof,
        ...page,
      }
    if (counted) {
      const count = counted.received - counted.valid
      if (count > 0) logEvent('warn', 'market.omitted_links', { operationId: id, count })
    }
    const list = listState(plan, raw)
    return { state: 'complete', body: result, ...proof, ...page, ...(list && { list }) }
  } catch (error) {
    // Preserve a bounded diagnostic without the supplier payload or its values.
    const issue = error instanceof z.ZodError ? error.issues[0] : undefined
    logEvent('warn', 'market.invalid_delivery', {
      operationId: id,
      kind,
      code: deliveryCode(issue, raw),
      count: error instanceof z.ZodError ? error.issues.length : 1,
    })
    return {
      state: 'failed',
      reason: 'unreadable',
      ...(!(error instanceof WithheldRows) && { kept: kept() }),
      ...proof,
      ...(page.backlinkRows?.valid === 0 && page),
    }
  }
}

// Reads a kept answer without any request. Null while it still cannot be read.
export function rereadMarket(id: string, plan: MarketPlan, day: string, answer: unknown) {
  const item = task.safeParse(answer).data
  const proof = item && evidence(plan, item.id, item.cost)
  if (!proof || !Array.isArray(item.result) || item.result.length !== 1) return null
  const outcome = readAnswer(id, plan, item, day, proof)
  return outcome.state === 'complete' ? outcome : null
}

// The lease lasts 90 seconds from the claim. A purchase leaves within the first 50 and
// waits up to 35 for its answer, together 85. Later, the paid answer could not be stored.
const dispatchWindow = 50000

// A Live task is non-idempotent. Only the generation which recorded the
// dispatch can issue it. A later receipt can prove cost but cannot restore
// the lost Live payload. It must not be interpreted as a free retry.
export async function nativeMarket(
  config: MarketSupplier,
  id: string,
  plan: MarketPlan,
  sentAt: number | null,
  lookup: boolean,
  authorize: () => Promise<boolean>,
  send?: Transport,
  // Called once the free account check got any answer from the supplier.
  reached?: () => Promise<unknown>,
): Promise<Outcome> {
  try {
    const started = Date.now()
    if (lookup !== (sentAt !== null)) return pending
    const day = new Date(sentAt ?? Date.now()).toISOString().slice(0, 10)
    const { path, body, matches } = request(plan, id, day)
    const client = dataAccount(config, send).for({
      operation: id,
      product: plan.selection.kind,
      closes: true,
    })
    const kind = plan.report?.type ?? plan.selection.kind
    if (sentAt !== null && !client.repeats) {
      const transport = client.review(kind, authorize)
      const [row] = (await findReceipts(transport, path, [id], sentAt)) ?? []
      if (!row || !['20000', '40102', '40106'].includes(row.status) || !matches(row.metadata))
        return pending
      // A lookup proves cost only. A missing Live response has no row count.
      const proof = evidence(plan, row.id, row.costUsd)
      return proof ? { state: 'failed', reason: 'late', ...proof } : pending
    }
    const current = () => Date.now() < config.validUntil && new Date().toISOString().slice(0, 10) === day
    // Too late to send. The order stays unsent and takes another turn.
    const allowed = async () => Date.now() < started + dispatchWindow && current() && (await authorize())
    if (!plan.pricing) return { state: 'failed', reason: 'tariff' }
    // Through Connect a dispatched request may be repeated. It returns its first
    // result and is never bought twice.
    const submit =
      sentAt === null
        ? await client.prepare(kind, plan.pricing.externalUsd, allowed, () => Promise.resolve(current()))
        : client.review(kind, authorize)
    if (submit !== 'busy' || client.limited()) await reached?.()
    // Nothing was sent. Our own speed never ends an order, nor does a day that
    // changed while it waited. It takes another turn until its deadline.
    if (submit === 'busy' && (client.limited() || !current())) return pending
    // Any other refusal closes the order with the reason of the account check.
    if (typeof submit !== 'function') return { state: 'failed', reason: submit }
    const raw = await submit({ url: apiRoot + path, method: 'POST', ...asJson([body]) })
    if (unbilledFault(raw)) return { state: 'unbilled' }
    const data = envelope.parse(invoiceJson(raw))
    const [item] = data.tasks
    if (
      !matches(item.data) ||
      !isDeepStrictEqual(item.path, ['v3', ...path.split('/')]) ||
      units(item.cost) !== units(data.cost)
    )
      return pending
    if ([20100, 40601, 40602].includes(item.status_code)) return pending
    const proof = evidence(plan, item.id, item.cost)
    if (!proof) return pending
    if (
      data.tasks_error !== 0 ||
      item.status_code !== 20000 ||
      item.result_count !== 1 ||
      !Array.isArray(item.result) ||
      item.result.length !== 1
    )
      return { state: 'failed', reason: 'rejected', ...proof }
    return readAnswer(id, plan, item, day, proof)
  } catch (error) {
    return error instanceof Unbought ? { state: 'unbought' } : pending
  }
}
