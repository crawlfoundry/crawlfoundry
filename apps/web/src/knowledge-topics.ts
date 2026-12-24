import type { Basics } from './action-api.ts'
import type { Locale } from './messages.ts'

// The bundled knowledge base is English. Its topics carry German titles here, the rules stay
// as they are. tests/fast/knowledge-topics.test.mjs fails when a topic has no German title.
export const germanTopics: Readonly<Record<string, string>> = {
  'ai-search-and-geo': 'KI-Suche und Sichtbarkeit in KI-Antworten',
  'algorithm-updates-log': 'Chronik der Google-Updates',
  'bottleneck-and-foundations': 'Engpässe und Grundlagen der Website',
  cannibalization: 'Keyword-Kannibalisierung',
  'content-quality': 'Qualität der Inhalte',
  'image-and-video-search': 'Bilder- und Videosuche',
  'indexing-and-crawling': 'Indexierung und Crawling',
  'internal-linking-and-architecture': 'Interne Links und Seitenstruktur',
  'links-and-authority': 'Backlinks und Autorität',
  'local-and-international': 'Lokales und internationales SEO',
  'measurement-and-experiments': 'Messung und Tests',
  'opportunity-sizing': 'Potenzial abschätzen',
  'search-intent-and-keyword-strategy': 'Suchabsicht und Keyword-Strategie',
  'spam-and-risk': 'Spam, Graubereiche und Risiken',
  'strategy-by-site-type': 'Strategie je Art der Website',
  'structured-data-and-entities': 'Strukturierte Daten und Entitäten',
  'technical-performance': 'Ladezeit und Nutzererlebnis',
  'titles-and-snippets': 'Seitentitel und Snippets',
  'update-policy': 'Umgang mit Updates',
}

// A newer server may name a topic this page does not know yet.
export const topicTitle = (topic: Pick<Basics['topics'][number], 'topic' | 'title'>, locale: Locale) =>
  (locale === 'de' && germanTopics[topic.topic]) || topic.title
