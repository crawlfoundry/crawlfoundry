import type { PlatformCatalog } from '@crawlfoundry/contracts/agent-model-catalog'
import type { ConnectProduct } from '@crawlfoundry/contracts/connect-installation'
import { textLine, type TextLine } from './texts.ts'
import { z } from 'zod'
import { QuestionPlatform } from '@crawlfoundry/contracts/connect-link'
import { DiscoveryLanguage } from '@crawlfoundry/contracts/keyword-discovery'
import { googleQuestionFields } from '../providers/dataforseo-questions.ts'
import { BulkOrder, bulkCharacters } from '@crawlfoundry/contracts/agent/bulk-checks'
import { TrendsOrder } from '@crawlfoundry/contracts/agent/search-trends'
import { AiEngine, BrandAnswers, BrandFact, brandQuestions } from '@crawlfoundry/contracts/ai-tools'
import { MapsCid, MapsPlaceId, hasQuestionOperator, mapsDepth } from '@crawlfoundry/contracts/documents'
import { checkRowLimit, questionRowLimit } from '@crawlfoundry/contracts/domain-checks'
import { RankDepth } from '@crawlfoundry/contracts/keyword-orders'
import { Market, Phrase, normalize } from '@crawlfoundry/contracts/keywords'
import {
  localVolumeLength,
  localVolumeLimit,
  localVolumePhrase,
} from '@crawlfoundry/contracts/local-volume'
import { PlaceCode } from '@crawlfoundry/contracts/market-places'
import { appSpeaks } from '@crawlfoundry/contracts/visibility'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import type { CreditPrice } from '@crawlfoundry/contracts/supplier-contract'
import { ExportRequest, exportPath, exportUnits } from '../ranking-sale.ts'
import { decimal, units } from '../amount.ts'
import { aiUnitUsd } from '../ai-check-plan.ts'
import {
  judgementModel,
  judgementRequest,
  responseModels,
  storedAnswerPage,
} from '../providers/dataforseo-ai-tools.ts'
import { BusinessRequest } from '../providers/dataforseo-business.ts'
import { toolPaths } from '../providers/dataforseo-lookup.ts'
import { linkOffsetReach } from '../providers/dataforseo-market.ts'
import { historyPages } from '../providers/dataforseo-serps.ts'
import { hasOperator } from '../providers/keyword-data-protocol.ts'
import { keywordTag } from '../providers/dataforseo-protocol.ts'
import { targetPathLimit } from '@crawlfoundry/contracts/market-target'
import {
  appPosts,
  locationCodes,
  products,
  type PurchasePath,
} from '../providers/dataforseo-products.ts'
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
  areaMaps: ['dataforseo'],
  visibility_app: ['dataforseo'],
  localKeywordMetrics: ['dataforseo'],
  businessProfiles: ['dataforseo'],
  domainSnapshot: ['dataforseo'],
  marketLinks: ['dataforseo'],
  visibility: ['dataforseo', 'openrouter'],
  text: ['openrouter'],
  agent: ['openrouter'],
} as const satisfies Record<ConnectProduct, readonly Supplier[]>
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
// The flat text condition is also sent by older installations.
const keywordPattern = z.tuple([
  z.literal('keyword'),
  z.literal('regex'),
  z
    .string()
    .min(1)
    .max(255)
    .regex(/^[^\p{C}]+$/u)
    .refine((value) => !!value.trim()),
])
const questions = z.tuple([
  keywordPattern,
  and,
  z.tuple([z.literal('keyword_info.search_volume'), z.literal('>'), z.literal(0)]),
])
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
const suggestions = z
  .strictObject({
    ...list,
    keyword: phrase.refine((value) => !!value.trim()),
    include_seed_keyword: no,
    filters: z.union([keywordPattern, questions]).optional(),
    order_by: z.tuple([z.literal('keyword_info.search_volume,desc')]).optional(),
  })
  .refine(({ filters, language_code, order_by }) => {
    if (!order_by) return !filters || filters[0] === 'keyword'
    const language = DiscoveryLanguage.safeParse(language_code).data
    if (!filters || !language) return false
    const pattern = filters[0] === 'keyword' ? filters : filters[0]
    return pattern[2] === googleQuestionFields(language).filters[0][2]
  })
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
const linkList = {
  ...live,
  order_by: sorted.order_by,
  limit: rows,
  offset: z.int().nonnegative().lt(checkRowLimit('anchors')).optional(),
}
const linkPosition = {
  offset: z.int().min(0).max(linkOffsetReach).optional(),
  search_after_token: z
    .string()
    .min(1)
    .max(4096)
    .regex(/^[^\s\p{C}]+$/u)
    .optional(),
}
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

export type QuestionSelection = {
  location: number
  language: string
  platform: QuestionPlatform | undefined
}
type Line = {
  text?: TextLine
  tags: string[]
  maximumUsd: string
  questions?: QuestionSelection
}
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
        const n = BigInt(count(task))
        const total = rowUsd === null ? units(baseUsd) * n : units(baseUsd) + units(rowUsd) * n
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
const profiles = ['businessProfiles'] as const
const targets = BulkOrder.shape.targets.refine((list) => list.join('').length <= bulkCharacters)
const targetCount = (task: { targets: string[] }) => task.targets.length
const bulkLinks = z.strictObject({ tag, targets })
const place = { ...where, tag, language_code: Market.shape.language }
const review = {
  ...place,
  depth: BusinessRequest.options[1].shape.depth,
  sort_by: z.literal('newest'),
  priority: z.literal(2),
}
const profile = z
  .string()
  .max(264)
  .refine((value) =>
    value.startsWith('cid:')
      ? MapsCid.safeParse(value.slice(4)).success
      : value.startsWith('place_id:') && MapsPlaceId.safeParse(value.slice(9)).success,
  )

// Only the two escapes emitted by encodePhrase, with the original length limit.
const encoded = (max: number) =>
  z
    .string()
    .min(1)
    .max(max * 3)
    .refine((value) => {
      const raw = value.replaceAll('%2B', '+').replaceAll('%25', '%')
      return (
        raw.length <= max &&
        !/[\p{Cc}\p{Cs}]/u.test(raw) &&
        raw.trim() === raw &&
        raw.replaceAll('%', '%25').replaceAll('+', '%2B') === value
      )
    })
const search = encoded(180).refine((value) => !hasOperator(normalize(value)))
const maps = {
  tag: keywordTag,
  keyword: search,
  language_code: Market.shape.language,
  device: Market.shape.device,
  depth: z.literal(mapsDepth),
  priority: z.literal(1),
}
const point = z
  .string()
  .max(32)
  .regex(/^-?\d{1,2}(?:\.\d{1,7})?,-?\d{1,3}(?:\.\d{1,7})?,(?:[3-9]|1\d|2[01])z$/)
  .refine((value) => {
    const [lat, lon] = value.split(',').map(Number)
    return Math.abs(lat!) < 90 && lon! >= -180 && lon! < 180
  })
const mapsTasks = z
  .array(
    z.discriminatedUnion('search_places', [
      z.strictObject({ ...maps, search_places: z.literal(true), location_code: PlaceCode }),
      z.strictObject({ ...maps, search_places: z.literal(false), location_coordinate: point }),
    ]),
  )
  .min(1)
  .max(100)

const resultPage = z
  .strictObject({
    tag,
    keyword: search,
    location_code: where.location_code.optional(),
    location_name: Market.shape.location.unwrap().optional(),
    language_code: Market.shape.language,
    device: Market.shape.device,
    depth: RankDepth,
    max_crawl_pages: z.int(),
    resolve_goto_urls: z.literal(true).optional(),
    resolve_poisoned_results: z.literal(false),
    load_async_ai_overview: z.literal(false),
  })
  .refine((t) => t.max_crawl_pages === t.depth / 10 && !!t.location_code !== !!t.location_name)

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
    resolve_goto_urls: z.literal(true).optional(),
    priority: z.literal(1),
    resolve_poisoned_results: z.boolean(),
    load_async_ai_overview: z.literal(false),
  })
  .refine((t) => t.max_crawl_pages === t.depth / 10)
const organicTasks = z.array(organicTask).min(1).max(100)

const organicPage = single(products.liveSerp.path, ['organic'], resultPage, (t) => t.max_crawl_pages)[1]
const question = { tag, keyword: query, ...where }
const mentions = z
  .strictObject({
    ...place,
    limit: z.int().min(1).max(questionRowLimit),
    platform: QuestionPlatform.optional(),
    filters: z.tuple([z.literal('ai_search_volume'), z.literal('>'), z.literal(0)]).optional(),
    order_by: z.tuple([z.literal('ai_search_volume,desc')]),
    target: z.tuple([
      z.union([
        z.strictObject({
          keyword: encoded(200),
          search_filter: z.literal('include'),
          search_scope: z.tuple([z.literal('question')]),
          match_type: z.literal('partial_match'),
        }),
        z.strictObject({
          domain: WebsiteDomain,
          search_filter: z.literal('include'),
          search_scope: z.tuple([z.literal('sources')]),
          include_subdomains: z.literal(true),
        }),
      ]),
    ]),
  })
  .refine((task) => task.limit <= storedAnswerPage || !!task.filters)
const brand = encoded(120)
const mood = z.strictObject({
  tag,
  keyword: z
    .string()
    .max(362)
    .regex(/^"[^"\\]+"$/u)
    .refine((value) => brand.safeParse(value.slice(1, -1)).success),
  internal_list_limit: z.literal(20),
  initial_dataset_filters: z.tuple([z.literal('domain'), z.literal('<>'), WebsiteDomain]).optional(),
})
const response = {
  tag,
  user_prompt: z
    .string()
    .min(1)
    .max(500)
    .regex(/^[^\p{Cc}\p{Cs}]+$/u),
  web_search: z.literal(true),
  max_output_tokens: z.literal(2048),
  web_search_country_iso_code: Market.shape.market,
}
const instructions = Market.shape.language.options.map(
  (language) =>
    judgementRequest(
      {
        brand: '',
        domain: null,
        facts: [],
        questions: { known: '', facts: '', tone: '', advice: '' },
        answers: { known: [], facts: [], tone: [], advice: [] },
      },
      language,
      '',
    ).body[0].system_message,
)
const material = z.strictObject({
  brand: BrandAnswers.shape.brand,
  website: BrandAnswers.shape.domain,
  facts: z
    .array(BrandFact.extend({ index: z.int() }))
    .max(12)
    .refine((facts) => facts.every((fact, i) => fact.index === i)),
  answers: z
    .array(
      z.strictObject({
        question: z.enum(brandQuestions),
        engine: AiEngine,
        answer: z.string().min(1).max(3000),
      }),
    )
    .max(brandQuestions.length * AiEngine.options.length)
    .refine((answers) => answers.reduce((sum, a) => sum + a.answer.length, 0) <= 36000),
})
const judgement = z.strictObject({
  tag,
  model_name: z.literal(judgementModel),
  max_output_tokens: z.literal(4096),
  system_message: z.string().refine((message) => instructions.includes(message)),
  user_prompt: z
    .string()
    .max(240000)
    .refine((value) => {
      try {
        const parsed: unknown = JSON.parse(value)
        return material.safeParse(parsed).success && JSON.stringify(parsed) === value
      } catch {
        return false
      }
    }),
})
const scraper = z.strictObject({ ...place, keyword: encoded(500) })
const toolSchemas = {
  storedAnswers: mentions,
  webMood: mood,
  brandJudgement: judgement,
  claude: z.strictObject({
    ...response,
    model_name: z.literal(responseModels.claude),
    force_web_search: z.literal(true),
  }),
  perplexity: z.strictObject({ ...response, model_name: z.literal(responseModels.perplexity) }),
  chatgpt: scraper,
  gemini: scraper,
}
type Tool = keyof typeof toolSchemas
const tools = Object.keys(toolSchemas) as Tool[]
export const toolAt = (path: string) => tools.find((id) => toolPaths[id] === path)
function toolEntry(id: Tool): [string, Entry] {
  const { baseUsd, rowUsd } = aiUnitUsd(id)
  const schema = z.tuple([toolSchemas[id]])
  return [
    toolPaths[id],
    {
      supplier: 'dataforseo',
      products: ['visibility'],
      read(raw) {
        const task = schema.safeParse(raw).data?.[0]
        if (!task) return null
        const count = 'limit' in task ? task.limit : 0
        return {
          ...('limit' in task &&
            (task.platform || task.filters) && {
              questions: {
                location: task.location_code,
                language: task.language_code,
                platform: task.platform,
              },
            }),
          tags: [task.tag],
          maximumUsd: decimal(units(baseUsd) + units(rowUsd) * BigInt(count)),
        }
      },
    },
  ]
}
function liveSearch(name: 'google_ai_overview' | 'google_ai_mode'): Entry {
  const overview = name === 'google_ai_overview'
  const options = {
    depth: z.literal(10),
    load_async_ai_overview: z.literal(true),
    resolve_goto_urls: z.literal(true).optional(),
  }
  // Older visibility measurements omit resolve_poisoned_results.
  const legacy = z.strictObject({
    ...question,
    tag: z.uuid(),
    ...(overview && { ...options, resolve_poisoned_results: no }),
  })
  const check = z.strictObject({
    ...place,
    tag: keywordTag,
    keyword: encoded(500).refine((value) => !hasQuestionOperator(value)),
    ...(overview && { ...options, resolve_poisoned_results: z.literal(false) }),
  })
  const schema = z.tuple([z.union([legacy, check])])
  return {
    supplier: 'dataforseo',
    products: ['visibility'],
    read(raw) {
      const task = schema.safeParse(raw).data?.[0]
      if (!task) return null
      // Checks use a digest. Visibility measurements keep their UUID and original ceiling.
      const tool = name === 'google_ai_overview' ? 'aiOverview' : 'aiMode'
      const maximumUsd = keywordTag.safeParse(task.tag).success
        ? aiUnitUsd(tool).baseUsd
        : VISIBILITY_MODEL_DEFAULTS[name].maximumUsd
      return { tags: [task.tag], maximumUsd }
    },
  }
}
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
  overview: products.liveSerp.path,
  mode: toolPaths.aiMode,
  chat: 'chat/completions',
} as const
function appEntry(app: (typeof appPosts)[number]): [string, Entry] {
  const task = z.strictObject({
    ...place,
    tag: z.uuid(),
    keyword: encoded(2000).pipe(z.string().max(2000)),
    priority: z.union([z.literal(1), z.literal(2)]),
    ...(app.engine === 'chat_gpt' && { force_web_search: z.literal(false) }),
  })
  const provider = app.engine === 'chat_gpt' ? 'chatgpt_app' : 'gemini_app'
  const batch = z
    .array(task.refine((line) => appSpeaks(provider, line.language_code)))
    .min(1)
    .max(100)
  return [
    app.post,
    {
      supplier: 'dataforseo',
      products: ['visibility_app'],
      read(raw) {
        const tasks = batch.safeParse(raw).data
        if (!tasks) return null
        const total = tasks.reduce(
          (sum, line) => sum + units(line.priority === 1 ? app.standard : app.priority),
          0n,
        )
        return { tags: tasks.map((line) => line.tag), maximumUsd: decimal(total) }
      },
    },
  ]
}

const entries = new Map<string, Entry>([
  ...appPosts.map(appEntry),
  ...tools.map(toolEntry),
  single(
    products.localKeywordMetrics.path,
    ['localKeywordMetrics'],
    z.strictObject({
      tag: z.uuid(),
      location_code: PlaceCode,
      language_code: Market.shape.language,
      keywords: z
        .array(z.string().max(localVolumeLength).refine(localVolumePhrase).pipe(Phrase))
        .min(1)
        .max(localVolumeLimit),
    }),
    () => 1,
  ),
  single(
    products.businessProfile.path,
    profiles,
    z.strictObject({ ...place, keyword: profile }),
    () => 1,
  ),
  single(
    products.businessReviews.path,
    profiles,
    z.union([
      z.strictObject({ ...review, cid: MapsCid }),
      z.strictObject({ ...review, place_id: MapsPlaceId }),
    ]),
    (t) => t.depth / 10,
  ),
  single(
    products.bulkTraffic.path,
    site,
    z.strictObject({ ...place, targets, item_types: z.tuple([z.literal('organic')]) }),
    targetCount,
  ),
  single(
    products.bulkRanks.path,
    backlinks,
    bulkLinks.extend({ rank_scale: z.literal('one_hundred') }),
    targetCount,
  ),
  single(products.bulkLinks.path, backlinks, bulkLinks, targetCount),
  single(products.bulkReferrers.path, backlinks, bulkLinks, targetCount),
  single(products.bulkSpam.path, backlinks, bulkLinks, targetCount),
  single(
    products.searchHistory.path,
    research,
    z.strictObject({
      ...place,
      keywords: TrendsOrder.shape.phrases,
      include_serp_info: z.literal(false),
      include_clickstream_data: z.literal(false),
    }),
    (t) => t.keywords.length,
  ),
  single(
    products.historicalSerps.path,
    ['organic'],
    z
      .strictObject({ ...place, keyword: search, date_from: day, date_to: day })
      .refine((t) => Date.parse(t.date_to) - Date.parse(t.date_from) === 365 * 86_400_000),
    () => historyPages,
  ),
  [
    products.maps.path,
    {
      supplier: 'dataforseo',
      products: ['areaMaps'],
      read(raw) {
        const tasks = mapsTasks.safeParse(raw).data
        if (!tasks) return null
        return {
          tags: tasks.map((t) => t.tag),
          maximumUsd: decimal(units(products.maps.baseUsd) * BigInt(tasks.length)),
        }
      },
    },
  ],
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
  single(products.keywordSuggestions.path, research, suggestions, limited),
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
        ...linkPosition,
        backlinks_status_type: z.enum(['live', 'lost']).optional(),
        target: domain,
        filters: linkTarget.optional(),
        mode: z.enum(['as_is', 'one_per_domain']).optional(),
      })
      .refine(ownAddresses)
      .refine((t) => !t.search_after_token || t.offset === 0),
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
      offset: start,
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
  [aiPaths.overview, liveSearch('google_ai_overview')],
  [aiPaths.mode, liveSearch('google_ai_mode')],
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
  const entry =
    product === 'organic' && path === products.liveSerp.path ? organicPage : entries.get(path)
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
