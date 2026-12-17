import { z } from 'zod'

// "present" means that the feature was seen, but ownership could not be established.
export const FeatureState = z.enum(['unknown', 'absent', 'own', 'other', 'present'])
export type FeatureState = z.infer<typeof FeatureState>
export const SerpFeatures = z.strictObject({
  ai: FeatureState.optional(),
  snippet: FeatureState.optional(),
  local: FeatureState.optional(),
})
export type SerpFeatures = z.infer<typeof SerpFeatures>
export const featureKeys = SerpFeatures.keyof().options

export function sameFeatures(a?: SerpFeatures, b?: SerpFeatures) {
  return featureKeys.every((key) => (a?.[key] ?? 'unknown') === (b?.[key] ?? 'unknown'))
}

// Element types of a result page (DataForSEO item types), append-only: the
// position is the bit in rank_point.serp and in data.rank_serp_names(), at
// most 63. Unknown provider types are dropped.
export const SerpType = z.enum([
  'ai_overview',
  'featured_snippet',
  'people_also_ask',
  'local_pack',
  'map',
  'images',
  'video',
  'short_videos',
  'carousel',
  'shopping',
  'popular_products',
  'knowledge_graph',
  'top_stories',
  'twitter',
  'jobs',
  'faq',
  'paid',
  'sitelinks',
  'related_searches',
  'discussions_and_forums',
  'perspectives',
  'recipes',
  'hotels_pack',
  'events',
  'top_sights',
  'answer_box',
  'scholarly_articles',
  'app',
  'math_solver',
  'found_on_web',
  'google_reviews',
  'third_party_reviews',
  'questions_and_answers',
  'visual_stories',
  'commercial_units',
  'local_services',
  'google_flights',
  'multi_carousel',
  'refine_products',
  'courses',
  'podcasts',
  'stocks_box',
  'currency_box',
  'explore_brands',
  'mention_carousel',
  'google_posts',
  'find_results_on',
])
export type SerpType = z.infer<typeof SerpType>

// Hosts that appear as sources of a feature, at most 20 each.
const featureHost = z.string().min(1).max(253)
export const FeatureHosts = z.strictObject({
  ai: z.array(featureHost).max(20).optional(),
  snippet: z.array(featureHost).max(20).optional(),
  local: z.array(featureHost).max(20).optional(),
})
export type FeatureHosts = z.infer<typeof FeatureHosts>
// One element of result page 1 for a later Google view. Provider data, shown
// as plain text only. Stored for the newest measurement of a keyword.
export const PageElement = z.strictObject({
  type: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  absolute: z.int().min(1).max(200),
  organic: z.int().min(1).max(100).nullable(),
  title: z.string().max(200).nullable(),
  url: z.string().max(2048).nullable(),
  host: z.string().max(253).nullable(),
  text: z.string().max(300).nullable(),
})
export type PageElement = z.infer<typeof PageElement>
