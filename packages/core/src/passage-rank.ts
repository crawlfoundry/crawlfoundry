import { stem } from './content-facts.ts'

// Words, sentences and figures of German and English text.
const filler = new Set(
  `aber alle allem allen aller alles als also am an auch auf aus bei beim bin bis da damit dann das dass dein deine deinem deinen deiner dem den denn der des die dies diese diesem diesen dieser dieses doch dort du durch ein eine einem einen einer eines er es etwa euch euer für haben hat hier ich ihr ihre ihrem ihren ihrer im in ist ja jede jeden jeder jedes kann kannst können man mehr mein mit muss nach nicht noch nur ob oder ohne sehr sein seine seit sich sie sind so über um und uns unser unsere unserem unseren unserer unter vom von vor war was welche welcher welches wenn wer werden wie wird wir wo worauf zu zum zur zwischen gibt macht machen lassen soll sollte the and for with that are you your from this have not of to is on it be as or we can an what how which when where who does do`.split(
    /\s+/,
  ),
)
export function terms(text: string) {
  const found: string[] = []
  for (const [word] of text
    .toLowerCase()
    .normalize('NFC')
    .matchAll(/[\p{L}\p{N}]{1,60}|[€%]/gu))
    if (!filler.has(word) && (word.length > 1 || word === '€' || word === '%')) found.push(stem(word))
  return found
}
export const wordCount = (text: string) => text.match(/[\p{L}\p{N}][\p{L}\p{N}.,'’-]*/gu)?.length ?? 0

// Abbreviations and numbers such as "ca. 3.000" or "z. B." do not end a sentence.
const abbreviated =
  /(?:(?<!\p{L})(?:ca|bzw|inkl|zzgl|usw|etc|nr|dr|abs|std|min|max|vgl|approx)|(?<!\p{L})\p{L})\.$/iu
export function sentences(text: string) {
  const found: string[] = []
  let from = 0
  for (const end of text.matchAll(/[.!?](?=\s+[\p{Lu}\p{N}„"([])|\n+/gu)) {
    const to = end.index + end[0].length
    if (end[0] === '.' && abbreviated.test(text.slice(Math.max(from, to - 12), to))) continue
    found.push(text.slice(from, to).trim())
    from = to
  }
  found.push(text.slice(from).trim())
  return found.filter((sentence) => /[\p{L}\p{N}]/u.test(sentence))
}

const amount = /\d\s?(?:€|euro\b|eur\b)|(?:€|eur)\s?\d/iu
const duration =
  /\d\s?(?:stunden?|std|minuten?|min|tage?n?|wochen?|monate?n?|jahre?n?|hours?|minutes?|days?|weeks?|months?|years?)(?!\p{L})/iu
const month =
  '(?:jan(?:uar)?|feb(?:ruar)?|märz|april|mai|juni|juli|aug(?:ust)?|sept?(?:ember)?|okt(?:ober)?|nov(?:ember)?|dez(?:ember)?|january|february|march|may|june|july|october|december)'
const date = new RegExp(
  `\\b(?:stand|aktualisiert|updated|as of)\\b[^.\\n]{0,20}\\b20[12]\\d\\b|\\b${month}\\.?\\s20[12]\\d\\b|\\b\\d{1,2}\\.\\s?\\d{1,2}\\.\\s?20[12]\\d\\b`,
  'iu',
)
const evidence =
  /https?:\/\/|§+\s?\d|(?<!\p{L})(?:laut|quelle|gemäß|studien?|umfragen?|verordnung|richtlinie|stvzo|din|iso|according to|source|study|survey|regulation)(?!\p{L})/iu
export const hasAmount = (text: string) => amount.test(text)
export const hasDuration = (text: string) => duration.test(text)
export const hasDate = (text: string) => date.test(text)
export const hasEvidence = (text: string) => evidence.test(text)
export const hasFigure = (text: string) => /\d/.test(text)
// Repeatable chance, so a run without a model always ends the same way.
export function seedOf(text: string) {
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
  return hash >>> 0
}
export function chance(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
export function shuffled<T>(list: readonly T[], seed: number) {
  const next = chance(seed)
  return list
    .map((item) => ({ item, at: next() }))
    .sort((a, b) => a.at - b.at)
    .map(({ item }) => item)
}

export type Embeddings = { name: string; embed(texts: readonly RankText[]): Promise<number[][]> }
export type RankText = { id: string; text: string }
export type Ranked = { id: string; score: number }
export type Ranking = {
  name: string
  rank(searches: readonly string[], texts: readonly RankText[]): Ranked[][] | Promise<Ranked[][]>
}
export type Reranker = {
  name: string
  // One raw score for every text, higher is better.
  score(search: string, texts: readonly RankText[]): Promise<number[]>
}
const byScore = (a: Ranked, b: Ranked) => b.score - a.score || (a.id < b.id ? -1 : Number(a.id !== b.id))
function scaled(list: Ranked[]) {
  const best = Math.max(0, ...list.map(({ score }) => score))
  return list.map(({ id, score }) => ({ id, score: best ? Math.max(0, score) / best : 0 })).sort(byScore)
}
const counted = (words: readonly string[]) => {
  const counts = new Map<string, number>()
  for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1)
  return counts
}
const holding = (all: readonly Map<string, number>[]) => {
  const texts = new Map<string, number>()
  for (const counts of all) for (const word of counts.keys()) texts.set(word, (texts.get(word) ?? 0) + 1)
  return texts
}

// The usual constants, never fitted to our own measurements.
const [k1, b] = [1.2, 0.75]
export const wordMatch: Ranking = {
  name: 'BM25',
  rank(searches, texts) {
    const all = texts.map(({ text }) => terms(text))
    const counts = all.map(counted)
    const holds = holding(counts)
    const average = all.reduce((sum, words) => sum + words.length, 0) / Math.max(1, all.length) || 1
    return searches.map((search) => {
      const wanted = [...new Set(terms(search))]
      return scaled(
        texts.map(({ id }, index) => {
          let score = 0
          for (const word of wanted) {
            const count = counts[index]!.get(word)
            if (!count) continue
            const texts_ = holds.get(word)!
            const rare = Math.log(1 + (texts.length - texts_ + 0.5) / (texts_ + 0.5))
            const length = 1 - b + (b * all[index]!.length) / average
            score += (rare * count * (k1 + 1)) / (count + k1 * length)
          }
          return { id, score }
        }),
      )
    })
  },
}

// Groups of three letters. Finds "Autofotografie" beside "Auto Fotografie".
const letters = (text: string) =>
  counted(
    terms(text).flatMap((word) => {
      const edged = `_${word}_`
      return Array.from({ length: Math.max(1, edged.length - 2) }, (_, i) => edged.slice(i, i + 3))
    }),
  )
export const letterMatch: Ranking = {
  name: 'Wortteile',
  rank(searches, texts) {
    const all = texts.map(({ text }) => letters(text))
    const holds = holding(all)
    const weight = (part: string, count: number) =>
      (1 + Math.log(count)) * Math.log(1 + texts.length / (1 + (holds.get(part) ?? 0)))
    const size = (counts: Map<string, number>) =>
      Math.sqrt([...counts].reduce((sum, [part, count]) => sum + weight(part, count) ** 2, 0)) || 1
    const sizes = all.map(size)
    return searches.map((search) => {
      const wanted = letters(search)
      return scaled(
        texts.map(({ id }, index) => {
          let sum = 0
          for (const [part, count] of wanted) {
            const here = all[index]!.get(part)
            if (here) sum += weight(part, count) * weight(part, here)
          }
          return { id, score: sum / sizes[index]! }
        }),
      )
    })
  },
}

// The mean of several rankings.
export const blended = (...parts: readonly Ranking[]): Ranking => ({
  name: parts.map(({ name }) => name).join(' + '),
  async rank(searches, texts) {
    const lists: Ranked[][][] = []
    for (const part of parts) lists.push(await part.rank(searches, texts))
    return searches.map((_, search) => {
      const sums = new Map(texts.map(({ id }) => [id, 0]))
      for (const list of lists)
        for (const { id, score } of list[search]!) sums.set(id, sums.get(id)! + score / parts.length)
      return scaled([...sums].map(([id, score]) => ({ id, score })))
    })
  },
})
// The ranking of the lab until a local embedding and reranker are connected.
export const labRanking = blended(wordMatch, letterMatch)

export const reranked = (first: Ranking, reranker: Reranker, depth = 30): Ranking => ({
  name: `${first.name} + ${reranker.name}`,
  async rank(searches, texts) {
    const lists = await first.rank(searches, texts)
    const known = new Map(texts.map(({ id, text }) => [id, text]))
    return Promise.all(
      lists.map(async (list, search) => {
        const head = list.filter(({ score }) => score > 0).slice(0, depth)
        if (!head.length) return list
        const raw = await reranker.score(
          searches[search]!,
          head.map(({ id }) => ({ id, text: known.get(id)! })),
        )
        if (raw.length !== head.length || raw.some((value) => !Number.isFinite(value)))
          throw new Error('Reranker returned an unusable list')
        // Raw scores can be negative. The last of the head stays above everything below it.
        const [low, high] = [Math.min(...raw), Math.max(...raw)]
        const top = new Set(head.map(({ id }) => id))
        return [
          ...head.map(({ id }, i) => ({
            id,
            score: high === low ? 1 : 0.1 + (0.9 * (raw[i]! - low)) / (high - low),
          })),
          ...list.filter(({ id }) => !top.has(id)).map(({ id, score }) => ({ id, score: score * 0.09 })),
        ].sort(byScore)
      }),
    )
  },
})

// Pages by the places of their best passage in every search. A page without a match stands last.
export function pageOrder(lists: readonly (readonly Ranked[])[], pageOf: (id: string) => string) {
  const sums = new Map<string, number>()
  for (const list of lists) {
    const seen = new Set<string>()
    for (const { id, score } of list) {
      const page = pageOf(id)
      if (!sums.has(page)) sums.set(page, 0)
      if (seen.has(page) || !score) continue
      seen.add(page)
      sums.set(page, sums.get(page)! + 1 / (60 + seen.size))
    }
  }
  return [...sums].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)).map(([page]) => page)
}

export function embedded(adapter: Embeddings): Ranking {
  return {
    name: adapter.name,
    async rank(searches, texts) {
      const input = [...texts, ...searches.map((text, i) => ({ id: 'query-' + i, text }))]
      const vectors = await adapter.embed(input)
      const width = vectors[0]?.length
      if (
        vectors.length !== input.length ||
        vectors.some((row) => !width || row.length !== width || row.some((x) => !Number.isFinite(x)))
      )
        throw new Error('Invalid embedding dimensions')
      const normalized = vectors.map((row) => {
        const size = Math.sqrt(row.reduce((sum, x) => sum + x * x, 0)) || 1
        return row.map((x) => x / size)
      })
      return searches.map((_, i) =>
        scaled(
          texts.map(({ id }, index) => ({
            id,
            score: normalized[index]!.reduce(
              (sum, x, j) => sum + x * normalized[texts.length + i]![j]!,
              0,
            ),
          })),
        ),
      )
    },
  }
}
