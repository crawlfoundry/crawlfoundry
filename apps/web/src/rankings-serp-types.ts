import type { SerpType } from '@crawlfoundry/contracts/rankings'
import type { SymbolName } from '@crawlfoundry/ui'
import type { Label } from './messages.ts'

// Names and symbols of the result page elements. Rare provider types without
// a name of their own show their provider code.
export const serpTypes: Partial<Record<SerpType, [Label, SymbolName]>> = {
  ai_overview: ['rkSerpAi', 'bot'],
  featured_snippet: ['rkSerpSnippet', 'document'],
  local_pack: ['rkSerpLocal', 'place'],
  map: ['rkSerpMap', 'place'],
  people_also_ask: ['rkSerpQuestions', 'help'],
  images: ['rkSerpImages', 'grid'],
  video: ['rkSerpVideo', 'play'],
  short_videos: ['rkSerpShortVideo', 'play'],
  paid: ['rkSerpAds', 'wallet'],
  sitelinks: ['rkSerpSitelinks', 'link'],
  faq: ['rkSerpFaq', 'help'],
  shopping: ['rkSerpShopping', 'wallet'],
  popular_products: ['rkSerpProducts', 'wallet'],
  top_stories: ['rkSerpNews', 'report'],
  knowledge_graph: ['rkSerpKnowledge', 'book'],
  twitter: ['rkSerpX', 'mail'],
  related_searches: ['rkSerpRelated', 'search'],
  discussions_and_forums: ['rkSerpForums', 'team'],
  carousel: ['rkSerpCarousel', 'layers'],
  answer_box: ['rkSerpAnswer', 'document'],
  google_reviews: ['rkSerpReviews', 'checked'],
  perspectives: ['rkSerpPerspectives', 'user'],
}
export const serpLabel = (type: SerpType, t: (key: Label) => string) => {
  const known = serpTypes[type]
  return known ? t(known[0]) : type.replaceAll('_', ' ')
}
export const serpIcon = (type: SerpType): SymbolName => serpTypes[type]?.[1] ?? 'list'
// Short names for chips in narrow table cells, the full name stays the title.
const shortNames: Partial<Record<SerpType, Label>> = {
  featured_snippet: 'rkSerpSnippetShort',
  local_pack: 'rkSerpLocalShort',
  people_also_ask: 'rkSerpQuestionsShort',
  popular_products: 'rkSerpProductsShort',
  related_searches: 'rkSerpRelatedShort',
  discussions_and_forums: 'rkSerpForumsShort',
  google_reviews: 'rkSerpReviewsShort',
  knowledge_graph: 'rkSerpKnowledgeShort',
}
export const serpShort = (type: SerpType, t: (key: Label) => string) => {
  const short = shortNames[type]
  return short ? t(short) : serpLabel(type, t)
}
