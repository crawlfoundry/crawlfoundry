import { parse } from './page-parser.ts'
import { outlineLimit, type PageProfile } from '@crawlfoundry/contracts/agent/serp-benchmarks'
import { stem } from './content-facts.ts'
import { wordsOf } from './content-terms.ts'
import { contentStats } from './content-stats.ts'
import { ownPage } from './keywords.ts'
import { eachPageLink } from './link-checks.ts'
import { pageKind } from './page-kind.ts'
import { pageMarkdown } from './page-markdown.ts'

// What a comparison keeps of a page: counts, its headings and single words. The text of a
// foreign page is never stored.

const linked = /\[([^\n[\]]*)\]\([^()\s]*\)/g
export function pageProfile(html: string, url: string): PageProfile {
  const document = parse(html)
  const { title, text } = pageMarkdown(document, url)
  const words = text.replace(linked, '$1')
  const outline = [...words.matchAll(/^(#{1,6}) +(\S.*)$/gmu)].map(([, marks, heading]) => ({
    level: marks!.length,
    text: heading!.trim().slice(0, 160).trim().toWellFormed(),
  }))
  const domain = new URL(url).hostname.replace(/^www\./, '')
  let internalLinks = 0
  let externalLinks = 0
  let previous = ''
  let internal = false
  eachPageLink(document, url, (to) => {
    if (previous !== to) {
      internal = ownPage(domain, to)
      previous = to
    }
    if (internal) internalLinks++
    else externalLinks++
  })
  return {
    title: title || null,
    words: contentStats(document).words,
    headings: outline.length,
    internalLinks,
    externalLinks,
    outline: outline.slice(0, outlineLimit),
    ...wordsOf(words, outline.map((heading) => heading.text).join('\n')),
    ...pageKind(document, url),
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
