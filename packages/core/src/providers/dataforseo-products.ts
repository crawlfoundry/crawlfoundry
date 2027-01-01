import type { Market } from '@crawlfoundry/contracts/keywords'
import type { Measurement } from '@crawlfoundry/contracts/keyword-orders'
import type { MarketSelection } from '@crawlfoundry/contracts/market-library'
import type { MarketReportType } from '@crawlfoundry/contracts/market-reports'
import type { AppProvider } from '@crawlfoundry/contracts/visibility'

// Resolving Google redirects can take 260 seconds including the search.
export const organicLiveMs = 300_000
// Google sometimes returns only a redirect, with no identifiable publisher.
const redirect = /^(?:https?:\/\/(?:www\.)?google\.[a-z.]{2,6})?\/(?:goto|url|aclk)(?:[/?#]|$)/i
export const googleRedirect = (url: unknown) => typeof url === 'string' && redirect.test(url)
export const apiOrigin = 'https://api.dataforseo.com'
export const apiRoot = apiOrigin + '/v3/'
export const resultRoot = apiRoot + 'serp/google/organic/task_get/advanced/'
export const mapsResultRoot = apiRoot + 'serp/google/maps/task_get/advanced/'
export const reviewsResultRoot = apiRoot + 'business_data/google/reviews/task_get/'
export const locationCodes = {
  DE: 2276,
  AT: 2040,
  CH: 2756,
  GB: 2826,
  US: 2840,
  CA: 2124,
  AU: 2036,
  IE: 2372,
  FR: 2250,
  ES: 2724,
  IT: 2380,
  NL: 2528,
  BE: 2056,
  PT: 2620,
} satisfies Record<Market['market'], number>

export type PurchaseKind = MarketSelection['kind'] | Measurement
// Keyword discovery expansions. They need the keyword data tariff.
export const discoveryProducts = ['relatedKeywords', 'keywordSuggestions', 'keywordIdeas'] as const
export type DiscoveryProduct = (typeof discoveryProducts)[number]
// Result pages of any phrase, at once, and the first results of each of the last twelve months.
export const serpProducts = ['liveSerp', 'historicalSerps'] as const
export type SerpProduct = (typeof serpProducts)[number]
// One figure for up to a thousand domains and pages in a single request.
export const bulkProducts = [
  'bulkTraffic',
  'bulkRanks',
  'bulkReferrers',
  'bulkLinks',
  'bulkSpam',
] as const
export type BulkProduct = (typeof bulkProducts)[number]
// The listing of a business on Google Maps and its reviews.
export const businessProducts = ['businessProfile', 'businessReviews'] as const
export type BusinessProduct = (typeof businessProducts)[number]
export type ProductKey =
  | PurchaseKind
  | MarketReportType
  | DiscoveryProduct
  | SerpProduct
  | BulkProduct
  | BusinessProduct
  | 'searchHistory'
  | 'maps'
  | 'localKeywordMetrics'

// One catalogue binds each purchase to a price, exact submission endpoint
// and expected receipt metadata. Tracking uses the same organic task.
function labs<const T extends string>(operation: T, baseUsd = '0.012', rowUsd = '0.00012') {
  return {
    path: `dataforseo_labs/google/${operation}/live`,
    metadata: { api: 'dataforseo_labs', function: operation, se_type: 'google' },
    baseUsd,
    rowUsd,
  } as const
}
function backlinks<const T extends string>(operation: T) {
  return {
    path: `backlinks/${operation}/live`,
    metadata: { api: 'backlinks', function: operation },
    baseUsd: '0.024',
    rowUsd: '0.000036',
  } as const
}
const organic = {
  path: 'serp/google/organic/task_post',
  metadata: { api: 'serp', function: 'task_post', se: 'google', se_type: 'organic' },
  baseUsd: '0.0006',
  rowUsd: null,
} as const
export const products = {
  domainSnapshot: labs('ranked_keywords'),
  marketLinks: backlinks('backlinks'),
  metrics: labs('keyword_overview'),
  serp: organic,
  tracking: organic,
  // Google Maps listings around one point or in one town, up to 100 per request.
  maps: {
    path: 'serp/google/maps/task_post',
    metadata: { api: 'serp', function: 'task_post', se: 'google', se_type: 'maps' },
    baseUsd: '0.0006',
    rowUsd: null,
  },
  // Each module is billed per request plus each returned row or month.
  totals: labs('domain_rank_overview'),
  history: labs('historical_rank_overview', '0.12', '0.0012'),
  pages: labs('relevant_pages'),
  rivals: labs('competitors_domain'),
  gap: labs('domain_intersection'),
  paid: labs('ranked_keywords'),
  lostKeywords: labs('ranked_keywords'),
  linkTotals: backlinks('summary'),
  anchors: backlinks('anchors'),
  referrers: backlinks('referring_domains'),
  linkPages: backlinks('domain_pages'),
  linkHistory: backlinks('timeseries_summary'),
  // The same series per day, and the links and domains gained and lost per day.
  linkDays: backlinks('timeseries_summary'),
  linkChanges: backlinks('timeseries_new_lost_summary'),
  // Referring domains of a rival that do not link to the domain.
  linkGap: backlinks('domain_intersection'),
  // The same lists for one folder, page or host name of the domain.
  targetKeywords: labs('ranked_keywords'),
  targetPages: labs('relevant_pages'),
  targetReferrers: backlinks('backlinks'),
  targetLinks: backlinks('backlinks'),
  relatedKeywords: labs('related_keywords'),
  keywordSuggestions: labs('keyword_suggestions'),
  keywordIdeas: labs('keyword_ideas'),
  // One price per page of ten results, for one phrase per request.
  liveSerp: {
    path: 'serp/google/organic/live/advanced',
    metadata: { api: 'serp', function: 'live', se: 'google', se_type: 'organic' },
    baseUsd: '0.002',
    rowUsd: null,
  },
  // Only each delivered page counts, the request itself is free.
  historicalSerps: labs('historical_serps', '0'),
  // Each target that is found counts as one row.
  bulkTraffic: labs('bulk_traffic_estimation'),
  bulkRanks: backlinks('bulk_ranks'),
  bulkReferrers: backlinks('bulk_referring_domains'),
  bulkLinks: backlinks('bulk_backlinks'),
  bulkSpam: backlinks('bulk_spam_score'),
  // Monthly searches since 2019. A keyword without data costs nothing.
  searchHistory: labs('historical_search_volume'),
  // One price per listing.
  businessProfile: {
    path: 'business_data/google/my_business_info/live',
    metadata: { api: 'business_data', function: 'my_business_info', se: 'google' },
    baseUsd: '0.0054',
    rowUsd: null,
  },
  // One price per ten reviews. There is no live request, the fast queue takes about a minute.
  businessReviews: {
    path: 'business_data/google/reviews/task_post',
    metadata: { api: 'business_data', function: 'reviews', se: 'google' },
    baseUsd: '0.0015',
    rowUsd: null,
  },
  // Google Ads search volume of a town. One price per task, whatever the number of keywords.
  localKeywordMetrics: {
    path: 'keywords_data/google_ads/search_volume/live',
    metadata: { api: 'keywords_data', function: 'search_volume', se: 'google_ads' },
    baseUsd: '0.09',
    rowUsd: null,
  },
} as const satisfies Record<ProductKey, unknown>

// Answers from the apps of ChatGPT and Gemini, ordered now and fetched later. Each queue has its own
// price per question. Both queues use the same receipt format.
export const appProducts = {
  chatgpt_app: {
    path: 'ai_optimization/chat_gpt/llm_scraper',
    engine: 'chat_gpt',
    standard: '0.0012',
    priority: '0.0024',
  },
  gemini_app: {
    path: 'ai_optimization/gemini/llm_scraper',
    engine: 'gemini',
    standard: '0.0012',
    priority: '0.0024',
  },
} as const satisfies Record<AppProvider, unknown>

export const appPosts = Object.values(appProducts).map((app) => ({
  ...app,
  post: `${app.path}/task_post` as const,
}))

export type PurchasePath = (typeof products)[ProductKey]['path']
export function receiptUrl(api: (typeof products)[ProductKey]['metadata']['api']) {
  return apiRoot + api + '/id_list'
}
