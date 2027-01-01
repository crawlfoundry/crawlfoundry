import {
  labLimits,
  type Found,
  type Gap,
  type LabProof,
  type LabView,
  type Quoted,
  type Reading,
  type SubSearch,
} from '@crawlfoundry/contracts/answer-lab'
import type { LabPage, LabPrepared } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { covered, fully, hitsOf, partly, passagesOf, readText, type Passage } from './passages.ts'
import {
  hasAmount,
  hasDate,
  hasDuration,
  hasEvidence,
  hasFigure,
  sentences,
  terms,
  wordCount,
  labRanking,
  type Ranking,
} from './passage-rank.ts'

type FoundState = Found['state']
type GapKind = Gap['kind']
const asking =
  /^(?:what|how|which|who|where|why|the|of|for|does|do|is|a|an|was|wie|wo|wer|wann|warum|wieso|welche[rsnm]?|worauf|womit|wieviel|viel|lange|kostet|kosten|muss|soll|sollte|ich|man|achten|beachten|gehört|helfen|gibt|es|dabei|für|bei|in|der|die|das|dem|den|ein|eine[nmr]?|und|oder|mit|zu|zum|zur|ist|sind|kann|kaufen|finden|beste[rsn]?)$/iu
export function topicOf(question: string) {
  const words = question
    .replace(/[?!.,;:„“"]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
  const kept = words.filter((word) => !asking.test(word))
  return (kept.length ? kept : words).slice(0, 6).join(' ')
}
const templates = [
  'Kosten Preis',
  'Ablauf Dauer',
  'Vergleich Unterschiede',
  'worauf achten Fehler',
  'Erfahrungen Beispiele',
]

export function labSearches(question: string, language: string, known: SubSearch[]): SubSearch[] {
  const words = language.startsWith('de')
    ? templates
    : [
        'cost price',
        'process duration',
        'comparison differences',
        'common mistakes',
        'experience examples',
      ]
  const normalize = (text: string) => text.trim().normalize('NFC').toLowerCase().replace(/\s+/gu, ' ')
  const seen = new Set([normalize(question)])
  const result: SubSearch[] = []
  const add = ({ text, origin }: SubSearch) => {
    const key = normalize(text)
    if (key && !seen.has(key) && result.length < labLimits.searches) {
      seen.add(key)
      result.push({ text, origin })
    }
  }
  known.forEach(add)
  for (const extra of words) {
    if (result.length >= words.length) break
    const topic = topicOf(question)
      .slice(0, labLimits.search - extra.length - 1)
      .toWellFormed()
    add({ text: (topic + ' ' + extra).trim(), origin: 'template' })
  }
  return result
}

// What a search asks beyond the shared topic. Words of most searches are the topic.
export function pointsOf(searches: readonly string[]) {
  const lists = searches.map((search) => [...new Set(terms(search))])
  const holds = new Map<string, number>()
  for (const list of lists) for (const word of list) holds.set(word, (holds.get(word) ?? 0) + 1)
  return lists.map((list) => {
    const own = list.filter((word) => holds.get(word)! <= Math.max(1, searches.length / 2))
    return own.length ? own : list
  })
}
const front = 10
export function foundOf(searches: number, readings: readonly Reading[]): Found {
  const rows = Array.from({ length: searches }, (_, search) => {
    // The newest result list decides.
    const latest = readings
      .filter((one) => one.search === search && one.source === 'results')
      .sort((x, y) => y.at - x.at)[0]
    const state: FoundState = !latest
      ? 'unmeasured'
      : latest.position === null
        ? 'missing'
        : latest.position <= front
          ? 'found'
          : 'behind'
    return { search, state, position: latest?.position ?? null, depth: latest?.depth ?? 0 }
  })
  const answers = readings.filter(({ source }) => source === 'answer')
  const cited = answers.filter(({ position }) => position !== null).length
  const measured = rows.filter(({ state }) => state !== 'unmeasured').length
  const found = rows.filter(({ state }) => state === 'found').length
  const behind = rows.some(({ state }) => state === 'behind')
  const state: FoundState = !measured
    ? 'unmeasured'
    : found * 2 >= measured
      ? 'found'
      : found || behind
        ? 'behind'
        : 'missing'
  return {
    state,
    measured,
    found,
    answers: { cited, of: answers.length },
    searches: rows,
    next:
      state === 'unmeasured'
        ? 'measure'
        : state !== 'found'
          ? 'rank'
          : cited * 2 < answers.length
            ? 'mention'
            : 'keep',
  }
}

// "kostet" answers a search for "Kosten": the same beginning and at most two more letters.
// The sentence that fits best. The first one when none does.
const quoted = (passage: Passage, fits: (sentence: string) => number): Quoted => {
  const all = sentences(passage.text).map((text) => ({ text, value: fits(text) }))
  const best = all.sort((a, b) => b.value - a.value)[0]?.text ?? passage.text
  const text = best.slice(0, labLimits.quote).toWellFormed()
  const from = passage.from + Math.max(0, passage.text.indexOf(best))
  return {
    passage: passage.id,
    page: passage.page,
    text,
    from,
    to: from + text.length,
  }
}
// Points back, dodges or needs too many words before it says something.
const pointsBack =
  /^(?:das|dies|diese[rsnm]?|er|sie|es|hier|dabei|dazu|daher|deshalb|außerdem|this|that|it|they)(?!\p{L})/iu
const dodges =
  /(?<!\p{L})(?:kommt (?:ganz )?darauf an|hängt (?:ganz )?(?:von|davon)|individuell|auf anfrage|pauschal|it depends|on request)(?!\p{L})/iu
const howMuch = /(?<!\p{L})(?:kosten|kostet|preise?|teuer|budget|costs?|prices?)(?!\p{L})/iu
const howLong = /(?<!\p{L})(?:dauer|dauert|lange|wann|ablauf|duration|long)(?!\p{L})/iu
const longParagraph = 90
const order: GapKind[] = ['open', 'amount', 'duration', 'unclear', 'long', 'evidence', 'date']

type Placed = { held: Passage; mine: boolean; selected: boolean; place: number }
function fitOf(searches: string[], placed: Placed[][]) {
  const points = pointsOf(searches)
  // A single page wins every search. That is no choice.
  const contest = placed.some((list) => list.some((one) => !one.mine))
  const gaps: Gap[] = []
  // Every passage once for every kind, on either side, even when several searches point to it.
  const reported = new Set<string>()
  const report = (gap: Gap) => {
    const keys = [gap.here, gap.kind === 'open' ? null : gap.there].flatMap((one) =>
      one ? [`${gap.kind}|${one.passage}`] : [],
    )
    if (keys.some((key) => reported.has(key))) return
    for (const key of keys) reported.add(key)
    gaps.push(gap)
  }
  const judge = (text: string, search: number): LabView['fit'][number] => {
    const list = placed[search]!.map((one) => ({ ...one, fits: covered(points[search]!, one.held) }))
    const mine = list.filter((one) => one.mine)
    const here = mine.slice(0, 5).sort((x, y) => y.fits - x.fits || x.place - y.place)[0]
    // Compared with the selected passage that answers this search best.
    const there = list
      .filter((one) => !one.mine && one.selected && one.fits >= partly)
      .sort((x, y) => y.fits - x.fits || x.place - y.place)[0]
    const state = !here || here.fits < partly ? 'open' : here.fits < fully ? 'partial' : 'answered'
    const row = {
      search,
      state,
      place: contest ? (mine[0]?.place ?? null) : null,
      selected: contest ? mine.some((one) => one.selected) : null,
    } as const
    const near = (sentence: string) => hitsOf(points[search]!, sentence)
    // A sentence with the wanted detail, among them the one closest to the search.
    const theirs = (has: (sentence: string) => boolean) =>
      there && sentences(there.held.text).some(has)
        ? quoted(there.held, (sentence) => (has(sentence) ? 1 + near(sentence) : 0))
        : null
    if (state === 'open') {
      // When nobody answers it well, it is no gap against the cited pages.
      if (there) report({ kind: 'open', search, here: null, there: quoted(there.held, near) })
      return row
    }
    const mineText = here!.held
    const lacks = (kind: GapKind, has: (value: string) => boolean) => {
      const proof = has(mineText.text) ? null : theirs(has)
      if (proof) report({ kind, search, here: quoted(mineText, near), there: proof })
    }
    if (howMuch.test(text)) lacks('amount', hasAmount)
    if (howLong.test(text)) lacks('duration', hasDuration)
    const first = sentences(mineText.text)[0] ?? ''
    const vague = (sentence: string) =>
      dodges.test(sentence) || (sentence === first && pointsBack.test(sentence))
    if (sentences(mineText.text).some(vague) || wordCount(first) > 30)
      report({
        kind: 'unclear',
        search,
        here: quoted(mineText, (sentence) => Number(vague(sentence))),
        there: theirs((sentence) => near(sentence) > 0 && !dodges.test(sentence) && hasFigure(sentence)),
      })
    if (mineText.paragraph > longParagraph)
      report({
        kind: 'long',
        search,
        here: quoted(mineText, () => 0),
        there: null,
        words: mineText.paragraph,
      })
    lacks('evidence', hasEvidence)
    lacks('date', hasDate)
    return row
  }
  // The question itself is the widest search. The precise ones report first.
  const rows = [...searches.keys()]
    .sort((x, y) => Number(x === 0) - Number(y === 0) || x - y)
    .map((search) => judge(searches[search]!, search))
    .sort((x, y) => x.search - y.search)

  return {
    fit: rows,
    gaps: gaps.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.search - b.search),
  }
}

export async function prepareLab(
  question: string,
  sub: SubSearch[],
  pages: LabPage[],
  readings: Reading[],
  skipped: LabView['skipped'] = [],
  ranking: Ranking = labRanking,
): Promise<LabPrepared> {
  const searches = [question, ...sub.map((one) => one.text)]
  const unique = new Map(pages.map((page) => [page.key, page]))
  const parts = [...unique.values()].flatMap(passagesOf)
  if (parts.length > labLimits.passages) throw new Fault('limit_reached')
  const byId = new Map(parts.map((part) => [part.id, part]))
  const lists = await ranking.rank(
    searches,
    parts.map((part) => ({ id: part.id, text: readText(part) })),
  )
  const placed = lists.map((list) => {
    const rows: Placed[] = []
    const taken = new Map<string, number>()
    for (const [index, { id, score }] of list.entries()) {
      if (score <= 0) break
      const held = byId.get(id)!
      const n = taken.get(held.page) ?? 0
      if (n >= 2) continue
      taken.set(held.page, n + 1)
      rows.push({ held, mine: unique.get(held.page)!.own, selected: false, place: index + 1 })
    }
    return rows
  })
  // Allocate the best places across all searches before filling the lower ones.
  const chosen = new Set<string>()
  const best = placed.flatMap((list) => list.slice(0, 4)).sort((a, b) => a.place - b.place)
  for (const row of best) {
    if (chosen.size < labLimits.selected) chosen.add(row.held.id)
    row.selected = chosen.has(row.held.id)
  }
  const proof: LabProof[] = placed.flatMap((list, search) =>
    list.map(({ held, place, selected }) => {
      const { own, key: page, version, at } = unique.get(held.page)!
      const quote = held.text.slice(0, labLimits.quote).toWellFormed()
      const { id, from } = held
      return {
        id,
        page,
        version,
        at,
        own,
        search,
        rank: place,
        selected,
        quote,
        from,
        to: from + quote.length,
      }
    }),
  )
  return { found: foundOf(searches.length, readings), ...fitOf(searches, placed), proof, skipped }
}
