import { filler, stem } from './content-facts.ts'

// Words that say nothing about the topic of a page, beside those of content-facts.ts.
const common = new Set(
  `aber also andere anderen beispiel bereits besonders bitte damit daher dabei dadurch dafür dagegen danach dann daran darauf daraus darüber davon dazu denn deren dessen deshalb diesem dieser dieses doch dort dürfen eigene eigenen einfach einige erst etwa etwas ganz geht gerade gibt ganze genau gute guten hast hatte hier immer indem jede jeden jeder jedes jedoch kannst keine keinen klicken können könnte könnten lassen lässt machen macht man mehrere meist mein meine menü mich mindestens möchte möchten möglich muss müssen musst neben neue neuen nutzen oben oft passende recht schon sehen selbst seite seiten soll sollte sollten sowie sowohl startseite statt teil trotzdem unten unterschiedliche verschiedene verwenden viel vielen vom weil weitere weiteren welche welchen welcher wenig weniger wenn wieder wirklich wollen wurde wurden während zwei zwischen zudem zurück zusätzlich
  another anything back because before being below best better between both click come contact could does doing done each even every example find first free getting give going good great help here home however just keep know last learn like little look made make many menu might much must need never next offer often once other others page pages part read really right same search should site some something still such take than then thing things think through time under until upon used using usually want well what whether while whole without work would yes`.split(
    /\s+/,
  ),
)
// Words that ask a question belong to the search, not to the topic.
const asking = new Set(
  'warum wann wieso weshalb wieviel kostet kosten where whom whose cost costs'.split(' '),
)
export const topical = (word: string) => !filler.has(word) && !common.has(word) && !asking.has(word)
const termLimit = 5000
const topicalLimit = 200
const termBytes = 100_000

// Words by how often they stand on the page, those of the headings first. Each word once,
// whatever its ending.
export function wordsOf(text: string, headings: string, limit = termLimit) {
  const found = new Map<string, { word: string; count: number }>()
  const count = (part: string, weight: number) => {
    for (const [word] of part.toLowerCase().matchAll(/\p{L}{4,60}/gu)) {
      if (filler.has(word) || common.has(word)) continue
      const key = stem(word)
      const known = found.get(key)
      if (known) known.count += weight
      else found.set(key, { word, count: weight })
    }
  }
  count(text, 1)
  // One heading counts as much as the three mentions a word needs.
  count(headings, 3)
  let left = termBytes
  const ranked = [...found.values()].sort((a, b) => b.count - a.count).slice(0, limit)
  const about = ranked.findIndex((term) => term.count < 3)
  return {
    terms: ranked.flatMap(({ word }) => ((left -= word.length * 2) > 0 ? [word] : [])),
    topical: Math.min(about < 0 ? ranked.length : about, topicalLimit),
  }
}

// The language of a text by its most frequent small words, as the declared one is often wrong.
// Only the languages whose readability is judged (content-score.ts).
const small = {
  de: new Set(
    'der die und ist nicht mit für ein eine auf sie von den das im zu des wir sich'.split(' '),
  ),
  en: new Set('the and of to is for with that are on you your it this be as or we can'.split(' ')),
}
export function languageOf(tokens: readonly string[]) {
  const share = (language: keyof typeof small) =>
    tokens.filter((token) => small[language].has(token.toLowerCase())).length / tokens.length
  const [de, en] = [share('de'), share('en')]
  if (Math.max(de, en) < 0.12 || Math.min(de, en) * 2 > Math.max(de, en)) return null
  return de > en ? 'de' : 'en'
}

// Statistics, large numbers and studies need a source. Prices, dates, phone numbers, discounts,
// taxes and materials do not.
const figure =
  /(?<![\d.,])(?!100\s?(?:%|prozent|percent))\d[\d.,]*\s?(?:%|prozent\b|percent\b)(?!\s*(?:rabatt|skonto|nachlass|mwst|ust\b|umsatzsteuer|mehrwertsteuer|vat\b|tax\b|vol\b|off\b|discount|sale\b|baumwolle|wolle|polyester|cotton|wool))|\d\s(?:millionen|milliarden|mio\b|mrd\b|million|billion)/iu
const study = /\b(?:studien?|umfragen?|statistiken?|stud(?:y|ies)|surveys?|statistics)\b/iu
export const claims = (text: string) => figure.test(text) || study.test(text)
// A source named beside the text, without a link.
export const sourceMark = /\b(?:quellen?|sources?)\s*:/iu
