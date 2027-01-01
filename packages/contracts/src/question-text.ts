import { normalize } from './keyword-filters.ts'

// Both engines match normalized text with single spaces. Only whole words count.
function pattern(words: string, verbs: string) {
  return '^¿? *(?:(' + words + ')(?: |$)|(' + verbs + ') [^ ]+ [^ ]+)'
}
export const questionPatterns = {
  de: pattern(
    'wie|was|warum|weshalb|weswegen|wieso|wer|wen|wem|wessen|wann|wo|wohin|woher|womit|wofür|woran|wovon|worauf|worüber|worum|welche[rnms]?|ab wann|bis wann|seit wann|in welche[rnms]?|mit wem|für wen',
    'lohnt|muss|müssen|kann|können|darf|dürfen|soll|sollte|brauche|braucht|ist|sind|gibt|hat|haben|wird|werden',
  ),
  en: pattern(
    'how|what|why|which|when|where|whose|whom',
    'who|is|are|can|could|do|does|did|should|would|will|must|has|have|was|were',
  ),
  fr: pattern(
    "comment|quoi|pourquoi|quel|quelle|quels|quelles|quand|où|qui|que|combien|est-ce|qu['’]est-ce|à quoi|dans quel",
    'peut|puis|faut|dois|est|sont',
  ),
  es: pattern(
    'cómo|qué|por qué|cuál|cuáles|cuándo|dónde|quién|quiénes|cuánt[oa]s?|para qué|como|que|por que|cual|cuando|donde|quien',
    'puedo|puede|debo|debería|es|son|hay',
  ),
}
const prefixes = new Map(
  Object.entries(questionPatterns).map(([lang, source]) => [lang, new RegExp(source, 'u')]),
)
export const questionMarks = '?¿？'

export function questionWord(phrase: string, language: string) {
  const text = normalize(phrase)
  const match = prefixes.get(language)?.exec(text)
  return match?.[1] ?? match?.[2] ?? (text && questionMarks.includes(text.slice(-1)) ? '?' : null)
}
export const isQuestion = (phrase: string, language: string) => questionWord(phrase, language) !== null

export const questionKey = (phrase: string) => normalize(phrase).replace(/^[¿ ]+|[?¿？ ]+$/gu, '')
