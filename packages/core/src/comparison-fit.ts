import type { Result, Topic } from '@crawlfoundry/contracts/content-comparison'
import { fold } from './keyword-discovery-text.ts'
import { terms } from './passage-rank.ts'
import { hitsOf, partly } from './passages.ts'

export const price =
  /(?<!\p{L})(?:kosten?|kostet|preis\p{L}*|teuer|budget|costs?|prices?|how much|prix|coûte|precio|cuesta)(?!\p{L})/iu
// What makes a question or an own page belong to the search that was asked.
const list = (text: string) => new Set(terms(text))
// Words every offer uses. They say what is asked, never about what.
export const template = list(
  'kostet kosten preis preise teuer lange dauert dauer wann termin leistungen enthalten umfang voraussetzungen brauche benötigt cost costs price much long take does included need',
)
const weak = list(
  'eignet eignen geeignet geeignete passt passen passend passende beste bester bestes besten besser gut gute guter gutes guten lohnt lohnen finde finden empfehlen empfehlung kaufen best better good suitable suit suits worth find recommend buy',
)
export function decisive(phrase: string) {
  const all = [...new Set(terms(phrase))]
  const strong = all.filter((word) => !template.has(word) && !weak.has(word))
  return strong.length ? strong : all
}

// Compounds count from five letters, as in "Hochbeet" and "Hochbeetbausatz".
export function share(phrase: string, text: string) {
  const wanted = decisive(phrase)
  const held = fold(text).split(' ')
  const found = wanted.filter((word) => {
    const short = fold(word)
    return (
      hitsOf([word], text) > 0 || (short.length >= 5 && held.some((other) => other.startsWith(short)))
    )
  })
  return found.length / Math.max(1, wanted.length)
}
export const clearly = 0.6
export const touches = (question: string, phrase: string) => share(phrase, question) >= partly

// "Was du diese Woche tun kannst" and "For whom it is nothing" are parts of a sentence, no questions.
const indirectly: Record<string, RegExp> = {
  de: /^(?:(?:ab|bis|seit|für|mit|in) )?(?:wie|was|warum|weshalb|weswegen|wieso|wer|wen|wem|wann|wo|wohin|woher|womit|wofür|woran|wovon|worauf|worüber|worum) (?:du|dich|dir|ihr|euch|ich|mich|mir|wir|uns|man|es|sie|er|sich|hier|dies\p{L}*|in|im|an|am|auf|aus|bei|beim|für|mit|nach|von|vom|zu|zum|zur|alle|das|der|die|den|dem|dein\p{L}*|ein|eine|einen|einem|einer)(?!\p{L})/iu,
  en: /^(?:how|what|why|when|where) (?:you|your|i|we|it|they|he|she|this|that|these|those|the|a|an)(?!\p{L})/iu,
}
// The verb comes second in a German question. A noun there starts a heading, as in "Warum Backlinks zählen".
const headed =
  /^(?:[Ww]ie|[Ww]as|[Ww]arum|[Ww]eshalb|[Ww]ieso|[Ww]er|[Ww]ann|[Ww]o|[Ww]omit|[Ww]ofür|[Ww]oran) \p{Lu}/u
export function indirect(question: string, language: string) {
  const [base = ''] = language.toLowerCase().split('-')
  return (indirectly[base]?.test(question) ?? false) || (base === 'de' && headed.test(question))
}

// What others say about a question. Pages of the own website never count.
export function topicCounts(topic: Pick<Topic, 'cells'>, sources: Result['sources']) {
  const own = new Set(
    sources.flatMap((source) => (source.role === 'own' ? [source.host.replace(/^www\./, '')] : [])),
  )
  const ids = new Map(sources.map((source) => [source.id, source]))
  const hosts = new Map<string, 'answered' | 'mentioned' | 'absent'>()
  const assistants = new Set<string>()
  for (const { source: id, level } of topic.cells) {
    const source = ids.get(id)
    if (!source || level === 'unread') continue
    if (source.role === 'answer') {
      if (level !== 'absent') assistants.add(source.provider)
      continue
    }
    const host = source.host.toLowerCase().replace(/^www\./, '')
    if (source.role === 'own' || own.has(host)) continue
    const previous = hosts.get(host)
    if (!previous || previous === 'absent' || level === 'answered') hosts.set(host, level)
  }
  const levels = [...hosts.values()]
  return {
    read: hosts.size,
    answered: levels.filter((level) => level === 'answered').length,
    hosts: levels.filter((level) => level !== 'absent').length,
    assistants: assistants.size,
  }
}
