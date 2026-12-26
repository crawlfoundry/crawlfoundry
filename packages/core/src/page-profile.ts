import { parse } from 'parse5'
import { outlineLimit, type PageProfile } from '@crawlfoundry/contracts/agent/serp-benchmarks'
import { filler, stem } from './content-facts.ts'
import { contentStats } from './content-stats.ts'
import { ownPage } from './keywords.ts'
import { pageLinks } from './link-checks.ts'
import { pageKind } from './page-kind.ts'
import { pageMarkdown } from './page-markdown.ts'

// What a comparison keeps of a page: counts, its headings and single words. The text of a
// foreign page is never stored.

// Words that say nothing about the topic of a page, beside those of content-facts.ts.
const common = new Set(
  `aber also andere anderen beispiel bereits besonders bitte damit daher dabei dadurch dafür dagegen danach dann daran darauf daraus darüber davon dazu denn deren dessen deshalb diesem dieser dieses doch dort dürfen eigene eigenen einfach einige erst etwa etwas ganz geht gerade gibt ganze genau gute guten hast hatte hier immer indem jede jeden jeder jedes jedoch kannst keine keinen klicken können könnte könnten lassen lässt machen macht man mehrere meist mein meine menü mich mindestens möchte möchten möglich muss müssen musst neben neue neuen nutzen oben oft passende recht schon sehen selbst seite seiten soll sollte sollten sowie sowohl startseite statt teil trotzdem unten unterschiedliche verschiedene verwenden viel vielen vom weil weitere weiteren welche welchen welcher wenig weniger wenn wieder wirklich wollen wurde wurden während zwei zwischen zudem zurück zusätzlich
  another anything back because before being below best better between both click come contact could does doing done each even every example find first free getting give going good great help here home however just keep know last learn like little look made make many menu might much must need never next offer often once other others page pages part read really right same search should site some something still such take than then thing things think through time under until upon used using usually want well what whether while whole without work would yes`.split(
    /\s+/,
  ),
)
const termLimit = 5000
const topicalLimit = 200
const termBytes = 100_000

// Words by how often they stand on the page, those of the headings first. Each word once,
// whatever its ending.
function wordsOf(text: string, headings: string) {
  const found = new Map<string, { word: string; count: number }>()
  const count = (part: string, weight: number) => {
    for (const [word] of part.toLowerCase().matchAll(/\p{L}{4,60}/gu)) {
      if (filler.has(word) || common.has(word)) continue
      const known = found.get(stem(word))
      if (known) known.count += weight
      else found.set(stem(word), { word, count: weight })
    }
  }
  count(text, 1)
  // One heading counts as much as the three mentions a word needs.
  count(headings, 3)
  let left = termBytes
  const ranked = [...found.values()].sort((a, b) => b.count - a.count).slice(0, termLimit)
  const about = ranked.findIndex((term) => term.count < 3)
  return {
    terms: ranked.flatMap(({ word }) => ((left -= word.length * 2) > 0 ? [word] : [])),
    topical: Math.min(about < 0 ? ranked.length : about, topicalLimit),
  }
}

const linked = /\[([^\n[\]]*)\]\([^()\s]*\)/g
export function pageProfile(html: string, url: string): PageProfile {
  const { title, text } = pageMarkdown(html, url)
  const words = text.replace(linked, '$1')
  const outline = [...words.matchAll(/^(#{1,6}) +(\S.*)$/gmu)].map(([, marks, heading]) => ({
    level: marks!.length,
    text: heading!.trim().slice(0, 160).trim().toWellFormed(),
  }))
  const links = pageLinks(html, url)
  const domain = new URL(url).hostname.replace(/^www\./, '')
  const internal = links.filter(({ to }) => ownPage(domain, to)).length
  return {
    title: title || null,
    words: contentStats(parse(html)).words,
    headings: outline.length,
    internalLinks: internal,
    externalLinks: links.length - internal,
    outline: outline.slice(0, outlineLimit),
    ...wordsOf(words, outline.map((heading) => heading.text).join('\n')),
    ...pageKind(html, url),
  }
}

// Words that at least half of these pages are about, whatever their ending.
export function commonTopics(pages: readonly Pick<PageProfile, 'terms' | 'topical'>[]) {
  // Two pages that agree prove nothing yet.
  if (pages.length < 3) return []
  const topics = new Map<string, { word: string; pages: number; weight: number }>()
  for (const { terms, topical } of pages)
    for (const [index, word] of terms.slice(0, topical).entries()) {
      const topic = topics.get(stem(word)) ?? { word, pages: 0, weight: 0 }
      const weight = topic.weight + topical - index
      topics.set(stem(word), { ...topic, pages: topic.pages + 1, weight })
    }
  return [...topics.values()]
    .filter((topic) => topic.pages * 2 >= pages.length)
    .sort((a, b) => b.pages - a.pages || b.weight - a.weight)
    .map(({ word, pages }) => ({ word, pages }))
}
// Those of them a page uses in no form.
export function missingTopics<T extends { word: string }>(
  { terms }: Pick<PageProfile, 'terms'>,
  topics: readonly T[],
) {
  const known = new Set(terms.map(stem))
  return topics.filter(({ word }) => !known.has(stem(word)))
}
