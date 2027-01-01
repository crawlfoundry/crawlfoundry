import type { LabCase, LabPage, LabScore } from '@crawlfoundry/database'
import { digest } from './access.ts'
import { labRanking, pageOrder, wordMatch, type Ranking, type RankText } from './passage-rank.ts'
import { labSearches } from './answer-lab-sources.ts'
import { labText, passagesOf, readText } from './passages.ts'

// Neither the labels nor the order of the links may reach a ranking.
export function candidates(question: string, pages: LabPage[]) {
  const unique = new Map(pages.map((page) => [page.key, page]))
  return [...unique.values()]
    .map((page) => ({ page, id: digest(JSON.stringify([question, page.key])) }))
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .slice(0, 10)
}

export async function scoreLab(
  item: LabCase,
  question: string,
  language: string,
  ranking: Ranking = labRanking,
): Promise<LabScore | null> {
  const texts: RankText[] = []
  const pageOf = new Map<string, string>()
  const used: { id: string; page: string; size: number }[] = []
  for (const { page, id } of candidates(question, item.basis.pages)) {
    const parts = passagesOf(page)
    if (!parts.length) continue
    used.push({ id, page: page.key, size: labText(page.text ?? '').length })
    for (const [i, part] of parts.entries()) {
      const key = id + '-' + i
      texts.push({ id: key, text: readText(part) })
      pageOf.set(key, id)
    }
  }
  if (used.length < 2 || texts.length > 6000) return null
  const queries = [question, ...labSearches(question, language, []).map((row) => row.text)]
  const lookup = (id: string) => pageOf.get(id)!
  const orders = {
    lab: pageOrder(await ranking.rank(queries, texts), lookup),
    bm25: pageOrder(await wordMatch.rank([question], texts), lookup),
    length: used.toSorted((a, b) => b.size - a.size).map((page) => page.id),
  }
  const cited = new Set(used.filter((row) => item.cited.includes(row.page)).map((row) => row.id))
  const k = cited.size
  const m = used.length
  if (!k || k === m) return null
  const hits = { lab: 0, bm25: 0, length: 0 }
  const pairs = { ...hits }
  for (const method of ['lab', 'bm25', 'length'] as const) {
    let seen = 0
    for (const [index, id] of orders[method].entries()) {
      if (!cited.has(id)) pairs[method] += seen
      else {
        seen++
        if (index < k) hits[method]++
      }
    }
  }
  return { answer: item.answer, version: item.version, digest: item.basis.digest, k, m, hits, pairs }
}
