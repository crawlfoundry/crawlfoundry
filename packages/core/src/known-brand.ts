import { domainToUnicode } from 'node:url'
import { registrableDomain } from '@crawlfoundry/contracts/site-hosts'

const letters = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[^\p{L}\p{N}]/gu, '')
// Domains spell umlauts as ae, oe and ue or drop the dots.
const spelled = (text: string) =>
  letters(
    text
      .toLowerCase()
      .normalize('NFC')
      .replace(/[äöü]/g, (c) => ({ ä: 'ae', ö: 'oe', ü: 'ue' })[c] ?? c)
      .replaceAll('ß', 'ss'),
  )

// The words of a page title that spell the domain: "Garten Schlüter" for
// garten-schlueter.de. Without such words there is no name. Nothing is guessed.
export function knownBrand(titles: readonly string[], domain: string) {
  // shop.example.com belongs to "example". Below a shared host the own label counts.
  const label = domainToUnicode(registrableDomain(domain) ?? domain).split('.')[0] ?? ''
  const targets = new Set([letters(label), spelled(label)].filter((part) => part.length > 1))
  const votes = new Map<string, number>()
  for (const title of new Set(titles)) {
    const found = new Set<string>()
    const words = title.split(/\s+/).filter(Boolean)
    for (let from = 0; from < words.length; from++)
      for (let to = from + 1; to <= Math.min(words.length, from + 6); to++) {
        const name = words
          .slice(from, to)
          .join(' ')
          .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
        // A separator inside the run joins two phrases, not one name.
        if (!name || name.length > 80 || /[|–—•·:»›]|\s-\s/u.test(name)) continue
        if (targets.has(letters(name)) || targets.has(spelled(name))) found.add(name)
      }
    for (const name of found) votes.set(name, (votes.get(name) ?? 0) + 1)
  }
  // The spelling most titles use. A name with capitals beats a lower-case mention.
  return (
    [...votes].sort(
      (a, b) =>
        Number(/\p{Lu}/u.test(b[0])) - Number(/\p{Lu}/u.test(a[0])) ||
        b[1] - a[1] ||
        a[0].localeCompare(b[0]),
    )[0]?.[0] ?? null
  )
}
