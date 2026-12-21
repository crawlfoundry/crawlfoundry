import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { logEvent } from '../log.ts'
import type { MarketPlan } from '@crawlfoundry/contracts/market-library'
import type { DomainSnapshot, MarketLinks } from '@crawlfoundry/contracts/documents'
import type { MarketFailure } from '@crawlfoundry/contracts/backlinks'
import {
  AnyLinkReportDelivery,
  DomainReportDelivery,
  LinkReportDelivery,
  isDomainReport,
  isLinkReport,
  reportSource,
  type MarketReportDelivery,
} from '@crawlfoundry/contracts/market-reports'
import { domainReportParams, readDomainReport } from './dataforseo-domain-report.ts'
import { linkReportParams, readLinkReport } from './dataforseo-link-report.ts'
import { linkGapParams, readLinkGap } from './dataforseo-link-gap.ts'
import { usdCostCents } from '../pricing.ts'
import { apiRoot, locationCodes, products } from './dataforseo-products.ts'
import { dataAccount } from './dataforseo-client.ts'
import { findReceipts } from './dataforseo-lookup.ts'
import { readMarketValues } from './dataforseo-market-values.ts'
import { units } from '../amount.ts'
import { DecimalAmount as cost } from '@crawlfoundry/contracts/order-money'
import { invoiceJson, taskId } from './dataforseo-protocol.ts'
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

type Evidence = { externalUsd: string; chargedCents: number; taskId: string }
// Why an order failed, a short code stored with it (jobs.market_order.failure).
// unfunded only remains on orders closed before the account check named its reason.
export type { MarketFailure }
type Outcome =
  | { state: 'pending' }
  | { state: 'failed'; reason: MarketFailure }
  | ({ state: 'failed'; reason: MarketFailure } & Evidence)
  | ({ state: 'complete'; body: DomainSnapshot | MarketLinks | MarketReportDelivery } & Evidence)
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
  if (!report || report.type === 'paid') return undefined
  const { path, metadata } = products[report.type]
  if (report.type === 'linkGap') {
    const { body, defaults, optional } = linkGapParams(domain, report.rival, plan.rows)
    const sent = { ...body, tag }
    return { path, body: sent, matches: compare(metadata, sent, defaults, optional) }
  }
  if (isLinkReport(report.type)) {
    const { body, defaults, optional } = linkReportParams(report.type, domain, plan.rows, day)
    const sent = { ...body, tag }
    return { path, body: sent, matches: compare(metadata, sent, defaults, optional) }
  }
  if (kind !== 'domainSnapshot' || !isDomainReport(report.type)) throw new Error('Invalid module')
  const params = domainReportParams(report.type, domain, plan.rows, day, report.rival, report.domains)
  const scope = { location_code: locationCodes[market.market], language_code: market.language }
  const sent = { ...params.body, ...scope, tag }
  return { path, body: sent, matches: compare(metadata, sent, params.defaults, params.optional) }
}

function request(plan: MarketPlan, tag: string, day: string) {
  const module = moduleRequest(plan, tag, day)
  if (module) return module
  const { kind, domain, market } = plan.selection
  const paid = plan.report?.type === 'paid'
  const { path, metadata } = products[paid ? 'paid' : kind]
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
      ? { ...common, ...defaults }
      : {
          ...common,
          ...defaults,
          location_code: locationCodes[market.market],
          language_code: market.language,
          item_types: [paid ? 'paid' : 'organic'],
          filters: ['ranked_serp_element.serp_item.rank_group', '<=', 100],
          order_by: ['ranked_serp_element.serp_item.rank_group,asc'],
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
  if (kind !== 'pages' && kind !== 'paid' && kind !== 'domainSnapshot' && kind !== 'marketLinks')
    return result
  const empty = noData.safeParse(result)
  if (!empty.success) return result
  if (!plan.pricing || units(item.cost) > units(plan.pricing.baseUsd))
    throw new Error('Empty market result with row charges')
  if (
    kind === 'marketLinks' ||
    empty.data.total_count === null ||
    empty.data.location_code !== null ||
    empty.data.language_code !== null
  )
    return result
  const { location_code, language_code } = item.data
  return { ...empty.data, location_code, language_code }
}

function read(
  plan: MarketPlan,
  result: unknown,
  day: string,
): DomainSnapshot | MarketLinks | MarketReportDelivery {
  const { selection, rows, report } = plan
  if (!report) return readMarketValues(selection, result, day, rows)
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
    const value = readLinkReport(report.type, selection, result, day, rows)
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
  const chargedCents = usdCostCents(externalUsd, plan.pricing.eurPerUsd)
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
): Promise<Outcome> {
  try {
    if (lookup !== (sentAt !== null)) return pending
    const day = new Date(sentAt ?? Date.now()).toISOString().slice(0, 10)
    const { path, body, matches } = request(plan, id, day)
    const client = dataAccount(config, send)
    const kind = plan.report?.type ?? plan.selection.kind
    if (sentAt !== null) {
      const transport = client.review(kind, authorize)
      const [row] = (await findReceipts(transport, path, [id], sentAt)) ?? []
      if (!row || !['20000', '40102', '40106'].includes(row.status) || !matches(row.metadata))
        return pending
      const proof = evidence(plan, row.id, row.costUsd)
      return proof ? { state: 'failed', reason: 'late', ...proof } : pending
    }
    const current = () => Date.now() < config.validUntil && new Date().toISOString().slice(0, 10) === day
    const allowed = async () => current() && (await authorize())
    if (!plan.pricing) return { state: 'failed', reason: 'tariff' }
    const submit = await client.prepare(kind, plan.pricing.externalUsd, allowed, () =>
      Promise.resolve(current()),
    )
    // Nothing was sent. The order closes with the reason of the account check.
    if (typeof submit !== 'function') return { state: 'failed', reason: submit }
    const raw = await submit({ url: apiRoot + path, method: 'POST', ...asJson([body]) })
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
    try {
      const scoped = scopedResult(plan, item, item.result[0])
      const result = read(plan, scoped, day)
      if (Buffer.byteLength(JSON.stringify({ ...result, delivery: 'purchase' })) > 2 * 1024 * 1024)
        return { state: 'failed', reason: 'oversized', ...proof }
      if (result.kind === 'marketLinks') {
        // Count only validated but unpublished rows, never the unrequested part of the index.
        const { items_count } = z.object({ items_count: z.int().nonnegative() }).parse(scoped)
        const count = items_count - result.links.length
        if (count > 0) logEvent('warn', 'market.omitted_links', { operationId: id, count })
      }
      return { state: 'complete', body: result, ...proof }
    } catch (error) {
      // Preserve a bounded diagnostic without the supplier payload or its values.
      const issue = error instanceof z.ZodError ? error.issues[0] : undefined
      logEvent('warn', 'market.invalid_delivery', {
        operationId: id,
        kind,
        code: deliveryCode(issue, item.result[0]),
        count: error instanceof z.ZodError ? error.issues.length : 1,
      })
      return { state: 'failed', reason: 'unreadable', ...proof }
    }
  } catch {
    return pending
  }
}
