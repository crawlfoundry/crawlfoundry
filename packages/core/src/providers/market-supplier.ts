import { z } from 'zod'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { Window } from '@crawlfoundry/contracts/analytics'
import { sameMarket, type DomainSnapshot, type MarketLinks } from '@crawlfoundry/contracts/documents'
import { MarketDelivery, MarketPlan, MarketSelection } from '@crawlfoundry/contracts/market-library'
import type { DomainReport } from '@crawlfoundry/contracts/domain-report'
import type { AnyLinkReport } from '@crawlfoundry/contracts/link-report'
import {
  AnyLinkReportDelivery,
  DomainReportDelivery,
  defaultHistoryMonths,
  isAnyLinkReport,
  MarketReport,
  MarketReportDelivery,
  reportFits,
  reportRowLimit,
  reportSource,
  TargetLinkReportDelivery,
  TargetReportDelivery,
} from '@crawlfoundry/contracts/market-reports'
import { targetKey } from '@crawlfoundry/contracts/market-target'
import {
  hasTarget,
  isTargetLinkReport,
  type TargetLinkReport,
  type TargetReport,
} from '@crawlfoundry/contracts/target-report'
import { isLinkLogin } from '../connect-relay/account.ts'
import { digest } from '../digest.ts'
import { accountScope, directSettings, validNative } from './dataforseo-config.ts'
import { MarketGateway } from './market-gateway.ts'
import { transportFor, type Transport } from './provider-http.ts'

const rate = z.strictObject({
  maximumCents: z.int().positive().max(1_000_000),
  rows: z.int().positive().max(2000),
})
const terms = { keepCopy: z.literal(true), priceVersion: z.int().positive() }
const supplier = z
  .strictObject({
    organizationId: OrganizationId,
    workspaceId: WorkspaceId,
    customerId: z.uuid(),
    grantId: z.uuid(),
    ...terms,
    origin: MarketGateway.shape.origin,
    bearer: MarketGateway.shape.bearer.optional(),
    dataforseo: directSettings.optional(),
    // Set only for a workspace grant derived from the installation profile.
    // One account scope then covers every workspace of the installation.
    account: z.uuid().optional(),
    // Set for the hosted account: the customer pays from the balance.
    wallet: z
      .strictObject({ channel: z.enum(['cloud', 'connect']), scope: z.string().regex(/^[a-f0-9]{64}$/) })
      .optional(),
    simulated: z.boolean(),
    // Operator rate to show supplier values in US dollars as euros. A direct
    // DataForSEO profile states its own rate.
    eurPerUsd: z
      .string()
      .regex(/^(?:0|[1-9]\d{0,3})(?:\.\d{1,6})?$/)
      .refine((value) => /[1-9]/.test(value))
      .optional(),
    validUntil: z.int().positive(),
    dailyBudgetCents: z.int().positive().max(100_000_000),
    domainSnapshot: rate.optional(),
    marketLinks: rate.optional(),
  })
  .refine(
    (value) =>
      !!value.domainSnapshot ||
      !!value.marketLinks ||
      !!value.dataforseo?.keywords ||
      (!!value.account && !!value.dataforseo && isLinkLogin(value.dataforseo.login)),
  )
export type MarketSupplier = z.infer<typeof supplier>
export const MarketSupplier = supplier.refine(validNative)

// An installation profile derives one supplier per workspace. A file profile
// is a single fixed supplier that only serves its own workspace.
export type SupplierScope = { org: string; site: string; customer: string }
export type SupplierSource = MarketSupplier | ((s: SupplierScope) => MarketSupplier | undefined)
export function supplierFor(source: SupplierSource | undefined, s: SupplierScope) {
  return typeof source === 'function' ? source(s) : source
}

export function displayRate(source: SupplierSource | undefined, s: SupplierScope) {
  const account = supplierFor(source, s)
  if (
    !account ||
    account.organizationId !== s.org ||
    account.workspaceId !== s.site ||
    account.customerId !== s.customer ||
    account.validUntil <= Date.now()
  )
    return undefined
  return account.dataforseo?.eurPerUsd ?? account.eurPerUsd
}

export function supplierScope(config: MarketSupplier) {
  const source = MarketSupplier.parse(config)
  if (source.dataforseo) return accountScope(source)
  const profile = { ...source, bearer: undefined }
  return digest(JSON.stringify(['market-supplier/v1', profile]))
}

const id = z.uuid()
const order = Window.safeExtend({
  id,
  ...terms,
  ...rate.shape,
  domain: MarketSelection.shape.domain,
  kind: MarketSelection.shape.kind,
  market: MarketSelection.shape.market,
  // Only the bound simulation accepts modules. A gateway order never carries one.
  report: MarketReport.optional(),
  lost: z.literal(true).optional(),
  linkScope: MarketPlan.shape.linkScope,
})
const receipt = z.discriminatedUnion('state', [
  z.strictObject({ id, state: z.literal('pending') }),
  z.strictObject({ id, state: z.literal('failed'), chargedCents: z.literal(0) }),
  z.strictObject({
    id,
    state: z.literal('complete'),
    ...terms,
    chargedCents: z.int().nonnegative(),
    body: z.union([MarketDelivery.shape.body.unwrap(), MarketReportDelivery]),
  }),
])
type Body = DomainSnapshot | MarketLinks | MarketReportDelivery
type Outcome =
  | {
      state: 'complete'
      body: Body
      chargedCents: number
      taskId?: never
      externalUsd?: never
    }
  | { state: 'pending' | 'failed' }
const pending = { state: 'pending' } as const
const path = '/v1/market/orders'

function parseReceipt(raw: string) {
  // JSON.parse silently collapses duplicate fields. Each colon outside a
  // string must correspond to one surviving object property.
  let fields = raw.replace(/"(?:[^"\\]|\\.)*"/g, '').match(/:/g)?.length ?? 0
  const data: unknown = JSON.parse(
    raw,
    function (this: unknown, key: string, value: unknown, context?: { source?: string }) {
      if (key && !Array.isArray(this)) fields--
      // A decimal invoice can round to an integer during JSON decoding.
      if (
        (key === 'chargedCents' || key === 'priceVersion') &&
        !/^(0|[1-9]\d*)$/.test(context?.source ?? '')
      )
        return null
      return value
    },
  )
  if (fields !== 0) throw new Error('Ambiguous market receipt')
  return receipt.parse(data)
}

function rowsOf(body: Body) {
  if ('report' in body) return body.report.rows.length
  return body.kind === 'domainSnapshot' ? body.rows.length : body.links.length
}
function deliveryKind(kind: MarketSelection['kind'], report?: MarketReport) {
  if (!report || report.type === 'paid') return kind
  if (hasTarget(report.type)) return kind === 'marketLinks' ? 'targetLinkReport' : 'targetReport'
  return kind === 'marketLinks' ? 'linkReport' : 'domainReport'
}
// The delivered module, rival, target and paid label must match the approved order.
function sameModule(body: Body, kind: MarketSelection['kind'], plan?: MarketPlan) {
  const report = plan?.report
  if (body.kind !== deliveryKind(kind, report)) return false
  if (body.kind === 'marketLinks')
    return !!body.lostOnly === !!plan?.lost && body.linkScope === plan?.linkScope
  if (body.kind === 'targetReport' || body.kind === 'targetLinkReport')
    return (
      body.report.type === report?.type &&
      !!report.target &&
      targetKey(body.report.target) === targetKey(report.target)
    )
  if (body.kind === 'domainReport' || body.kind === 'linkReport') {
    const rival = 'rival' in body.report ? body.report.rival : undefined
    return body.report.type === report?.type && rival === report.rival
  }
  return (
    (body.kind === 'domainSnapshot' && body.source === reportSource.paid) === (report?.type === 'paid')
  )
}

function linkOptions(plan?: MarketPlan): Pick<MarketPlan, 'lost' | 'linkScope'> {
  return {
    ...(plan?.lost && { lost: plan.lost }),
    ...(plan?.linkScope && { linkScope: plan.linkScope }),
  }
}

// Pass the plan to dispatch a module or a smaller simulated row count.
// A bare selection keeps the operator's standard order.
export async function purchaseMarket(
  config: MarketSupplier,
  orderId: string,
  target: MarketSelection | MarketPlan,
  lookup: boolean,
  authorize: () => Promise<boolean>,
  send?: Transport,
): Promise<Outcome> {
  try {
    const source = MarketSupplier.parse(config)
    const plan = 'selection' in target ? MarketPlan.parse(target) : undefined
    const { domain, market, kind, from, to } = MarketSelection.parse(plan?.selection ?? target)
    const limits = source[kind]
    if (source.dataforseo || !limits || (source.simulated && !send) || !id.safeParse(orderId).success)
      return pending
    const report = plan?.report
    const rows = plan?.rows ?? limits.rows
    const day = new Date().toISOString().slice(0, 10)
    if (
      (report && !source.simulated) ||
      (plan && plan.maximumCents !== limits.maximumCents) ||
      rows > (report ? reportRowLimit(report.type, limits.rows, day) : limits.rows) ||
      (!source.simulated && rows !== limits.rows)
    )
      return { state: 'failed' }
    const { priceVersion, keepCopy } = source
    const url = source.origin + path
    const headers = { authorization: 'Bearer ' + source.bearer }
    const transport = transportFor(
      async () => (await authorize()) && (lookup || Date.now() < source.validUntil),
    )(send)
    // The caller records dispatch before POST. Recovery only reads the original order.
    const raw = await transport(
      lookup
        ? { method: 'GET', url: url + '/' + orderId, headers }
        : {
            method: 'POST',
            url,
            headers: { ...headers, 'content-type': 'application/json', 'idempotency-key': orderId },
            body: JSON.stringify({
              id: orderId,
              priceVersion,
              keepCopy,
              maximumCents: limits.maximumCents,
              rows,
              domain,
              market,
              kind,
              from,
              to,
              ...(report && { report }),
              ...linkOptions(plan),
            } satisfies z.infer<typeof order>),
          },
    )
    const result = parseReceipt(raw)
    if (result.id !== orderId || result.state === 'pending') return pending
    if (result.state === 'failed') return { state: 'failed' }
    const { body, chargedCents } = result
    if (
      result.priceVersion !== priceVersion ||
      chargedCents > limits.maximumCents ||
      ('delivery' in body && body.delivery !== undefined) ||
      body.domain !== domain ||
      !sameModule(body, kind, plan) ||
      !sameMarket(market, body.market) ||
      body.date < from ||
      body.date > to ||
      body.date > new Date().toISOString().slice(0, 10) ||
      rowsOf(body) > rows ||
      Buffer.byteLength(JSON.stringify({ ...body, delivery: 'library' })) > 2 * 1024 * 1024
    )
      return pending
    return { state: 'complete', body, chargedCents }
  } catch {
    return pending
  }
}

// Completed months before `date`, oldest first. Link months end on their last day.
function sampleMonths(date: string, rows: number, last: boolean) {
  const [year, month] = date.split('-').map(Number) as [number, number]
  return Array.from({ length: Math.min(rows, 3) }, (_, i) =>
    new Date(Date.UTC(year, month - 1 - (Math.min(rows, 3) - i) + (last ? 1 : 0), last ? 0 : 1))
      .toISOString()
      .slice(0, 10),
  )
}

function sampleReport(
  request: z.infer<typeof order>,
  report: MarketReport,
  date: string,
  phrases: string[],
): DomainReport | AnyLinkReport | TargetReport | TargetLinkReport {
  const { domain, rows } = request
  const url = (i: number) => 'https://' + domain + '/guide/' + (i + 1)
  const list = phrases.slice(0, rows)
  // Addresses inside the ordered folder, or the page itself.
  const inside = (i: number) =>
    'https://' +
    domain +
    (report.target?.path ?? '') +
    (report.target?.scope === 'page' ? '' : '/guide-' + (i + 1))
  switch (report.type) {
    case 'lostKeywords':
      return {
        type: 'lostKeywords',
        rows: list.map((phrase) => ({ phrase, position: null, url: null })),
      }
    case 'totals':
      return {
        type: 'totals',
        rows: [{ organic: { keywords: 3, traffic: 180 }, paid: { keywords: 1 } }],
      }
    case 'history': {
      // Give each domain a distinct trend across the completed months.
      const seed = [...domain].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 997, 7)
      const [year, month] = date.split('-').map(Number) as [number, number]
      const count = Math.min(rows, defaultHistoryMonths.history)
      return {
        type: 'history',
        rows: Array.from({ length: count }, (_, i) => {
          const keywords = Math.round((60 + seed) * (1 + 0.03 * i + 0.08 * Math.sin(i + seed)))
          const band = (share: number) => Math.round(keywords * share)
          return {
            month: new Date(Date.UTC(year, month - 1 - (count - i), 1)).toISOString().slice(0, 10),
            organic: {
              keywords,
              traffic: keywords * (2 + (seed % 7)),
              trafficValueUsd: keywords * (1 + (seed % 5)),
              pos1: band(0.03),
              pos2_3: band(0.07),
              pos4_10: band(0.15),
              pos11_20: band(0.2),
              pos21_30: band(0.15),
              pos31_40: band(0.12),
              pos41_50: band(0.1),
              pos51_100: band(0.18),
              new: 3 + ((seed + i) % 9),
              lost: 2 + ((seed * 3 + i) % 8),
            },
            paid: { keywords: seed % 6, traffic: (seed % 6) * 14 * (i + 1) },
          }
        }),
      }
    }
    case 'pages':
      return { type: 'pages', rows: list.map((_, i) => ({ url: url(i), organic: { keywords: 3 - i } })) }
    case 'rivals':
      return {
        type: 'rivals',
        ...(report.domains && { domains: report.domains }),
        rows: (report.domains ?? ['garden.example', 'plants.example', 'roses.example'])
          .slice(0, rows)
          .map((rival, i) => ({
            domain: rival,
            intersections: 9 - i * 3,
            averagePosition: 4 + i * 3,
            full: { organic: { keywords: 900 - i * 250, traffic: 3100 - i * 800, pos1: 20 - i * 5 } },
          })),
      }
    case 'gap':
      return {
        type: 'gap',
        rival: report.rival ?? '',
        rows: list.map((phrase, i) => ({
          phrase,
          position: i + 2,
          url: 'https://' + report.rival + '/guide',
        })),
      }
    case 'linkTotals':
      return { type: 'linkTotals', rows: [{ links: 3, domains: 2, nofollow: 1 }] }
    case 'anchors':
      return { type: 'anchors', rows: list.map((anchor, i) => ({ anchor, links: 3 - i })) }
    case 'referrers':
      return {
        type: 'referrers',
        rows: list.map((_, i) => ({ domain: 'journal' + (i + 1) + '.example', links: 1 })),
      }
    case 'linkPages':
      return {
        type: 'linkPages',
        rows: list.map((_, i) => ({ url: url(i), links: 3 - i, status: 200 })),
      }
    case 'linkHistory':
      return {
        type: 'linkHistory',
        rows: sampleMonths(date, rows, true).map((day, i) => ({ date: day, links: i + 1 })),
      }
    case 'linkDays':
    case 'linkChanges': {
      // The last complete days before the delivery date, oldest first.
      const days = Array.from({ length: Math.min(rows, 3) }, (_, i) =>
        new Date(Date.parse(date) - (Math.min(rows, 3) - i) * 86400000).toISOString().slice(0, 10),
      )
      return report.type === 'linkDays'
        ? { type: 'linkDays', rows: days.map((day, i) => ({ date: day, links: i + 1, domains: 1 })) }
        : {
            type: 'linkChanges',
            rows: days.map((day, i) => ({ date: day, newLinks: i, lostLinks: 0, newDomains: i % 2 })),
          }
    }
    case 'linkGap': {
      const kinds = ['magazin', 'verzeichnis', 'blog', 'portal', 'verband', 'ratgeber', 'news', 'forum']
      return {
        type: 'linkGap',
        rival: report.rival ?? '',
        rows: kinds.slice(0, Math.min(rows, kinds.length)).map((name, i) => ({
          domain: name + '-' + (i + 1) + '.example',
          links: 12 - i,
          rank: 520 - i * 45,
          spam: 4 + i * 3,
          first: date,
        })),
      }
    }
    case 'targetKeywords':
      return {
        type: report.type,
        target: orderedTarget(report),
        rows: list.map((phrase, i) => ({
          phrase,
          organic: [{ position: i + 1, url: inside(i) }],
          traffic: 90 - i * 20,
        })),
      }
    case 'targetPages':
      return {
        type: report.type,
        target: orderedTarget(report),
        rows: list.map((_, i) => ({ url: inside(i), organic: { keywords: 3 - i } })),
      }
    case 'targetReferrers':
    case 'targetLinks':
      return {
        type: report.type,
        target: orderedTarget(report),
        rows: list.map((anchor, i) => ({
          // Only the list of all links names a domain twice.
          from: 'https://journal' + (report.type === 'targetLinks' ? 1 : i + 1) + '.example/garden-' + i,
          to: inside(i),
          anchor,
          follow: i !== 1,
          first: date,
          lost: null,
        })),
      }
    case 'paid':
      throw new Error('Paid keywords are a snapshot')
  }
}

function orderedTarget({ target }: MarketReport) {
  if (!target) throw new Error('Missing target')
  return target
}

function sample(request: z.infer<typeof order>): Body {
  const { domain, market, kind, to, rows, report } = request
  const date = new Date().toISOString().slice(0, 10)
  const topics =
    market.language === 'de' ? ['Rosen', 'Pflanzen', 'Garten'] : ['Roses', 'Plants', 'Garden']
  const info = {
    domain,
    market,
    date: to < date ? to : date,
    source: 'Simulation',
    origin: 'snapshot',
    total: topics.length,
    partial: rows < topics.length,
  } as const
  if (report && report.type !== 'paid') {
    const content = sampleReport(request, report, info.date, topics)
    const shared = {
      domain,
      market,
      date: info.date,
      source: reportSource[report.type],
      partial:
        ['pages', 'gap', 'lostKeywords', 'anchors', 'referrers', 'linkPages'].includes(report.type) &&
        rows < topics.length,
    }
    if (isTargetLinkReport(report.type))
      return TargetLinkReportDelivery.parse({
        ...shared,
        kind: 'targetLinkReport',
        partial: true,
        report: content,
      })
    if (hasTarget(report.type))
      return TargetReportDelivery.parse({
        ...shared,
        kind: 'targetReport',
        partial: rows < topics.length,
        report: content,
      })
    return isAnyLinkReport(report.type)
      ? AnyLinkReportDelivery.parse({ ...shared, kind: 'linkReport', report: content })
      : DomainReportDelivery.parse({ ...shared, kind: 'domainReport', report: content })
  }
  const pages = topics
    .slice(0, rows)
    .map((phrase, i) => ({ phrase, url: 'https://' + domain + '/guide/' + (i + 1) }))
  if (report?.type === 'paid')
    return {
      ...info,
      kind: 'domainSnapshot',
      source: reportSource.paid,
      depth: 10,
      rows: pages.map(({ phrase, url }) => ({ phrase, paid: [{ position: 1, url }] })),
    }
  if (kind === 'marketLinks')
    return {
      ...info,
      kind,
      ...(request.lost && { lostOnly: true as const }),
      ...(request.linkScope && { linkScope: request.linkScope }),
      links: pages.map(({ phrase, url }, i) => ({
        from:
          request.linkScope && request.linkScope !== 'one_per_domain'
            ? 'https://' + request.linkScope + '/garden/' + i
            : 'https://journal' + (i + 1) + (request.lost ? '.example/old' : '.example/garden'),
        to: url,
        anchor: phrase,
        follow: i !== 1,
        first: request.lost ? null : info.date,
        lost: request.lost
          ? new Date(Date.parse(info.date) - (2 + 13 * i) * 86400000).toISOString().slice(0, 10)
          : null,
        status: 200,
      })),
    }
  return {
    ...info,
    kind,
    depth: 10,
    rows: pages.map(({ phrase, url }, i) => ({
      phrase,
      organic: [
        {
          position: i + 1,
          url,
          authority: { name: 'Page rank', value: 120 - i * 30, max: 1000 },
          change: (
            [{ state: 'up', previous: i + 3 }, { state: 'new' }, { state: 'down', previous: 1 }] as const
          )[i % 3],
          links: { links: 40 - i * 10, domains: 12 - i * 3, follow: 30 - i * 10 },
        },
        { position: i + 4, url: 'https://garden.example/guide' },
      ],
      traffic: 90 - i * 20,
      features: { ...(i === 0 && { ai: 'present' }), snippet: 'absent', local: 'absent' },
      serpTypes: i === 0 ? ['ai_overview', 'people_also_ask'] : ['people_also_ask', 'images'],
      serpLinks: { links: 260.5, domains: 48.2, follow: 190, rank: 210, domainRank: 340 },
    })),
  }
}

export function simulatedMarket(
  config: MarketSupplier,
  status: (id: string) => Outcome['state'] = () => 'complete',
): Transport {
  const source = MarketSupplier.parse(config)
  if (!source.simulated) throw new Error('Expected simulated market supplier')
  const orders = new Map<string, z.infer<typeof order>>()
  const url = source.origin + path
  return ({ method, url: target, body, headers }) => {
    if (headers?.authorization !== 'Bearer ' + source.bearer) throw new Error('Invalid simulation token')
    let orderId: string
    if (method === 'POST' && target === url) {
      const request = order.parse(JSON.parse(body ?? ''))
      const limits = source[request.kind]
      orderId = request.id
      if (
        headers['idempotency-key'] !== orderId ||
        request.priceVersion !== source.priceVersion ||
        !limits ||
        request.maximumCents !== limits.maximumCents ||
        request.rows >
          (request.report
            ? reportRowLimit(request.report.type, limits.rows, new Date().toISOString().slice(0, 10))
            : limits.rows) ||
        !reportFits(request.kind, request.report) ||
        orders.has(orderId)
      )
        throw new Error('Unexpected simulated order')
      orders.set(orderId, request)
    } else if (method === 'GET' && target.startsWith(url + '/')) {
      orderId = id.parse(target.slice(url.length + 1))
    } else throw new Error('Unexpected simulation request')
    const request = orders.get(orderId)
    const state = request ? status(orderId) : 'pending'
    if (!request || state === 'pending') return Promise.resolve(JSON.stringify({ id: orderId, state }))
    const result =
      state === 'failed'
        ? { id: orderId, state, chargedCents: 0 }
        : {
            id: orderId,
            state,
            chargedCents: request.maximumCents,
            priceVersion: request.priceVersion,
            keepCopy: true,
            body: sample(request),
          }
    return Promise.resolve(JSON.stringify(result))
  }
}
