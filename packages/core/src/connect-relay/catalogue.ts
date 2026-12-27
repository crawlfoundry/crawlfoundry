import type { PlatformCatalog } from '@crawlfoundry/contracts/agent-model-catalog'
import { textLine, type TextLine } from './texts.ts'
import { z } from 'zod'
import type { CreditPrice } from '@crawlfoundry/contracts/supplier-contract'
import { ExportRequest, exportPath, exportUnits } from '../ranking-sale.ts'
import { decimal, units } from '../amount.ts'
import { hasOperator } from '../providers/keyword-data-protocol.ts'
import { keywordTag } from '../providers/dataforseo-protocol.ts'
import { targetPathLimit } from '@crawlfoundry/contracts/market-target'
import { locationCodes, products, type PurchasePath } from '../providers/dataforseo-products.ts'
import {
  openRouterMaximumUsd,
  openRouterTariff,
  VISIBILITY_MODEL_DEFAULTS,
} from '../providers/visibility-models.ts'
import { openRouterPriceCap } from '../providers/visibility-openrouter.ts'

// Everything the relay sends to a supplier passes this list. A field that is
// not named here is refused, so no paid option can enter an order unpriced.
export type Supplier = 'dataforseo' | 'openrouter' | 'seranking'
export const sold = {
  keywordMetrics: ['dataforseo', 'seranking'],
  organic: ['dataforseo'],
  keywordDiscovery: ['dataforseo'],
  area: ['dataforseo'],
  domainSnapshot: ['dataforseo'],
  marketLinks: ['dataforseo'],
  visibility: ['dataforseo', 'openrouter'],
  text: ['openrouter'],
  agent: ['openrouter'],
} as const satisfies Record<string, readonly Supplier[]>
export type Product = keyof typeof sold
export const isSold = (product: string, supplier: Supplier): product is Product =>
  Object.hasOwn(sold, product) && (sold[product as Product] as readonly string[]).includes(supplier)

const tag = z.union([keywordTag, z.uuid()])
const phrase = z.string().min(1).max(2100)
const query = phrase.refine((text) => !hasOperator(text))
const domainName = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i
const domain = z.string().max(253).regex(domainName)
// A filter names the www host of the ordered domain as well, four characters longer.
const named = z.string().max(257).regex(domainName)
const codes: number[] = Object.values(locationCodes)
const where = {
  location_code: z.int().refine((code) => codes.includes(code)),
  language_code: z.string().regex(/^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/),
}
const rows = z.int().min(1).max(1000)
const day = z.iso.date()
const no = z.literal(false).optional()
const start = z.literal(0).optional()
const types = z
  .array(z.enum(['organic', 'paid']))
  .min(1)
  .max(2)
  .optional()
// Filters and order cost nothing extra. They only have to stay small.
const term = z.union([z.string().max(255), z.number(), z.array(z.string().max(255)).max(1000)])
const sorted = {
  filters: z.array(term).max(8).optional(),
  order_by: z.array(z.string().max(120)).max(3).optional(),
}
// Lists of one folder or page. Each path knows its own few forms, no free nesting. A
// text holds a path, a host name and the marks of a pattern: '%://', 'www.' and '/?%'.
const text = z.string().max(targetPathLimit + 253 + 11)
// At most eight conditions, joined by seven words.
const either = <T extends z.ZodType>(part: T, most = 8) =>
  z
    .array(z.union([part, z.literal('or')]))
    .min(1)
    .max(2 * most - 1)
    .refine((all) => all.length % 2 === 1 && all.every((v, i) => (v === 'or') === (i % 2 === 1)))
const hit = 'ranked_serp_element.serp_item.'
const depth = z.tuple([z.literal(hit + 'rank_group'), z.literal('<='), z.literal(100)])
const hosts = z.tuple([
  z.literal(hit + 'domain'),
  z.literal('in'),
  z.tuple([named, named]).refine(([bare, www]) => www === 'www.' + bare),
])
const address = z.literal(hit + 'relative_url')
const paths = either(
  z.union([
    z.tuple([address, z.enum(['=', 'like']), text]),
    z.tuple([address, z.literal('in'), z.array(text).min(1).max(2)]),
  ]),
  6,
)
// The single condition of every list of a whole domain.
const oneFilter = z.tuple([z.string().max(120), z.string().max(20), term])
const and = z.literal('and')
const keywordTarget = z.union([z.tuple([depth, and, hosts]), z.tuple([depth, and, hosts, and, paths])])
const pageTarget = either(z.tuple([z.literal('page_address'), z.literal('like'), text]))
const referringDomain = z
  .tuple([
    z.tuple([z.literal('domain_from'), z.literal('='), domain]),
    z.literal('or'),
    z.tuple([z.literal('domain_from'), z.literal('like'), text]),
  ])
  .refine(([host, , suffix]) => suffix[2] === '%.' + host[2])
const linkTarget = z.union([
  referringDomain,
  either(z.tuple([z.literal('url_to'), z.literal('like'), text])),
  either(z.tuple([z.literal('domain_to'), z.literal('='), named])),
])
// Every host a filter names is the ordered domain or lies below it.
const below = (host: string | undefined, target: string) =>
  !!host && (host === target || host.endsWith('.' + target))
const inPattern = (pattern: string) => /^%:\/\/([a-z0-9.-]+)(?:[/?].*)?$/s.exec(pattern)?.[1]
type Keywords = {
  target: string
  filters?: z.infer<typeof oneFilter> | z.infer<typeof keywordTarget> | undefined
}
function ownKeywords({ target, filters }: Keywords) {
  const named = keywordTarget.safeParse(filters).data
  return !named || named[2][2].every((host) => below(host, target))
}
type Lists = {
  target: string
  filters?: z.infer<typeof pageTarget> | z.infer<typeof linkTarget> | undefined
}
const ownAddresses = ({ target, filters }: Lists) =>
  !filters ||
  filters.every((part) =>
    typeof part === 'string' || part[0] === 'domain_from'
      ? true
      : below(part[0] === 'domain_to' ? part[2] : inPattern(part[2]), target),
  )
const labs = { tag, ...where, include_clickstream_data: no, ignore_synonyms: no }
const list = { ...labs, ...sorted, limit: rows, offset: start }
const links = {
  tag,
  include_subdomains: z.boolean().optional(),
  rank_scale: z.literal('one_thousand').optional(),
}
const live = {
  ...links,
  backlinks_status_type: z.literal('live').optional(),
  exclude_internal_backlinks: z.boolean().optional(),
  include_indirect_links: z.boolean().optional(),
  internal_list_limit: z.int().min(1).max(10).optional(),
}
const linkList = { ...live, order_by: sorted.order_by, limit: rows, offset: start }
const series = { ...links, target: domain, date_from: day, date_to: day }

// The supplier bills a series per month or day it touches.
function touched({
  date_from,
  date_to,
  group_range,
}: {
  date_from: string
  date_to: string
  group_range?: string | undefined
}) {
  const from = new Date(date_from),
    to = new Date(date_to)
  if (to < from) return 1
  return group_range === 'day'
    ? Math.round((to.getTime() - from.getTime()) / 86_400_000) + 1
    : (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + to.getUTCMonth() - from.getUTCMonth() + 1
}

type Line = { text?: TextLine; tags: string[]; maximumUsd: string }
type Entry = {
  supplier: Supplier
  products: readonly Product[]
  read: (body: unknown, product: Product) => Line | null
}

function single<S extends z.ZodType<{ tag: string }>>(
  path: PurchasePath,
  sellers: readonly Product[],
  schema: S,
  count: (task: z.output<S>) => number,
): [string, Entry] {
  const { baseUsd, rowUsd } = Object.values(products).find((p) => p.path === path)!
  const body = z.tuple([schema])
  return [
    path,
    {
      supplier: 'dataforseo',
      products: sellers,
      read(raw) {
        const task = body.safeParse(raw).data?.[0]
        if (!task) return null
        const total = units(baseUsd) + units(rowUsd ?? '0') * BigInt(count(task))
        return { tags: [task.tag], maximumUsd: decimal(total) }
      },
    },
  ]
}
const limited = (task: { limit: number }) => task.limit
const research = ['keywordDiscovery'] as const
const site = ['domainSnapshot'] as const
const both = ['domainSnapshot', 'keywordDiscovery'] as const
const backlinks = ['marketLinks'] as const

const organicTask = z
  .strictObject({
    tag,
    keyword: query,
    location_code: where.location_code.optional(),
    location_name: z.string().max(200).optional(),
    location_coordinate: z
      .string()
      .regex(/^-?\d{1,2}(?:\.\d{1,7})?,-?\d{1,3}(?:\.\d{1,7})?,200$/)
      .optional(),
    language_code: where.language_code,
    device: z.enum(['desktop', 'mobile']),
    depth: z.int().min(10).max(100).multipleOf(10),
    max_crawl_pages: z.int(),
    priority: z.literal(1),
    resolve_poisoned_results: z.boolean(),
    load_async_ai_overview: z.literal(false),
  })
  .refine((t) => t.max_crawl_pages === t.depth / 10)
const organicTasks = z.array(organicTask).min(1).max(100)

const question = { tag, keyword: query, ...where }
const liveSearch = (
  name: 'google_ai_overview' | 'google_ai_mode',
  schema: z.ZodType<{ tag: string }>,
): Entry => ({
  supplier: 'dataforseo',
  products: ['visibility'],
  read(raw) {
    const task = z.tuple([schema]).safeParse(raw).data?.[0]
    return task ? { tags: [task.tag], maximumUsd: VISIBILITY_MODEL_DEFAULTS[name].maximumUsd } : null
  },
})
const message = <const R extends string>(role: R) =>
  z.strictObject({ role: z.literal(role), content: z.string().min(1).max(8000) })
const chat = z.strictObject({
  model: z.string().max(200),
  messages: z.tuple([message('system'), message('user')]),
  max_tokens: z.int().min(128).max(2048),
  stream: z.literal(false),
  service_tier: z.literal('default'),
  provider: z.strictObject({
    only: z.tuple([z.string()]),
    allow_fallbacks: z.literal(false),
    require_parameters: z.literal(true),
    max_price: z.strictObject({
      prompt: z.number().positive().max(openRouterPriceCap.prompt),
      completion: z.number().positive().max(openRouterPriceCap.completion),
      request: z.literal(0),
    }),
  }),
  plugins: z.tuple([
    z.union([
      z.strictObject({
        id: z.literal('web'),
        engine: z.literal('exa'),
        mode: z.literal('auto'),
        max_results: z.literal(5),
      }),
      z.strictObject({ id: z.literal('web'), enabled: z.literal(false) }),
    ]),
  ]),
})

export const aiPaths = {
  overview: 'serp/google/organic/live/advanced',
  mode: 'serp/google/ai_mode/live/advanced',
  chat: 'chat/completions',
} as const
const entries = new Map<string, Entry>([
  single(
    products.metrics.path,
    ['keywordMetrics', 'keywordDiscovery'],
    z.strictObject({ ...labs, keywords: z.array(phrase).min(1).max(100) }),
    (t) => t.keywords.length,
  ),
  single(
    products.relatedKeywords.path,
    research,
    z.strictObject({ ...list, keyword: phrase, depth: z.literal(2), include_seed_keyword: no }),
    limited,
  ),
  single(
    products.keywordSuggestions.path,
    research,
    z.strictObject({ ...list, keyword: phrase, include_seed_keyword: no }),
    limited,
  ),
  single(
    products.keywordIdeas.path,
    research,
    z.strictObject({ ...list, keywords: z.array(phrase).min(1).max(200) }),
    limited,
  ),
  single(
    products.domainSnapshot.path,
    both,
    z
      .strictObject({
        ...list,
        filters: z.union([oneFilter, keywordTarget]).optional(),
        target: domain,
        item_types: types,
        historical_serp_mode: z.literal('live').optional(),
        load_rank_absolute: no,
      })
      .refine(ownKeywords),
    limited,
  ),
  single(
    products.gap.path,
    both,
    z.strictObject({
      ...list,
      target1: domain,
      target2: domain,
      intersections: z.literal(false),
      item_types: types,
      include_serp_info: no,
    }),
    limited,
  ),
  single(products.totals.path, site, z.strictObject({ ...list, target: domain }), limited),
  single(
    products.history.path,
    site,
    z.strictObject({
      ...labs,
      target: domain,
      date_from: day,
      date_to: day,
      correlate: z.literal(true).optional(),
    }),
    touched,
  ),
  single(
    products.pages.path,
    site,
    z
      .strictObject({
        ...list,
        filters: pageTarget.optional(),
        target: domain,
        item_types: types,
        historical_serp_mode: z.literal('live').optional(),
      })
      .refine(ownAddresses),
    limited,
  ),
  single(
    products.rivals.path,
    site,
    z.strictObject({
      ...list,
      target: domain,
      item_types: types,
      max_rank_group: z.literal(100).optional(),
      exclude_top_domains: no,
    }),
    limited,
  ),
  single(
    products.marketLinks.path,
    backlinks,
    z
      .strictObject({
        ...linkList,
        backlinks_status_type: z.enum(['live', 'lost']).optional(),
        target: domain,
        filters: linkTarget.optional(),
        mode: z.enum(['as_is', 'one_per_domain']).optional(),
      })
      .refine(ownAddresses),
    limited,
  ),
  single(products.linkTotals.path, backlinks, z.strictObject({ ...live, target: domain }), () => 1),
  single(products.anchors.path, backlinks, z.strictObject({ ...linkList, target: domain }), limited),
  single(products.referrers.path, backlinks, z.strictObject({ ...linkList, target: domain }), limited),
  single(products.linkPages.path, backlinks, z.strictObject({ ...linkList, target: domain }), limited),
  single(
    products.linkHistory.path,
    backlinks,
    z.strictObject({ ...series, group_range: z.enum(['day', 'month']) }),
    touched,
  ),
  single(
    products.linkChanges.path,
    backlinks,
    z.strictObject({ ...series, group_range: z.literal('day') }),
    touched,
  ),
  single(
    products.linkGap.path,
    backlinks,
    z.strictObject({
      ...linkList,
      targets: z.strictObject({ '1': domain }),
      exclude_targets: z.array(domain).max(5),
      intersection_mode: z.literal('all').optional(),
    }),
    limited,
  ),
  [
    products.serp.path,
    {
      supplier: 'dataforseo',
      products: ['organic', 'area'],
      read(raw, product) {
        const tasks = organicTasks.safeParse(raw).data
        // One place each: a country, a named town or a point on the map. The map
        // measures without protection and in its own depths.
        if (
          !tasks?.every((t) =>
            product === 'area'
              ? t.location_coordinate &&
                !t.location_code &&
                !t.location_name &&
                !t.resolve_poisoned_results &&
                [10, 20, 30, 100].includes(t.depth)
              : !t.location_coordinate && !t.location_code !== !t.location_name,
          )
        )
          return null
        const pages = tasks.reduce(
          (sum, t) => sum + t.max_crawl_pages + (t.resolve_poisoned_results ? 1 : 0),
          0,
        )
        return {
          tags: tasks.map((t) => t.tag),
          maximumUsd: decimal(units(products.serp.baseUsd) * BigInt(pages)),
        }
      },
    },
  ],
  [
    aiPaths.overview,
    liveSearch(
      'google_ai_overview',
      z.strictObject({
        ...question,
        depth: z.literal(10),
        load_async_ai_overview: z.literal(true),
        // Older installations do not name it yet.
        resolve_poisoned_results: z.literal(false).optional(),
      }),
    ),
  ],
  [aiPaths.mode, liveSearch('google_ai_mode', z.strictObject(question))],
  [
    aiPaths.chat,
    {
      supplier: 'openrouter',
      products: ['visibility'],
      read(raw) {
        const body = chat.safeParse(raw).data
        const tariff = body && openRouterTariff(body.model)
        if (
          !tariff ||
          body.provider.only[0] !== tariff.endpoint ||
          body.provider.max_price.prompt > tariff.prompt ||
          body.provider.max_price.completion > tariff.completion
        )
          return null
        const maximumUsd = openRouterMaximumUsd(
          body.model,
          body.max_tokens,
          !('enabled' in body.plugins[0]),
        )
        return maximumUsd ? { tags: [], maximumUsd } : null
      },
    },
  ],
])

// null: not a request the relay sells for this product.
export function checkRequest(
  product: string,
  supplier: Supplier,
  path: string,
  body: unknown,
  price?: CreditPrice,
  catalog?: PlatformCatalog | null,
): Line | null {
  if (product === 'agent') return null
  if (product === 'text') return supplier === 'openrouter' ? textLine(path, body, catalog ?? null) : null
  if (supplier === 'seranking') {
    const request = ExportRequest.safeParse(body).data
    if (!request || !price || product !== 'keywordMetrics' || path !== exportPath) return null
    return { tags: [], maximumUsd: String(exportUnits(price, request.keywords.length)) }
  }
  const entry = entries.get(path)
  if (
    !entry ||
    entry.supplier !== supplier ||
    !isSold(product, supplier) ||
    !entry.products.includes(product)
  )
    return null
  const line = entry.read(body, product)
  return line && new Set(line.tags).size === line.tags.length ? line : null
}
