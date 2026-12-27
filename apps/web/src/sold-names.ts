import type { Label } from './messages.ts'

// What programs buy, in the words of the app. The approval of a person and the displays in the
// chat (display/purchase.ts) use the same ones. A new item belongs here and in the catalog.
export const soldItems = [
  'keyword_metrics',
  'second_source',
  'ranking_measurement',
  'complete_results',
  'second_measurement',
  'related_keywords',
  'related_searches',
  'keyword_suggestions',
  'keyword_ideas',
  'competitor_keywords',
  'ai_question',
  'local_search_volume',
  'crawled_pages',
  'rendered_pages',
  'lab_measurements',
  'result_page',
  'result_history',
  'search_trend',
  'bulk_search',
  'bulk_authority',
  'bulk_domains',
  'bulk_links',
  'bulk_spam',
  'business_profile',
  'business_reviews',
  // Lists about domains (contracts/src/agent/market-data.ts) and their links.
  'figures',
  'keywords',
  'history',
  'pages',
  'rivals',
  'keyword_gap',
  'link_figures',
  'linking_domains',
  'links',
  'lost_links',
  'best_links',
  'referrer_links',
  'anchors',
  'linked_pages',
  'link_history',
  'link_days',
  'link_changes',
  'link_gap',
  'scheduled_run',
  'grid_point',
  'business_search',
  // Answers of one assistant (contracts/src/visibility.ts).
  'answers_openai',
  'answers_gemini',
  'answers_perplexity',
  'answers_anthropic',
  'answers_openrouter',
  'answers_google_ai_overview',
  'answers_google_ai_mode',
  'answers_chatgpt_app',
  'answers_gemini_app',
  'answers_local',
  'longer_answers',
  // Ten pages of the own website, read by a model.
  'website_groups',
] as const
// Areas, and kinds an area sells beside its usual data.
export const soldKinds = [
  'keywords',
  'research',
  'research_serps',
  'research_serp_history',
  'research_trends',
  'domains',
  'domains_check',
  'competitors',
  'backlinks',
  'backlinks_domain_check',
  'rankings',
  'local',
  'local_profiles',
  'local_reviews',
  'ai_visibility',
  'audit',
  'content',
  'knowledge',
  'automation',
] as const
export const itemLabels = soldItems.map((item) => `vaItem_${item}` as const)
export const kindLabels = soldKinds.map((kind) => `vaSold_${kind}` as const)

const find = <L extends Label>(labels: readonly L[], name: string) =>
  labels.find((label) => label === name)
export const itemLabel = (item: string) => find(itemLabels, `vaItem_${item}`)
export const kindLabel = (kind: string) =>
  find(kindLabels, `vaSold_${kind.replace('.', '_')}`) ??
  find(kindLabels, `vaSold_${kind.split('.')[0] ?? ''}`)
