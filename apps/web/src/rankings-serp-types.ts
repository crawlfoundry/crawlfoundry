import type { SerpType } from '@crawlfoundry/contracts/rankings'
import { serpNames } from '@crawlfoundry/contracts/shared-reports'
import type { SymbolName } from '@crawlfoundry/ui'
import type { Label } from './messages.ts'

// Symbols of the result page elements. Their names are shared with reports. Rare provider types
// without a name of their own show their provider code.
const symbols: Partial<Record<SerpType, SymbolName>> = {
  ai_overview: 'bot',
  featured_snippet: 'document',
  local_pack: 'place',
  map: 'place',
  people_also_ask: 'help',
  images: 'grid',
  video: 'play',
  short_videos: 'play',
  paid: 'wallet',
  sitelinks: 'link',
  faq: 'help',
  shopping: 'wallet',
  popular_products: 'wallet',
  top_stories: 'report',
  knowledge_graph: 'book',
  twitter: 'mail',
  related_searches: 'search',
  discussions_and_forums: 'team',
  carousel: 'layers',
  answer_box: 'document',
  google_reviews: 'checked',
  perspectives: 'user',
}
export const serpLabel = (type: SerpType, t: (key: Label) => string) => {
  const known = serpNames[type]
  return known ? t(known) : type.replaceAll('_', ' ')
}
export const serpIcon = (type: SerpType): SymbolName => symbols[type] ?? 'list'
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
